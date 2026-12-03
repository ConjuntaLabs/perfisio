// Data de negócio ("hoje", vencimento, sessão do dia) é no fuso de Brasília,
// nunca em UTC: depois das 21h em Brasília, o "hoje" de UTC já é amanhã.
// Todas as clínicas estão no horário de Brasília por enquanto.
export const FUSO_PADRAO = 'America/Sao_Paulo';

/** 'AAAA-MM-DD' no fuso dado */
export function hojeNoFuso(fuso: string = FUSO_PADRAO, agora: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    agora,
  );
}
