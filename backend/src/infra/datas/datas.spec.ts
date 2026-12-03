import { Calendario } from './calendario.js';
import { FUSO_PADRAO, hojeNoFuso } from './datas.js';
import { RelogioDeTeste } from './relogio.js';

describe('datas de negócio no fuso de Brasília', () => {
  it('depois das 21h em Brasília, o "hoje" de UTC já é amanhã; o de Brasília, não', () => {
    const noiteEmBrasilia = new Date('2026-10-02T23:30:00-03:00');
    expect(noiteEmBrasilia.toISOString().slice(0, 10)).toBe('2026-10-03');
    expect(hojeNoFuso(FUSO_PADRAO, noiteEmBrasilia)).toBe('2026-10-02');
  });

  it('o calendário pergunta ao relógio da API: parado no teste, o "hoje" é o do instante escolhido', () => {
    const relogio = new RelogioDeTeste();
    const calendario = new Calendario(relogio);
    relogio.fixar('2026-12-31T23:59:00-03:00');
    expect(calendario.hoje()).toBe('2026-12-31');
    relogio.avancar(60_000);
    expect(calendario.hoje()).toBe('2027-01-01');
    expect(calendario.agora().toISOString()).toBe('2027-01-01T03:00:00.000Z');
  });
});
