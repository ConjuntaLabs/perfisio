import type { Banco, Trx } from '../../src/infra/banco/banco.js';
import { aplicarContexto } from '../../src/infra/banco/contexto-postgres.js';
import type { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';

/**
 * Roda `fn` numa transação com o contexto dado, como a API faz a cada
 * requisição. Com o papel da aplicação (pf_app), a RLS de fronteira só
 * deixa ver e gravar a clínica do contexto.
 */
export async function comContexto<T>(
  db: Banco,
  contexto: Partial<ContextoRequisicao>,
  fn: (trx: Trx) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await aplicarContexto(trx, { requestId: 'teste', ...contexto });
    return fn(trx);
  });
}

/** Atalho: dentro da clínica, como um membro dela. */
export function naClinica<T>(db: Banco, clinicaId: string, fn: (trx: Trx) => Promise<T>): Promise<T> {
  return comContexto(db, { clinicaId }, fn);
}

/** Atalho: escopo da plataforma (o superadmin, um comando, uma rotina). */
export function comoPlataforma<T>(db: Banco, fn: (trx: Trx) => Promise<T>): Promise<T> {
  return comContexto(db, { escopo: 'plataforma' }, fn);
}
