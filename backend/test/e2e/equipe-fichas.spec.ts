import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import { armazenamentoPublico, caixaDeSaida, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { ControleDeAcessoP1 } from '../apoio/controles-de-acesso.js';
import { criarFicha, emBase64, montarEquipe, type Membro } from '../apoio/equipe.js';
import { cadastrar, comToken, criarUsuario, emailNovo, entrar, SENHA } from '../apoio/identidade.js';
import { jpeg, png } from '../apoio/imagens.js';

// As fichas da equipe (docs/desenho.md, 4, P2, rotas 8–11, 14 e 15): a lista
// no shape do antigo (o fisio não vê a comissão dos colegas: R13), o
// cadastro com o acesso, a edição, a exclusão lógica com a passagem do
// perfil (R17), o username (sem sequestro de endereço) e os slugs do
// cadastro (R15).

let banco: BancoDeTeste;
let app: NestExpressApplication;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [ControleDeAcessoP1]);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

const http = () => request(app.getHttpServer());

const CHAVES_DA_FICHA = [
  'ativo',
  'bairro',
  'bio',
  'cidade',
  'clinica_do_perfil',
  'clinica_id',
  'comissao',
  'cor',
  'crefito',
  'criado_em',
  'domiciliar',
  'esp',
  'especialidades',
  'ficha_do_perfil',
  'foto_mime',
  'foto_url',
  'id',
  'instagram',
  'lat',
  'lng',
  'nome',
  'outras_clinicas',
  'preco',
  'publico',
  'regioes',
  'slug',
  'tem_foto',
  'tratamentos',
  'valor_consulta',
  'whatsapp',
];

describe('GET /api/fisios', () => {
  it('as colunas do antigo e as da Equipe; numeric em texto; preço calculado; login_de_fora só para G e R', async () => {
    const { gestora, recepcao, fisio, clinicaId } = await montarEquipe(app, 'Clínica Lista');
    await http()
      .put(`/api/fisios/${gestora.fichaId}`)
      .set(comToken(gestora.token))
      .send({ comissao: 37.5, valor_consulta: 140.5, lat: -31.765, lng: '-52.3376', publico: true })
      .expect(200);
    const r = await http().get('/api/fisios').set(comToken(gestora.token)).expect(200);
    expect(r.body).toHaveLength(2);
    const ana = r.body.find((f: { id: string }) => f.id === gestora.fichaId);
    expect(Object.keys(ana).sort()).toEqual([...CHAVES_DA_FICHA, 'login_de_fora'].sort());
    expect(ana).toMatchObject({
      clinica_id: clinicaId,
      slug: expect.stringMatching(/^ana-souza/),
      nome: 'Ana Souza',
      cor: '#0DA189',
      comissao: '37.5',
      valor_consulta: '140.5',
      preco: 'R$ 140,50 por consulta',
      lat: '-31.765',
      lng: '-52.3376',
      ativo: true,
      publico: true,
      tem_foto: false,
      foto_mime: null,
      foto_url: null,
      outras_clinicas: 0,
      ficha_do_perfil: true,
      clinica_do_perfil: 'Clínica Lista',
      login_de_fora: null,
    });
    const daRecepcao = await http().get('/api/fisios').set(comToken(recepcao.token)).expect(200);
    expect(daRecepcao.body[0]).toHaveProperty('login_de_fora');
    expect(daRecepcao.body.find((f: { id: string }) => f.id === gestora.fichaId).comissao).toBe('37.5');
    await http().get('/api/fisios').expect(401);

    // R13: o fisio vê a própria comissão, a dos colegas sai nula, e o login de fora nem vem
    const doFisio = await http().get('/api/fisios').set(comToken(fisio.token)).expect(200);
    const colega = doFisio.body.find((f: { id: string }) => f.id === gestora.fichaId);
    const propria = doFisio.body.find((f: { id: string }) => f.id === fisio.fichaId);
    expect(colega.comissao).toBeNull();
    expect(propria.comissao).toBe('40');
    expect(Object.keys(colega).sort()).toEqual(CHAVES_DA_FICHA);
  });

  it('as fichas excluídas e as de outra clínica não aparecem; os filtros de igualdade conferem o tipo', async () => {
    const { gestora } = await montarEquipe(app);
    const outra = await cadastrar(app);
    const inativa = await criarFicha(app, gestora.token, { nome: 'Ivo Inativo', ativo: false });
    const excluida = await criarFicha(app, gestora.token, { nome: 'Eva Excluída' });
    await http().delete(`/api/fisios/${excluida.id}`).set(comToken(gestora.token)).expect(200);
    const todas = await http().get('/api/fisios').set(comToken(gestora.token)).expect(200);
    const ids = todas.body.map((f: { id: string }) => f.id);
    expect(ids).toContain(inativa.id);
    expect(ids).not.toContain(excluida.id);
    expect(ids).not.toContain(outra.fichaId);
    const inativas = await http().get('/api/fisios?ativo=false').set(comToken(gestora.token)).expect(200);
    expect(inativas.body.map((f: { id: string }) => f.id)).toEqual([inativa.id]);
    const r = await http().get('/api/fisios?ativo=talvez').set(comToken(gestora.token)).expect(422);
    expect(r.body.campo).toBe('ativo');
    await http().get('/api/fisios?comissao=abc').set(comToken(gestora.token)).expect(422);
  });
});

describe('POST /api/fisios', () => {
  it('cria a ficha com o username do nome; sem e-mail, sem acesso; o campo a mais (preco) é ignorado', async () => {
    const gestora = await cadastrar(app);
    const r = await http()
      .post('/api/fisios')
      .set(comToken(gestora.token))
      .send({
        nome: 'Paula Pilates',
        crefito: '12345-F',
        esp: 'Pilates',
        cor: '#2D7DD2',
        comissao: 35,
        especialidades: 'pilates,rpg',
        cidade: 'pelotas - rs',
        bairro: 'Centro',
        instagram: '@paula.pilates',
        whatsapp: '(53) 98888-7777',
        valor_consulta: '160',
        preco: 'R$ 1,00',
        bio: 'Linha 1\nLinha 2',
      })
      .expect(200);
    expect(r.body).toMatchObject({
      nome: 'Paula Pilates',
      slug: expect.stringMatching(/^paula-pilates(-\d+)?$/),
      cidade: 'Pelotas/RS',
      instagram: 'paula.pilates',
      valor_consulta: '160',
      preco: 'R$ 160 por consulta',
      comissao: '35',
      bio: 'Linha 1\nLinha 2',
      acesso: null,
    });
    const segunda = await criarFicha(app, gestora.token, { nome: 'Paula Pilates' });
    expect(segunda.slug).not.toBe(r.body.slug);
    expect(segunda.slug).toMatch(/^paula-pilates-\d+$/);
  });

  it('com e-mail novo: a conta e o vínculo fisio, sem a senha na resposta (R22); sem senha, o convite de criar a senha', async () => {
    const gestora = await cadastrar(app);
    const comSenha = emailNovo('com-senha');
    const r = await http()
      .post('/api/fisios')
      .set(comToken(gestora.token))
      .send({ nome: 'Sara Senha', email: comSenha, senha: SENHA })
      .expect(200);
    expect(r.body.acesso).toEqual({
      criado: true,
      usuario_id: expect.any(String),
      email: comSenha,
      senha: null,
      perfil: 'fisio',
      convite_enviado: false,
    });
    const me = await http()
      .get('/api/me')
      .set(comToken(await entrar(app, comSenha)))
      .expect(200);
    expect(me.body).toMatchObject({ perfil: 'fisio', fisio_id: r.body.id });

    const semSenha = emailNovo('sem-senha');
    const s = await http()
      .post('/api/fisios')
      .set(comToken(gestora.token))
      .send({ nome: 'Sem Senha', email: semSenha })
      .expect(200);
    expect(s.body.acesso).toMatchObject({ criado: true, senha: null, convite_enviado: true });
    expect(caixaDeSaida(app).ultimoPara(semSenha)?.html).toContain('/nova-senha?t=');
  });

  it('com o e-mail de uma conta que já existe: a ficha nasce sem acesso e a conta não muda (R4)', async () => {
    const gestora = await cadastrar(app);
    const deOutra = await cadastrar(app);
    const r = await http()
      .post('/api/fisios')
      .set(comToken(gestora.token))
      .send({ nome: 'Clone', email: deOutra.email, senha: 'tentativa-de-troca-1' })
      .expect(200);
    expect(r.body.acesso).toEqual({
      criado: false,
      usuario_id: null,
      email: deOutra.email,
      senha: null,
      perfil: 'fisio',
      convite_enviado: false,
      orientacao: expect.stringContaining('Convidar'),
    });
    await entrar(app, deOutra.email);
    const vinculos = await banco.dono
      .selectFrom('membros_clinica')
      .select('clinica_id')
      .where('usuario_id', '=', deOutra.usuarioId)
      .execute();
    expect(vinculos).toEqual([{ clinica_id: deOutra.clinicaId }]);
  });

  it('valida: nome com <, cidade fora do IBGE, cor, comissão, instagram, coordenadas', async () => {
    const gestora = await cadastrar(app);
    const casos: Array<[Record<string, unknown>, string, string]> = [
      [{ nome: '<img src=x onerror=alert(1)>' }, 'nome', 'DADOS_INVALIDOS'],
      [{ nome: 'Ok', cidade: 'Cidade Inventada/RS' }, 'cidade', 'CIDADE_INVALIDA'],
      [{ nome: 'Ok', cidade: 'Pelotas' }, 'cidade', 'CIDADE_INVALIDA'],
      [{ nome: 'Ok', cor: 'vermelho' }, 'cor', 'DADOS_INVALIDOS'],
      [{ nome: 'Ok', comissao: 101 }, 'comissao', 'DADOS_INVALIDOS'],
      [{ nome: 'Ok', comissao: null }, 'comissao', 'DADOS_INVALIDOS'],
      [{ nome: 'Ok', instagram: 'nome com espaço' }, 'instagram', 'DADOS_INVALIDOS'],
      [{ nome: 'Ok', lat: 91 }, 'lat', 'DADOS_INVALIDOS'],
      [{ nome: 'Ok', valor_consulta: 10.123 }, 'valor_consulta', 'DADOS_INVALIDOS'],
      [{ nome: 'Ok', bairro: 'Centro <script>' }, 'bairro', 'DADOS_INVALIDOS'],
    ];
    for (const [corpo, campo, codigo] of casos) {
      const r = await http().post('/api/fisios').set(comToken(gestora.token)).send(corpo);
      expect({ corpo, status: r.status, campo: r.body.campo, codigo: r.body.codigo }).toEqual({
        corpo,
        status: 422,
        campo,
        codigo,
      });
    }
  });

  it('só o gestor cria; a impersonação cria a ficha, mas não a conta de ninguém', async () => {
    const { recepcao, fisio, clinicaId } = await montarEquipe(app);
    for (const membro of [recepcao, fisio]) {
      await http().post('/api/fisios').set(comToken(membro.token)).send({ nome: 'Nova' }).expect(403);
    }
    const admin = await criarUsuario(banco.dono, { superadmin: true });
    const imp = await http()
      .post(`/api/_p1/impersonar/${clinicaId}`)
      .set(comToken(await entrar(app, admin.email)))
      .expect(200);
    const token = imp.body.token as string;
    await http().post('/api/fisios').set(comToken(token)).send({ nome: 'Pelo Suporte' }).expect(200);
    const comConta = await http()
      .post('/api/fisios')
      .set(comToken(token))
      .send({ nome: 'Com Conta', email: emailNovo() })
      .expect(403);
    expect(comConta.body.codigo).toBe('NAO_NA_IMPERSONACAO');
  });
});

describe('PUT /api/fisios/:id', () => {
  it('muda só o que veio; null limpa; publico só na ficha que carrega o perfil (S:3779)', async () => {
    const gestora = await cadastrar(app);
    const ficha = await criarFicha(app, gestora.token, { crefito: '111-F', bairro: 'Centro', esp: 'Ortopedia' });
    const r = await http()
      .put(`/api/fisios/${ficha.id}`)
      .set(comToken(gestora.token))
      .send({ crefito: null, bairro: '', publico: true })
      .expect(200);
    expect(r.body).toMatchObject({
      crefito: null,
      bairro: null,
      esp: 'Ortopedia',
      publico: true,
      nome: 'Paula Pilates',
    });
    expect(Object.keys(r.body).sort()).toEqual([...CHAVES_DA_FICHA, 'login_de_fora'].sort());
    // Uma ficha que não carrega o perfil (o de outra clínica) não fica pública
    await banco.dono
      .updateTable('fisios')
      .set({ carrega_perfil: false, publico: false })
      .where('id', '=', ficha.id)
      .execute();
    const naoCarrega = await http()
      .put(`/api/fisios/${ficha.id}`)
      .set(comToken(gestora.token))
      .send({ publico: true, valor_consulta: 99 })
      .expect(200);
    expect(naoCarrega.body).toMatchObject({ publico: false, valor_consulta: '99', ficha_do_perfil: false });
    const nomeVazio = await http().put(`/api/fisios/${ficha.id}`).set(comToken(gestora.token)).send({ nome: '' });
    expect(nomeVazio.status).toBe(422);
  });

  it('a ficha de outra clínica dá 404 e não muda; a recepção e o fisio recebem 403', async () => {
    const { gestora, recepcao, fisio } = await montarEquipe(app);
    const outra = await cadastrar(app, { nome: 'Olga Outra' });
    await http()
      .put(`/api/fisios/${outra.fichaId}`)
      .set(comToken(gestora.token))
      .send({ nome: 'Sequestrada', comissao: 0 })
      .expect(404);
    const intacta = await banco.dono
      .selectFrom('fisios')
      .select(['nome', 'comissao'])
      .where('id', '=', outra.fichaId)
      .executeTakeFirstOrThrow();
    expect(intacta).toEqual({ nome: 'Olga Outra', comissao: '40.00' });
    for (const membro of [recepcao, fisio]) {
      await http().put(`/api/fisios/${fisio.fichaId}`).set(comToken(membro.token)).send({ comissao: 90 }).expect(403);
    }
  });
});

describe('DELETE /api/fisios/:id (R17)', () => {
  it('é lógica: a linha fica (excluido_em, inativa, fora do perfil), o vínculo de fisio sai e a sessão cai (R1)', async () => {
    const { gestora, fisio } = await montarEquipe(app);
    await http().put(`/api/fisios/${fisio.fichaId}`).set(comToken(gestora.token)).send({ publico: true }).expect(200);
    const r = await http().delete(`/api/fisios/${fisio.fichaId}`).set(comToken(gestora.token)).expect(200);
    expect(r.body).toEqual({ ok: true, continua_em: 0 });
    const ficha = await banco.dono
      .selectFrom('fisios')
      .select(['excluido_em', 'ativo', 'publico', 'usuario_id', 'slug'])
      .where('id', '=', fisio.fichaId as string)
      .executeTakeFirstOrThrow();
    expect(ficha).toMatchObject({
      excluido_em: expect.any(Date),
      ativo: false,
      publico: false,
      usuario_id: fisio.usuarioId,
      slug: expect.any(String),
    });
    await http().get('/api/me').set(comToken(fisio.token)).expect(401);
    // O pf_app nem pode apagar uma ficha de verdade
    await expect(sql`delete from fisios where id = ${fisio.fichaId}`.execute(banco.app)).rejects.toMatchObject({
      code: '42501',
    });
    await http().delete(`/api/fisios/${fisio.fichaId}`).set(comToken(gestora.token)).expect(404);
  });

  it('a ficha que carrega o perfil passa o username, os campos públicos, a foto, a galeria e os usernames antigos à herdeira', async () => {
    const a = await montarEquipe(app, 'Clínica Origem');
    const b = await cadastrar(app, { clinica: 'Clínica Destino' });
    // O perfil completo na clínica A
    await http()
      .put(`/api/fisios/${a.fisio.fichaId}`)
      .set(comToken(a.gestora.token))
      .send({ publico: true, bio: 'Bio pública', cidade: 'Pelotas/RS', instagram: 'fabio.fisio', valor_consulta: 150 })
      .expect(200);
    await http()
      .put(`/api/fisios/${a.fisio.fichaId}/slug`)
      .set(comToken(a.fisio.token))
      .send({ slug: 'fabio-antigo' })
      .expect(200);
    await http()
      .put(`/api/fisios/${a.fisio.fichaId}/slug`)
      .set(comToken(a.fisio.token))
      .send({ slug: 'fabio-fisio-pelotas' })
      .expect(200);
    await http()
      .post(`/api/fisios/${a.fisio.fichaId}/foto`)
      .set(comToken(a.gestora.token))
      .send(emBase64(jpeg()))
      .expect(200);
    const foto = await http()
      .post(`/api/fisios/${a.fisio.fichaId}/galeria`)
      .set(comToken(a.gestora.token))
      .send({ ...emBase64(png()), nome: 'sala.png' })
      .expect(200);
    // A pessoa aceita o convite da clínica B: uma ficha lá, sem o perfil
    const fichaB = await aceitarConviteDe(b, a.fisio);
    const antes = await banco.dono
      .selectFrom('fisios')
      .select(['foto_chave'])
      .where('id', '=', a.fisio.fichaId as string)
      .executeTakeFirstOrThrow();

    const r = await http().delete(`/api/fisios/${a.fisio.fichaId}`).set(comToken(a.gestora.token)).expect(200);
    expect(r.body).toEqual({ ok: true, continua_em: 1 });
    const herdeira = await banco.dono
      .selectFrom('fisios')
      .select(['slug', 'publico', 'bio', 'cidade', 'instagram', 'foto_chave', 'carrega_perfil', 'valor_consulta'])
      .where('id', '=', fichaB)
      .executeTakeFirstOrThrow();
    expect(herdeira).toEqual({
      slug: 'fabio-fisio-pelotas',
      publico: true,
      bio: 'Bio pública',
      cidade: 'Pelotas/RS',
      instagram: 'fabio.fisio',
      foto_chave: antes.foto_chave,
      carrega_perfil: true,
      // o valor da consulta é de cada clínica
      valor_consulta: null,
    });
    const antiga = await banco.dono
      .selectFrom('fisios')
      .select(['slug', 'carrega_perfil', 'foto_chave'])
      .where('id', '=', a.fisio.fichaId as string)
      .executeTakeFirstOrThrow();
    expect(antiga).toEqual({ slug: null, carrega_perfil: false, foto_chave: null });
    const galeria = await banco.dono
      .selectFrom('fisio_fotos')
      .select(['clinica_id', 'fisio_id'])
      .where('id', '=', foto.body.id)
      .executeTakeFirstOrThrow();
    expect(galeria).toEqual({ clinica_id: b.clinicaId, fisio_id: fichaB });
    const apelido = await banco.dono
      .selectFrom('fisio_slugs_antigos')
      .select(['clinica_id', 'fisio_id'])
      .where('slug', '=', 'fabio-antigo')
      .executeTakeFirstOrThrow();
    expect(apelido).toEqual({ clinica_id: b.clinicaId, fisio_id: fichaB });
    // A foto continua no balde (é a da herdeira agora); a clínica B fica sabendo, na trilha dela
    expect(armazenamentoPublico(app).arquivos.has(antes.foto_chave as string)).toBe(true);
    const trilha = await banco.dono
      .selectFrom('auditoria')
      .select('clinica_id')
      .where('acao', '=', 'ficha.perfil_recebido')
      .where('recurso_id', '=', fichaB)
      .executeTakeFirstOrThrow();
    expect(trilha.clinica_id).toBe(b.clinicaId);
    // Sai da clínica A e continua na B, com a mesma sessão
    await http().get('/api/me').set(comToken(a.fisio.token, a.clinicaId)).expect(403);
    const naB = await http().get('/api/me').set(comToken(a.fisio.token, b.clinicaId)).expect(200);
    expect(naB.body).toMatchObject({ clinica_id: b.clinicaId, perfil: 'fisio', fisio_id: fichaB });
  });

  it('a própria ficha dá 409; a de outro gestor sai da equipe, e o gestor continua (sem a ficha)', async () => {
    const { gestora, recepcao } = await montarEquipe(app);
    const propria = await http().delete(`/api/fisios/${gestora.fichaId}`).set(comToken(gestora.token)).expect(409);
    expect(propria.body.codigo).toBe('PROPRIA_FICHA');
    const gil = await cadastrar(app);
    const fichaDoGil = await criarFicha(app, gestora.token, { nome: 'Gil Gestor' });
    const email = emailNovo('gil');
    await http()
      .post('/api/usuarios')
      .set(comToken(gestora.token))
      .send({ nome: 'Gil Gestor', email, senha: SENHA, perfil: 'gestor', fisio_id: fichaDoGil.id })
      .expect(200);
    await http().delete(`/api/fisios/${fichaDoGil.id}`).set(comToken(gestora.token)).expect(200);
    const me = await http()
      .get('/api/me')
      .set(comToken(await entrar(app, email)))
      .expect(200);
    expect(me.body).toMatchObject({ perfil: 'gestor', fisio_id: null, clinica_id: gestora.clinicaId });
    await http().delete(`/api/fisios/${gil.fichaId}`).set(comToken(gestora.token)).expect(404);
    await http().delete(`/api/fisios/${fichaDoGil.id}`).set(comToken(recepcao.token)).expect(403);
  });
});

describe('o username (perfis.io/<slug>)', () => {
  it('slug-disponivel: o formato, os reservados, o de outra pessoa (inclusive o antigo) e o da própria ficha', async () => {
    const { gestora, fisio } = await montarEquipe(app);
    const outra = await cadastrar(app);
    await http()
      .put(`/api/fisios/${outra.fichaId}/slug`)
      .set(comToken(outra.token))
      .send({ slug: 'dona-do-endereco' })
      .expect(200);
    await http()
      .put(`/api/fisios/${outra.fichaId}/slug`)
      .set(comToken(outra.token))
      .send({ slug: 'dona-do-endereco-nova' })
      .expect(200);
    const consulta = (slug: string, id = fisio.fichaId) =>
      http()
        .get(`/api/fisios/slug-disponivel?slug=${encodeURIComponent(slug)}&id=${id}`)
        .set(comToken(fisio.token))
        .expect(200)
        .then((r) => r.body);
    expect(await consulta(' Livre-Agora ')).toEqual({ disponivel: true, motivo: null, slug: 'livre-agora' });
    expect(await consulta('ab')).toMatchObject({ disponivel: false, motivo: 'Use de 3 a 40 caracteres' });
    expect(await consulta('com--hifen')).toMatchObject({ disponivel: false });
    expect(await consulta('blog')).toMatchObject({
      disponivel: false,
      motivo: 'Este endereço é reservado pelo PerFisio',
    });
    expect(await consulta('dona-do-endereco-nova')).toMatchObject({
      disponivel: false,
      motivo: 'Este endereço já está em uso',
    });
    // O antigo de outra pessoa também está ocupado (ele redireciona para ela)
    expect(await consulta('dona-do-endereco')).toMatchObject({ disponivel: false });
    const meu = await http().get('/api/fisios').set(comToken(gestora.token)).expect(200);
    const slugDoFisio = meu.body.find((f: { id: string }) => f.id === fisio.fichaId).slug as string;
    expect(await consulta(slugDoFisio)).toMatchObject({ disponivel: true });
    // O id de uma ficha de outra clínica não vale como "a minha"
    expect(await consulta('dona-do-endereco-nova', outra.fichaId)).toMatchObject({ disponivel: false });
  });

  it('PUT: o fisio só na própria ficha (outra dá 404), o gestor em qualquer uma, a recepção não; o antigo vira apelido', async () => {
    const { gestora, recepcao, fisio } = await montarEquipe(app);
    const r = await http()
      .put(`/api/fisios/${fisio.fichaId}/slug`)
      .set(comToken(fisio.token))
      .send({ slug: 'Fabio-Novo' })
      .expect(200);
    expect(r.body).toEqual({ slug: 'fabio-novo', mudou: true, anterior: expect.stringMatching(/^fabio-fisio/) });
    await http()
      .put(`/api/fisios/${fisio.fichaId}/slug`)
      .set(comToken(fisio.token))
      .send({ slug: 'fabio-novo' })
      .expect(200, { slug: 'fabio-novo', mudou: false });
    await http()
      .put(`/api/fisios/${gestora.fichaId}/slug`)
      .set(comToken(fisio.token))
      .send({ slug: 'tomei-da-chefe' })
      .expect(404);
    await http()
      .put(`/api/fisios/${fisio.fichaId}/slug`)
      .set(comToken(recepcao.token))
      .send({ slug: 'pela-recepcao' })
      .expect(403);
    await http()
      .put(`/api/fisios/${fisio.fichaId}/slug`)
      .set(comToken(gestora.token))
      .send({ slug: 'fabio-pela-clinica' })
      .expect(200);
    const apelidos = await banco.dono
      .selectFrom('fisio_slugs_antigos')
      .select('slug')
      .where('fisio_id', '=', fisio.fichaId as string)
      .orderBy('criado_em')
      .execute();
    expect(apelidos.map((a) => a.slug)).toEqual([r.body.anterior, 'fabio-novo']);
    // Retomar um apelido da própria ficha o tira da lista
    await http()
      .put(`/api/fisios/${fisio.fichaId}/slug`)
      .set(comToken(fisio.token))
      .send({ slug: 'fabio-novo' })
      .expect(200);
    const depois = await banco.dono
      .selectFrom('fisio_slugs_antigos')
      .select('slug')
      .where('fisio_id', '=', fisio.fichaId as string)
      .execute();
    expect(depois.map((a) => a.slug).sort()).toEqual([r.body.anterior, 'fabio-pela-clinica'].sort());
    for (const slug of ['ab', 'admin', 'tem espaço', '-hifen']) {
      const invalido = await http()
        .put(`/api/fisios/${fisio.fichaId}/slug`)
        .set(comToken(fisio.token))
        .send({ slug })
        .expect(400);
      expect(invalido.body).toMatchObject({ codigo: 'SLUG_INVALIDO', campo: 'slug' });
    }
  });

  it('o endereço de outra pessoa, atual ou antigo, não se toma (409); dois pedidos ao mesmo tempo pelo mesmo, um só ganha (R15)', async () => {
    const a = await cadastrar(app);
    const b = await cadastrar(app);
    await http()
      .put(`/api/fisios/${a.fichaId}/slug`)
      .set(comToken(a.token))
      .send({ slug: 'endereco-da-a' })
      .expect(200);
    await http()
      .put(`/api/fisios/${a.fichaId}/slug`)
      .set(comToken(a.token))
      .send({ slug: 'endereco-novo-da-a' })
      .expect(200);
    for (const slug of ['endereco-da-a', 'endereco-novo-da-a', 'ENDERECO-DA-A']) {
      const r = await http().put(`/api/fisios/${b.fichaId}/slug`).set(comToken(b.token)).send({ slug }).expect(409);
      expect(r.body.codigo).toBe('SLUG_EM_USO');
    }
    const c = await cadastrar(app);
    const disputa = await Promise.all(
      [b, c].map((quem) =>
        http().put(`/api/fisios/${quem.fichaId}/slug`).set(comToken(quem.token)).send({ slug: 'disputado' }),
      ),
    );
    expect(disputa.map((r) => r.status).sort()).toEqual([200, 409]);
    const donos = await banco.dono.selectFrom('fisios').select('id').where('slug', '=', 'disputado').execute();
    expect(donos).toHaveLength(1);
  });
});

describe('os slugs do cadastro (o gancho clinica-criada)', () => {
  it('a clínica e a ficha do gestor nascem com o slug; o nome repetido ganha "-2"', async () => {
    const um = await cadastrar(app, { clinica: 'Clínica São João & Filhos', nome: 'Zé Único Exemplo' });
    const dois = await cadastrar(app, { clinica: 'Clínica São João & Filhos', nome: 'Zé Único Exemplo' });
    const slugs = await banco.dono
      .selectFrom('clinicas')
      .select(['id', 'slug'])
      .where('id', 'in', [um.clinicaId, dois.clinicaId])
      .execute();
    expect(Object.fromEntries(slugs.map((s) => [s.id, s.slug]))).toEqual({
      [um.clinicaId]: 'clinica-sao-joao-e-filhos',
      [dois.clinicaId]: 'clinica-sao-joao-e-filhos-2',
    });
    const fichas = await banco.dono
      .selectFrom('fisios')
      .select(['id', 'slug'])
      .where('id', 'in', [um.fichaId, dois.fichaId])
      .execute();
    expect(Object.fromEntries(fichas.map((f) => [f.id, f.slug]))).toEqual({
      [um.fichaId]: 'ze-unico-exemplo',
      [dois.fichaId]: 'ze-unico-exemplo-2',
    });
  });

  it('cinco cadastros ao mesmo tempo com o mesmo nome: todos entram, com slugs diferentes (R15)', async () => {
    const respostas = await Promise.all(
      Array.from({ length: 5 }, () =>
        http()
          .post('/api/auth/register')
          .send({
            clinica: 'Clínica Paralela',
            nome: 'Paulo Paralelo',
            email: emailNovo('paralelo'),
            senha: SENHA,
            captcha: 'captcha-de-teste-ok',
          }),
      ),
    );
    expect(respostas.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const clinicas = await banco.dono
      .selectFrom('clinicas')
      .select('slug')
      .where('nome', '=', 'Clínica Paralela')
      .execute();
    expect(new Set(clinicas.map((c) => c.slug)).size).toBe(5);
    const fichas = await banco.dono.selectFrom('fisios').select('slug').where('nome', '=', 'Paulo Paralelo').execute();
    expect(new Set(fichas.map((f) => f.slug))).toEqual(
      new Set(['paulo-paralelo', 'paulo-paralelo-2', 'paulo-paralelo-3', 'paulo-paralelo-4', 'paulo-paralelo-5']),
    );
  });
});

/** A clínica `b` convida a pessoa, que aceita; devolve a ficha dela em `b` */
async function aceitarConviteDe(b: { token: string }, pessoa: Membro): Promise<string> {
  await banco.dono
    .updateTable('usuarios')
    .set({ email_verificado_em: new Date() })
    .where('id', '=', pessoa.usuarioId)
    .execute();
  const convite = await http()
    .post('/api/fisios/convites')
    .set(comToken(b.token))
    .send({ email: pessoa.email })
    .expect(200);
  const aceito = await http().post(`/api/convites/${convite.body.id}/aceitar`).set(comToken(pessoa.token)).expect(200);
  return aceito.body.fisio_id as string;
}
