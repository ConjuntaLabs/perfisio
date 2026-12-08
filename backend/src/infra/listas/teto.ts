import type { Response } from 'express';

/**
 * O teto das listas que saem inteiras, sem paginação, como o front de hoje
 * espera (docs/desenho.md, 0.3). A consulta pede uma linha a mais
 * (`LINHAS_PARA_O_TETO`): passou do teto, a lista é cortada e a resposta leva
 * `X-Lista-Cortada: 1`, em vez de a API carregar uma lista sem fim.
 */
export const TETO_DAS_LISTAS = 5000;
export const LINHAS_PARA_O_TETO = TETO_DAS_LISTAS + 1;

export function cortarNoTeto<T>(linhas: T[], resposta: Response): T[] {
  if (linhas.length <= TETO_DAS_LISTAS) return linhas;
  resposta.setHeader('X-Lista-Cortada', '1');
  return linhas.slice(0, TETO_DAS_LISTAS);
}
