// A agenda de quem apresenta (horarioValido e momentoSP do antigo, S:3562–3582
// e o `main` 4c6e479): dias da semana e horários fixos de cada apresentador,
// com antecedência mínima e janela, tudo no fuso de São Paulo pelo relógio da
// API (R25). Funções puras: o serviço passa o "agora".

export const FUSO_DA_AGENDA = 'America/Sao_Paulo';

/** O que a regra precisa do apresentador */
export interface RegrasDaAgenda {
  artigo: string;
  dias: readonly number[];
  horas: readonly string[];
  antecedencia: number;
  janela: number;
}

/** "Agora" em São Paulo (mais um deslocamento em horas), como 'AAAA-MM-DD' e 'HH:MM' */
export function momentoSP(agora: Date, deslocamentoHoras = 0): { data: string; hora: string; carimbo: string } {
  const formato = new Intl.DateTimeFormat('sv-SE', {
    timeZone: FUSO_DA_AGENDA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const [data = '', hora = ''] = formato.format(new Date(agora.getTime() + deslocamentoHoras * 3_600_000)).split(' ');
  return { data, hora: hora.slice(0, 5), carimbo: `${data} ${hora.slice(0, 5)}` };
}

/** O dia da semana de 'AAAA-MM-DD' (0 = domingo), sem depender do fuso */
export function diaDaSemana(data: string): number {
  return new Date(`${data}T12:00:00Z`).getUTCDay();
}

/** 'AAAA-MM-DD' mais n dias, no calendário */
export function somarDias(data: string, dias: number): string {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** "quinta-feira, 10 de dezembro" (S:3570) */
export function dataPorExtenso(data: string): string {
  return new Date(`${data}T12:00:00Z`).toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
}

/**
 * O problema do horário pedido, ou null: um horário da lista, num dia em que
 * a pessoa atende, com a antecedência mínima e dentro da janela, tudo pelo
 * relógio de São Paulo (o antigo contava a janela em UTC).
 */
export function problemaDoHorario(ap: RegrasDaAgenda, data: string, hora: string, agora: Date): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !ap.horas.includes(hora)) return 'Escolha um horário da agenda';
  if (!ap.dias.includes(diaDaSemana(data)))
    return `${ap.artigo === 'o' ? 'Ele' : 'Ela'} não atende nesse dia da semana`;
  if (`${data} ${hora}` < momentoSP(agora, ap.antecedencia).carimbo) {
    return `Escolha um horário com pelo menos ${ap.antecedencia}h de antecedência`;
  }
  if (data > somarDias(momentoSP(agora).data, ap.janela)) return 'A agenda ainda não está aberta para essa data';
  return null;
}

/**
 * O instante em UTC do horário de São Paulo, no formato compacto do .ics
 * ('20261210T120000Z'), mais `minutos`. Brasília está em UTC-3 o ano todo
 * desde 2019 (o antigo também fixava -03:00).
 */
export function emUtcDoIcs(data: string, hora: string, minutos = 0): string {
  return new Date(new Date(`${data}T${hora}:00-03:00`).getTime() + minutos * 60_000)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}
