import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { BancoService } from './banco.service.js';

/** As tabelas com o slug único no sistema inteiro (a URL pública: /loja/<slug>, /curso/<slug>, /vaga/<slug>, /fale-com/<slug>) */
export type TabelaComSlug = 'produtos' | 'cursos' | 'vagas' | 'apresentadores';

const TENTATIVAS = 20;

/** Um sufixo aleatório de 4 caracteres [0-9a-z] */
function sufixo(): string {
  return (randomBytes(3).readUIntBE(0, 3) % 36 ** 4).toString(36).padStart(4, '0');
}

/**
 * O slug livre a partir da base: ela mesma ou, repetida, a base com um
 * sufixo aleatório (o antigo usava o relógio). A base fica travada até o fim
 * da transação (pg_advisory_xact_lock): dois cadastros com o mesmo nome se
 * enfileiram e o segundo vê o primeiro já gravado. A conferência cruza as
 * clínicas de propósito (o slug é global) e é estreita: uma linha pelo slug
 * exato, no escopo da plataforma. A UNIQUE do banco segura o resto (409).
 */
export async function slugUnico(
  banco: BancoService,
  tabela: TabelaComSlug,
  base: string,
  maximo = 70,
): Promise<string> {
  const raiz = base.slice(0, maximo - 5).replace(/-+$/, '') || tabela.slice(0, -1);
  await sql`select pg_advisory_xact_lock(hashtext(${`slug:${tabela}:${raiz}`}))`.execute(banco.db());
  for (let i = 0; i < TENTATIVAS; i++) {
    const candidata = i === 0 && base.length <= maximo ? base : `${raiz}-${sufixo()}`;
    const ocupada = await banco.lerComoPlataforma(`slug-${tabela}`, async (db) => {
      const r = await sql<{
        id: string;
      }>`select id from ${sql.table(tabela)} where slug = ${candidata} limit 1`.execute(db);
      return r.rows.length > 0;
    });
    if (!ocupada) return candidata;
  }
  throw new Error(`Nenhum slug livre em ${tabela} para ${base}`);
}
