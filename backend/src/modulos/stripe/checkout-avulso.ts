import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import type { DonoDoPagamento, LinhaDoCheckout, SessaoDeCheckout } from './cliente-stripe.js';
import type { EventoDaStripe } from './eventos.js';
import { StripeService } from './stripe.service.js';

// O pagamento avulso da loja e dos cursos (docs/desenho.md, 4, P5, "Tratadores
// da loja e dos cursos" e "Métodos de pagamento"): o Checkout `mode:
// 'payment'` com os métodos de STRIPE_METODOS_AVULSOS e 1 hora de prazo, e o
// que os tratadores do webhook dividem (o desfecho do evento e a conferência
// do valor, da moeda e da sessão, L2-4 e L2-11).

/** Os eventos do Checkout avulso que a loja e os cursos tratam (os que cadastrar no endpoint do webhook) */
export const EVENTOS_DO_CHECKOUT_AVULSO = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
] as const;

/** A sessão do Checkout vence em 1 hora (a vaga da inscrição fica segura até aqui) */
export const VALIDADE_DO_CHECKOUT_MS = 60 * 60_000;
/** O boleto vence em 3 dias; a vaga fica segura até o vencimento + 1 dia */
export const DIAS_DO_BOLETO = 3;
export const SEGURA_COM_BOLETO_MS = (DIAS_DO_BOLETO + 1) * 86_400_000;

/**
 * O que o evento diz do pagamento: `pago` (o cartão, ou o Pix e o boleto
 * compensados), `aguardando` (o Pix ou o boleto emitido, ainda sem pagar),
 * `falhou` (o Pix ou o boleto que venceu sem pagar), `expirou` (a sessão
 * venceu sem ninguém concluir).
 */
export type SituacaoDoCheckout = 'pago' | 'aguardando' | 'falhou' | 'expirou' | 'outro';

export function situacaoDoCheckout(tipo: string, sessao: SessaoDeCheckout): SituacaoDoCheckout {
  switch (tipo) {
    case 'checkout.session.completed':
      if (sessao.payment_status === 'paid') return 'pago';
      return sessao.payment_status === 'unpaid' ? 'aguardando' : 'outro';
    case 'checkout.session.async_payment_succeeded':
      return 'pago';
    case 'checkout.session.async_payment_failed':
      return 'falhou';
    case 'checkout.session.expired':
      return 'expirou';
    default:
      return 'outro';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A sessão do evento, quando é um Checkout avulso com o dono deste tipo no
 * metadata (`pedido_id` ou `inscricao_id`); senão null (o evento não é com
 * este tratador: o da assinatura, o do outro módulo).
 */
export function sessaoDoDono(
  evento: EventoDaStripe,
  tipo: DonoDoPagamento['tipo'],
): { sessao: SessaoDeCheckout; donoId: string } | null {
  const sessao = evento.data.object as unknown as SessaoDeCheckout;
  if (sessao.mode !== 'payment' || typeof sessao.id !== 'string') return null;
  const donoId = sessao.metadata?.[tipo];
  if (typeof donoId !== 'string') return null;
  // O metadata que não é um uuid não aponta nada daqui: quem trata responde divergente
  return { sessao, donoId: UUID.test(donoId) ? donoId.toLowerCase() : donoId };
}

/** O dono do metadata tem a forma de um id daqui? */
export function donoValido(donoId: string): boolean {
  return UUID.test(donoId);
}

/**
 * Por que o pagamento não confere com o que foi gravado (null = confere): a
 * sessão tem de ser a gravada (`stripe_sessao_id`), a moeda o real, e o valor
 * cobrado o `valor_centavos` (L2-4). Um evento assim nunca confirma nada.
 */
export function divergenciaDoPagamento(
  sessao: SessaoDeCheckout,
  esperado: { sessaoId: string | null; centavos: number | null },
): string | null {
  if (!esperado.sessaoId || sessao.id !== esperado.sessaoId) return 'sessao_nao_confere';
  if (sessao.currency !== 'brl') return 'moeda_nao_confere';
  if (typeof sessao.amount_total !== 'number' || sessao.amount_total !== esperado.centavos) return 'valor_nao_confere';
  return null;
}

/**
 * Abre o Checkout avulso. Sem a Stripe (o desenvolvimento e a homologação sem
 * conta; a produção não sobe sem ela), ou com a Stripe fora do ar, devolve
 * null: o pedido e a inscrição ficam gravados para a confirmação à mão, como
 * o antigo (a falha da Stripe deixava o pedido `novo`), e o motivo vai para o
 * log.
 */
@Injectable()
export class CheckoutAvulso {
  constructor(
    private readonly stripe: StripeService,
    private readonly relogio: Relogio,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('CheckoutAvulso');
  }

  ligado(): boolean {
    return this.stripe.ligada();
  }

  async abrir(novo: {
    dono: DonoDoPagamento;
    email: string;
    linhas: LinhaDoCheckout[];
    sucesso: string;
    cancelado: string;
  }): Promise<{ id: string; url: string; expiraEm: Date } | null> {
    if (!this.stripe.ligada()) return null;
    const expiraEm = new Date(this.relogio.agora().getTime() + VALIDADE_DO_CHECKOUT_MS);
    try {
      const sessao = await this.stripe.criarCheckoutAvulso({
        ...novo,
        metodos: this.config.STRIPE_METODOS_AVULSOS,
        expiraEm,
        diasDoBoleto: DIAS_DO_BOLETO,
      });
      if (!sessao.url) {
        this.logger.warn({ dono: novo.dono.tipo, sessao: sessao.id }, 'O Checkout avulso veio sem URL');
        return null;
      }
      return { id: sessao.id, url: sessao.url, expiraEm };
    } catch (erro) {
      if (!(erro instanceof ErroDeNegocio)) throw erro;
      this.logger.warn(
        { dono: novo.dono.tipo, codigo: erro.codigo },
        'O Checkout avulso falhou: fica para a confirmação à mão',
      );
      return null;
    }
  }
}
