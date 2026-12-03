import { ArmazenamentoEmMemoria } from './armazenamento.js';

// A URL falsa do armazenamento em memória diz o que o navegador faria com a de
// verdade: os testes de HTTP conferem disposição e tipo sem S3 (o adaptador S3
// tem o teste dele contra o SeaweedFS)
describe('URL assinada do armazenamento em memória', () => {
  const balde = new ArmazenamentoEmMemoria();

  it('sem opções: abre na aba (inline), com o tipo gravado', async () => {
    const url = new URL(await balde.urlAssinada('anexos/c/e.pdf', 120, 'exame.pdf'));
    expect(url.pathname).toBe('/anexos/c/e.pdf');
    expect(url.searchParams.get('expira')).toBe('120');
    expect(url.searchParams.get('nome')).toBe('exame.pdf');
    expect(url.searchParams.get('disposicao')).toBe('inline');
    expect(url.searchParams.has('tipo')).toBe(false);
    expect(new URL(await balde.urlAssinada('gravacoes/c/g.webm', 180)).searchParams.get('disposicao')).toBe('inline');
  });

  it('attachment e o tipo imposto, quando pedidos', async () => {
    const tipo = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const url = new URL(
      await balde.urlAssinada('documentos/c/d.xlsx', 120, 'Relatório.xlsx', { disposicao: 'attachment', tipo }),
    );
    expect(url.searchParams.get('disposicao')).toBe('attachment');
    expect(url.searchParams.get('tipo')).toBe(tipo);
    expect(url.searchParams.get('nome')).toBe('Relatório.xlsx');
    expect(
      new URL(await balde.urlAssinada('x', 60, undefined, { disposicao: 'attachment' })).searchParams.get('disposicao'),
    ).toBe('attachment');
  });
});
