import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { ClienteStripe } from '../../src/modulos/stripe/cliente-stripe.js';
import { PLANOS } from '../../src/modulos/stripe/planos.js';
import { configDeTeste, criarAppDeTeste, ORIGEM_DO_APP, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { novaSessao } from '../apoio/clinico.js';
import { criarFicha } from '../apoio/equipe.js';
import { cadastrar, comToken, type Cadastrado } from '../apoio/identidade.js';
import { StripeDeTeste } from '../apoio/stripe.js';

// A assinatura da clínica (docs/desenho.md, 4, P5, rotas 1–8): o catálogo,
// o painel /api/billing (= antigo), o Checkout com uma licença por
// profissional ativo, o portal, o ajuste das licenças, os add-ons e a
// sincronização da volta do Checkout. A Stripe é a de mentira; o espelho só
// a plataforma grava (os gatilhos da 0050).

let banco: BancoDeTeste;
let app: NestExpressApplication;
const stripe = new StripeDeTeste();
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[ClienteStripe, stripe]]);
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

async function espelho(clinicaId: string) {
  return banco.dono
    .selectFrom('clinicas')
    .select([
      'stripe_customer_id',
      'stripe_subscription_id',
      'assinatura_status',
      'licencas',
      'plano_social',
      'plano_cursos',
    ])
    .where('id', '=', clinicaId)
    .executeTakeFirstOrThrow();
}

/** A clínica assinante: o cliente gravado, a assinatura na Stripe e o espelho pela volta do Checkout */
async function assinante(dados: { licencas?: number; social?: boolean; cursos?: boolean } = {}) {
  const gestora = await cadastrar(app);
  const cliente = stripe.novoCliente(gestora.clinicaId);
  await banco.dono
    .updateTable('clinicas')
    .set({ stripe_customer_id: cliente })
    .where('id', '=', gestora.clinicaId)
    .execute();
  const sub = stripe.novaAssinatura({ cliente, clinicaId: gestora.clinicaId, ...dados });
  await http().post('/api/billing/sincronizar').set(comToken(gestora.token)).expect(200);
  return { gestora, cliente, sub };
}

describe('o catálogo (rota 1)', () => {
  it('GET /api/public/planos sem login: = antigo, com o pagamento ligado ou não', async () => {
    const r = await http().get('/api/public/planos').expect(200);
    expect(r.body).toEqual({
      pagamento: true,
      limite_gratis: 10,
      planos: [
        {
          chave: 'fisio',
          nome: PLANOS.fisio.nome,
          descricao: PLANOS.fisio.descricao,
          centavos: 4000,
          unidade: 'por fisioterapeuta/mês',
          tipo: 'licenca',
        },
        {
          chave: 'social',
          nome: 'Redes sociais',
          descricao: PLANOS.social.descricao,
          centavos: 14900,
          unidade: 'por clínica/mês',
          tipo: 'clinica',
        },
        {
          chave: 'cursos',
          nome: 'Cursos',
          descricao: PLANOS.cursos.descricao,
          centavos: 9900,
          unidade: 'por clínica/mês',
          tipo: 'clinica',
        },
      ],
    });
    stripe.ligado = false;
    expect((await http().get('/api/public/planos').expect(200)).body.pagamento).toBe(false);
  });
});

describe('o painel da assinatura (rota 2)', () => {
  it('a clínica gratuita: = antigo, com os profissionais ativos e as consultas do mês', async () => {
    const gestora = await cadastrar(app);
    const r = await http().get('/api/billing').set(comToken(gestora.token)).expect(200);
    expect(r.body).toEqual({
      pagamento: true,
      limite_gratis: 10,
      planos: expect.any(Array),
      nome: 'Clínica Movimento',
      status: 'gratuito',
      licencas: 0,
      plano_social: false,
      plano_cursos: false,
      assinatura_fim: null,
      assinante: false,
      fisios_ativos: 1,
      consultas_mes: 0,
      mensal: 0,
    });
  });

  it('as consultas do mês são as do mês de São Paulo: às 22:30 do dia 30/11 em Brasília, dezembro ainda não começou (R25)', async () => {
    const gestora = await cadastrar(app);
    // 30/11 22:30 em Brasília = 01/12 01:30 UTC
    relogio(app).fixar('2026-12-01T01:30:00Z');
    const dados = { fisioId: gestora.fichaId };
    await novaSessao(banco.dono, gestora.clinicaId, { ...dados, data: '2026-11-30' });
    await novaSessao(banco.dono, gestora.clinicaId, { ...dados, data: '2026-11-02', status: 'realizada' });
    await novaSessao(banco.dono, gestora.clinicaId, { ...dados, data: '2026-11-03', status: 'cancelada' });
    await novaSessao(banco.dono, gestora.clinicaId, { ...dados, data: '2026-12-01' });
    await novaSessao(banco.dono, gestora.clinicaId, { ...dados, data: '2026-10-31' });
    const excluida = await novaSessao(banco.dono, gestora.clinicaId, { ...dados, data: '2026-11-10' });
    await banco.dono.updateTable('agendamentos').set({ excluido_em: new Date() }).where('id', '=', excluida).execute();
    const r = await http().get('/api/billing').set(comToken(gestora.token)).expect(200);
    expect(r.body.consultas_mes).toBe(2);
  });

  it('a clínica assinante: o status, as licenças, os add-ons, o fim do período e o mensal (licenças × 40 + 149 + 99)', async () => {
    const { gestora } = await assinante({ licencas: 3, social: true, cursos: true });
    const r = await http().get('/api/billing').set(comToken(gestora.token)).expect(200);
    expect(r.body).toMatchObject({
      status: 'active',
      licencas: 3,
      plano_social: true,
      plano_cursos: true,
      assinante: true,
      assinatura_fim: '2027-01-10T12:00:00.000Z',
      mensal: 368,
    });
    // O GET /api/clinica lê o espelho de verdade (P2 devolvia gratuito e 0)
    const clinica = await http().get('/api/clinica').set(comToken(gestora.token)).expect(200);
    expect(clinica.body).toMatchObject({ assinatura_status: 'active', licencas: 3, plano_social: true });
  });
});

describe('o Checkout (rota 3)', () => {
  it('uma licença por profissional ativo, o add-on social se pedido, o metadata da clínica e a volta pelo APP_URL', async () => {
    const gestora = await cadastrar(app);
    await criarFicha(app, gestora.token, { nome: 'Paula Pilates' });
    const inativa = await criarFicha(app, gestora.token, { nome: 'Ivo Inativo' });
    await http().put(`/api/fisios/${inativa.id}`).set(comToken(gestora.token)).send({ ativo: false }).expect(200);
    const r = await http()
      .post('/api/billing/checkout')
      .set(comToken(gestora.token))
      .set('Host', 'mal.example')
      .send({ social: true })
      .expect(200);
    expect(r.body).toEqual({ url: expect.stringMatching(/^https:\/\/checkout\.stripe\.test\/cs_/) });
    const [checkout] = stripe.checkouts;
    const cliente = (await espelho(gestora.clinicaId)).stripe_customer_id;
    expect(checkout).toMatchObject({
      cliente,
      clinicaId: gestora.clinicaId,
      itens: [
        { price: `price_${PLANOS.fisio.lookup}`, quantity: 2 },
        { price: `price_${PLANOS.social.lookup}`, quantity: 1 },
      ],
      sucesso: `${ORIGEM_DO_APP}/app/assinatura.html?ok=1`,
      cancelado: `${ORIGEM_DO_APP}/app/assinatura.html?cancelado=1`,
    });
    expect(cliente).toMatch(/^cus_/);
    expect(stripe.clientes.get(cliente as string)).toMatchObject({
      clinicaId: gestora.clinicaId,
      email: gestora.email,
    });
    // O preço nasce na primeira vez (pelo lookup_key) e fica em memória
    expect(stripe.chamadas.filter((c) => c === 'criarPreco')).toHaveLength(2);
  });

  it('dois cliques ao mesmo tempo criam um cliente só (a clínica travada)', async () => {
    const gestora = await cadastrar(app);
    const respostas = await Promise.all(
      [1, 2].map(() => http().post('/api/billing/checkout').set(comToken(gestora.token)).send({})),
    );
    expect(respostas.map((r) => r.status)).toEqual([200, 200]);
    expect(stripe.chamadas.filter((c) => c === 'criarCliente')).toHaveLength(1);
    expect(stripe.checkouts.map((c) => c.itens[0]?.quantity)).toEqual([1, 1]);
  });

  it('a clínica que já assina: 400 JA_ASSINA; a Stripe sem chave: 503 INTEGRACAO_DESLIGADA', async () => {
    const { gestora } = await assinante();
    const r = await http().post('/api/billing/checkout').set(comToken(gestora.token)).send({}).expect(400);
    expect(r.body.codigo).toBe('JA_ASSINA');
    stripe.ligado = false;
    const outra = await cadastrar(app);
    const desligada = await http().post('/api/billing/checkout').set(comToken(outra.token)).send({}).expect(503);
    expect(desligada.body).toMatchObject({ codigo: 'INTEGRACAO_DESLIGADA', erro: expect.any(String) });
    expect((await http().get('/api/billing').set(comToken(outra.token)).expect(200)).body.pagamento).toBe(false);
  });

  it('a Stripe que recusa: 502 STRIPE_FALHOU, sem a mensagem dela, e nada gravado', async () => {
    const gestora = await cadastrar(app);
    stripe.falhar('criarCheckoutDeAssinatura');
    const r = await http().post('/api/billing/checkout').set(comToken(gestora.token)).send({}).expect(502);
    expect(r.body.codigo).toBe('STRIPE_FALHOU');
    expect(JSON.stringify(r.body)).not.toContain('falha de teste');
    // O cliente criado na Stripe não ficou gravado (a transação caiu): a Idempotency-Key devolve o mesmo depois
    expect((await espelho(gestora.clinicaId)).stripe_customer_id).toBeNull();
  });
});

describe('o portal (rota 4)', () => {
  it('abre o portal do cliente da clínica (criado se faltar), com a volta pelo APP_URL', async () => {
    const gestora = await cadastrar(app);
    const r = await http().post('/api/billing/portal').set(comToken(gestora.token)).expect(200);
    const { stripe_customer_id: cliente } = await espelho(gestora.clinicaId);
    expect(r.body).toEqual({ url: `https://billing.stripe.test/${cliente}` });
    expect(stripe.portais).toEqual([{ cliente, retorno: `${ORIGEM_DO_APP}/app/assinatura.html` }]);
  });
});

describe('as licenças (rota 5)', () => {
  it('sem assinatura, 400 SEM_ASSINATURA', async () => {
    const gestora = await cadastrar(app);
    const r = await http().post('/api/billing/licencas').set(comToken(gestora.token)).expect(400);
    expect(r.body.codigo).toBe('SEM_ASSINATURA');
  });

  it('ajusta a quantidade aos profissionais ativos, com proporcional, e espelha; de novo, mudou: false', async () => {
    const { gestora, sub } = await assinante({ licencas: 1 });
    await criarFicha(app, gestora.token, { nome: 'Paula Pilates' });
    await criarFicha(app, gestora.token, { nome: 'Rui Reabilita' });
    const r = await http().post('/api/billing/licencas').set(comToken(gestora.token)).expect(200);
    expect(r.body).toEqual({ ok: true, licencas: 3, mudou: true });
    expect(stripe.assinaturas.get(sub.id)?.items.data[0]?.quantity).toBe(3);
    expect((await espelho(gestora.clinicaId)).licencas).toBe(3);
    const de_novo = await http().post('/api/billing/licencas').set(comToken(gestora.token)).expect(200);
    expect(de_novo.body).toEqual({ ok: true, licencas: 3, mudou: false });
  });

  it('a assinatura gravada que na Stripe é de outro cliente: 409 ASSINATURA_DIVERGENTE, nada muda', async () => {
    const { gestora, sub } = await assinante({ licencas: 1 });
    stripe.assinaturas.get(sub.id)!.customer = 'cus_deOutraPessoa';
    const r = await http().post('/api/billing/licencas').set(comToken(gestora.token)).expect(409);
    expect(r.body.codigo).toBe('ASSINATURA_DIVERGENTE');
    expect(stripe.chamadas).not.toContain('alterarAssinatura');
  });
});

describe('os add-ons (rotas 6 e 7)', () => {
  it('liga e desliga o social e os cursos na assinatura, e o espelho acompanha; pedir o que já está não muda nada', async () => {
    const { gestora, sub } = await assinante({ licencas: 2 });
    const ligar = await http().post('/api/billing/social').set(comToken(gestora.token)).send({}).expect(200);
    expect(ligar.body).toEqual({ ok: true, plano_social: true });
    await http().post('/api/billing/cursos').set(comToken(gestora.token)).send({ ativo: true }).expect(200, {
      ok: true,
      plano_cursos: true,
    });
    expect(await espelho(gestora.clinicaId)).toMatchObject({ plano_social: true, plano_cursos: true, licencas: 2 });
    const lookups = () => stripe.assinaturas.get(sub.id)?.items.data.map((i) => i.price.lookup_key);
    expect(lookups()).toEqual([PLANOS.fisio.lookup, PLANOS.social.lookup, PLANOS.cursos.lookup]);

    const alteracoes = stripe.chamadas.filter((c) => c === 'alterarAssinatura').length;
    await http().post('/api/billing/social').set(comToken(gestora.token)).send({ ativo: true }).expect(200);
    expect(stripe.chamadas.filter((c) => c === 'alterarAssinatura')).toHaveLength(alteracoes);

    await http().post('/api/billing/social').set(comToken(gestora.token)).send({ ativo: false }).expect(200, {
      ok: true,
      plano_social: false,
    });
    expect(lookups()).toEqual([PLANOS.fisio.lookup, PLANOS.cursos.lookup]);
    expect(await espelho(gestora.clinicaId)).toMatchObject({ plano_social: false, plano_cursos: true });
  });

  it('sem assinatura, 400 com a frase do add-on; ativo que não é booleano, 422', async () => {
    const gestora = await cadastrar(app);
    const r = await http().post('/api/billing/cursos').set(comToken(gestora.token)).send({}).expect(400);
    expect(r.body).toMatchObject({ codigo: 'SEM_ASSINATURA', erro: 'Assine o PerFisio antes de contratar o add-on.' });
    await http().post('/api/billing/social').set(comToken(gestora.token)).send({ ativo: 'sim' }).expect(422);
  });
});

describe('a sincronização da volta do Checkout (rota 8)', () => {
  it('sem cliente na Stripe, ou sem assinatura nele: encontrada false', async () => {
    const gestora = await cadastrar(app);
    await http().post('/api/billing/sincronizar').set(comToken(gestora.token)).expect(200, {
      ok: true,
      encontrada: false,
    });
    await http().post('/api/billing/portal').set(comToken(gestora.token)).expect(200);
    await http().post('/api/billing/sincronizar').set(comToken(gestora.token)).expect(200, {
      ok: true,
      encontrada: false,
    });
  });

  it('lê só as assinaturas do cliente desta clínica e espelha a viva', async () => {
    const { gestora, sub } = await assinante({ licencas: 4, cursos: true });
    expect(await espelho(gestora.clinicaId)).toMatchObject({
      stripe_subscription_id: sub.id,
      assinatura_status: 'active',
      licencas: 4,
      plano_cursos: true,
    });
    stripe.assinaturas.get(sub.id)!.status = 'past_due';
    const r = await http().post('/api/billing/sincronizar').set(comToken(gestora.token)).expect(200);
    expect(r.body).toEqual({ ok: true, encontrada: true, status: 'past_due' });
    expect((await espelho(gestora.clinicaId)).assinatura_status).toBe('past_due');
  });
});

describe('os planos só mudam pela plataforma', () => {
  it('o gestor manda plano_social e plano_cursos no PUT /api/clinica: o campo é ignorado e o plano não muda', async () => {
    const gestora: Cadastrado = await cadastrar(app);
    await http()
      .put('/api/clinica')
      .set(comToken(gestora.token))
      .send({
        nome: 'Clínica Renomeada',
        plano_social: true,
        plano_cursos: true,
        licencas: 99,
        assinatura_status: 'active',
      })
      .expect(200);
    expect(await espelho(gestora.clinicaId)).toMatchObject({
      plano_social: false,
      plano_cursos: false,
      licencas: 0,
      assinatura_status: 'gratuito',
    });
  });
});
