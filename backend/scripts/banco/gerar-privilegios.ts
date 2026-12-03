// Regera o scripts/banco/privilegios.sql num Postgres descartável:
// os papéis pelo papeis.sql, as migrations todas, o pg_dump dos privilégios.
//
//   npm run privilegios              regrava o arquivo
//   npm run privilegios -- --conferir  só confere (sai com 1 se estiver velho)
//
// Ferramenta de desenvolvimento (tsx, Docker): não entra na imagem.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { migrarParaUltima } from '../../src/infra/banco/migrador.js';
import { privilegiosDoBanco } from './privilegios.js';

const { values } = parseArgs({ options: { conferir: { type: 'boolean' } } });
const ARQUIVO = join(import.meta.dirname, 'privilegios.sql');
const BANCO = 'perfisio';

const container = await new PostgreSqlContainer('postgres:17.11-alpine')
  .withUsername('postgres')
  .withPassword('postgres')
  .withDatabase('postgres')
  .start();
try {
  await container.copyContentToContainer([
    { content: readFileSync(join(import.meta.dirname, '..', 'postgres', 'papeis.sql')), target: '/tmp/papeis.sql' },
  ]);
  const papeis = await container.exec([
    'psql',
    '-X',
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-v',
    'dono_senha=pf_dono',
    '-v',
    'app_senha=pf_app',
    '-v',
    `banco=${BANCO}`,
    '-f',
    '/tmp/papeis.sql',
  ]);
  if (papeis.exitCode !== 0) throw new Error(`papeis.sql falhou:\n${papeis.output}`);
  const dono = new Kysely<unknown>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({
        host: container.getHost(),
        port: container.getPort(),
        user: 'pf_dono',
        password: 'pf_dono',
        database: BANCO,
        max: 1,
      }),
    }),
  });
  try {
    const { error } = await migrarParaUltima(dono, join(import.meta.dirname, '..', '..', 'migrations'));
    if (error) throw error;
  } finally {
    await dono.destroy();
  }
  const gerado = await privilegiosDoBanco(container, BANCO);
  if (values.conferir) {
    if (readFileSync(ARQUIVO, 'utf8') !== gerado) {
      console.error('✗ scripts/banco/privilegios.sql está velho: rode npm run privilegios e versione o resultado.');
      process.exitCode = 1;
    } else {
      console.log('✓ scripts/banco/privilegios.sql em dia.');
    }
  } else {
    writeFileSync(ARQUIVO, gerado);
    console.log(`✓ ${ARQUIVO} (${gerado.split('\n').length} linhas)`);
  }
} finally {
  await container.stop();
}
