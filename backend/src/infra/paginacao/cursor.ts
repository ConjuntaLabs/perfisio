import { HttpStatus } from '@nestjs/common';
import { sql, type Expression, type RawBuilder, type SqlBool } from 'kysely';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';

// Paginação por cursor (keyset) para listas que crescem sem parar: evoluções,
// notificações, registro de ações. O cursor é a posição (momento, id)
// da última linha vista, opaco para o front. O momento vai em texto, com os
// microssegundos (o Date do JavaScript perderia a precisão e a página
// seguinte repetiria ou pularia linhas); o id desempata o mesmo momento.

export interface Posicao {
  em: string;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MOMENTO = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

export function cursorInvalido(): ErroDeNegocio {
  return new ErroDeNegocio('CURSOR_INVALIDO', 'Posição da lista inválida. Recarregue a tela.', HttpStatus.BAD_REQUEST);
}

export function codificarCursor(posicao: Posicao): string {
  return Buffer.from(JSON.stringify([posicao.em, posicao.id])).toString('base64url');
}

export function lerCursor(cursor: string | undefined): Posicao | null {
  if (!cursor) return null;
  try {
    const [em, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown[];
    if (typeof em !== 'string' || typeof id !== 'string' || !MOMENTO.test(em) || !UUID.test(id)) throw cursorInvalido();
    return { em, id };
  } catch {
    throw cursorInvalido();
  }
}

/** A linha vem antes da posição, na ordem (momento desc, id desc) */
export function antesDe(momento: Expression<unknown>, id: Expression<unknown>, posicao: Posicao): RawBuilder<SqlBool> {
  return sql<SqlBool>`(${momento}, ${id}) < (${posicao.em}::timestamptz, ${posicao.id}::uuid)`;
}

/** A linha vem depois da posição, na ordem (momento asc, id asc) */
export function depoisDe(momento: Expression<unknown>, id: Expression<unknown>, posicao: Posicao): RawBuilder<SqlBool> {
  return sql<SqlBool>`(${momento}, ${id}) > (${posicao.em}::timestamptz, ${posicao.id}::uuid)`;
}
