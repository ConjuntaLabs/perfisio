import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { ClienteStripe } from '../../src/modulos/stripe/cliente-stripe.js';
import { CAPTCHA_VALIDO, caixaDeSaida, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { cadastrar, comToken, criarUsuario, entrar, type Cadastrado } from '../apoio/identidade.js';
import { novoProduto, sinoDa } from '../apoio/p6.js';
import { evento, postarEvento, StripeDeTeste } from '../apoio/stripe.js';

// A loja (docs/desenho.md, 4, P6, rotas 1–12): a vitrine, o pedido com o preço
// do banco e o desconto de quem usa o sistema (por unidade: o que a Stripe
// cobra é o total), o código público (130 bits, em hash e cifrado, com os
// limites da busca), o catálogo e os pedidos do admin, e o pagamento pelo
// webhook: o valor, a moeda e a sessão conferidos (L2-4), o Pix e o boleto
// (L2-11), a repetição e a entrega simultânea.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let gestora: Cadastrado;
let outra: Cadastrado;
let superadmin: string;
const stripe = new StripeDeTeste();
const http = () => request(app.getHttpServer());

const ENTREGA = {
  telefone: '(11) 98888-7777',
  cep: '01310-100',
  endereco: 'Av. Paulista, 1000, ap 12',
  cidade: 'São Paulo/SP',
};

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[ClienteStripe, stripe]]);
  gestora = await cadastrar(app, { clinica: 'Clínica Compradora', nome: 'Ana Gestora' });
  outra = await cadastrar(app, { clinica: 'Clínica Vizinha' });
  const admin = await criarUsuario(banco.dono, { superadmin: true });
  superadmin = await entrar(app, admin.email);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  stripe.limpar();
});

function pedir(itens: Array<{ id: string; qtd: number }>, token?: string, extra: Record<string, unknown> = {}) {
  const pedido = http().post('/api/loja/pedidos');
  if (token) pedido.set(comToken(token));
  return pedido.send({
    nome: 'Bia Visitante',
    email: 'bia@exemplo.com.br',
    ...ENTREGA,
    itens,
    captcha: CAPTCHA_VALIDO,
    ...extra,
  });
}

async function pedidoPeloCheckout(): Promise<{ id: string; sessao: string }> {
  const ultimo = stripe.ultimoAvulso();
  return { id: ultimo.dono.id, sessao: ultimo.id };
}

async function linhaDoPedido(id: string) {
  return banco.dono.selectFrom('pedidos').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

async function resultadoDoEvento(id: string) {
  return banco.dono.selectFrom('stripe_eventos').selectAll().where('id', '=', id).executeTakeFirst();
}

describe('a vitrine (rotas 1 e 2)', () => {
  it('só o produto ativo, com as categorias contadas e o preço em número; o produto pelo slug com os relacionados', async () => {
    const ativo = await novoProduto(banco.dono, { nome: 'Rolo miofascial', categoria: 'Vitrine', preco: 149.9 });
    await novoProduto(banco.dono, { nome: 'Bola suíça', categoria: 'Vitrine' });
    const inativo = await novoProduto(banco.dono, { nome: 'Fora de linha', categoria: 'Vitrine', ativo: false });
    const r = await http().get('/api/public/loja/produtos').query({ categoria: 'Vitrine' }).expect(200);
    expect(r.body.loja).toEqual({ desconto: 5, frete: 29.9, freteGratis: 399 });
    const ids = (r.body.produtos as Array<{ id: string }>).map((p) => p.id);
    expect(ids).toContain(ativo.id);
    expect(ids).not.toContain(inativo.id);
    expect(r.body.categorias).toEqual(expect.arrayContaining([{ categoria: 'Vitrine', n: 2 }]));
    const rolo = (r.body.produtos as Array<Record<string, unknown>>).find((p) => p.id === ativo.id);
    expect(rolo).toMatchObject({ preco: 149.9, preco_de: null, especificacoes: ['Látex natural'], ativo: true });

    const um = await http().get(`/api/public/loja/produtos/${ativo.slug}`).expect(200);
    expect(um.body.produto.id).toBe(ativo.id);
    expect((um.body.relacionados as Array<{ id: string }>).map((p) => p.id)).not.toContain(ativo.id);
    await http().get(`/api/public/loja/produtos/${inativo.slug}`).expect(404);
  });

  it('q=% e q=_ não listam tudo: o que a pessoa digita é literal no ILIKE (L2-19)', async () => {
    await novoProduto(banco.dono, { nome: 'Kit 100% algodão', categoria: 'Busca' });
    await novoProduto(banco.dono, { nome: 'Kit comum', categoria: 'Busca' });
    const porcento = await http().get('/api/public/loja/produtos').query({ categoria: 'Busca', q: '%' }).expect(200);
    expect((porcento.body.produtos as Array<{ nome: string }>).map((p) => p.nome)).toEqual(['Kit 100% algodão']);
    const sublinhado = await http().get('/api/public/loja/produtos').query({ categoria: 'Busca', q: '_' }).expect(200);
    expect(sublinhado.body.produtos).toEqual([]);
    await http()
      .get('/api/public/loja/produtos')
      .query({ q: 'x'.repeat(81) })
      .expect(422);
  });
});

describe('o resumo (rota 3): o desconto de quem usa o sistema vem do login, não do navegador', () => {
  it('o visitante e o token inválido sem desconto; a gestora da clínica no ar com 5%, o nome e a clínica', async () => {
    const visitante = await http().get('/api/loja/resumo').expect(200);
    expect(visitante.body).toMatchObject({ profissional: false, desconto_pct: 0, nome: null, clinica_nome: null });
    await http().get('/api/loja/resumo').set('Authorization', 'Bearer pfs_invalido').expect(200);
    const logada = await http().get('/api/loja/resumo').set(comToken(gestora.token)).expect(200);
    expect(logada.body).toMatchObject({
      profissional: true,
      desconto_pct: 5,
      nome: 'Ana Gestora',
      email: gestora.email,
      clinica_nome: 'Clínica Compradora',
    });
    // O superadmin não tem clínica: compra como visitante
    const admin = await http().get('/api/loja/resumo').set(comToken(superadmin)).expect(200);
    expect(admin.body).toMatchObject({ profissional: false, desconto_pct: 0 });
  });
});

describe('o pedido (rota 4)', () => {
  it('o visitante: o preço do banco, 201 com o código e o Checkout; o pedido sem clínica, o código só em hash e cifrado; o e-mail leva o código', async () => {
    const produto = await novoProduto(banco.dono, { nome: 'Kinesio tape', preco: 169 });
    const r = await pedir([{ id: produto.id, qtd: 2 }], undefined, { preco: 1 }).expect(201);
    expect(r.body).toEqual({
      codigo: expect.stringMatching(/^PED-[0-9A-HJKMNP-TV-Z]{26}$/),
      subtotal: 338,
      desconto: 0,
      frete: 29.9,
      total: 367.9,
      desconto_pct: 0,
      profissional: false,
      checkout: expect.stringMatching(/^https:\/\/checkout\.stripe\.test\/cs_/),
    });
    const { id, sessao } = await pedidoPeloCheckout();
    const avulso = stripe.ultimoAvulso();
    expect(avulso.metodos).toEqual(['card', 'pix', 'boleto']);
    expect(avulso.linhas).toEqual([
      { nome: 'Kinesio tape', centavos: 16900, quantidade: 2 },
      { nome: 'Frete', centavos: 2990, quantidade: 1 },
    ]);
    expect(avulso.expiraEm.getTime() - Date.now()).toBeGreaterThan(55 * 60_000);
    expect(avulso.sucesso).toBe(`http://site.teste/loja?pedido=${r.body.codigo as string}&pago=1`);
    const linha = await linhaDoPedido(id);
    expect(linha).toMatchObject({
      clinica_id: null,
      usuario_id: null,
      status: 'novo',
      cep: '01310100',
      valor_centavos: 36790,
      stripe_sessao_id: sessao,
      pagamento: `stripe:${sessao}`,
    });
    expect(JSON.stringify(linha)).not.toContain(r.body.codigo as string);
    const mensagem = caixaDeSaida(app).ultimoPara('bia@exemplo.com.br');
    expect(mensagem?.assunto).toContain(r.body.codigo as string);
    expect(mensagem?.html).toContain(`http://site.teste/loja?pedido=${r.body.codigo as string}`);

    const acompanhamento = await http()
      .get(`/api/public/loja/pedido/${(r.body.codigo as string).toLowerCase()}`)
      .expect(200);
    expect(acompanhamento.body).toEqual({
      codigo: r.body.codigo,
      nome: 'Bia Visitante',
      cidade: 'São Paulo/SP',
      status: 'novo',
      profissional: false,
      desconto_pct: 0,
      subtotal: 338,
      desconto: 0,
      frete: 29.9,
      total: 367.9,
      criado_em: expect.any(String),
      itens: [{ nome: 'Kinesio tape', qtd: 2, preco: 169 }],
    });
  });

  it('a clínica: 5% por unidade, o total é o que a Stripe cobra; o sino da clínica avisa; a lista da clínica tem o código; a vizinha não vê', async () => {
    const produto = await novoProduto(banco.dono, { nome: 'Goniômetro', preco: 129.99 });
    const r = await pedir([{ id: produto.id, qtd: 3 }], gestora.token, { nome: undefined, email: undefined }).expect(
      201,
    );
    expect(r.body).toMatchObject({
      subtotal: 389.97,
      desconto: 19.5,
      frete: 29.9,
      total: 400.37,
      desconto_pct: 5,
      profissional: true,
    });
    const avulso = stripe.ultimoAvulso();
    expect(avulso.linhas[0]).toEqual({ nome: 'Goniômetro (-5%)', centavos: 12349, quantidade: 3 });
    expect(avulso.linhas.reduce((s, l) => s + l.centavos * l.quantidade, 0)).toBe(40037);
    const linha = await linhaDoPedido(avulso.dono.id);
    expect(linha).toMatchObject({
      clinica_id: gestora.clinicaId,
      usuario_id: gestora.usuarioId,
      nome: 'Ana Gestora',
      email: gestora.email,
    });
    const sino = await sinoDa(banco.dono, gestora.clinicaId);
    expect(sino[0]).toMatchObject({ tipo: 'pedido', titulo: `Pedido ${r.body.codigo as string} registrado` });

    const lista = await http().get('/api/loja/pedidos').set(comToken(gestora.token)).expect(200);
    expect(lista.body[0]).toMatchObject({
      codigo: r.body.codigo,
      total: 400.37,
      itens: [{ nome: 'Goniômetro', qtd: 3, preco: 123.49 }],
    });
    const vizinha = await http().get('/api/loja/pedidos').set(comToken(outra.token)).expect(200);
    expect(JSON.stringify(vizinha.body)).not.toContain(r.body.codigo as string);
  });

  it('o mesmo produto duas vezes vira uma linha; o produto inativo sai; o carrinho vazio e o só de inativos dão 422', async () => {
    const a = await novoProduto(banco.dono, { preco: 10 });
    const inativo = await novoProduto(banco.dono, { ativo: false });
    await pedir([
      { id: a.id, qtd: 1 },
      { id: a.id, qtd: 2 },
      { id: inativo.id, qtd: 1 },
    ]).expect(201);
    expect(stripe.ultimoAvulso().linhas[0]).toMatchObject({ quantidade: 3 });
    const vazio = await pedir([]).expect(422);
    expect(vazio.body.codigo).toBe('CARRINHO_VAZIO');
    const indisponivel = await pedir([{ id: inativo.id, qtd: 1 }]).expect(422);
    expect(indisponivel.body.codigo).toBe('PRODUTOS_INDISPONIVEIS');
  });

  it('a validação: sem captcha, nome com <, CEP torto, telefone sem DDD, quantidade 100, sem o e-mail do visitante: 422', async () => {
    const p = await novoProduto(banco.dono);
    const semCaptcha = await pedir([{ id: p.id, qtd: 1 }], undefined, { captcha: undefined }).expect(422);
    expect(semCaptcha.body).toMatchObject({ codigo: 'CAPTCHA_INVALIDO', campo: 'captcha' });
    await pedir([{ id: p.id, qtd: 1 }], undefined, { nome: '<img src=x onerror=alert(1)>' }).expect(422);
    await pedir([{ id: p.id, qtd: 1 }], undefined, { cep: '0131' }).expect(422);
    await pedir([{ id: p.id, qtd: 1 }], undefined, { telefone: '9888' }).expect(422);
    await pedir([{ id: p.id, qtd: 100 }]).expect(422);
    const semEmail = await pedir([{ id: p.id, qtd: 1 }], undefined, { email: undefined }).expect(422);
    expect(semEmail.body.campo).toBe('email');
  });

  it('10 pedidos por IP por hora: o 11º dá 429', async () => {
    const p = await novoProduto(banco.dono);
    for (let i = 0; i < 10; i++) await pedir([{ id: p.id, qtd: 1 }]).expect(201);
    const r = await pedir([{ id: p.id, qtd: 1 }]).expect(429);
    expect(r.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });

  it('sem a Stripe (desenvolvimento) ou com ela fora do ar: o pedido fica gravado, novo, para a confirmação à mão (= antigo)', async () => {
    const p = await novoProduto(banco.dono);
    stripe.ligado = false;
    const desligada = await pedir([{ id: p.id, qtd: 1 }]).expect(201);
    expect(desligada.body.checkout).toBeNull();
    stripe.ligado = true;
    stripe.falhar('criarCheckoutAvulso');
    const fora = await pedir([{ id: p.id, qtd: 1 }]).expect(201);
    expect(fora.body.checkout).toBeNull();
    const gravados = await banco.dono
      .selectFrom('pedidos')
      .select(['status', 'pagamento', 'stripe_sessao_id'])
      .orderBy('criado_em', 'desc')
      .limit(2)
      .execute();
    expect(gravados).toEqual([
      { status: 'novo', pagamento: null, stripe_sessao_id: null },
      { status: 'novo', pagamento: null, stripe_sessao_id: null },
    ]);
  });

  it('o nome com & e aspas sai escapado no e-mail', async () => {
    const p = await novoProduto(banco.dono, { nome: 'Kit "Pro" & cia' });
    await pedir([{ id: p.id, qtd: 1 }], undefined, { nome: 'Zé "Zezinho" & Cia', email: 'ze@exemplo.com.br' }).expect(
      201,
    );
    const html = caixaDeSaida(app).ultimoPara('ze@exemplo.com.br')?.html ?? '';
    expect(html).toContain('Zé');
    expect(html).toContain('Kit &quot;Pro&quot; &amp; cia');
    expect(html).not.toContain('"Pro"');
  });
});

describe('o pedido pelo código (rota 5): 130 bits e limite por IP (L2-7)', () => {
  it('20 buscas erradas dão 404; a 21ª dá 429, até com o código certo', async () => {
    const p = await novoProduto(banco.dono);
    const certo = (await pedir([{ id: p.id, qtd: 1 }]).expect(201)).body.codigo as string;
    for (let i = 0; i < 20; i++) {
      await http()
        .get(`/api/public/loja/pedido/PED-${'0'.repeat(25)}${i % 10}`)
        .expect(404);
    }
    const r = await http().get(`/api/public/loja/pedido/${certo}`).expect(429);
    expect(r.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });

  it('o formato errado conta como erro; o código de outro tipo (CUR-) não abre o pedido', async () => {
    await http().get('/api/public/loja/pedido/PF123').expect(404);
    await http()
      .get(`/api/public/loja/pedido/CUR-${'0'.repeat(26)}`)
      .expect(404);
  });
});

describe('o catálogo no admin (rotas 7–10)', () => {
  it('cria com o slug do nome (o repetido ganha sufixo), altera, recusa preço negativo e cor torta, apaga e o item do pedido guarda o nome', async () => {
    const corpo = {
      nome: 'Maca Elétrica Premium',
      preco: 4790,
      categoria: 'Terapia manual',
      especificacoes: ['2 motores'],
    };
    const a = await http().post('/api/admin/produtos').set(comToken(superadmin)).send(corpo).expect(201);
    expect(a.body).toMatchObject({
      slug: 'maca-eletrica-premium',
      preco: 4790,
      especificacoes: ['2 motores'],
      ativo: true,
    });
    const b = await http().post('/api/admin/produtos').set(comToken(superadmin)).send(corpo).expect(201);
    expect(b.body.slug).toMatch(/^maca-eletrica-premium-[0-9a-z]{4}$/);
    await http()
      .post('/api/admin/produtos')
      .set(comToken(superadmin))
      .send({ ...corpo, preco: -1 })
      .expect(422);
    await http()
      .post('/api/admin/produtos')
      .set(comToken(superadmin))
      .send({ ...corpo, cor: '#zzz' })
      .expect(422);
    await http()
      .post('/api/admin/produtos')
      .set(comToken(superadmin))
      .send({ ...corpo, icone: 'a" onload="x' })
      .expect(422);
    await http()
      .post('/api/admin/produtos')
      .set(comToken(superadmin))
      .send({ ...corpo, estoque: -3 })
      .expect(422);

    const alterado = await http()
      .put(`/api/admin/produtos/${a.body.id as string}`)
      .set(comToken(superadmin))
      .send({ preco_de: 5290, ativo: false })
      .expect(200);
    expect(alterado.body).toMatchObject({ preco_de: 5290, ativo: false, slug: 'maca-eletrica-premium' });
    const todos = await http().get('/api/admin/produtos').set(comToken(superadmin)).expect(200);
    expect(
      (todos.body.produtos as Array<{ id: string; teste: boolean }>).find((p) => p.id === a.body.id),
    ).toMatchObject({
      teste: false,
      criado_em: expect.any(String),
    });
    await http()
      .put('/api/admin/produtos/00000000-0000-4000-8000-000000000000')
      .set(comToken(superadmin))
      .send({ preco: 1 })
      .expect(404);

    await http()
      .put(`/api/admin/produtos/${b.body.id as string}`)
      .set(comToken(superadmin))
      .send({ ativo: true })
      .expect(200);
    await pedir([{ id: b.body.id as string, qtd: 1 }]).expect(201);
    const pedidoId = stripe.ultimoAvulso().dono.id;
    const apagado = await http()
      .delete(`/api/admin/produtos/${b.body.id as string}`)
      .set(comToken(superadmin))
      .expect(200);
    expect(apagado.body).toEqual({ removidos: 1 });
    const item = await banco.dono
      .selectFrom('pedido_itens')
      .selectAll()
      .where('pedido_id', '=', pedidoId)
      .executeTakeFirstOrThrow();
    expect(item).toMatchObject({ produto_id: null, nome: 'Maca Elétrica Premium', preco: '4790.00' });
  });
});

describe('os pedidos no admin (rotas 11 e 12)', () => {
  it('a lista de todos com o código decifrado e a clínica; mudar o status avisa a clínica (fora do novo); status fora da lista dá 422', async () => {
    const p = await novoProduto(banco.dono);
    const r = await pedir([{ id: p.id, qtd: 1 }], gestora.token).expect(201);
    const id = stripe.ultimoAvulso().dono.id;
    const lista = await http().get('/api/admin/pedidos').set(comToken(superadmin)).expect(200);
    expect((lista.body as Array<{ id: string }>).find((x) => x.id === id)).toMatchObject({
      codigo: r.body.codigo,
      clinica_nome: 'Clínica Compradora',
      email: 'bia@exemplo.com.br',
      pagamento: expect.stringMatching(/^stripe:cs_/),
    });
    const enviado = await http()
      .put(`/api/admin/pedidos/${id}`)
      .set(comToken(superadmin))
      .send({ status: 'enviado' })
      .expect(200);
    expect(enviado.body).toEqual({
      codigo: r.body.codigo,
      clinica_id: gestora.clinicaId,
      status: 'enviado',
      total: expect.any(Number),
    });
    expect((await sinoDa(banco.dono, gestora.clinicaId))[0]).toMatchObject({
      tipo: 'pedido',
      titulo: `Pedido enviado — ${r.body.codigo as string}`,
    });
    await http().put(`/api/admin/pedidos/${id}`).set(comToken(superadmin)).send({ status: 'perdido' }).expect(422);
  });
});

describe('o pagamento pelo webhook (L2-4, L2-11)', () => {
  async function pedidoAberto(token?: string) {
    const p = await novoProduto(banco.dono, { preco: 50 });
    await pedir([{ id: p.id, qtd: 1 }], token).expect(201);
    return pedidoPeloCheckout();
  }

  it('o checkout.session.completed pago, com o valor, a moeda e a sessão: pago, com o carimbo; a clínica é avisada', async () => {
    const { id, sessao } = await pedidoAberto(gestora.token);
    const e = evento(
      'checkout.session.completed',
      stripe.sessao(sessao, { status: 'complete', payment_status: 'paid' }),
    );
    await postarEvento(app, e.corpo).expect(200);
    expect(await linhaDoPedido(id)).toMatchObject({ status: 'pago', pago_em: expect.any(Date) });
    expect((await resultadoDoEvento(e.id))?.resultado).toBe('processado');
    expect((await sinoDa(banco.dono, gestora.clinicaId))[0]?.titulo).toMatch(/^Pagamento confirmado/);
  });

  it('o valor, a moeda ou a sessão que não conferem: divergente, 200, e o pedido não vira pago', async () => {
    for (const [mudanca, motivo] of [
      [{ amount_total: 1 }, 'valor_nao_confere'],
      [{ currency: 'usd' }, 'moeda_nao_confere'],
    ] as const) {
      const { id, sessao } = await pedidoAberto();
      const e = evento('checkout.session.completed', stripe.sessao(sessao, { payment_status: 'paid', ...mudanca }));
      await postarEvento(app, e.corpo).expect(200);
      expect((await linhaDoPedido(id)).status).toBe('novo');
      expect(await resultadoDoEvento(e.id)).toMatchObject({ resultado: 'divergente', detalhes: { motivo } });
    }
    // A sessão de outro pedido com o metadata deste
    const a = await pedidoAberto();
    const b = await pedidoAberto();
    const trocada = { ...stripe.sessao(b.sessao, { payment_status: 'paid' }), metadata: { pedido_id: a.id } };
    const e = evento('checkout.session.completed', trocada);
    await postarEvento(app, e.corpo).expect(200);
    expect((await linhaDoPedido(a.id)).status).toBe('novo');
    expect(await resultadoDoEvento(e.id)).toMatchObject({
      resultado: 'divergente',
      detalhes: { motivo: 'sessao_nao_confere' },
    });
    // O pedido que não existe
    const fantasma = { ...stripe.sessao(b.sessao), metadata: { pedido_id: '00000000-0000-4000-8000-000000000000' } };
    const f = evento('checkout.session.completed', fantasma);
    await postarEvento(app, f.corpo).expect(200);
    expect((await resultadoDoEvento(f.id))?.detalhes).toMatchObject({ motivo: 'pedido_inexistente' });
  });

  it('o pedido cancelado não volta a pago: divergente, com o reembolso apontado (L2-4)', async () => {
    const { id, sessao } = await pedidoAberto(gestora.token);
    await http().put(`/api/admin/pedidos/${id}`).set(comToken(superadmin)).send({ status: 'cancelado' }).expect(200);
    const e = evento('checkout.session.completed', stripe.sessao(sessao, { payment_status: 'paid' }));
    await postarEvento(app, e.corpo).expect(200);
    const linha = await linhaDoPedido(id);
    expect(linha.status).toBe('cancelado');
    expect(linha.pagamento).toMatch(/reembolsar/);
    expect(await resultadoDoEvento(e.id)).toMatchObject({
      resultado: 'divergente',
      detalhes: { motivo: 'pedido_cancelado' },
    });
  });

  it('o Pix e o boleto: emitido fica aguardando; o async_payment_succeeded confirma; o failed e o expired deixam "não concluído"', async () => {
    const pix = await pedidoAberto();
    const emitido = evento(
      'checkout.session.completed',
      stripe.sessao(pix.sessao, { status: 'complete', payment_status: 'unpaid' }),
    );
    await postarEvento(app, emitido.corpo).expect(200);
    expect(await linhaDoPedido(pix.id)).toMatchObject({ status: 'novo', pagamento: 'aguardando boleto/pix' });
    const pago = evento(
      'checkout.session.async_payment_succeeded',
      stripe.sessao(pix.sessao, { payment_status: 'paid' }),
    );
    await postarEvento(app, pago.corpo).expect(200);
    expect((await linhaDoPedido(pix.id)).status).toBe('pago');

    const boleto = await pedidoAberto();
    await postarEvento(app, evento('checkout.session.async_payment_failed', stripe.sessao(boleto.sessao)).corpo).expect(
      200,
    );
    expect(await linhaDoPedido(boleto.id)).toMatchObject({ status: 'novo', pagamento: 'não concluído' });
    const abandonado = await pedidoAberto();
    await postarEvento(
      app,
      evento('checkout.session.expired', stripe.sessao(abandonado.sessao, { status: 'expired' })).corpo,
    ).expect(200);
    expect(await linhaDoPedido(abandonado.id)).toMatchObject({ status: 'novo', pagamento: 'não concluído' });
    // O expired que chega depois de pago não desfaz nada
    const tarde = evento('checkout.session.expired', stripe.sessao(pix.sessao));
    await postarEvento(app, tarde.corpo).expect(200);
    expect(await linhaDoPedido(pix.id)).toMatchObject({ status: 'pago' });
    expect((await resultadoDoEvento(tarde.id))?.resultado).toBe('ignorado');
  });

  it('a repetição e a entrega simultânea: o completed e o async_payment_succeeded da mesma sessão ao mesmo tempo, e o mesmo evento três vezes, pagam uma vez', async () => {
    const { id, sessao } = await pedidoAberto(gestora.token);
    const codigo = (await http().get('/api/loja/pedidos').set(comToken(gestora.token)).expect(200)).body[0]
      .codigo as string;
    const completed = evento('checkout.session.completed', stripe.sessao(sessao, { payment_status: 'paid' }));
    const async = evento('checkout.session.async_payment_succeeded', stripe.sessao(sessao, { payment_status: 'paid' }));
    const respostas = await Promise.all([
      postarEvento(app, completed.corpo),
      postarEvento(app, async.corpo),
      postarEvento(app, completed.corpo),
      postarEvento(app, completed.corpo),
    ]);
    expect(respostas.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect((await linhaDoPedido(id)).status).toBe('pago');
    const resultados = [
      (await resultadoDoEvento(completed.id))?.resultado,
      (await resultadoDoEvento(async.id))?.resultado,
    ].sort();
    expect(resultados).toEqual(['ignorado', 'processado']);
    const avisos = (await sinoDa(banco.dono, gestora.clinicaId)).filter(
      (n) => n.titulo === `Pagamento confirmado — ${codigo}`,
    );
    expect(avisos).toHaveLength(1);
    const auditoria = await banco.dono
      .selectFrom('auditoria')
      .select('id')
      .where('acao', '=', 'pedido.pago')
      .where('recurso_id', '=', id)
      .execute();
    expect(auditoria).toHaveLength(1);
  });

  it('o Checkout da assinatura e o avulso sem o pedido no metadata não são da loja', async () => {
    const e = evento('checkout.session.completed', {
      id: 'cs_sem_dono',
      mode: 'payment',
      payment_status: 'paid',
      metadata: {},
    });
    await postarEvento(app, e.corpo).expect(200);
    expect((await resultadoDoEvento(e.id))?.resultado).toBe('ignorado');
  });
});
