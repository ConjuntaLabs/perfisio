import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { RotinasService } from '../../src/infra/rotinas/rotinas.service.js';
import { ORIGEM_DO_SITE } from '../../src/modulos/admin/indicadores.js';
import { ClienteStripe } from '../../src/modulos/stripe/cliente-stripe.js';
import { caixaDeSaida, configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { novaSessao, novoPaciente } from '../apoio/clinico.js';
import { novoLead, novoPagamento } from '../apoio/comercial.js';
import { criarMembro } from '../apoio/equipe.js';
import {
  cadastrar,
  comToken,
  criarUsuario,
  emailNovo,
  entrar,
  SENHA,
  tokenDoUltimoEmail,
  vincular,
} from '../apoio/identidade.js';
import { StripeDeTeste } from '../apoio/stripe.js';

// As clínicas no painel do superadmin (docs/desenho.md, 4, P5, rotas
// 10–18): a lista com as contagens (os leads e a receita das tabelas da P4), as
// métricas, o cadastro pela plataforma, o detalhe, a edição com os add-ons à
// mão, a desativação que derruba quem só tinha ela (R7), a exclusão que
// cancela a assinatura depois do commit e a rotina que repete (R24), a
// restauração e a impersonação (R14).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let admin: { token: string; usuarioId: string };
const stripe = new StripeDeTeste();
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[ClienteStripe, stripe]]);
  const conta = await criarUsuario(banco.dono, { superadmin: true, nome: 'Sara Suporte' });
  admin = { token: await entrar(app, conta.email), usuarioId: conta.usuarioId };
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  relogio(app).soltar();
  stripe.limpar();
});

// O relógio fixado num teste não vaza para o beforeAll do grupo seguinte: a
// sessão criada ali nasceria na data fixada e, um mês depois, já vencida
afterEach(() => {
  relogio(app).soltar();
});

const comoAdmin = () => comToken(admin.token);

async function clinica(id: string) {
  return banco.dono.selectFrom('clinicas').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

/** A clínica assinante, com o espelho gravado como o webhook grava */
async function clinicaAssinante(nome = 'Clínica Assinante') {
  const gestora = await cadastrar(app, { clinica: nome });
  const cliente = stripe.novoCliente(gestora.clinicaId);
  const sub = stripe.novaAssinatura({ cliente, clinicaId: gestora.clinicaId, licencas: 2, social: true });
  await banco.dono
    .updateTable('clinicas')
    .set({
      stripe_customer_id: cliente,
      stripe_subscription_id: sub.id,
      assinatura_status: 'active',
      licencas: 2,
      plano_social: true,
    })
    .where('id', '=', gestora.clinicaId)
    .execute();
  return { gestora, cliente, sub };
}

describe('a lista e as métricas (rotas 10 e 11)', () => {
  it('GET /api/admin/clinicas: = antigo, as mais novas primeiro, com as contagens da P3 e os leads e a receita paga da P4, cada clínica só com as linhas dela', async () => {
    // 07/12 22:30 em Brasília (08/12 01:30 UTC): o "hoje - 30" é 07/11
    relogio(app).fixar('2026-12-08T01:30:00Z');
    const a = await cadastrar(app, { clinica: 'Clínica Antiga' });
    await http()
      .put('/api/clinica')
      .set(comToken(a.token))
      .send({ endereco: 'Rua A, 1', perfil: { visivel: true } })
      .expect(200);
    await criarMembro(app, a, 'recepcao');
    const vivo = await novoPaciente(banco.dono, a.clinicaId);
    const excluido = await novoPaciente(banco.dono, a.clinicaId);
    await banco.dono.updateTable('pacientes').set({ excluido_em: new Date() }).where('id', '=', excluido).execute();
    const ficha = a.fichaId;
    for (const data of ['2026-11-07', '2026-12-20', '2026-11-06']) {
      await novaSessao(banco.dono, a.clinicaId, { fisioId: ficha, pacienteId: vivo, data });
    }
    const b = await cadastrar(app, { clinica: 'Clínica Nova' });
    await novoLead(banco.dono, b.clinicaId, { nome: 'Lead da Nova' });
    await novoPagamento(banco.dono, b.clinicaId, { valor: 70, status: 'pago' });
    const c = await cadastrar(app, { clinica: 'Clínica Sem Comercial' });
    // Os leads e os pagamentos da P4: os de cada clínica só contam para ela
    for (const nome of ['Lead Um', 'Lead Dois', 'Lead Três']) await novoLead(banco.dono, a.clinicaId, { nome });
    await novoPagamento(banco.dono, a.clinicaId, { valor: 300, status: 'pago' });
    await novoPagamento(banco.dono, a.clinicaId, { valor: 150.5, status: 'pago' });
    await novoPagamento(banco.dono, a.clinicaId, { valor: 999, status: 'aberto' });

    const r = await http().get('/api/admin/clinicas').set(comoAdmin()).expect(200);
    const daA = (r.body as Array<Record<string, unknown>>).find((c) => c.id === a.clinicaId);
    const daB = (r.body as Array<Record<string, unknown>>).find((c) => c.id === b.clinicaId);
    const ordem = (r.body as Array<{ id: string }>).map((c) => c.id);
    expect(ordem.indexOf(b.clinicaId)).toBeLessThan(ordem.indexOf(a.clinicaId));
    expect(Object.keys(daA ?? {})).toEqual([
      'id',
      'nome',
      'email',
      'endereco',
      'ativa',
      'plano_social',
      'plano_cursos',
      'criado_em',
      'excluida_em',
      'assinatura_status',
      'licencas',
      'assinante',
      'dominio',
      'dominio_status',
      'visivel',
      'usuarios',
      'pacientes',
      'leads',
      'sessoes_30d',
      'receita',
      'ult_atividade',
    ]);
    expect(daA).toMatchObject({
      nome: 'Clínica Antiga',
      endereco: 'Rua A, 1',
      ativa: true,
      assinatura_status: 'gratuito',
      licencas: 0,
      assinante: false,
      visivel: true,
      usuarios: 2,
      pacientes: 1,
      leads: 3,
      sessoes_30d: 2,
      receita: '450.5',
      ult_atividade: expect.any(String),
    });
    expect(daB).toMatchObject({ usuarios: 1, pacientes: 0, leads: 1, sessoes_30d: 0, receita: '70', visivel: null });
    const daC = (r.body as Array<Record<string, unknown>>).find((x) => x.id === c.clinicaId);
    expect(daC).toMatchObject({ leads: 0, receita: '0' });
  });

  it('GET /api/admin/metricas: os totais e as clínicas novas por mês, nos 6 meses de São Paulo até o atual', async () => {
    relogio(app).fixar('2026-12-08T01:30:00Z');
    const julho = await cadastrar(app, { clinica: 'Clínica de Julho' });
    const junho = await cadastrar(app, { clinica: 'Clínica de Junho' });
    // 30/06 23:00 em Brasília é 01/07 em UTC: conta em junho, e junho está fora da janela (jul–dez)
    await banco.dono
      .updateTable('clinicas')
      .set({ criado_em: new Date('2026-07-01T02:00:00Z') })
      .where('id', '=', junho.clinicaId)
      .execute();
    await banco.dono
      .updateTable('clinicas')
      .set({ criado_em: new Date('2026-07-15T12:00:00Z') })
      .where('id', '=', julho.clinicaId)
      .execute();
    const r = await http().get('/api/admin/metricas').set(comoAdmin()).expect(200);
    expect(Object.keys(r.body)).toEqual([
      'clinicas',
      'clinicas_ativas',
      'no_diretorio',
      'pacientes',
      'sessoes_30d',
      'leads_site',
      'receita_total',
      'clinicas_por_mes',
    ]);
    // Os leads do site e a receita paga de toda a plataforma, das tabelas da P4
    const doSite = await novoLead(banco.dono, julho.clinicaId, { nome: 'Lead do Site' });
    await banco.dono.updateTable('leads').set({ origem: ORIGEM_DO_SITE }).where('id', '=', doSite).execute();
    await novoLead(banco.dono, julho.clinicaId, { nome: 'Lead do Balcão' });
    await novoPagamento(banco.dono, junho.clinicaId, { valor: 1234.5, status: 'pago' });
    await novoPagamento(banco.dono, junho.clinicaId, { valor: 10, status: 'aberto' });
    const comercial = await banco.dono
      .selectFrom('leads')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('origem', '=', ORIGEM_DO_SITE)
      .executeTakeFirstOrThrow();
    const pagos = await banco.dono
      .selectFrom('pagamentos')
      .select((eb) => eb.fn.sum<string>('valor').as('total'))
      .where('status', '=', 'pago')
      .executeTakeFirstOrThrow();
    const depois = await http().get('/api/admin/metricas').set(comoAdmin()).expect(200);
    expect(Number(comercial.n)).toBeGreaterThanOrEqual(1);
    expect(depois.body).toMatchObject({
      leads_site: Number(comercial.n),
      receita_total: String(Number(pagos.total)),
    });
    expect(depois.body.receita_total).not.toMatch(/\.0+$|\.\d*0$/);
    const porMes = r.body.clinicas_por_mes as Array<{ mes: string; novas: number }>;
    expect(porMes.map((m) => m.mes)).not.toContain('2026-06');
    expect(porMes.find((m) => m.mes === '2026-07')?.novas).toBe(1);
    expect(porMes.every((m) => m.mes >= '2026-07' && m.mes <= '2026-12')).toBe(true);
    const total = await banco.dono
      .selectFrom('clinicas')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('excluida_em', 'is', null)
      .executeTakeFirstOrThrow();
    expect(r.body.clinicas).toBe(Number(total.n));
  });
});

describe('o cadastro pela plataforma (rota 12)', () => {
  it('cria a clínica, o gestor com a senha dada (vínculo de origem plataforma), os slugs e manda a confirmação do e-mail', async () => {
    const email = emailNovo('gestor-admin');
    const r = await http()
      .post('/api/admin/clinicas')
      .set(comoAdmin())
      .send({
        nome: 'Clínica do Admin',
        gestor_nome: 'Gil Gestor',
        email,
        senha: 'pfsenha123',
        telefone: '(81) 99999-0000',
        endereco: 'Av. Central, 10',
        plano_social: true,
      })
      .expect(200);
    expect(r.body).toEqual({ id: expect.any(String), nome: 'Clínica do Admin', email });
    const c = await clinica(r.body.id);
    expect(c).toMatchObject({
      telefone: '(81) 99999-0000',
      endereco: 'Av. Central, 10',
      plano_social: true,
      slug: 'clinica-do-admin',
    });
    const membro = await banco.dono
      .selectFrom('membros_clinica as m')
      .innerJoin('usuarios as u', 'u.id', 'm.usuario_id')
      .select(['m.papel', 'm.origem', 'u.email_verificado_em', 'u.clinica_padrao_id'])
      .where('m.clinica_id', '=', r.body.id)
      .executeTakeFirstOrThrow();
    expect(membro).toEqual({
      papel: 'gestor',
      origem: 'plataforma',
      email_verificado_em: null,
      clinica_padrao_id: r.body.id,
    });
    // O gancho clinica-criada da P4 semeia os pacotes de exemplo, como no cadastro
    const pacotes = await banco.dono
      .selectFrom('pacotes')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('clinica_id', '=', r.body.id)
      .executeTakeFirstOrThrow();
    expect(Number(pacotes.n)).toBe(5);
    // O gestor entra com a senha dada, e o link de confirmação foi para ele
    await entrar(app, email, 'pfsenha123');
    expect(tokenDoUltimoEmail(caixaDeSaida(app), email)).toBeTruthy();
    const trilha = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'clinica_id'])
      .where('acao', '=', 'clinica.criar')
      .where('recurso_id', '=', r.body.id)
      .executeTakeFirstOrThrow();
    expect(trilha).toEqual({ usuario_id: admin.usuarioId, clinica_id: r.body.id });
  });

  it('e-mail que já tem conta: 409 EMAIL_EM_USO; senha curta: 422 SENHA_FRACA; nome com < e >: 422; faltou o gestor: 422', async () => {
    const existente = await cadastrar(app);
    const base = { nome: 'Clínica X', gestor_nome: 'Gil Gestor', email: emailNovo(), senha: 'pfsenha123' };
    const dup = await http()
      .post('/api/admin/clinicas')
      .set(comoAdmin())
      .send({ ...base, email: existente.email });
    expect(dup.status).toBe(409);
    expect(dup.body.codigo).toBe('EMAIL_EM_USO');
    const curta = await http()
      .post('/api/admin/clinicas')
      .set(comoAdmin())
      .send({ ...base, senha: '1234567' });
    expect(curta.status).toBe(422);
    expect(curta.body.codigo).toBe('SENHA_FRACA');
    await http()
      .post('/api/admin/clinicas')
      .set(comoAdmin())
      .send({ ...base, nome: '<b>X</b>' })
      .expect(422);
    const { gestor_nome: _g, ...semGestor } = base;
    await http().post('/api/admin/clinicas').set(comoAdmin()).send(semGestor).expect(422);
  });
});

describe('o detalhe e a edição (rotas 13 e 14)', () => {
  it('GET /api/admin/clinicas/:id: a clínica, as fichas (as excluídas no fim) e os usuários com acesso; 404 e 400', async () => {
    const gestora = await cadastrar(app, { clinica: 'Clínica Detalhe' });
    const recepcao = await criarMembro(app, gestora, 'recepcao', { nome: 'Rita Recepção' });
    const fisio = await criarMembro(app, gestora, 'fisio', { nome: 'Ana Fisio' });
    await banco.dono
      .updateTable('fisios')
      .set({ excluido_em: new Date(), ativo: false })
      .where('id', '=', fisio.fichaId as string)
      .execute();
    const r = await http().get(`/api/admin/clinicas/${gestora.clinicaId}`).set(comoAdmin()).expect(200);
    expect(r.body).toMatchObject({
      id: gestora.clinicaId,
      nome: 'Clínica Detalhe',
      ativa: true,
      perfil: {},
      assinatura_status: 'gratuito',
      licencas: 0,
      assinatura_fim: null,
      assinante: false,
      excluida_em: null,
    });
    expect(r.body).not.toHaveProperty('stripe_subscription_id');
    expect((r.body.fisios as Array<{ nome: string }>).map((f) => f.nome)).toEqual(['Ana Souza', 'Ana Fisio']);
    expect(r.body.fisios[0]).toEqual({
      id: gestora.fichaId,
      nome: 'Ana Souza',
      crefito: null,
      esp: null,
      cor: '#0DA189',
      comissao: '40',
      ativo: true,
      publico: false,
      especialidades: null,
      domiciliar: false,
      bairro: null,
      cidade: null,
      whatsapp: null,
      excluido_em: null,
      preco: '',
      tem_foto: false,
    });
    expect(r.body.usuarios).toEqual([
      {
        id: gestora.usuarioId,
        nome: 'Ana Souza',
        email: gestora.email,
        perfil: 'gestor',
        ultimo_acesso: expect.any(String),
      },
      {
        id: recepcao.usuarioId,
        nome: 'Rita Recepção',
        email: recepcao.email,
        perfil: 'recepcao',
        ultimo_acesso: expect.any(String),
      },
      {
        id: fisio.usuarioId,
        nome: 'Ana Fisio',
        email: fisio.email,
        perfil: 'fisio',
        ultimo_acesso: expect.any(String),
      },
    ]);
    await http().get('/api/admin/clinicas/00000000-0000-4000-8000-000000000000').set(comoAdmin()).expect(404);
    await http().get('/api/admin/clinicas/nao-e-uuid').set(comoAdmin()).expect(400);
  });

  it('PUT: só muda o que veio, "" limpa; os add-ons ligados à mão valem já para o guard da clínica', async () => {
    const gestora = await cadastrar(app, { clinica: 'Clínica Edição' });
    await http().put('/api/clinica').set(comToken(gestora.token)).send({ telefone: '(81) 3333-4444' }).expect(200);
    await http()
      .put(`/api/admin/clinicas/${gestora.clinicaId}`)
      .set(comoAdmin())
      .send({
        nome: 'Clínica Editada',
        cnpj: '12.345.678/0001-90',
        telefone: '',
        plano_social: true,
        plano_cursos: true,
      })
      .expect(200, { ok: true });
    expect(await clinica(gestora.clinicaId)).toMatchObject({
      nome: 'Clínica Editada',
      cnpj: '12345678000190',
      telefone: null,
      plano_social: true,
      plano_cursos: true,
    });
    const daClinica = await http().get('/api/clinica').set(comToken(gestora.token)).expect(200);
    expect(daClinica.body).toMatchObject({ nome: 'Clínica Editada', plano_social: true });
    await http().put(`/api/admin/clinicas/${gestora.clinicaId}`).set(comoAdmin()).send({ cnpj: '123' }).expect(422);
    await http()
      .put(`/api/admin/clinicas/${gestora.clinicaId}`)
      .set(comoAdmin())
      .send({ plano_social: 'sim' })
      .expect(422);
    await http()
      .put('/api/admin/clinicas/00000000-0000-4000-8000-000000000000')
      .set(comoAdmin())
      .send({ nome: 'Ninguém Aqui' })
      .expect(404);
    const trilha = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'clinica.alterar')
      .where('clinica_id', '=', gestora.clinicaId)
      .where('usuario_id', '=', admin.usuarioId)
      .executeTakeFirstOrThrow();
    expect(trilha.detalhes).toMatchObject({ plano_social: true, plano_cursos: true });
  });
});

describe('desativar e reativar (rota 15, R7)', () => {
  it('desativada: quem só tinha ela perde a sessão (401); quem atende em outra recebe 403 CLINICA_DESATIVADA nela; a impersonação cai', async () => {
    const fechada = await cadastrar(app, { clinica: 'Clínica Fechada' });
    const aberta = await cadastrar(app, { clinica: 'Clínica Aberta' });
    const fisio = await criarUsuario(banco.dono, { padrao: fechada.clinicaId });
    await vincular(banco.dono, { clinicaId: fechada.clinicaId, usuarioId: fisio.usuarioId, papel: 'fisio' });
    await vincular(banco.dono, { clinicaId: aberta.clinicaId, usuarioId: fisio.usuarioId, papel: 'fisio' });
    const tokenDoFisio = await entrar(app, fisio.email);
    const impersonacao = await http()
      .post(`/api/admin/clinicas/${fechada.clinicaId}/impersonar`)
      .set(comoAdmin())
      .expect(200);

    const r = await http()
      .patch(`/api/admin/clinicas/${fechada.clinicaId}`)
      .set(comoAdmin())
      .send({ ativa: false })
      .expect(200);
    expect(r.body).toEqual({ id: fechada.clinicaId, nome: 'Clínica Fechada', ativa: false });

    const gestora = await http().get('/api/clinica').set(comToken(fechada.token)).expect(401);
    expect(gestora.body.codigo).toBe('SESSAO_ENCERRADA');
    await http()
      .get('/api/me')
      .set(comToken(impersonacao.body.token as string))
      .expect(401);
    const naFechada = await http().get('/api/clinica').set(comToken(tokenDoFisio, fechada.clinicaId)).expect(403);
    expect(naFechada.body.codigo).toBe('CLINICA_DESATIVADA');
    await http().get('/api/clinica').set(comToken(tokenDoFisio, aberta.clinicaId)).expect(200);

    // Reativada, quem tem sessão volta a entrar nela
    await http().patch(`/api/admin/clinicas/${fechada.clinicaId}`).set(comoAdmin()).send({ ativa: true }).expect(200);
    await http().get('/api/clinica').set(comToken(tokenDoFisio, fechada.clinicaId)).expect(200);
    const acoes = await banco.dono
      .selectFrom('auditoria')
      .select('acao')
      .where('clinica_id', '=', fechada.clinicaId)
      .where('acao', 'in', ['clinica.desativar', 'clinica.reativar'])
      .orderBy('quando')
      .execute();
    expect(acoes.map((a) => a.acao)).toEqual(['clinica.desativar', 'clinica.reativar']);
  });

  it('ativa que não é booleana: 422; a clínica excluída: 404 (restaure primeiro)', async () => {
    const gestora = await cadastrar(app);
    await http()
      .patch(`/api/admin/clinicas/${gestora.clinicaId}`)
      .set(comoAdmin())
      .send({ ativa: 'false' })
      .expect(422);
    await http().delete(`/api/admin/clinicas/${gestora.clinicaId}`).set(comoAdmin()).expect(200);
    await http().patch(`/api/admin/clinicas/${gestora.clinicaId}`).set(comoAdmin()).send({ ativa: true }).expect(404);
  });
});

describe('excluir e restaurar (rotas 16 e 17, R24)', () => {
  it('exclui (lógica), derruba os acessos e cancela a assinatura na Stripe depois do commit', async () => {
    const { gestora, sub } = await clinicaAssinante();
    await criarMembro(app, gestora, 'recepcao');
    const r = await http().delete(`/api/admin/clinicas/${gestora.clinicaId}`).set(comoAdmin()).expect(200);
    expect(r.body).toEqual({
      ok: true,
      nome: 'Clínica Assinante',
      usuarios_bloqueados: 2,
      assinante: true,
      assinatura_status: 'active',
    });
    expect(stripe.assinaturas.get(sub.id)?.status).toBe('canceled');
    expect(await clinica(gestora.clinicaId)).toMatchObject({
      ativa: false,
      excluida_em: expect.any(Date),
      cancelamento_pendente_em: null,
      stripe_subscription_id: null,
      assinatura_status: 'cancelado',
      licencas: 0,
      plano_social: false,
    });
    await http().get('/api/me').set(comToken(gestora.token)).expect(401);
    // Já excluída: 404
    await http().delete(`/api/admin/clinicas/${gestora.clinicaId}`).set(comoAdmin()).expect(404);
    const lista = await http().get('/api/admin/clinicas').set(comoAdmin()).expect(200);
    expect(
      (lista.body as Array<{ id: string; excluida_em: string | null }>).find((c) => c.id === gestora.clinicaId)
        ?.excluida_em,
    ).toBeTruthy();
  });

  it('a Stripe falha no cancelamento: a exclusão vale, a marca fica, e a rotina assinaturas repete até dar certo', async () => {
    const { gestora, sub } = await clinicaAssinante('Clínica Pendente');
    stripe.falhar('cancelarAssinatura');
    await http().delete(`/api/admin/clinicas/${gestora.clinicaId}`).set(comoAdmin()).expect(200);
    expect(await clinica(gestora.clinicaId)).toMatchObject({
      excluida_em: expect.any(Date),
      cancelamento_pendente_em: expect.any(Date),
      stripe_subscription_id: sub.id,
    });
    const rotinas = app.get(RotinasService, { strict: false });
    // A Stripe segue fora: a marca fica para a próxima rodada
    await rotinas.executarAgora('assinaturas');
    expect((await clinica(gestora.clinicaId)).cancelamento_pendente_em).not.toBeNull();
    stripe.consertar();
    await rotinas.executarAgora('assinaturas');
    expect(stripe.assinaturas.get(sub.id)?.status).toBe('canceled');
    expect(await clinica(gestora.clinicaId)).toMatchObject({
      cancelamento_pendente_em: null,
      stripe_subscription_id: null,
      assinatura_status: 'cancelado',
    });
    const trilha = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'assinatura.cancelada')
      .where('clinica_id', '=', gestora.clinicaId)
      .executeTakeFirstOrThrow();
    expect(trilha.detalhes).toMatchObject({ assinatura: sub.id, status_na_stripe: 'canceled' });
  });

  it('restaurada antes da rotina, a clínica volta ativa, sem a marca, e a assinatura não é cancelada', async () => {
    const { gestora, sub } = await clinicaAssinante('Clínica Restaurada');
    stripe.falhar('cancelarAssinatura');
    await http().delete(`/api/admin/clinicas/${gestora.clinicaId}`).set(comoAdmin()).expect(200);
    stripe.consertar();
    const r = await http().post(`/api/admin/clinicas/${gestora.clinicaId}/restaurar`).set(comoAdmin()).expect(200);
    expect(r.body).toEqual({ ok: true, nome: 'Clínica Restaurada' });
    expect(await clinica(gestora.clinicaId)).toMatchObject({
      ativa: true,
      excluida_em: null,
      cancelamento_pendente_em: null,
      stripe_subscription_id: sub.id,
    });
    await app.get(RotinasService, { strict: false }).executarAgora('assinaturas');
    expect(stripe.assinaturas.get(sub.id)?.status).toBe('active');
    // Quem tem conta entra de novo (as sessões antigas caíram)
    await entrar(app, gestora.email);
    await http().post(`/api/admin/clinicas/${gestora.clinicaId}/restaurar`).set(comoAdmin()).expect(404);
  });
});

describe('a rotina assinaturas sincroniza as vivas (o webhook perdido)', () => {
  it('lê a assinatura do cliente na Stripe e espelha; sem a Stripe, não faz nada', async () => {
    const { gestora, sub } = await clinicaAssinante('Clínica da Rotina');
    stripe.assinaturas.get(sub.id)!.items.data[0]!.quantity = 6;
    const rotinas = app.get(RotinasService, { strict: false });
    await rotinas.executarAgora('assinaturas');
    expect((await clinica(gestora.clinicaId)).licencas).toBe(6);
    stripe.ligado = false;
    const r = await rotinas.executarAgora('assinaturas');
    expect(r).toEqual({ executou: true, resultado: { stripe: 'desligada' } });
  });
});

describe('a impersonação (rota 18, R14)', () => {
  it('a sessão de 60 minutos, como gestor da clínica, auditada com o motivo; vence no prazo', async () => {
    const gestora = await cadastrar(app, { clinica: 'Clínica Suporte' });
    relogio(app).fixar('2026-12-08T13:00:00Z');
    const r = await http()
      .post(`/api/admin/clinicas/${gestora.clinicaId}/impersonar`)
      .set(comoAdmin())
      .send({ motivo: 'chamado 42' })
      .expect(200);
    expect(r.body).toEqual({
      token: expect.stringMatching(/^pfs_/),
      usuario: {
        id: admin.usuarioId,
        clinica_id: gestora.clinicaId,
        nome: 'Sara Suporte',
        email: expect.any(String),
        perfil: 'gestor',
        fisio_id: null,
        clinica_nome: 'Clínica Suporte',
        superadmin: false,
        email_verificado: true,
        impersonando: true,
      },
    });
    const token = r.body.token as string;
    const me = await http().get('/api/me').set(comToken(token)).expect(200);
    expect(me.body).toMatchObject({ perfil: 'gestor', impersonando: true, clinica_id: gestora.clinicaId });
    const trilha = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'detalhes'])
      .where('acao', '=', 'impersonacao.iniciar')
      .where('clinica_id', '=', gestora.clinicaId)
      .executeTakeFirstOrThrow();
    expect(trilha).toMatchObject({ usuario_id: admin.usuarioId, detalhes: { motivo: 'chamado 42', minutos: 60 } });
    // A ação dentro dela sai marcada na trilha da clínica
    await http().put('/api/clinica').set(comToken(token)).send({ horario: 'Seg a sex' }).expect(200);
    const marcada = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'impersonacao'])
      .where('acao', '=', 'clinica.alterar')
      .where('clinica_id', '=', gestora.clinicaId)
      .orderBy('quando', 'desc')
      .executeTakeFirstOrThrow();
    expect(marcada).toEqual({ usuario_id: admin.usuarioId, impersonacao: true });

    relogio(app).fixar('2026-12-08T14:01:00Z');
    await http().get('/api/me').set(comToken(token)).expect(401);
  });

  it('dentro dela: 403 em /api/admin/*, em PUT /api/auth/senha, nas evoluções e nas escritas da assinatura; lê o painel da assinatura', async () => {
    const gestora = await cadastrar(app, { clinica: 'Clínica Vista' });
    const r = await http().post(`/api/admin/clinicas/${gestora.clinicaId}/impersonar`).set(comoAdmin()).expect(200);
    const token = r.body.token as string;
    const recusas = [
      http().get('/api/admin/clinicas').set(comToken(token)),
      http().post(`/api/admin/clinicas/${gestora.clinicaId}/impersonar`).set(comToken(token)),
      http().get('/API/ADMIN/METRICAS').set(comToken(token)),
      http().put('/api/auth/senha').set(comToken(token)).send({ nova_senha: 'outra-senha-123' }),
      http().get('/api/evolucoes').set(comToken(token)),
      http().post('/api/billing/checkout').set(comToken(token)).send({}),
      http().post('/api/billing/sincronizar').set(comToken(token)),
    ];
    for (const recusa of recusas) {
      const resposta = await recusa;
      expect({ status: resposta.status, codigo: resposta.body.codigo }).toEqual({
        status: 403,
        codigo: expect.stringMatching(/^(NAO_NA_IMPERSONACAO|SEM_PERMISSAO)$/),
      });
    }
    await http().get('/api/billing').set(comToken(token)).expect(200);
  });

  it('a clínica desativada ou excluída: 409 CLINICA_INATIVA; a que não existe: 404', async () => {
    const gestora = await cadastrar(app);
    await http().patch(`/api/admin/clinicas/${gestora.clinicaId}`).set(comoAdmin()).send({ ativa: false }).expect(200);
    const r = await http().post(`/api/admin/clinicas/${gestora.clinicaId}/impersonar`).set(comoAdmin()).expect(409);
    expect(r.body.codigo).toBe('CLINICA_INATIVA');
    await http()
      .post('/api/admin/clinicas/00000000-0000-4000-8000-000000000000/impersonar')
      .set(comoAdmin())
      .expect(404);
  });
});

describe('a senha do gestor da clínica criada pela plataforma', () => {
  it('o gestor criado entra e troca a própria senha (a conta é dele)', async () => {
    const email = emailNovo('gestor');
    await http()
      .post('/api/admin/clinicas')
      .set(comoAdmin())
      .send({ nome: 'Clínica Própria', gestor_nome: 'Gil Gestor', email, senha: SENHA })
      .expect(200);
    const token = await entrar(app, email);
    await http()
      .put('/api/auth/senha')
      .set(comToken(token))
      .send({ senha_atual: SENHA, nova_senha: 'nova-senha-456' })
      .expect(200);
  });
});
