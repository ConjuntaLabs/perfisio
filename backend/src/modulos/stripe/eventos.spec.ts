import { escolherAssinatura } from './assinaturas.service.js';
import type { AssinaturaStripe } from './cliente-stripe.js';
import { combinarDesfechos, lerEvento } from './eventos.js';
import { catalogo, mensalidade } from './planos.js';

describe('o desfecho de um evento com vários tratadores (a P6 registra no mesmo tipo)', () => {
  it('sem tratador que se ocupe dele, ignorado; a divergência vence o processado, que vence o ignorado', () => {
    expect(combinarDesfechos([])).toEqual({ resultado: 'ignorado', detalhes: { motivo: 'sem_tratador' } });
    expect(combinarDesfechos([undefined, undefined])).toEqual({
      resultado: 'ignorado',
      detalhes: { motivo: 'sem_tratador' },
    });
    expect(
      combinarDesfechos([
        { resultado: 'processado', detalhes: { assinatura: 'sub_1' } },
        undefined,
        { resultado: 'ignorado', detalhes: { motivo: 'outro' } },
      ]),
    ).toEqual({ resultado: 'processado', detalhes: { assinatura: 'sub_1', motivo: 'outro' } });
    expect(
      combinarDesfechos([{ resultado: 'processado' }, { resultado: 'divergente', detalhes: { motivo: 'valor' } }])
        .resultado,
    ).toBe('divergente');
  });
});

describe('o corpo do webhook como evento', () => {
  const corpo = (valor: unknown) => Buffer.from(JSON.stringify(valor), 'utf8');

  it('lê o evento da Stripe e só os campos que a API usa', () => {
    expect(
      lerEvento(
        corpo({
          id: 'evt_1A',
          type: 'invoice.payment_failed',
          created: 1700000000,
          livemode: false,
          data: { object: { id: 'in_1' } },
          extra: 1,
        }),
      ),
    ).toEqual({
      id: 'evt_1A',
      type: 'invoice.payment_failed',
      created: 1700000000,
      livemode: false,
      data: { object: { id: 'in_1' } },
    });
  });

  it('recusa o que não tem a forma de um evento', () => {
    const bom = { id: 'evt_1', type: 'a.b', created: 1, data: { object: {} } };
    expect(lerEvento(Buffer.from('não é json'))).toBeNull();
    expect(lerEvento(corpo(null))).toBeNull();
    expect(lerEvento(corpo({ ...bom, id: 'in_1' }))).toBeNull();
    expect(lerEvento(corpo({ ...bom, type: 'A.B; drop' }))).toBeNull();
    expect(lerEvento(corpo({ ...bom, created: '1' }))).toBeNull();
    expect(lerEvento(corpo({ ...bom, data: { object: [] } }))).toBeNull();
    expect(lerEvento(corpo({ ...bom, data: {} }))).toBeNull();
    expect(lerEvento(corpo(bom))).not.toBeNull();
  });
});

describe('o catálogo e a assinatura escolhida', () => {
  it('o catálogo público na ordem do antigo, e a mensalidade em reais', () => {
    expect(catalogo().map((p) => [p.chave, p.centavos])).toEqual([
      ['fisio', 4000],
      ['social', 14900],
      ['cursos', 9900],
    ]);
    expect(mensalidade(3, true, true)).toBe(368);
    expect(mensalidade(1, false, false)).toBe(40);
  });

  it('a viva que está gravada; senão outra viva; senão a mais nova', () => {
    const sub = (id: string, status: string): AssinaturaStripe => ({
      id,
      status,
      customer: 'cus_1',
      items: { data: [] },
    });
    const lista = [sub('sub_3', 'canceled'), sub('sub_2', 'active'), sub('sub_1', 'past_due')];
    expect(escolherAssinatura(lista, 'sub_1')?.id).toBe('sub_1');
    expect(escolherAssinatura(lista, 'sub_9')?.id).toBe('sub_2');
    expect(escolherAssinatura([sub('sub_3', 'canceled'), sub('sub_4', 'unpaid')], null)?.id).toBe('sub_3');
    expect(escolherAssinatura([], null)).toBeUndefined();
  });
});
