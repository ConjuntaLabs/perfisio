import { createParamDecorator, type ExecutionContext, HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import { sql, type Expression, type RawBuilder, type SqlBool } from 'kysely';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';

// Controle de versão das escritas: toda linha tem atualizado_em,
// mantido por trigger. A versão é ele em texto, com os microssegundos (o
// Date do JavaScript perderia a precisão e nada mais casaria). O PATCH manda
// a versão que a tela leu em If-Match; se outra pessoa gravou no meio, a
// versão não casa e a resposta é 409, em vez de a última escrita apagar a
// anterior em silêncio.

/** Coluna de versão para o select: `versao(sql.ref('p.atualizado_em')).as('versao')` */
export function versao(coluna: Expression<unknown> = sql.ref('atualizado_em')): RawBuilder<string> {
  return sql<string>`${coluna}::text`;
}

/** Condição do update: a linha ainda está na versão que a tela leu */
export function naVersao(
  versaoLida: string,
  coluna: Expression<unknown> = sql.ref('atualizado_em'),
): RawBuilder<SqlBool> {
  return sql<SqlBool>`${coluna} = ${versaoLida}::timestamptz`;
}

export function versaoDesatualizada(): ErroDeNegocio {
  return new ErroDeNegocio(
    'VERSAO_DESATUALIZADA',
    'Outra pessoa alterou este registro enquanto você editava. Recarregue para ver a versão atual.',
    HttpStatus.CONFLICT,
  );
}

const FORMATO = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

function lerIfMatch(contexto: ExecutionContext): string {
  const requisicao = contexto.switchToHttp().getRequest<Request>();
  const bruto = requisicao.headers['if-match'];
  return typeof bruto === 'string' ? bruto.trim().replace(/^W\//, '').replace(/^"|"$/g, '') : '';
}

function conferirFormato(valor: string): string {
  if (!FORMATO.test(valor)) {
    throw new ErroDeNegocio(
      'VERSAO_INVALIDA',
      'Versão do registro inválida. Recarregue a tela.',
      HttpStatus.BAD_REQUEST,
    );
  }
  return valor;
}

/**
 * If-Match opcional: para o PUT que também cria (uma configuração que a
 * clínica ainda não tem). Com ele, quem gravou no meio ganha 409.
 */
export const VersaoOpcional = createParamDecorator((_dado: unknown, contexto: ExecutionContext): string | undefined => {
  const valor = lerIfMatch(contexto);
  return valor ? conferirFormato(valor) : undefined;
});

/** A versão que o front mandou em If-Match. Sem ela, PATCH não grava (428). */
export const VersaoLida = createParamDecorator((_dado: unknown, contexto: ExecutionContext): string => {
  const valor = lerIfMatch(contexto);
  if (!valor) {
    throw new ErroDeNegocio(
      'VERSAO_OBRIGATORIA',
      'Recarregue a tela e tente de novo.',
      HttpStatus.PRECONDITION_REQUIRED,
    );
  }
  return conferirFormato(valor);
});
