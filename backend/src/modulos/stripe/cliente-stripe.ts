// O cliente da API da Stripe: a porta (`ClienteStripe`, o que a API usa) e o
// adaptador HTTP (`ClienteStripeHttp`, fetch puro, sem o pacote `stripe`). Os
// testes trocam a porta por uma Stripe em memória (test/apoio/stripe.ts).
//
// A P5 usa os preços, os clientes, o Checkout da assinatura, o portal e as
// assinaturas; a P6, o Checkout avulso (a loja e os cursos) e a leitura da
// sessão dele (a rotina das inscrições pendentes).

/** Um item da assinatura: o preço (pelo lookup_key) e a quantidade */
export interface ItemDaAssinatura {
  id: string;
  quantity?: number | null;
  price: { id: string; lookup_key?: string | null };
  /** Desde a versão 2025-03-31 da API, o fim do período fica no item */
  current_period_end?: number | null;
}

/** A assinatura como a Stripe devolve (só os campos que a API lê) */
export interface AssinaturaStripe {
  id: string;
  customer: string | { id: string };
  status: string;
  metadata?: Record<string, string> | null;
  items: { data: ItemDaAssinatura[] };
  /** Nas versões antigas da API, o fim do período fica aqui */
  current_period_end?: number | null;
}

export interface PrecoStripe {
  id: string;
  lookup_key?: string | null;
}

export interface NovoPreco {
  lookup: string;
  nome: string;
  descricao: string;
  centavos: number;
}

export interface NovoCliente {
  nome: string;
  email: string | null;
  clinicaId: string;
}

export interface NovoCheckoutDeAssinatura {
  cliente: string;
  itens: Array<{ price: string; quantity: number }>;
  clinicaId: string;
  sucesso: string;
  cancelado: string;
}

/** O dono do pagamento avulso: vai no metadata da sessão e do pagamento, e é a chave da idempotência */
export interface DonoDoPagamento {
  tipo: 'pedido_id' | 'inscricao_id';
  id: string;
}

/** Uma linha do Checkout avulso: o preço da unidade em centavos (BRL) */
export interface LinhaDoCheckout {
  nome: string;
  descricao?: string;
  centavos: number;
  quantidade: number;
}

/** O Checkout avulso (`mode: 'payment'`) da loja e dos cursos (docs/desenho.md, 4, P5, "Métodos de pagamento") */
export interface NovoCheckoutAvulso {
  dono: DonoDoPagamento;
  email: string;
  linhas: LinhaDoCheckout[];
  /** STRIPE_METODOS_AVULSOS: card, pix, boleto */
  metodos: readonly string[];
  /** A sessão vence aqui (1 hora) */
  expiraEm: Date;
  /** O boleto vence em tantos dias (a vaga segura até o vencimento + 1 dia) */
  diasDoBoleto: number;
  sucesso: string;
  cancelado: string;
}

/** A sessão do Checkout como a Stripe devolve (só os campos que a API lê) */
export interface SessaoDeCheckout {
  id: string;
  url?: string | null;
  mode?: string | null;
  /** open | complete | expired */
  status?: string | null;
  /** paid | unpaid | no_payment_required */
  payment_status?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  metadata?: Record<string, string> | null;
}

/** A mudança num item: o `id` de um item que existe (quantidade ou remoção), ou o `price` de um novo */
export interface MudancaDeItem {
  id?: string;
  price?: string;
  quantity?: number;
  deleted?: boolean;
}

/** A Stripe respondeu com erro (ou não respondeu: status 0) */
export class ErroDaStripe extends Error {
  constructor(
    readonly status: number,
    readonly tipo: string,
    readonly codigo: string | null,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = 'ErroDaStripe';
  }
}

/**
 * A porta da Stripe. `ligado` diz se há chave: sem ela, as rotas de
 * pagamento respondem 503 antes de chamar qualquer coisa aqui.
 */
export abstract class ClienteStripe {
  abstract readonly ligado: boolean;
  /** O preço ativo com este lookup_key, ou null */
  abstract buscarPreco(lookup: string): Promise<PrecoStripe | null>;
  /** Cria o produto e o preço recorrente mensal em BRL, com o lookup_key */
  abstract criarPreco(novo: NovoPreco): Promise<PrecoStripe>;
  abstract criarCliente(novo: NovoCliente): Promise<{ id: string }>;
  abstract criarCheckoutDeAssinatura(novo: NovoCheckoutDeAssinatura): Promise<{ id: string; url: string | null }>;
  abstract criarPortal(cliente: string, retorno: string): Promise<{ url: string }>;
  /** A assinatura, ou null se a Stripe não a conhece */
  abstract lerAssinatura(id: string): Promise<AssinaturaStripe | null>;
  /** As assinaturas do cliente, em qualquer status, as mais novas primeiro */
  abstract listarAssinaturas(cliente: string): Promise<AssinaturaStripe[]>;
  /** Muda os itens, com cobrança proporcional (create_prorations) */
  abstract alterarAssinatura(id: string, itens: MudancaDeItem[]): Promise<AssinaturaStripe>;
  /** Cancela já; null se a Stripe não conhece a assinatura */
  abstract cancelarAssinatura(id: string): Promise<AssinaturaStripe | null>;
  /** O Checkout avulso (loja e cursos), com Idempotency-Key pelo dono */
  abstract criarCheckoutAvulso(novo: NovoCheckoutAvulso): Promise<{ id: string; url: string | null }>;
  /** A sessão do Checkout, ou null se a Stripe não a conhece */
  abstract lerSessaoDeCheckout(id: string): Promise<SessaoDeCheckout | null>;
}

export type ValorDoFormulario =
  string | number | boolean | null | undefined | ValorDoFormulario[] | { [chave: string]: ValorDoFormulario };

/**
 * O corpo `application/x-www-form-urlencoded` da Stripe: objeto vira
 * `a[b]=`, lista vira `a[0]=` (como o stripe-node, com os colchetes
 * literais); null e undefined ficam de fora.
 */
export function formulario(parametros: Record<string, ValorDoFormulario>): string {
  const partes: string[] = [];
  const somar = (chave: string, valor: ValorDoFormulario): void => {
    if (valor === undefined || valor === null) return;
    if (Array.isArray(valor)) {
      valor.forEach((item, i) => somar(`${chave}[${i}]`, item));
    } else if (typeof valor === 'object') {
      for (const [filho, item] of Object.entries(valor)) somar(`${chave}[${encodeURIComponent(filho)}]`, item);
    } else {
      partes.push(`${chave}=${encodeURIComponent(String(valor))}`);
    }
  };
  for (const [chave, valor] of Object.entries(parametros)) somar(encodeURIComponent(chave), valor);
  return partes.join('&');
}

interface CorpoDeErro {
  error?: { type?: string; code?: string; message?: string };
}

const BASE = 'https://api.stripe.com';
const TEMPO_LIMITE_MS = 20_000;

/**
 * A Stripe por HTTP, com a chave secreta no Bearer. Os POST que criam algo
 * levam Idempotency-Key: o mesmo pedido repetido (dois cliques, a transação
 * que caiu depois da chamada) devolve o mesmo objeto, sem duplicar.
 */
export class ClienteStripeHttp extends ClienteStripe {
  constructor(
    private readonly chave: string,
    private readonly buscar: typeof fetch = fetch,
    private readonly base: string = BASE,
  ) {
    super();
  }

  get ligado(): boolean {
    return this.chave !== '';
  }

  async buscarPreco(lookup: string): Promise<PrecoStripe | null> {
    const r = await this.chamar<{ data: PrecoStripe[] }>('GET', '/v1/prices', {
      lookup_keys: [lookup],
      active: true,
      limit: 1,
    });
    return r.data[0] ?? null;
  }

  async criarPreco(novo: NovoPreco): Promise<PrecoStripe> {
    const produto = await this.chamar<{ id: string }>(
      'POST',
      '/v1/products',
      { name: `PerFisio — ${novo.nome}`, description: novo.descricao },
      `perfisio-produto-${novo.lookup}`,
    );
    return this.chamar<PrecoStripe>(
      'POST',
      '/v1/prices',
      {
        product: produto.id,
        currency: 'brl',
        unit_amount: novo.centavos,
        recurring: { interval: 'month' },
        lookup_key: novo.lookup,
      },
      `perfisio-preco-${novo.lookup}`,
    );
  }

  criarCliente(novo: NovoCliente): Promise<{ id: string }> {
    return this.chamar(
      'POST',
      '/v1/customers',
      { name: novo.nome, email: novo.email, metadata: { clinica_id: novo.clinicaId } },
      `perfisio-cliente-${novo.clinicaId}`,
    );
  }

  criarCheckoutDeAssinatura(novo: NovoCheckoutDeAssinatura): Promise<{ id: string; url: string | null }> {
    return this.chamar('POST', '/v1/checkout/sessions', {
      mode: 'subscription',
      locale: 'pt-BR',
      allow_promotion_codes: true,
      customer: novo.cliente,
      client_reference_id: novo.clinicaId,
      payment_method_types: ['card'],
      line_items: novo.itens,
      metadata: { clinica_id: novo.clinicaId },
      subscription_data: { metadata: { clinica_id: novo.clinicaId } },
      success_url: novo.sucesso,
      cancel_url: novo.cancelado,
    });
  }

  criarPortal(cliente: string, retorno: string): Promise<{ url: string }> {
    return this.chamar('POST', '/v1/billing_portal/sessions', { customer: cliente, return_url: retorno });
  }

  async lerAssinatura(id: string): Promise<AssinaturaStripe | null> {
    return this.semAchar(() => this.chamar<AssinaturaStripe>('GET', `/v1/subscriptions/${encodeURIComponent(id)}`));
  }

  async listarAssinaturas(cliente: string): Promise<AssinaturaStripe[]> {
    const r = await this.chamar<{ data: AssinaturaStripe[] }>('GET', '/v1/subscriptions', {
      customer: cliente,
      status: 'all',
      limit: 10,
    });
    return r.data;
  }

  alterarAssinatura(id: string, itens: MudancaDeItem[]): Promise<AssinaturaStripe> {
    return this.chamar('POST', `/v1/subscriptions/${encodeURIComponent(id)}`, {
      items: itens.map((item) => ({ ...item })),
      proration_behavior: 'create_prorations',
    });
  }

  async cancelarAssinatura(id: string): Promise<AssinaturaStripe | null> {
    return this.semAchar(() => this.chamar<AssinaturaStripe>('DELETE', `/v1/subscriptions/${encodeURIComponent(id)}`));
  }

  criarCheckoutAvulso(novo: NovoCheckoutAvulso): Promise<{ id: string; url: string | null }> {
    const metadata = { [novo.dono.tipo]: novo.dono.id };
    return this.chamar(
      'POST',
      '/v1/checkout/sessions',
      {
        mode: 'payment',
        locale: 'pt-BR',
        customer_email: novo.email,
        payment_method_types: [...novo.metodos],
        ...(novo.metodos.includes('boleto')
          ? { payment_method_options: { boleto: { expires_after_days: novo.diasDoBoleto } } }
          : {}),
        line_items: novo.linhas.map((linha) => ({
          quantity: linha.quantidade,
          price_data: {
            currency: 'brl',
            unit_amount: linha.centavos,
            product_data: { name: linha.nome, ...(linha.descricao ? { description: linha.descricao } : {}) },
          },
        })),
        metadata,
        payment_intent_data: { metadata },
        expires_at: Math.floor(novo.expiraEm.getTime() / 1000),
        success_url: novo.sucesso,
        cancel_url: novo.cancelado,
      },
      `perfisio-checkout-${novo.dono.tipo}-${novo.dono.id}`,
    );
  }

  async lerSessaoDeCheckout(id: string): Promise<SessaoDeCheckout | null> {
    return this.semAchar(() => this.chamar<SessaoDeCheckout>('GET', `/v1/checkout/sessions/${encodeURIComponent(id)}`));
  }

  /** O 404 da Stripe (resource_missing) vira null */
  private async semAchar<T>(chamada: () => Promise<T>): Promise<T | null> {
    try {
      return await chamada();
    } catch (erro) {
      if (erro instanceof ErroDaStripe && erro.status === 404) return null;
      throw erro;
    }
  }

  private async chamar<T>(
    metodo: 'GET' | 'POST' | 'DELETE',
    caminho: string,
    parametros: Record<string, ValorDoFormulario> = {},
    chaveDeIdempotencia?: string,
  ): Promise<T> {
    if (!this.ligado) throw new ErroDaStripe(0, 'desligada', null, 'A Stripe não está configurada (STRIPE_SECRET_KEY)');
    const corpo = formulario(parametros);
    const comCorpo = metodo === 'POST';
    const url = `${this.base}${caminho}${!comCorpo && corpo ? `?${corpo}` : ''}`;
    let resposta: Response;
    try {
      resposta = await this.buscar(url, {
        method: metodo,
        headers: {
          Authorization: `Bearer ${this.chave}`,
          ...(comCorpo ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...(chaveDeIdempotencia ? { 'Idempotency-Key': chaveDeIdempotencia } : {}),
        },
        ...(comCorpo ? { body: corpo } : {}),
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      });
    } catch (erro) {
      throw new ErroDaStripe(0, 'conexao', null, `Sem resposta da Stripe: ${(erro as Error).message}`);
    }
    const json = (await resposta.json().catch(() => ({}))) as T & CorpoDeErro;
    if (!resposta.ok) {
      throw new ErroDaStripe(
        resposta.status,
        json.error?.type ?? 'api_error',
        json.error?.code ?? null,
        json.error?.message ?? `A Stripe respondeu ${resposta.status}`,
      );
    }
    return json;
  }
}

/** O id de um campo que a Stripe manda como id ou como objeto expandido */
export function idDe(valor: unknown): string | null {
  if (typeof valor === 'string') return valor;
  if (valor && typeof valor === 'object' && typeof (valor as { id?: unknown }).id === 'string') {
    return (valor as { id: string }).id;
  }
  return null;
}
