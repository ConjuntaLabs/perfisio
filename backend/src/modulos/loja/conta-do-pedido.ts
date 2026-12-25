// A conta do pedido da loja (contaDoPedido, S:2702; docs/desenho.md, 4, P6,
// rota 4). Tudo em centavos inteiros: dinheiro não passa por ponto flutuante.
//
// O desconto de quem usa o sistema é por unidade, arredondado ao centavo, e
// o `total` é a soma dos preços com desconto vezes a quantidade, mais o
// frete: é exatamente o que a Stripe cobra (no antigo, o total gravado e o
// cobrado podiam diferir alguns centavos, L2 §4.1).

/** O frete fixo e o mínimo para o frete grátis (S:2477), em centavos */
export const FRETE_CENTAVOS = 2990;
export const FRETE_GRATIS_A_PARTIR_CENTAVOS = 39900;

/** O `loja` das respostas (= antigo: o desconto em %, o frete e o mínimo do grátis em reais) */
export interface ConfiguracaoDaLoja {
  desconto: number;
  frete: number;
  freteGratis: number;
}

export function configuracaoDaLoja(descontoPct: number): ConfiguracaoDaLoja {
  return { desconto: descontoPct, frete: FRETE_CENTAVOS / 100, freteGratis: FRETE_GRATIS_A_PARTIR_CENTAVOS / 100 };
}

/** O `numeric` do banco ("1290.00") em centavos */
export function centavosDe(valor: string | number): number {
  return Math.round(Number(valor) * 100);
}

/** Centavos em reais, como número (o antigo devolvia `float8`: 1225.5) */
export function emReais(centavos: number): number {
  return centavos / 100;
}

export interface ItemParaContar {
  /** O preço cheio da unidade, do banco */
  precoCentavos: number;
  qtd: number;
}

export interface ItemContado extends ItemParaContar {
  /** O preço da unidade com o desconto (o que vai para pedido_itens.preco e para a Stripe) */
  unitarioCentavos: number;
}

export interface ContaDoPedido<T extends ItemParaContar> {
  itens: Array<T & ItemContado>;
  subtotal: number;
  desconto: number;
  frete: number;
  total: number;
}

/**
 * A conta, em centavos: o subtotal pelo preço cheio, o desconto (a
 * diferença para a soma com o desconto por unidade), o frete (grátis a
 * partir de R$ 399 já com o desconto) e o total.
 */
export function contaDoPedido<T extends ItemParaContar>(itens: readonly T[], descontoPct: number): ContaDoPedido<T> {
  const contados = itens.map((item) => ({
    ...item,
    unitarioCentavos: Math.round((item.precoCentavos * (100 - descontoPct)) / 100),
  }));
  const subtotal = contados.reduce((soma, i) => soma + i.precoCentavos * i.qtd, 0);
  const comDesconto = contados.reduce((soma, i) => soma + i.unitarioCentavos * i.qtd, 0);
  const frete = contados.length === 0 || comDesconto >= FRETE_GRATIS_A_PARTIR_CENTAVOS ? 0 : FRETE_CENTAVOS;
  return { itens: contados, subtotal, desconto: subtotal - comDesconto, frete, total: comDesconto + frete };
}
