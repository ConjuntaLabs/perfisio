import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { FilaDeRemocao } from '../../src/infra/arquivos/fila-de-remocao.js';
import { armazenamento, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, type Equipe } from '../apoio/clinico.js';
import { ligarPlanoSocial, novoPost } from '../apoio/comercial.js';
import { EXIF_COM_GPS, HTML, jpeg, PDF, png, SVG } from '../apoio/imagens.js';
import { sessaoDoBanco } from '../apoio/identidade.js';

// As aprovações dos posts das redes sociais (docs/desenho.md, 4, P4, rotas
// 30–37): a plataforma cria o post (só para a clínica no ar e com o plano),
// com a imagem conferida pelo conteúdo no balde PRIVADO (R19); a clínica vê a
// imagem só por URL assinada e curta, nunca pelo `?t=` com o token (R10).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;
let superadmin: { token: string };

const http = () => request(app.getHttpServer());

const CAMPOS_DO_POST = [
  'comentario',
  'cor',
  'criado_em',
  'data_prevista',
  'id',
  'imagem_url',
  'legenda',
  'plataforma',
  'status',
  'tem_imagem',
  'titulo',
];

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
  superadmin = { token: await sessaoDoBanco(banco.dono, eq.impersonacao.usuarioId) };
  await ligarPlanoSocial(banco.dono, eq.clinicaA);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

function criarPost(corpo: Record<string, unknown>) {
  return http()
    .post('/api/admin/social')
    .set(de(superadmin))
    .send({ clinica_id: eq.clinicaA, legenda: 'Alongue-se antes de correr.\n#fisioterapia', ...corpo });
}

describe('o superadmin cria o post (rota 35)', () => {
  it('com a imagem: {id, titulo, status}; a imagem no balde privado, conferida e sem metadados', async () => {
    const r = await criarPost({
      titulo: 'Dica da semana',
      data_prevista: '2026-11-20',
      cor: '#2D7DD2',
      imagem: jpeg(1080, 1080, { exif: true }).toString('base64'),
      imagem_mime: 'image/png',
    }).expect(200);
    expect(r.body).toEqual({ id: expect.any(String), titulo: 'Dica da semana', status: 'pendente' });
    const linha = await banco.dono
      .selectFrom('posts_sociais')
      .select(['imagem_chave', 'imagem_tipo', 'plataforma', 'cor'])
      .where('id', '=', r.body.id as string)
      .executeTakeFirstOrThrow();
    expect(linha).toEqual({
      imagem_chave: `social/${eq.clinicaA}/${r.body.id as string}.jpg`,
      imagem_tipo: 'image/jpeg',
      plataforma: 'instagram',
      cor: '#2D7DD2',
    });
    const guardado = armazenamento(app).arquivos.get(linha.imagem_chave as string);
    expect(guardado?.tipo).toBe('image/jpeg');
    expect(Buffer.from(guardado?.conteudo ?? []).toString('latin1')).not.toContain(EXIF_COM_GPS);
  });

  it('sem imagem também vale (= antigo)', async () => {
    const r = await criarPost({ titulo: null, imagem: null, imagem_mime: null }).expect(200);
    expect(r.body).toMatchObject({ titulo: null, status: 'pendente' });
  });

  it('R19: HTML, SVG e PDF com mime de imagem dão 422 no campo imagem; 4 MB + 1 dá 413; nada vai ao balde', async () => {
    const antes = armazenamento(app).arquivos.size;
    for (const dados of [HTML, SVG, PDF]) {
      const r = await criarPost({ imagem: dados.toString('base64'), imagem_mime: 'image/png' }).expect(422);
      expect(r.body).toMatchObject({ codigo: 'TIPO_DE_ARQUIVO_INVALIDO', campo: 'imagem' });
    }
    const grande = Buffer.concat([jpeg(), Buffer.alloc(4 * 1024 * 1024 + 1 - jpeg().length)]);
    const r = await criarPost({ imagem: grande.toString('base64') }).expect(413);
    expect(r.body).toMatchObject({ codigo: 'ARQUIVO_GRANDE_DEMAIS', campo: 'imagem' });
    expect(armazenamento(app).arquivos.size).toBe(antes);
  });

  it('a clínica sem o plano dá 409 SEM_PLANO_SOCIAL; a desativada, 409; a inexistente, 404; nada vai ao balde', async () => {
    const antes = armazenamento(app).arquivos.size;
    const imagem = png(400, 400).toString('base64');
    const semPlano = await http()
      .post('/api/admin/social')
      .set(de(superadmin))
      .send({ clinica_id: eq.clinicaB, legenda: 'Oi', imagem })
      .expect(409);
    expect(semPlano.body).toMatchObject({ codigo: 'SEM_PLANO_SOCIAL', campo: 'clinica_id' });
    expect(semPlano.body.erro).toContain('Clínica Outra');

    await ligarPlanoSocial(banco.dono, eq.clinicaB);
    await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', eq.clinicaB).execute();
    const desativada = await http()
      .post('/api/admin/social')
      .set(de(superadmin))
      .send({ clinica_id: eq.clinicaB, legenda: 'Oi', imagem })
      .expect(409);
    expect(desativada.body.codigo).toBe('CLINICA_DESATIVADA');
    await banco.dono
      .updateTable('clinicas')
      .set({ ativa: true, plano_social: false })
      .where('id', '=', eq.clinicaB)
      .execute();

    await http()
      .post('/api/admin/social')
      .set(de(superadmin))
      .send({ clinica_id: '00000000-0000-4000-8000-000000000000', legenda: 'Oi', imagem })
      .expect(404);
    expect(armazenamento(app).arquivos.size).toBe(antes);
  });

  it.each([
    ['sem legenda', { legenda: '' }, 'legenda'],
    ['cor fora do formato', { cor: '#zzz' }, 'cor'],
    ['plataforma desconhecida', { plataforma: 'orkut' }, 'plataforma'],
    ['data que não existe', { data_prevista: '2026-02-30' }, 'data_prevista'],
    ['sem a clínica', { clinica_id: null }, 'clinica_id'],
  ])('%s dá 422 (R20)', async (_caso, campos, campo) => {
    const r = await criarPost(campos).expect(422);
    expect(r.body.campo).toBe(campo);
  });
});

describe('a clínica aprova (rotas 30–33)', () => {
  it('a lista traz o shape do antigo e a imagem_url assinada de 10 minutos; sem imagem, null', async () => {
    const comImagem = await criarPost({ imagem: jpeg().toString('base64') }).expect(200);
    const semImagem = await criarPost({}).expect(200);
    const r = await http().get('/api/social').set(de(eq.recepcao)).expect(200);
    const posts = r.body as Array<Record<string, unknown>>;
    expect(Object.keys(posts[0] as object).sort()).toEqual(CAMPOS_DO_POST);
    const com = posts.find((p) => p.id === comImagem.body.id);
    expect(com).toMatchObject({ tem_imagem: true, status: 'pendente', plataforma: 'instagram', cor: '#0DA189' });
    const url = new URL(com?.imagem_url as string);
    expect(url.pathname).toBe(`/social/${eq.clinicaA}/${comImagem.body.id as string}.jpg`);
    expect(url.searchParams.get('expira')).toBe('600');
    expect(posts.find((p) => p.id === semImagem.body.id)).toMatchObject({ tem_imagem: false, imagem_url: null });
    // A outra clínica não vê o post
    const daB = await http().get('/api/social').set(de(eq.outro)).expect(200);
    expect(JSON.stringify(daB.body)).not.toContain(comImagem.body.id as string);
  });

  it('a imagem por 302 para a URL de 2 minutos, só com o Bearer: o ?t= sozinho dá 401 (R10)', async () => {
    const { id } = await novoPost(banco.dono, eq.clinicaA, { comImagem: true });
    const r = await http().get(`/api/social/${id}/imagem`).set(de(eq.gestor)).expect(302);
    expect(new URL(r.headers.location as string).searchParams.get('expira')).toBe('120');
    const t = await http()
      .get(`/api/social/${id}/imagem?t=${encodeURIComponent(eq.gestor.token)}`)
      .expect(401);
    expect(t.body.codigo).toBe('NAO_AUTENTICADO');
    const semImagem = await novoPost(banco.dono, eq.clinicaA);
    await http().get(`/api/social/${semImagem.id}/imagem`).set(de(eq.gestor)).expect(404);
  });

  it('aprovar limpa o comentário; pedir ajustes exige o comentário', async () => {
    const { id } = await novoPost(banco.dono, eq.clinicaA);
    await http().post(`/api/social/${id}/ajustes`).set(de(eq.gestor)).send({ comentario: '  ' }).expect(422);
    await http()
      .post(`/api/social/${id}/ajustes`)
      .set(de(eq.gestor))
      .send({ comentario: 'Trocar a foto\npor uma do espaço' })
      .expect(200, { ok: true });
    let linha = await banco.dono
      .selectFrom('posts_sociais')
      .select(['status', 'comentario'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(linha).toEqual({ status: 'ajustes', comentario: 'Trocar a foto\npor uma do espaço' });
    await http().post(`/api/social/${id}/aprovar`).set(de(eq.recepcao)).expect(200, { ok: true });
    linha = await banco.dono
      .selectFrom('posts_sociais')
      .select(['status', 'comentario'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(linha).toEqual({ status: 'aprovado', comentario: null });
    await http().post('/api/social/00000000-0000-4000-8000-000000000000/aprovar').set(de(eq.gestor)).expect(404);
  });
});

describe('o painel do superadmin (rotas 34, 36 e 37)', () => {
  it('lista todas as clínicas, com o nome dela e a imagem_url', async () => {
    const { id } = await novoPost(banco.dono, eq.clinicaA, { comImagem: true });
    const r = await http().get('/api/admin/social').set(de(superadmin)).expect(200);
    const post = (r.body as Array<Record<string, unknown>>).find((p) => p.id === id);
    expect(post).toMatchObject({ clinica_id: eq.clinicaA, clinica_nome: 'Clínica Movimento', tem_imagem: true });
    expect(String(post?.imagem_url)).toContain(`social/${eq.clinicaA}/${id}.jpg`);
  });

  it('o PUT muda o que veio (o "reenviar" volta a pendente); o status fora da lista dá 422; o inexistente, 404', async () => {
    const { id } = await novoPost(banco.dono, eq.clinicaA, { status: 'ajustes' });
    await http()
      .put(`/api/admin/social/${id}`)
      .set(de(superadmin))
      .send({ status: 'pendente' })
      .expect(200, { ok: true });
    const linha = await banco.dono
      .selectFrom('posts_sociais')
      .select(['status', 'legenda'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(linha).toEqual({ status: 'pendente', legenda: 'Alongue-se antes de correr. #fisioterapia' });
    await http().put(`/api/admin/social/${id}`).set(de(superadmin)).send({ status: 'publicado' }).expect(422);
    await http().put(`/api/admin/social/${id}`).set(de(superadmin)).send({ legenda: null }).expect(422);
    await http()
      .put('/api/admin/social/00000000-0000-4000-8000-000000000000')
      .set(de(superadmin))
      .send({ status: 'pendente' })
      .expect(404);
  });

  it('o DELETE apaga a linha e tira a imagem do balde depois do commit (a fila de remoção)', async () => {
    const criado = await criarPost({ imagem: jpeg().toString('base64') }).expect(200);
    const chave = `social/${eq.clinicaA}/${criado.body.id as string}.jpg`;
    expect(armazenamento(app).arquivos.has(chave)).toBe(true);
    await http()
      .delete(`/api/admin/social/${criado.body.id as string}`)
      .set(de(superadmin))
      .expect(200, { ok: true });
    expect(armazenamento(app).arquivos.has(chave)).toBe(false);
    const fila = await banco.dono
      .selectFrom('arquivos_a_remover')
      .select(['balde', 'motivo', 'removido_em'])
      .where('chave', '=', chave)
      .executeTakeFirstOrThrow();
    expect(fila).toMatchObject({ balde: 'privado', motivo: 'post_social_apagado' });
    expect(fila.removido_em).toBeInstanceOf(Date);
    await http()
      .delete(`/api/admin/social/${criado.body.id as string}`)
      .set(de(superadmin))
      .expect(404);
    expect(app.get(FilaDeRemocao)).toBeDefined();
  });
});
