import { dataPorExtenso, diaDaSemana, emUtcDoIcs, momentoSP, problemaDoHorario, somarDias } from './agenda.js';

const MARI = {
  artigo: 'a',
  dias: [1, 2, 3, 4, 5],
  horas: ['09:00', '09:30', '14:00', '17:30'],
  antecedencia: 3,
  janela: 60,
};

describe('a agenda de quem apresenta, no fuso de São Paulo (R25)', () => {
  // Quinta, 10/12/2026, 22:30 em Brasília = sexta 01:30 UTC
  const QUINTA_NOITE = new Date('2026-12-11T01:30:00Z');

  it('o "agora" é o de São Paulo, não o de UTC', () => {
    expect(momentoSP(QUINTA_NOITE)).toEqual({ data: '2026-12-10', hora: '22:30', carimbo: '2026-12-10 22:30' });
    expect(momentoSP(QUINTA_NOITE, 3).carimbo).toBe('2026-12-11 01:30');
    expect(diaDaSemana('2026-12-10')).toBe(4);
    expect(somarDias('2026-12-31', 1)).toBe('2027-01-01');
    expect(dataPorExtenso('2026-12-10')).toBe('quinta-feira, 10 de dezembro');
  });

  it('às 22:30 de quinta em Brasília, sexta às 09:00 vale (10h30 de antecedência); quinta 17:30 já passou', () => {
    expect(problemaDoHorario(MARI, '2026-12-11', '09:00', QUINTA_NOITE)).toBeNull();
    expect(problemaDoHorario(MARI, '2026-12-10', '17:30', QUINTA_NOITE)).toMatch(/antecedência/);
  });

  it('a antecedência mínima conta em horas: com 3 h, às 06:30 de sexta o das 09:00 não vale e o das 09:30 vale', () => {
    const sextaCedo = new Date('2026-12-11T09:30:00Z'); // 06:30 em Brasília
    expect(problemaDoHorario(MARI, '2026-12-11', '09:00', sextaCedo)).toMatch(/3h de antecedência/);
    expect(problemaDoHorario(MARI, '2026-12-11', '09:30', sextaCedo)).toBeNull();
  });

  it('o fim de semana, o horário fora da lista e a data além da janela (contada do dia de São Paulo)', () => {
    expect(problemaDoHorario(MARI, '2026-12-12', '09:00', QUINTA_NOITE)).toBe('Ela não atende nesse dia da semana');
    expect(problemaDoHorario({ ...MARI, artigo: 'o' }, '2026-12-13', '09:00', QUINTA_NOITE)).toBe(
      'Ele não atende nesse dia da semana',
    );
    expect(problemaDoHorario(MARI, '2026-12-11', '10:00', QUINTA_NOITE)).toBe('Escolha um horário da agenda');
    expect(problemaDoHorario(MARI, '11/12/2026', '09:00', QUINTA_NOITE)).toBe('Escolha um horário da agenda');
    // 10/12 + 60 dias = 08/02/2027 (segunda): vale; 09/02 não
    expect(problemaDoHorario(MARI, '2027-02-08', '09:00', QUINTA_NOITE)).toBeNull();
    expect(problemaDoHorario(MARI, '2027-02-09', '09:00', QUINTA_NOITE)).toMatch(/não está aberta/);
  });

  it('o .ics em UTC: 09:00 de Brasília são 12:00Z, e o fim soma a duração', () => {
    expect(emUtcDoIcs('2026-12-11', '09:00')).toBe('20261211T120000Z');
    expect(emUtcDoIcs('2026-12-11', '23:30', 30)).toBe('20261212T030000Z');
  });
});
