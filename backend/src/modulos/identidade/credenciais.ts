import { sql } from 'kysely';
import type { Banco, Trx } from '../../infra/banco/banco.js';

// As credenciais lidas antes de haver contexto (app.credenciais_staff e
// app.credenciais_conta, SECURITY DEFINER): só o serviço de login, com limite
// de tentativas. Com o google_sub, a conta ligada ao Google vem antes da do
// e-mail.

export interface Credenciais {
  id: string;
  senha_hash: string | null;
  google_sub: string | null;
  email_verificado: boolean;
  bloqueado: boolean;
  excluido: boolean;
}

export interface CredenciaisDaEquipe extends Credenciais {
  superadmin: boolean;
}

export async function credenciaisDaEquipe(
  db: Banco | Trx,
  email: string,
  googleSub: string | null = null,
): Promise<CredenciaisDaEquipe | undefined> {
  const { rows } = await sql<CredenciaisDaEquipe>`
    select * from app.credenciais_staff(${email}::citext, ${googleSub}::text)`.execute(db);
  return rows[0];
}

export async function credenciaisDaConta(
  db: Banco | Trx,
  email: string,
  googleSub: string | null = null,
): Promise<Credenciais | undefined> {
  const { rows } = await sql<Credenciais>`
    select * from app.credenciais_conta(${email}::citext, ${googleSub}::text)`.execute(db);
  return rows[0];
}
