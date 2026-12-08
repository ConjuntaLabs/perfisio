import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, novaSessao, type Equipe } from '../apoio/clinico.js';
import { vincular } from '../apoio/identidade.js';
import { contaDePaciente, daquiA, perfilPublico, type ContaDePaciente } from '../apoio/p7.js';

// As avaliações de um perfil público (docs/desenho.md, 4.7.1, rotas 14–17):
// uma por conta e perfil, da conta com o e-mail verificado (R12, R23); a
// lista pública só com o primeiro nome e sem a foto (R18), com o selo de
// paciente certo (a sessão com a pessoa, em qualquer clínica, até hoje em São
// Paulo); e as avaliações vão com o perfil quando ele passa a outra ficha
// (app.transferir_perfil, a pendência da P2).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;
let perfil: { id: string; slug: string };
let fichaNaB: string;
const http = () => request(app.getHttpServer());

const avaliar = (conta: { token: string }, corpo: Record<string, unknown>) =>
  http()
    .post('/api/avaliacoes')
    .set('Authorization', `Bearer ${conta.token}`)
    .send({ fisio: perfil.slug, ...corpo });

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
  perfil = await perfilPublico(banco.dono, eq.clinicaA, { fichaId: eq.fisio.fichaId as string, nome: 'Fábio Fisio' });
  fichaNaB = (await vincular(banco.dono, { clinicaId: eq.clinicaB, usuarioId: eq.fisio.usuarioId, papel: 'fisio' }))
    .fichaId as string;
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  relogio(app).soltar();
});

describe('avaliar (rotas 15–17)', () => {
  it('a conta sem o e-mail verificado recebe 403 EMAIL_NAO_VERIFICADO (R23); sem login, 401', async () => {
    const r = await avaliar(eq.conta, { nota: 5 }).expect(403);
    expect(r.body.codigo).toBe('EMAIL_NAO_VERIFICADO');
    expect((await http().post('/api/avaliacoes').send({ fisio: perfil.slug, nota: 5 })).status).toBe(401);
    expect(await banco.dono.selectFrom('avaliacoes').select('id').execute()).toEqual([]);
  });

  it('uma por conta e perfil: a segunda troca a primeira; a "minha" é só da conta; o sino do profissional com o primeiro nome', async () => {
    const conta = await contaDePaciente(app, banco.dono, { nome: 'Helena Prado Matos' });
    expect((await http().get(`/api/avaliacoes/${perfil.slug}/minha`).set(de(conta)).expect(200)).body).toBeNull();
    const primeira = await avaliar(conta, { nota: 4, comentario: 'Muito atenciosa' }).expect(200);
    expect(primeira.body).toEqual({ id: expect.any(String), nota: 4, comentario: 'Muito atenciosa' });
    const segunda = await avaliar(conta, { fisio: perfil.id, nota: 5, comentario: '' }).expect(200);
    expect(segunda.body).toEqual({ id: primeira.body.id, nota: 5, comentario: null });
    const minha = await http().get(`/api/avaliacoes/${perfil.id}/minha`).set(de(conta)).expect(200);
    expect(minha.body).toEqual({ id: primeira.body.id, nota: 5, comentario: null });
    const outra = await contaDePaciente(app, banco.dono);
    expect((await http().get(`/api/avaliacoes/${perfil.slug}/minha`).set(de(outra)).expect(200)).body).toBeNull();
    const sino = await banco.dono
      .selectFrom('notificacoes')
      .select(['clinica_id', 'fisio_id', 'tipo', 'titulo', 'texto'])
      .where('tipo', '=', 'avaliacao')
      .orderBy('criado_em')
      .execute();
    expect(sino.at(-1)).toEqual({
      clinica_id: eq.clinicaA,
      fisio_id: perfil.id,
      tipo: 'avaliacao',
      titulo: 'Nova avaliação: 5 estrelas',
      texto: 'Helena avaliou Fábio Fisio.',
    });
  });

  it('a nota fora de 1–5, o comentário longo e o perfil que não é público', async () => {
    const conta = await contaDePaciente(app, banco.dono);
    expect((await avaliar(conta, { nota: 6 })).status).toBe(422);
    expect((await avaliar(conta, { nota: 2.5 })).status).toBe(422);
    expect((await avaliar(conta, { nota: 3, comentario: 'x'.repeat(601) })).status).toBe(422);
    expect((await avaliar(conta, { fisio: eq.colega.fichaId, nota: 3 })).status).toBe(404);
  });

  it('apagar tira só a da conta; o limite: 10 por conta por dia', async () => {
    const [x, y] = [await contaDePaciente(app, banco.dono), await contaDePaciente(app, banco.dono)];
    await avaliar(x, { nota: 3 }).expect(200);
    await avaliar(y, { nota: 2 }).expect(200);
    await http().delete(`/api/avaliacoes/${perfil.slug}`).set(de(x)).expect(200, { ok: true });
    const restam = await banco.dono
      .selectFrom('avaliacoes')
      .select('conta_id')
      .where('conta_id', 'in', [x.id, y.id])
      .execute();
    expect(restam).toEqual([{ conta_id: y.id }]);
    for (let i = 0; i < 9; i++) await avaliar(y, { nota: 2 }).expect(200);
    expect((await avaliar(y, { nota: 2 })).status).toBe(429);
  });
});

describe('a lista pública (rota 14; R18)', () => {
  it('só o primeiro nome e sem a foto; o total, a média e a distribuição de todas; o selo de paciente certo', async () => {
    const nova = await perfilPublico(banco.dono, eq.clinicaA, { nome: 'Perfil Novo' });
    const comSessao = await contaDePaciente(app, banco.dono, { nome: 'Joana Ribeiro Alves' });
    const futura = await contaDePaciente(app, banco.dono, { nome: 'Pedro Futuro' });
    const semNada = await contaDePaciente(app, banco.dono, { nome: 'Sara Sem' });
    await banco.dono
      .updateTable('contas')
      .set({ foto_url: 'https://lh3.googleusercontent.com/foto-da-joana' })
      .where('id', '=', comSessao.id)
      .execute();
    const pacienteDe = async (conta: ContaDePaciente, data: string) => {
      const p = await banco.dono
        .insertInto('pacientes')
        .values({ clinica_id: eq.clinicaA, nome: conta.nome, conta_id: conta.id })
        .returning('id')
        .executeTakeFirstOrThrow();
      await novaSessao(banco.dono, eq.clinicaA, { fisioId: nova.id, pacienteId: p.id, data, status: 'realizada' });
    };
    await pacienteDe(comSessao, daquiA(-3));
    await pacienteDe(futura, daquiA(5));
    for (const [conta, nota] of [
      [comSessao, 5],
      [futura, 4],
      [semNada, 4],
    ] as const) {
      await http()
        .post('/api/avaliacoes')
        .set(de(conta))
        .send({ fisio: nova.slug, nota, comentario: `Nota ${nota}` })
        .expect(200);
    }
    const r = await http().get(`/api/public/avaliacoes/${nova.slug}`).expect(200);
    expect(r.body.total).toBe(3);
    expect(r.body.media).toBe(4.3);
    expect(r.body.distribuicao).toEqual([
      { nota: 5, total: 1 },
      { nota: 4, total: 2 },
      { nota: 3, total: 0 },
      { nota: 2, total: 0 },
      { nota: 1, total: 0 },
    ]);
    const porNome = Object.fromEntries(
      (r.body.avaliacoes as Array<{ primeiro_nome: string; paciente: boolean; nome: string; foto_url: null }>).map(
        (x) => [x.primeiro_nome, x],
      ),
    );
    expect(porNome['Joana']).toMatchObject({ nome: 'Joana', foto_url: null, paciente: true, comentario: 'Nota 5' });
    expect(porNome['Pedro']).toMatchObject({ paciente: false });
    expect(porNome['Sara']).toMatchObject({ paciente: false });
    const texto = JSON.stringify(r.body);
    for (const proibido of ['Ribeiro', 'Alves', 'googleusercontent', comSessao.email, comSessao.id]) {
      expect(texto).not.toContain(proibido);
    }
    // A ficha que não é pública não tem lista
    expect((await http().get(`/api/public/avaliacoes/${eq.colega.fichaId}`)).status).toBe(404);
  });
});

describe('as avaliações vão com o perfil (app.transferir_perfil)', () => {
  it('excluída a ficha que carrega o perfil, a herdeira (a ficha da mesma pessoa na outra clínica) fica com as avaliações', async () => {
    const conta = await contaDePaciente(app, banco.dono);
    await avaliar(conta, { nota: 5, comentario: 'Excelente' }).expect(200);
    await http().delete(`/api/fisios/${perfil.id}`).set(de(eq.gestor)).expect(200);
    const daConta = await banco.dono
      .selectFrom('avaliacoes')
      .select('fisio_id')
      .where('conta_id', '=', conta.id)
      .executeTakeFirstOrThrow();
    expect(daConta.fisio_id).toBe(fichaNaB);
    // O mesmo username, agora da ficha da B, com as avaliações de antes
    const r = await http().get(`/api/public/avaliacoes/${perfil.slug}`).expect(200);
    expect(r.body.avaliacoes.map((x: { comentario: string }) => x.comentario)).toContain('Excelente');
  });
});
