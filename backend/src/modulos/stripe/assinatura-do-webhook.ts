import { createHmac, timingSafeEqual } from 'node:crypto';

// A assinatura do webhook da Stripe, conferida com node:crypto (sem o pacote
// `stripe`), pelo esquema documentado da Stripe: o cabeçalho
// `Stripe-Signature: t=<segundos>,v1=<hex>[,v1=<hex>...]` e o HMAC-SHA256,
// com o segredo do endpoint (whsec_…) como chave, de `<t>.<corpo cru>`.
// O corpo é o de bytes que chegou, antes de qualquer JSON.parse: reformatar
// o JSON muda o HMAC.

/** Quanto tempo depois de assinado o evento ainda vale: a janela de repetição (o padrão da Stripe) */
export const TOLERANCIA_DO_WEBHOOK_S = 300;

const HEX_DO_HMAC = /^[0-9a-f]{64}$/;

export interface CabecalhoDaAssinatura {
  t: number;
  v1: string[];
}

/** Lê o Stripe-Signature; null se não tiver o carimbo `t` inteiro e pelo menos um `v1` */
export function lerCabecalho(cabecalho: string | undefined): CabecalhoDaAssinatura | null {
  if (!cabecalho || cabecalho.length > 4096) return null;
  let t: number | null = null;
  const v1: string[] = [];
  for (const parte of cabecalho.split(',')) {
    const igual = parte.indexOf('=');
    if (igual < 0) continue;
    const chave = parte.slice(0, igual).trim();
    const valor = parte.slice(igual + 1).trim();
    if (chave === 't' && /^\d{1,12}$/.test(valor)) t = Number(valor);
    if (chave === 'v1' && HEX_DO_HMAC.test(valor)) v1.push(valor);
  }
  return t !== null && v1.length > 0 ? { t, v1 } : null;
}

/** O HMAC que a Stripe manda no `v1`, para o corpo e o carimbo dados */
export function assinaturaEsperada(corpo: Buffer, t: number, segredo: string): string {
  return createHmac('sha256', segredo).update(`${t}.`, 'utf8').update(corpo).digest('hex');
}

/**
 * O corpo veio da Stripe, assinado com o segredo, há no máximo `tolerancia`
 * segundos? Sem cabeçalho, com HMAC que não confere ou com o carimbo velho
 * (um evento gravado e reenviado depois), não. A comparação é em tempo
 * constante.
 */
export function conferirAssinaturaDoWebhook(
  corpo: Buffer,
  cabecalho: string | undefined,
  segredo: string,
  agora: Date,
  tolerancia = TOLERANCIA_DO_WEBHOOK_S,
): boolean {
  if (!segredo) return false;
  const lido = lerCabecalho(cabecalho);
  if (!lido) return false;
  const esperada = Buffer.from(assinaturaEsperada(corpo, lido.t, segredo), 'hex');
  const confere = lido.v1.some((v1) => timingSafeEqual(Buffer.from(v1, 'hex'), esperada));
  if (!confere) return false;
  // Como o stripe-node: só o velho demais é recusado (o relógio da Stripe adiantado não derruba o evento)
  return Math.floor(agora.getTime() / 1000) - lido.t <= tolerancia;
}

/** O cabeçalho Stripe-Signature de um corpo, como a Stripe o monta (os testes e o `stripe trigger` local) */
export function assinarComoAStripe(corpo: Buffer | string, segredo: string, agora: Date): string {
  const t = Math.floor(agora.getTime() / 1000);
  const bytes = typeof corpo === 'string' ? Buffer.from(corpo, 'utf8') : corpo;
  return `t=${t},v1=${assinaturaEsperada(bytes, t, segredo)}`;
}
