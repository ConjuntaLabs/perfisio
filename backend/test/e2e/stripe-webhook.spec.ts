import type { NestExpressApplication } from '@nestjs/platform-express';
import { setTimeout as esperar } from 'node:timers/promises';
import { sql } from 'kysely';
import request from 'supertest';
import { BancoService } from '../../src/infra/banco/banco.service.js';
import { assinarComoAStripe } from '../../src/modulos/stripe/assinatura-do-webhook.js';
import { ClienteStripe } from '../../src/modulos/stripe/cliente-stripe.js';
import { StripeService } from '../../src/modulos/stripe/stripe.service.js';
import { configDeTeste, criarAppDeTeste, relogio, SEGREDO_DO_WEBHOOK_DE_TESTE, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { cadastrar } from '../apoio/identidade.js';
import { evento, postarEvento, StripeDeTeste } from '../apoio/stripe.js';

// O webhook da Stripe (docs/desenho.md, 4, P5): sempre assinado (R3), cada
// evento tratado uma vez, mesmo com entregas simultâneas (R3), a falha
// desfaz tudo e responde 500 para a Stripe reenviar (R24), e os tratadores
// da assinatura espelham a assinatura na clínica, conferindo o cliente
// (divergente quando não bate).

let banco: BancoDeTeste;
let app: NestExpressApplication;
const stripe = new StripeDeTeste();

/** O que os tratadores de teste fizeram, por evento */
const tratados: string[] = [];
/** O tratador `teste.falha` falha enquanto isto for true */
let falhar = true;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[ClienteStripe, stripe]]);
  const registro = app.get(StripeService, { strict: false });
  // Um tratador lento, que grava na transação do evento: a prova do "uma vez só"
  registro.aoEvento('teste.contador', async (e) => {
    await esperar(150);
    await sql`insert into auditoria (acao, recurso, recurso_id) values ('teste.contador', 'teste', ${e.id})`.execute(
      app.get(BancoService, { strict: false }).db(),
    );
    tratados.push(e.id);
    return { resultado: 'processado', detalhes: { contador: tratados.length } };
  });
  // Grava e depois falha: nada pode ficar (R24)
  registro.aoEvento('teste.falha', async (e) => {
    await sql`insert into auditoria (acao, recurso, recurso_id) values ('teste.falha', 'teste', ${e.id})`.execute(
      app.get(BancoService, { strict: false }).db(),
    );
    if (falhar) throw new Error('falha de teste no tratador');
    return { resultado: 'processado' };
  });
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

async function linhaDoEvento(id: string) {
  return banco.dono.selectFrom('stripe_eventos').selectAll().where('id', '=', id).executeTakeFirst();
}

async function auditadas(acao: string, recursoId: string): Promise<number> {
  const r = await banco.dono
    .selectFrom('auditoria')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('acao', '=', acao)
    .where('recurso_id', '=', recursoId)
    .executeTakeFirstOrThrow();
  return Number(r.n);
}

/** Os tokens das gestoras, por clínica (para ler o sino) */
const gestoras = new Map<string, string>();

/** Os avisos da assinatura no sino da clínica (a tabela de notificações da P4) */
async function avisosDaAssinatura(clinicaId: string) {
  return banco.dono
    .selectFrom('notificacoes')
    .select(['clinica_id', 'fisio_id', 'tipo', 'titulo', 'texto', 'link', 'lida'])
    .where('clinica_id', '=', clinicaId)
    .where('titulo', '=', 'Pagamento da assinatura recusado')
    .execute();
}

/** Uma clínica com o cliente na Stripe gravado (como o primeiro Checkout grava) */
async function clinicaComCliente(): Promise<{ clinicaId: string; cliente: string }> {
  const { clinicaId, token } = await cadastrar(app);
  gestoras.set(clinicaId, token);
  const cliente = stripe.novoCliente(clinicaId);
  await banco.dono.updateTable('clinicas').set({ stripe_customer_id: cliente }).where('id', '=', clinicaId).execute();
  return { clinicaId, cliente };
}

async function assinaturaDa(clinicaId: string) {
  return banco.dono
    .selectFrom('clinicas')
    .select([
      'stripe_customer_id',
      'stripe_subscription_id',
      'assinatura_status',
      'licencas',
      'plano_social',
      'plano_cursos',
      'assinatura_fim',
    ])
    .where('id', '=', clinicaId)
    .executeTakeFirstOrThrow();
}

describe('a assinatura do webhook (R3)', () => {
  it('sem Stripe-Signature, com o segredo errado, com o corpo trocado ou com o cabeçalho torto: 400, e nada é gravado', async () => {
    const e = evento('teste.contador', { id: 'x' });
    const outro = evento('teste.contador', { id: 'y' });
    const casos = [
      postarEvento(app, e.corpo, { cabecalho: null }),
      postarEvento(app, e.corpo, { segredo: 'whsec_outro_segredo' }),
      // assinado o outro corpo, enviado este
      postarEvento(app, e.corpo, {
        cabecalho: assinarComoAStripe(outro.corpo, SEGREDO_DO_WEBHOOK_DE_TESTE, new Date()),
      }),
      postarEvento(app, e.corpo, { cabecalho: 't=abc,v1=xyz' }),
      postarEvento(app, e.corpo, { cabecalho: 'v1=' + 'a'.repeat(64) }),
    ];
    for (const caso of casos) {
      const r = await caso.expect(400);
      expect(r.body).toMatchObject({ codigo: 'ASSINATURA_INVALIDA' });
    }
    expect(await linhaDoEvento(e.id)).toBeUndefined();
    expect(tratados).not.toContain(e.id);
  });

  it('um evento assinado há mais de 5 minutos (gravado e reenviado depois) dá 400; dentro da janela, passa', async () => {
    const agora = new Date('2026-12-08T15:00:00Z');
    relogio(app).fixar(agora);
    const velho = evento('teste.sem_tratador', { id: 'x' });
    await postarEvento(app, velho.corpo, { agora: new Date(agora.getTime() - 301_000) }).expect(400);
    expect(await linhaDoEvento(velho.id)).toBeUndefined();
    const recente = evento('teste.sem_tratador', { id: 'x' });
    await postarEvento(app, recente.corpo, { agora: new Date(agora.getTime() - 299_000) }).expect(200, {
      recebido: true,
    });
  });

  it('o corpo assinado que não é um evento da Stripe dá 400 EVENTO_INVALIDO', async () => {
    for (const corpo of ['não é json', '{}', JSON.stringify({ id: 'evt_x', type: 'a.b', created: 1 })]) {
      const r = await postarEvento(app, corpo).expect(400);
      expect(r.body.codigo).toBe('EVENTO_INVALIDO');
    }
  });

  it('a rota é a mesma em qualquer caixa, e o corpo segue cru: /API/STRIPE/WEBHOOK confere a assinatura igual', async () => {
    const e = evento('teste.sem_tratador', { id: 'x' });
    await postarEvento(app, e.corpo, { caminho: '/API/STRIPE/WEBHOOK', cabecalho: null }).expect(400);
    await postarEvento(app, e.corpo, { caminho: '/API/Stripe/Webhook' }).expect(200);
    expect((await linhaDoEvento(e.id))?.resultado).toBe('ignorado');
  });
});

describe('cada evento uma vez (R3) e a falha que a Stripe reenvia (R24)', () => {
  it('um tipo sem tratador fica gravado como ignorado, com o carimbo da Stripe', async () => {
    const criado = new Date('2026-12-01T10:00:00Z');
    const e = evento('teste.sem_tratador', { id: 'x' }, { criado });
    await postarEvento(app, e.corpo).expect(200, { recebido: true });
    expect(await linhaDoEvento(e.id)).toMatchObject({
      tipo: 'teste.sem_tratador',
      criado_na_stripe: criado,
      resultado: 'ignorado',
      detalhes: { motivo: 'sem_tratador' },
      processado_em: expect.any(Date),
    });
  });

  it('o mesmo evento entregue de novo responde 200 e não é tratado outra vez', async () => {
    const e = evento('teste.contador', { id: 'x' });
    await postarEvento(app, e.corpo).expect(200);
    await postarEvento(app, e.corpo).expect(200);
    expect(tratados.filter((t) => t === e.id)).toHaveLength(1);
    expect(await auditadas('teste.contador', e.id)).toBe(1);
  });

  it('três entregas simultâneas do mesmo evento: as três respondem 200 e ele é tratado uma vez só', async () => {
    const e = evento('teste.contador', { id: 'x' });
    const respostas = await Promise.all([1, 2, 3].map(() => postarEvento(app, e.corpo)));
    expect(respostas.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(tratados.filter((t) => t === e.id)).toHaveLength(1);
    expect(await auditadas('teste.contador', e.id)).toBe(1);
    expect((await linhaDoEvento(e.id))?.resultado).toBe('processado');
  });

  it('o tratador que falha: 500, nada fica gravado (nem o evento); a reentrega depois trata', async () => {
    falhar = true;
    const e = evento('teste.falha', { id: 'x' });
    const r = await postarEvento(app, e.corpo).expect(500);
    expect(r.body.codigo).toBe('ERRO_INTERNO');
    expect(await linhaDoEvento(e.id)).toBeUndefined();
    expect(await auditadas('teste.falha', e.id)).toBe(0);
    falhar = false;
    await postarEvento(app, e.corpo).expect(200);
    expect((await linhaDoEvento(e.id))?.resultado).toBe('processado');
    expect(await auditadas('teste.falha', e.id)).toBe(1);
  });
});

describe('os tratadores da assinatura', () => {
  it('checkout.session.completed de assinatura: a clínica do metadata, com o cliente conferido, ganha o espelho', async () => {
    const { clinicaId, cliente } = await clinicaComCliente();
    const sub = stripe.novaAssinatura({ cliente, clinicaId, licencas: 3, social: true });
    const e = evento('checkout.session.completed', {
      id: 'cs_teste',
      mode: 'subscription',
      customer: cliente,
      subscription: sub.id,
      metadata: { clinica_id: clinicaId },
    });
    await postarEvento(app, e.corpo).expect(200);
    expect(await assinaturaDa(clinicaId)).toEqual({
      stripe_customer_id: cliente,
      stripe_subscription_id: sub.id,
      assinatura_status: 'active',
      licencas: 3,
      plano_social: true,
      plano_cursos: false,
      assinatura_fim: new Date('2027-01-10T12:00:00Z'),
    });
    expect(await linhaDoEvento(e.id)).toMatchObject({
      resultado: 'processado',
      detalhes: { clinica_id: clinicaId, assinatura: sub.id, status: 'active' },
    });
    expect(await auditadas('assinatura.sincronizada', clinicaId)).toBe(1);
  });

  it('a assinatura sem metadata vale pela clínica do cliente; a de um cliente que ninguém tem fica ignorada', async () => {
    const { clinicaId, cliente } = await clinicaComCliente();
    const sub = stripe.novaAssinatura({ cliente, clinicaId: null, licencas: 2, cursos: true });
    const e = evento('customer.subscription.created', { ...sub });
    await postarEvento(app, e.corpo).expect(200);
    expect(await assinaturaDa(clinicaId)).toMatchObject({ stripe_subscription_id: sub.id, plano_cursos: true });

    const alheia = stripe.novaAssinatura({ cliente: 'cus_deOutroProduto' });
    const f = evento('customer.subscription.created', { ...alheia });
    await postarEvento(app, f.corpo).expect(200);
    expect(await linhaDoEvento(f.id)).toMatchObject({
      resultado: 'ignorado',
      detalhes: { motivo: 'assinatura_sem_clinica' },
    });
  });

  it('o cliente da assinatura que não é o da clínica do metadata: divergente, 200, e a clínica não muda', async () => {
    const { clinicaId } = await clinicaComCliente();
    const sub = stripe.novaAssinatura({ cliente: 'cus_outraPessoa', clinicaId, licencas: 9, social: true });
    const e = evento('customer.subscription.updated', { ...sub });
    await postarEvento(app, e.corpo).expect(200, { recebido: true });
    expect(await linhaDoEvento(e.id)).toMatchObject({
      resultado: 'divergente',
      detalhes: { clinica_id: clinicaId, motivo: 'cliente_nao_confere' },
    });
    expect(await assinaturaDa(clinicaId)).toMatchObject({
      stripe_subscription_id: null,
      assinatura_status: 'gratuito',
      licencas: 0,
      plano_social: false,
    });
  });

  it('a clínica do metadata que não existe: divergente', async () => {
    const sub = stripe.novaAssinatura({ cliente: 'cus_x', clinicaId: '00000000-0000-4000-8000-000000000000' });
    const e = evento('customer.subscription.updated', { ...sub });
    await postarEvento(app, e.corpo).expect(200);
    expect((await linhaDoEvento(e.id))?.detalhes).toMatchObject({ motivo: 'clinica_inexistente' });
  });

  it('os eventos fora de ordem: vale o estado lido da Stripe, não o do payload antigo', async () => {
    const { clinicaId, cliente } = await clinicaComCliente();
    const sub = stripe.novaAssinatura({ cliente, clinicaId, licencas: 4 });
    // O payload atrasado diz past_due com 1 licença; a Stripe hoje diz active com 4
    const e = evento('customer.subscription.updated', {
      ...sub,
      status: 'past_due',
      items: { data: [{ ...sub.items.data[0], quantity: 1 }] },
    });
    await postarEvento(app, e.corpo).expect(200);
    expect(await assinaturaDa(clinicaId)).toMatchObject({ assinatura_status: 'active', licencas: 4 });
  });

  it('customer.subscription.deleted: a clínica volta a cancelado, sem licenças nem add-ons', async () => {
    const { clinicaId, cliente } = await clinicaComCliente();
    const sub = stripe.novaAssinatura({ cliente, clinicaId, licencas: 2, social: true, cursos: true });
    await postarEvento(app, evento('customer.subscription.created', { ...sub }).corpo).expect(200);
    stripe.assinaturas.get(sub.id)!.status = 'canceled';
    await postarEvento(app, evento('customer.subscription.deleted', { ...sub, status: 'canceled' }).corpo).expect(200);
    expect(await assinaturaDa(clinicaId)).toMatchObject({
      stripe_subscription_id: null,
      assinatura_status: 'cancelado',
      licencas: 0,
      plano_social: false,
      plano_cursos: false,
    });
  });

  it('a assinatura antiga cancelada não apaga a viva; duas vivas são divergência', async () => {
    const { clinicaId, cliente } = await clinicaComCliente();
    const antiga = stripe.novaAssinatura({ cliente, clinicaId, licencas: 1 });
    stripe.assinaturas.get(antiga.id)!.status = 'canceled';
    const nova = stripe.novaAssinatura({ cliente, clinicaId, licencas: 5 });
    await postarEvento(app, evento('customer.subscription.created', { ...nova }).corpo).expect(200);
    const e = evento('customer.subscription.deleted', { ...antiga, status: 'canceled' });
    await postarEvento(app, e.corpo).expect(200);
    expect((await linhaDoEvento(e.id))?.detalhes).toMatchObject({ motivo: 'assinatura_antiga' });
    expect(await assinaturaDa(clinicaId)).toMatchObject({ stripe_subscription_id: nova.id, licencas: 5 });

    const terceira = stripe.novaAssinatura({ cliente, clinicaId, licencas: 7 });
    const f = evento('customer.subscription.created', { ...terceira });
    await postarEvento(app, f.corpo).expect(200);
    expect((await linhaDoEvento(f.id))?.detalhes).toMatchObject({ motivo: 'duas_assinaturas_vivas' });
    expect(await assinaturaDa(clinicaId)).toMatchObject({ stripe_subscription_id: nova.id, licencas: 5 });
  });

  it('a gravada que morreu sem o evento chegar: a nova viva toma o lugar', async () => {
    const { clinicaId, cliente } = await clinicaComCliente();
    const antiga = stripe.novaAssinatura({ cliente, clinicaId, licencas: 1 });
    await postarEvento(app, evento('customer.subscription.created', { ...antiga }).corpo).expect(200);
    stripe.assinaturas.get(antiga.id)!.status = 'canceled';
    const nova = stripe.novaAssinatura({ cliente, clinicaId, licencas: 2 });
    await postarEvento(app, evento('customer.subscription.created', { ...nova }).corpo).expect(200);
    expect(await assinaturaDa(clinicaId)).toMatchObject({ stripe_subscription_id: nova.id, licencas: 2 });
  });

  it('invoice.payment_failed: o status fica past_due e o aviso vai para o sino da clínica (nas duas formas da fatura)', async () => {
    const { clinicaId, cliente } = await clinicaComCliente();
    const sub = stripe.novaAssinatura({ cliente, clinicaId, licencas: 2 });
    await postarEvento(app, evento('customer.subscription.created', { ...sub }).corpo).expect(200);
    stripe.assinaturas.get(sub.id)!.status = 'past_due';
    const e = evento('invoice.payment_failed', { id: 'in_1', customer: cliente, subscription: sub.id });
    await postarEvento(app, e.corpo).expect(200);
    expect(await assinaturaDa(clinicaId)).toMatchObject({ assinatura_status: 'past_due', licencas: 2 });
    // O aviso é uma notificação da P4, da clínica toda (sem fisio_id), gravada na transação do evento
    expect(await avisosDaAssinatura(clinicaId)).toEqual([
      {
        clinica_id: clinicaId,
        fisio_id: null,
        tipo: 'info',
        titulo: 'Pagamento da assinatura recusado',
        texto: expect.stringContaining('Atualize o cartão'),
        link: '/app/assinatura.html',
        lida: false,
      },
    ]);
    // A gestão vê no sino dela
    const sinoDaGestora = await request(app.getHttpServer())
      .get('/api/notificacoes')
      .set({ Authorization: `Bearer ${gestoras.get(clinicaId) as string}` })
      .expect(200);
    expect(sinoDaGestora.body.itens.map((n: { titulo: string }) => n.titulo)).toContain(
      'Pagamento da assinatura recusado',
    );
    // Desde a API 2025-03-31, a assinatura da fatura fica em parent.subscription_details
    const f = evento('invoice.payment_failed', {
      id: 'in_2',
      customer: cliente,
      parent: { subscription_details: { subscription: sub.id } },
    });
    await postarEvento(app, f.corpo).expect(200);
    expect(await avisosDaAssinatura(clinicaId)).toHaveLength(2);
    // Nenhuma outra clínica recebeu o aviso
    const fora = await banco.dono
      .selectFrom('notificacoes')
      .select('clinica_id')
      .where('titulo', '=', 'Pagamento da assinatura recusado')
      .where('clinica_id', '<>', clinicaId)
      .execute();
    expect(fora).toEqual([]);
    expect((await linhaDoEvento(f.id))?.detalhes).toMatchObject({ aviso_no_sino: true });
  });

  it('o checkout.session.completed avulso (a loja e os cursos, P6) não é da assinatura: ignorado', async () => {
    const e = evento('checkout.session.completed', { id: 'cs_loja', mode: 'payment', payment_status: 'paid' });
    await postarEvento(app, e.corpo).expect(200);
    expect((await linhaDoEvento(e.id))?.resultado).toBe('ignorado');
  });

  it('a Stripe fora do ar no meio do tratamento: o webhook falha, nada fica, e a reentrega espelha (R24)', async () => {
    const { clinicaId, cliente } = await clinicaComCliente();
    const sub = stripe.novaAssinatura({ cliente, clinicaId, licencas: 3 });
    const e = evento('customer.subscription.updated', { ...sub });
    stripe.falhar('lerAssinatura');
    const r = await postarEvento(app, e.corpo);
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect(await linhaDoEvento(e.id)).toBeUndefined();
    expect((await assinaturaDa(clinicaId)).stripe_subscription_id).toBeNull();
    stripe.consertar();
    await postarEvento(app, e.corpo).expect(200);
    expect((await assinaturaDa(clinicaId)).licencas).toBe(3);
  });
});

describe('o webhook sem o segredo (fora de produção)', () => {
  let semSegredo: NestExpressApplication;

  beforeAll(async () => {
    semSegredo = await criarAppDeTeste(
      configDeTeste(banco.urlApp, { STRIPE_WEBHOOK_SECRET: '' }),
      [],
      [[ClienteStripe, new StripeDeTeste()]],
    );
  });

  afterAll(async () => {
    await semSegredo.close();
  });

  it('responde 503 INTEGRACAO_DESLIGADA: não há caminho sem assinatura', async () => {
    const e = evento('teste.sem_tratador', { id: 'x' });
    const r = await postarEvento(semSegredo, e.corpo).expect(503);
    expect(r.body.codigo).toBe('INTEGRACAO_DESLIGADA');
    expect(await linhaDoEvento(e.id)).toBeUndefined();
  });
});
