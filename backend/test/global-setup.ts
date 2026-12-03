import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { migrarParaUltima } from '../src/infra/banco/migrador.js';
import { BANCO_MODELO, prepararPapeisPeloScript, type InfoPostgresDeTeste } from './apoio/postgres.js';

declare module 'vitest' {
  export interface ProvidedContext {
    postgres: InfoPostgresDeTeste;
  }
}

let container: StartedPostgreSqlContainer | undefined;

/**
 * Sobe um Postgres 17 (a mesma versão de produção), cria os papéis pelo
 * scripts/postgres/papeis.sql e aplica as migrations num banco
 * modelo, como pf_dono. Cada arquivo de teste clona o modelo.
 */
export default async function setup(projeto: TestProject): Promise<() => Promise<void>> {
  container = await new PostgreSqlContainer('postgres:17.11-alpine')
    .withUsername('postgres')
    .withPassword('postgres')
    .withDatabase('postgres')
    .start();

  const info: InfoPostgresDeTeste = {
    host: container.getHost(),
    porta: container.getPort(),
    superusuario: { usuario: 'postgres', senha: 'postgres' },
  };

  await prepararPapeisPeloScript(container);

  const dono = new Kysely<unknown>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({
        host: info.host,
        port: info.porta,
        user: 'pf_dono',
        password: 'pf_dono',
        database: BANCO_MODELO,
        max: 1,
      }),
    }),
  });
  try {
    const { error } = await migrarParaUltima(dono, join(import.meta.dirname, '..', 'migrations'));
    if (error) throw error;
  } finally {
    await dono.destroy();
  }

  projeto.provide('postgres', info);

  return async () => {
    await container?.stop();
  };
}
