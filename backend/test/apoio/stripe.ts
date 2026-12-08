import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import {
  ClienteStripe,
  ErroDaStripe,
  type AssinaturaStripe,
  type MudancaDeItem,
  type NovoCheckoutAvulso,
  type NovoCheckoutDeAssinatura,
  type NovoCliente,
  type NovoPreco,
  type PrecoStripe,
  type SessaoDeCheckout,
} from '../../src/modulos/stripe/cliente-stripe.js';
import { assinarComoAStripe } from '../../src/modulos/stripe/assinatura-do-webhook.js';
import { PLANOS, type ChaveDoPlano } from '../../src/modulos/stripe/planos.js';
import { SEGREDO_DO_WEBHOOK_DE_TESTE } from './app.js';

// A Stripe dos testes: em memória, com o que a P5 chama (preços, clientes,
// Checkout, portal, assinaturas) e a P6 (o Checkout avulso e a sessão dele),
// o registro das chamadas e as falhas sob encomenda. E os eventos do
// webhook, assinados como a Stripe assina.

type Metodo = keyof Omit<ClienteStripe, 'ligado'>;

export class StripeDeTeste extends ClienteStripe {
  ligado = true;
  readonly chamadas: Metodo[] = [];
  readonly clientes = new Map<string, NovoCliente>();
  readonly precos = new Map<string, PrecoStripe>();
  readonly checkouts: Array<NovoCheckoutDeAssinatura & { id: string }> = [];
  readonly portais: Array<{ cliente: string; retorno: string }> = [];
  readonly assinaturas = new Map<string, AssinaturaStripe>();
  /** Os Checkouts avulsos abertos (a loja e os cursos), na ordem */
  readonly avulsos: Array<NovoCheckoutAvulso & { id: string; url: string }> = [];
  readonly sessoes = new Map<string, SessaoDeCheckout>();
  private readonly falhas = new Set<Metodo>();
  private sequencia = 0;

  /** As próximas chamadas a `metodo` falham (500 da Stripe), até `consertar` */
  falhar(metodo: Metodo): void {
    this.falhas.add(metodo);
  }

  consertar(): void {
    this.falhas.clear();
  }

  /** Zera tudo entre os casos */
  limpar(): void {
    this.ligado = true;
    this.chamadas.length = 0;
    this.clientes.clear();
    this.precos.clear();
    this.checkouts.length = 0;
    this.portais.length = 0;
    this.assinaturas.clear();
    this.avulsos.length = 0;
    this.sessoes.clear();
    this.falhas.clear();
  }

  /** O último Checkout avulso aberto */
  ultimoAvulso(): NovoCheckoutAvulso & { id: string; url: string } {
    const ultimo = this.avulsos.at(-1);
    if (!ultimo) throw new Error('nenhum Checkout avulso aberto');
    return ultimo;
  }

  /** A sessão avulsa como o objeto do evento do webhook, com o que o caso mudar */
  sessao(id: string, mudancas: Partial<SessaoDeCheckout> = {}): Record<string, unknown> {
    const sessao = this.sessoes.get(id);
    if (!sessao) throw new Error(`sessão ${id} não existe`);
    Object.assign(sessao, mudancas);
    return { object: 'checkout.session', ...structuredClone(sessao) };
  }

  /** Um cliente que já existe na Stripe */
  novoCliente(clinicaId: string): string {
    const id = `cus_teste${++this.sequencia}`;
    this.clientes.set(id, { nome: 'Clínica', email: null, clinicaId });
    return id;
  }

  /** Uma assinatura que já existe na Stripe, com os itens dos planos */
  novaAssinatura(dados: {
    cliente: string;
    clinicaId?: string | null;
    status?: string;
    licencas?: number;
    social?: boolean;
    cursos?: boolean;
    fim?: Date;
  }): AssinaturaStripe {
    const id = `sub_teste${++this.sequencia}`;
    const fim = Math.floor((dados.fim ?? new Date('2027-01-10T12:00:00Z')).getTime() / 1000);
    const item = (chave: ChaveDoPlano, quantidade: number) => ({
      id: `si_teste${++this.sequencia}`,
      quantity: quantidade,
      price: { id: `price_${PLANOS[chave].lookup}`, lookup_key: PLANOS[chave].lookup },
      current_period_end: fim,
    });
    const sub: AssinaturaStripe = {
      id,
      customer: dados.cliente,
      status: dados.status ?? 'active',
      metadata: dados.clinicaId ? { clinica_id: dados.clinicaId } : {},
      items: {
        data: [
          item('fisio', dados.licencas ?? 1),
          ...(dados.social ? [item('social', 1)] : []),
          ...(dados.cursos ? [item('cursos', 1)] : []),
        ],
      },
    };
    this.assinaturas.set(id, sub);
    return structuredClone(sub);
  }

  async buscarPreco(lookup: string): Promise<PrecoStripe | null> {
    this.registrar('buscarPreco');
    return this.precos.get(lookup) ?? null;
  }

  async criarPreco(novo: NovoPreco): Promise<PrecoStripe> {
    this.registrar('criarPreco');
    const preco = { id: `price_${novo.lookup}`, lookup_key: novo.lookup };
    this.precos.set(novo.lookup, preco);
    return preco;
  }

  /** Como a Idempotency-Key por clínica: o mesmo pedido devolve o mesmo cliente */
  async criarCliente(novo: NovoCliente): Promise<{ id: string }> {
    this.registrar('criarCliente');
    for (const [id, cliente] of this.clientes) if (cliente.clinicaId === novo.clinicaId) return { id };
    const id = `cus_teste${++this.sequencia}`;
    this.clientes.set(id, novo);
    return { id };
  }

  async criarCheckoutDeAssinatura(novo: NovoCheckoutDeAssinatura): Promise<{ id: string; url: string | null }> {
    this.registrar('criarCheckoutDeAssinatura');
    const id = `cs_teste${++this.sequencia}`;
    this.checkouts.push({ ...novo, id });
    return { id, url: `https://checkout.stripe.test/${id}` };
  }

  async criarPortal(cliente: string, retorno: string): Promise<{ url: string }> {
    this.registrar('criarPortal');
    this.portais.push({ cliente, retorno });
    return { url: `https://billing.stripe.test/${cliente}` };
  }

  async lerAssinatura(id: string): Promise<AssinaturaStripe | null> {
    this.registrar('lerAssinatura');
    const sub = this.assinaturas.get(id);
    return sub ? structuredClone(sub) : null;
  }

  async listarAssinaturas(cliente: string): Promise<AssinaturaStripe[]> {
    this.registrar('listarAssinaturas');
    return [...this.assinaturas.values()]
      .filter((s) => s.customer === cliente)
      .reverse()
      .map((s) => structuredClone(s));
  }

  async alterarAssinatura(id: string, itens: MudancaDeItem[]): Promise<AssinaturaStripe> {
    this.registrar('alterarAssinatura');
    const sub = this.assinaturas.get(id);
    if (!sub) throw new ErroDaStripe(404, 'invalid_request_error', 'resource_missing', 'No such subscription');
    for (const mudanca of itens) {
      if (mudanca.id && mudanca.deleted) {
        sub.items.data = sub.items.data.filter((item) => item.id !== mudanca.id);
      } else if (mudanca.id) {
        const item = sub.items.data.find((i) => i.id === mudanca.id);
        if (item && mudanca.quantity !== undefined) item.quantity = mudanca.quantity;
      } else if (mudanca.price) {
        const lookup = mudanca.price.replace(/^price_/, '');
        sub.items.data.push({
          id: `si_teste${++this.sequencia}`,
          quantity: mudanca.quantity ?? 1,
          price: { id: mudanca.price, lookup_key: lookup },
          current_period_end: sub.items.data[0]?.current_period_end ?? null,
        });
      }
    }
    return structuredClone(sub);
  }

  async cancelarAssinatura(id: string): Promise<AssinaturaStripe | null> {
    this.registrar('cancelarAssinatura');
    const sub = this.assinaturas.get(id);
    if (!sub) return null;
    sub.status = 'canceled';
    return structuredClone(sub);
  }

  async criarCheckoutAvulso(novo: NovoCheckoutAvulso): Promise<{ id: string; url: string | null }> {
    this.registrar('criarCheckoutAvulso');
    const id = `cs_teste${++this.sequencia}`;
    const url = `https://checkout.stripe.test/${id}`;
    this.avulsos.push({ ...novo, id, url });
    this.sessoes.set(id, {
      id,
      url,
      mode: 'payment',
      status: 'open',
      payment_status: 'unpaid',
      amount_total: novo.linhas.reduce((soma, l) => soma + l.centavos * l.quantidade, 0),
      currency: 'brl',
      metadata: { [novo.dono.tipo]: novo.dono.id },
    });
    return { id, url };
  }

  async lerSessaoDeCheckout(id: string): Promise<SessaoDeCheckout | null> {
    this.registrar('lerSessaoDeCheckout');
    const sessao = this.sessoes.get(id);
    return sessao ? structuredClone(sessao) : null;
  }

  private registrar(metodo: Metodo): void {
    this.chamadas.push(metodo);
    if (this.falhas.has(metodo)) throw new ErroDaStripe(500, 'api_error', null, `falha de teste em ${metodo}`);
  }
}

let eventos = 0;

/** Um evento da Stripe, como o corpo do webhook */
export function evento(
  tipo: string,
  objeto: Record<string, unknown>,
  dados: { id?: string; criado?: Date } = {},
): {
  id: string;
  corpo: string;
} {
  const id = dados.id ?? `evt_teste${Date.now().toString(36)}${++eventos}`;
  const corpo = JSON.stringify({
    id,
    object: 'event',
    type: tipo,
    created: Math.floor((dados.criado ?? new Date()).getTime() / 1000),
    livemode: false,
    data: { object: objeto },
  });
  return { id, corpo };
}

/** POST /api/stripe/webhook com o corpo cru e a assinatura da Stripe (ou o cabeçalho dado) */
export function postarEvento(
  app: NestExpressApplication,
  corpo: string,
  opcoes: { segredo?: string; agora?: Date; cabecalho?: string | null; caminho?: string } = {},
): request.Test {
  const cabecalho =
    opcoes.cabecalho === undefined
      ? assinarComoAStripe(corpo, opcoes.segredo ?? SEGREDO_DO_WEBHOOK_DE_TESTE, opcoes.agora ?? new Date())
      : opcoes.cabecalho;
  const pedido = request(app.getHttpServer())
    .post(opcoes.caminho ?? '/api/stripe/webhook')
    .set('Content-Type', 'application/json; charset=utf-8');
  if (cabecalho !== null) pedido.set('Stripe-Signature', cabecalho);
  return pedido.send(corpo);
}
