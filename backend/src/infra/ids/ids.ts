import { ParseUUIDPipe, type ArgumentMetadata } from '@nestjs/common';

/**
 * Ids em minúsculas na entrada. O uuid é o mesmo em qualquer caixa para o
 * banco, mas a chave do arquivo (que uma CHECK compara com id::text), as
 * travas por id e a auditoria (texto) comparam texto: o mesmo id em
 * maiúsculas viraria outra chave e outra trava.
 */
class IdDaRota extends ParseUUIDPipe {
  override async transform(valor: unknown, metadados: ArgumentMetadata): Promise<string> {
    return ((await super.transform(valor, metadados)) as string).toLowerCase();
  }
}

/** O id da rota: `@Param('id', ID_DA_ROTA)` (400 se não for uuid, como o ParseUUIDPipe). */
export const ID_DA_ROTA = new IdDaRota();

/** O id do corpo ou da consulta: `@Transform(minusculo)` antes do `@IsUUID`. */
export const minusculo = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value);
