import { centavosDe, configuracaoDaLoja, contaDoPedido, emReais } from './conta-do-pedido.js';

describe('a conta do pedido da loja (L2 §4.1)', () => {
  it('sem desconto: o subtotal, o frete de R$ 29,90 abaixo de R$ 399 e o total', () => {
    const conta = contaDoPedido([{ precoCentavos: 8900, qtd: 2 }], 0);
    expect(conta).toMatchObject({ subtotal: 17800, desconto: 0, frete: 2990, total: 20790 });
    expect(conta.itens[0]?.unitarioCentavos).toBe(8900);
  });

  it('o desconto é por unidade, arredondado, e o total é o que a Stripe cobra (Σ unitário × qtd + frete)', () => {
    // 5% de R$ 129,99 = 123,4905 → R$ 123,49 a unidade; três unidades: 370,47
    const conta = contaDoPedido([{ precoCentavos: 12999, qtd: 3 }], 5);
    expect(conta.itens[0]?.unitarioCentavos).toBe(12349);
    expect(conta.subtotal).toBe(38997);
    expect(conta.desconto).toBe(38997 - 37047);
    expect(conta.frete).toBe(2990);
    const cobrado = conta.itens.reduce((s, i) => s + i.unitarioCentavos * i.qtd, 0) + conta.frete;
    expect(conta.total).toBe(cobrado);
    expect(conta.subtotal - conta.desconto + conta.frete).toBe(conta.total);
  });

  it('o frete é grátis a partir de R$ 399 já com o desconto (o subtotal cheio não basta)', () => {
    // R$ 400 cheio, R$ 380 com 5%: paga o frete
    expect(contaDoPedido([{ precoCentavos: 40000, qtd: 1 }], 5).frete).toBe(2990);
    expect(contaDoPedido([{ precoCentavos: 39900, qtd: 1 }], 0).frete).toBe(0);
    expect(contaDoPedido([{ precoCentavos: 42000, qtd: 1 }], 5)).toMatchObject({ frete: 0, total: 39900 });
  });

  it('os outros campos do item passam adiante', () => {
    const conta = contaDoPedido([{ precoCentavos: 100, qtd: 1, nome: 'Fita' }], 0);
    expect(conta.itens[0]?.nome).toBe('Fita');
  });

  it('o numeric do banco em centavos e de volta em reais; o `loja` = antigo', () => {
    expect(centavosDe('1290.10')).toBe(129010);
    expect(centavosDe('0.07')).toBe(7);
    expect(centavosDe(29.9)).toBe(2990);
    expect(emReais(122550)).toBe(1225.5);
    expect(configuracaoDaLoja(5)).toEqual({ desconto: 5, frete: 29.9, freteGratis: 399 });
  });
});
