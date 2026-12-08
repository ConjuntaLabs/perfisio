import { ClienteStripeHttp, ErroDaStripe, formulario, idDe } from './cliente-stripe.js';

interface Pedido {
  url: string;
  init: RequestInit;
}

/** Um fetch de mentira: guarda o pedido e responde o que o caso mandar */
function buscarFalso(status: number, corpo: unknown): { buscar: typeof fetch; pedidos: Pedido[] } {
  const pedidos: Pedido[] = [];
  const buscar = (async (url: string | URL, init?: RequestInit) => {
    pedidos.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { buscar, pedidos };
}

describe('o corpo de formulário da Stripe', () => {
  it('objeto vira a[b], lista vira a[0], colchetes literais, valores codificados; null e undefined ficam de fora', () => {
    expect(
      formulario({
        mode: 'subscription',
        line_items: [
          { price: 'price_1', quantity: 2 },
          { price: 'price_2', quantity: 1 },
        ],
        metadata: { clinica_id: 'abc' },
        allow_promotion_codes: true,
        email: null,
        nada: undefined,
        success_url: 'https://app.perfisio.com.br/app/assinatura.html?ok=1',
      }),
    ).toBe(
      'mode=subscription&line_items[0][price]=price_1&line_items[0][quantity]=2&line_items[1][price]=price_2' +
        '&line_items[1][quantity]=1&metadata[clinica_id]=abc&allow_promotion_codes=true' +
        '&success_url=https%3A%2F%2Fapp.perfisio.com.br%2Fapp%2Fassinatura.html%3Fok%3D1',
    );
  });
});

describe('o cliente HTTP da Stripe', () => {
  it('sem chave, fica desligado e nem chama a rede', async () => {
    const { buscar, pedidos } = buscarFalso(200, {});
    const cliente = new ClienteStripeHttp('', buscar);
    expect(cliente.ligado).toBe(false);
    await expect(cliente.lerAssinatura('sub_1')).rejects.toBeInstanceOf(ErroDaStripe);
    expect(pedidos).toEqual([]);
  });

  it('o POST leva a chave no Bearer, o corpo em formulário e a Idempotency-Key do cliente por clínica', async () => {
    const { buscar, pedidos } = buscarFalso(200, { id: 'cus_1' });
    const cliente = new ClienteStripeHttp('sk_test_x', buscar, 'https://stripe.teste');
    expect(await cliente.criarCliente({ nome: 'Clínica A', email: 'a@a.com', clinicaId: 'c1' })).toEqual({
      id: 'cus_1',
    });
    const [pedido] = pedidos;
    expect(pedido?.url).toBe('https://stripe.teste/v1/customers');
    expect(pedido?.init.method).toBe('POST');
    expect(pedido?.init.headers).toMatchObject({
      Authorization: 'Bearer sk_test_x',
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': 'perfisio-cliente-c1',
    });
    expect(pedido?.init.body).toBe('name=Cl%C3%ADnica%20A&email=a%40a.com&metadata[clinica_id]=c1');
  });

  it('o GET leva os parâmetros na query; o Checkout da assinatura é por cartão, com o metadata na assinatura', async () => {
    const lista = buscarFalso(200, { data: [{ id: 'price_1', lookup_key: 'perfisio_fisio_mensal' }] });
    const cliente = new ClienteStripeHttp('sk_test_x', lista.buscar, 'https://stripe.teste');
    expect(await cliente.buscarPreco('perfisio_fisio_mensal')).toEqual({
      id: 'price_1',
      lookup_key: 'perfisio_fisio_mensal',
    });
    expect(lista.pedidos[0]?.url).toBe(
      'https://stripe.teste/v1/prices?lookup_keys[0]=perfisio_fisio_mensal&active=true&limit=1',
    );
    expect(lista.pedidos[0]?.init.body).toBeUndefined();

    const checkout = buscarFalso(200, { id: 'cs_1', url: 'https://checkout' });
    await new ClienteStripeHttp('sk_test_x', checkout.buscar).criarCheckoutDeAssinatura({
      cliente: 'cus_1',
      itens: [{ price: 'price_1', quantity: 3 }],
      clinicaId: 'c1',
      sucesso: 'https://app/ok',
      cancelado: 'https://app/cancelado',
    });
    const corpo = String(checkout.pedidos[0]?.init.body);
    expect(corpo).toContain('mode=subscription');
    expect(corpo).toContain('payment_method_types[0]=card');
    expect(corpo).toContain('subscription_data[metadata][clinica_id]=c1');
    expect(corpo).toContain('line_items[0][quantity]=3');
  });

  it('o erro da Stripe vira ErroDaStripe com o status, o tipo e o código; o 404 da assinatura vira null', async () => {
    const recusa = buscarFalso(402, { error: { type: 'card_error', code: 'card_declined', message: 'Recusado' } });
    await expect(
      new ClienteStripeHttp('sk_test_x', recusa.buscar).criarPortal('cus_1', 'https://x'),
    ).rejects.toMatchObject({
      status: 402,
      tipo: 'card_error',
      codigo: 'card_declined',
      message: 'Recusado',
    });
    const sumiu = buscarFalso(404, { error: { type: 'invalid_request_error', code: 'resource_missing' } });
    expect(await new ClienteStripeHttp('sk_test_x', sumiu.buscar).lerAssinatura('sub_x')).toBeNull();
    expect(await new ClienteStripeHttp('sk_test_x', sumiu.buscar).cancelarAssinatura('sub_x')).toBeNull();
  });

  it('o Checkout avulso (P6): pagamento em BRL, os métodos da configuração, 1 hora, o dono no metadata e na idempotência', async () => {
    const { buscar, pedidos } = buscarFalso(200, { id: 'cs_9', url: 'https://checkout' });
    const cliente = new ClienteStripeHttp('sk_test_x', buscar, 'https://stripe.teste');
    const expiraEm = new Date('2026-12-10T15:00:00Z');
    expect(
      await cliente.criarCheckoutAvulso({
        dono: { tipo: 'pedido_id', id: 'p1' },
        email: 'ana@a.com',
        linhas: [
          { nome: 'Maca', centavos: 455050, quantidade: 2 },
          { nome: 'Frete', centavos: 2990, quantidade: 1 },
        ],
        metodos: ['card', 'boleto'],
        expiraEm,
        diasDoBoleto: 3,
        sucesso: 'https://www.perfisio.com.br/loja?pedido=PED-X&pago=1',
        cancelado: 'https://www.perfisio.com.br/loja?pedido=PED-X',
      }),
    ).toEqual({ id: 'cs_9', url: 'https://checkout' });
    const [pedido] = pedidos;
    expect(pedido?.url).toBe('https://stripe.teste/v1/checkout/sessions');
    expect(pedido?.init.headers).toMatchObject({ 'Idempotency-Key': 'perfisio-checkout-pedido_id-p1' });
    const corpo = new URLSearchParams(String(pedido?.init.body));
    expect(corpo.get('mode')).toBe('payment');
    expect(corpo.get('payment_method_types[0]')).toBe('card');
    expect(corpo.get('payment_method_types[1]')).toBe('boleto');
    expect(corpo.get('payment_method_options[boleto][expires_after_days]')).toBe('3');
    expect(corpo.get('line_items[0][price_data][currency]')).toBe('brl');
    expect(corpo.get('line_items[0][price_data][unit_amount]')).toBe('455050');
    expect(corpo.get('line_items[0][quantity]')).toBe('2');
    expect(corpo.get('metadata[pedido_id]')).toBe('p1');
    expect(corpo.get('payment_intent_data[metadata][pedido_id]')).toBe('p1');
    expect(corpo.get('expires_at')).toBe(String(expiraEm.getTime() / 1000));
    expect(corpo.get('customer_email')).toBe('ana@a.com');

    // Só cartão: sem as opções do boleto
    const soCartao = buscarFalso(200, { id: 'cs_10', url: null });
    await new ClienteStripeHttp('sk_test_x', soCartao.buscar).criarCheckoutAvulso({
      dono: { tipo: 'inscricao_id', id: 'i1' },
      email: 'b@b.com',
      linhas: [{ nome: 'Curso', centavos: 10000, quantidade: 1 }],
      metodos: ['card'],
      expiraEm,
      diasDoBoleto: 3,
      sucesso: 'https://x',
      cancelado: 'https://y',
    });
    expect(String(soCartao.pedidos[0]?.init.body)).not.toContain('boleto');

    const sessao = buscarFalso(200, { id: 'cs_9', status: 'complete', payment_status: 'paid' });
    expect(
      await new ClienteStripeHttp('sk_test_x', sessao.buscar, 'https://s').lerSessaoDeCheckout('cs_9'),
    ).toMatchObject({
      payment_status: 'paid',
    });
    expect(sessao.pedidos[0]?.url).toBe('https://s/v1/checkout/sessions/cs_9');
    const sumiu = buscarFalso(404, { error: { type: 'invalid_request_error', code: 'resource_missing' } });
    expect(await new ClienteStripeHttp('sk_test_x', sumiu.buscar).lerSessaoDeCheckout('cs_x')).toBeNull();
  });

  it('a rede que cai vira ErroDaStripe com status 0', async () => {
    const quebrado = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(new ClienteStripeHttp('sk_test_x', quebrado).listarAssinaturas('cus_1')).rejects.toMatchObject({
      status: 0,
      tipo: 'conexao',
    });
  });

  it('o id de um campo que vem como texto ou como objeto expandido', () => {
    expect(idDe('sub_1')).toBe('sub_1');
    expect(idDe({ id: 'cus_1', object: 'customer' })).toBe('cus_1');
    expect(idDe(null)).toBeNull();
    expect(idDe({ object: 'x' })).toBeNull();
  });
});
