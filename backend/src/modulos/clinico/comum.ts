import { HttpStatus } from '@nestjs/common';
import { sql, type Expression, type SqlBool } from 'kysely';
import type { Trx } from '../../infra/banco/banco.js';
import type { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';

// O que os serviços da P3 dividem: as recusas de sempre, o alcance do fisio
// e a conferência das referências (ficha, paciente, tratamento, sessão).

/** Registro inexistente, de outra clínica, excluído ou fora do alcance do papel: a mesma resposta (0.4) */
export function naoEncontrado(oque: string): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', `${oque} não encontrado.`, HttpStatus.NOT_FOUND);
}

export function referenciaInvalida(campo: string, frase: string): ErroDeNegocio {
  return new ErroDeNegocio('REFERENCIA_INVALIDA', frase, HttpStatus.UNPROCESSABLE_ENTITY, campo);
}

/** O papel fisio da requisição, com a ficha dele (o vínculo do fisio sempre tem ficha) */
export function fichaDoFisio(contexto: ContextoRequisicao): string | null {
  if (contexto.papel !== 'fisio') return null;
  if (!contexto.fisioId) throw new Error('Papel fisio sem ficha no contexto');
  return contexto.fisioId;
}

/**
 * O paciente é do fisio da requisição (a ficha dele, ou já teve sessão com
 * ele): o mesmo teste da política alcance_do_fisio, escrito também no
 * serviço (docs/desenho.md, 3.3: o alcance vem do serviço e da política).
 */
export function doFisioAtual(clinica: Expression<string>, paciente: Expression<string>): Expression<SqlBool> {
  return sql<SqlBool>`app.paciente_do_fisio_atual(${clinica}, ${paciente})`;
}

/** Uma ficha viva da clínica ativa; senão 422 no campo. */
export async function exigirFichaViva(db: Trx, clinicaId: string, fisioId: string, campo = 'fisio_id'): Promise<void> {
  const ficha = await db
    .selectFrom('fisios')
    .select('id')
    .where('clinica_id', '=', clinicaId)
    .where('id', '=', fisioId)
    .where('excluido_em', 'is', null)
    .executeTakeFirst();
  if (!ficha) throw referenciaInvalida(campo, 'Esse profissional não existe nesta clínica.');
}

/**
 * O paciente vivo e ao alcance de quem chama (a RLS corta o que o fisio não
 * alcança); senão 404.
 */
export async function exigirPaciente(db: Trx, clinicaId: string, pacienteId: string): Promise<void> {
  const paciente = await db
    .selectFrom('pacientes')
    .select('id')
    .where('clinica_id', '=', clinicaId)
    .where('id', '=', pacienteId)
    .where('excluido_em', 'is', null)
    .executeTakeFirst();
  if (!paciente) throw naoEncontrado('Paciente');
}

/** O tratamento vivo do mesmo paciente (R13); senão 422 REFERENCIA_INVALIDA. */
export async function exigirTratamentoDoPaciente(
  db: Trx,
  clinicaId: string,
  pacienteId: string | null,
  tratamentoId: string,
): Promise<void> {
  const tratamento = pacienteId
    ? await db
        .selectFrom('tratamentos')
        .select('id')
        .where('clinica_id', '=', clinicaId)
        .where('paciente_id', '=', pacienteId)
        .where('id', '=', tratamentoId)
        .where('excluido_em', 'is', null)
        .executeTakeFirst()
    : undefined;
  if (!tratamento) {
    throw referenciaInvalida('tratamento_id', 'Essa ocorrência não é deste paciente.');
  }
}

/** A sessão (agendamento) viva do mesmo paciente (R13); senão 422 REFERENCIA_INVALIDA. */
export async function exigirSessaoDoPaciente(
  db: Trx,
  clinicaId: string,
  pacienteId: string,
  sessaoId: string,
): Promise<void> {
  const sessao = await db
    .selectFrom('agendamentos')
    .select('id')
    .where('clinica_id', '=', clinicaId)
    .where('paciente_id', '=', pacienteId)
    .where('id', '=', sessaoId)
    .where('excluido_em', 'is', null)
    .executeTakeFirst();
  if (!sessao) throw referenciaInvalida('sessao_id', 'Essa sessão não é deste paciente.');
}

/** Dias de `de` até `ate` (negativo se `ate` vem antes) */
export function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86_400_000);
}

/** Os campos que mudaram, para a auditoria (só os nomes: nunca o conteúdo clínico) */
export function camposAlterados(atual: object, novo: object): string[] {
  const antes = atual as Record<string, unknown>;
  const depois = novo as Record<string, unknown>;
  return Object.keys(depois)
    .filter((campo) => depois[campo] !== undefined && !iguais(antes[campo], depois[campo]))
    .sort();
}

function iguais(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) return String(a) === String(b);
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}
