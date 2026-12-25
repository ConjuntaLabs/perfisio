// Aplica as migrations pendentes com o dono do schema.
//
//   npm run migrar                 (desenvolvimento, lê o .env)
//   node dist/scripts/migrar.js    (deploy, com DATABASE_URL_MIGRACOES no ambiente)
//
// Com o banco fora do ar (o reboot da VM, o Postgres em recuperação), espera
// até 24 tentativas, uma a cada MIGRAR_ESPERA_MS (padrão 5000: 2 minutos, a
// folga do HEALTHCHECK), antes de desistir com 1. O banco à frente desta
// versão (o rollback) só gera aviso: sai com 0 sem aplicar nada. A tabela
// ocupada (a migration desiste da trava em 3 s, ESPERA_POR_TRAVA) é tentada de
// novo do mesmo jeito, até 24 vezes; sem conseguir, sai com 1, e o Swarm mantém
// o container antigo no ar.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import {
  esperarOBanco,
  migrarParaUltima,
  travaOcupada,
  type ResultadoDaMigracao,
} from '../src/infra/banco/migrador.js';

if (process.env.NODE_ENV !== 'production' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

const url = process.env.DATABASE_URL_MIGRACOES;
if (!url) {
  console.error('Falta DATABASE_URL_MIGRACOES (o papel dono do schema, não o da API).');
  process.exit(1);
}

// Funciona tanto rodando o .ts (scripts/) quanto o compilado (dist/scripts/)
const aqui = dirname(fileURLToPath(import.meta.url));
const pasta = [join(aqui, '..', 'migrations'), join(aqui, '..', '..', 'migrations')].find(existsSync);
if (!pasta) {
  console.error('Pasta migrations/ não encontrada.');
  process.exit(1);
}

const db = new Kysely<unknown>({
  dialect: new PostgresDialect({
    // O host que não responde (o SYN sem volta) não segura a tentativa pelo tempo do TCP
    pool: new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 }),
  }),
});

const TENTATIVAS = 24;
const intervaloMs = Number(process.env.MIGRAR_ESPERA_MS ?? 5000);

try {
  await esperarOBanco(() => sql`select 1`.execute(db), {
    tentativas: TENTATIVAS,
    intervaloMs,
    aoEsperar: (tentativa, erro) =>
      console.error(
        `O banco não respondeu (${(erro as Error).message}); de novo em ${intervaloMs / 1000} s (${tentativa}/${TENTATIVAS}).`,
      ),
  });
  let resultado: ResultadoDaMigracao;
  for (let tentativa = 1; ; tentativa++) {
    resultado = await migrarParaUltima(db, pasta);
    if (!travaOcupada(resultado.error) || tentativa >= TENTATIVAS) break;
    console.error(
      `Uma tabela da migration está ocupada (${(resultado.error as Error).message}); nada foi aplicado; de novo em ${intervaloMs / 1000} s (${tentativa}/${TENTATIVAS}).`,
    );
    await new Promise((ok) => setTimeout(ok, intervaloMs));
  }
  const { error, results, aFrente } = resultado;
  for (const resultado of results ?? []) {
    const marca = resultado.status === 'Success' ? '✓' : resultado.status === 'Error' ? '✗' : '·';
    console.log(`${marca} ${resultado.migrationName}`);
  }
  if (error) {
    console.error('Migration falhou; nada foi aplicado:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } else if (aFrente.length) {
    console.warn(
      `Aviso: o banco está à frente desta versão (rollback?): ${aFrente.join(', ')}. Nada aplicado; a API sobe.`,
    );
  } else if (!results?.length) {
    console.log('Nada pendente.');
  }
} catch (erro) {
  console.error('Não deu para migrar; nada foi aplicado:', erro instanceof Error ? erro.message : erro);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
