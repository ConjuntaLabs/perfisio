import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import type { StartedTestContainer } from 'testcontainers';

export const BANCO_MODELO = 'pf_modelo';

export interface InfoPostgresDeTeste {
  host: string;
  porta: number;
  superusuario: { usuario: string; senha: string };
}

// Um comando por chamada: CREATE DATABASE não roda dentro do bloco
// implícito que o Postgres abre para vários comandos num texto só.
async function comoSuperusuario(info: InfoPostgresDeTeste, banco: string, ...comandos: string[]): Promise<void> {
  const cliente = new pg.Client({
    host: info.host,
    port: info.porta,
    user: info.superusuario.usuario,
    password: info.superusuario.senha,
    database: banco,
  });
  await cliente.connect();
  try {
    for (const comando of comandos) {
      await cliente.query(comando);
    }
  } finally {
    await cliente.end();
  }
}

/** O script dos papéis (o mesmo do docker-compose e do Dokploy) */
export const PAPEIS_SQL = join(import.meta.dirname, '..', '..', 'scripts', 'postgres', 'papeis.sql');

/**
 * Roda o scripts/postgres/papeis.sql dentro do container, pelo psql dele,
 * como superusuário. As variáveis vão como argumentos do psql (-v), sem
 * shell no meio: uma senha com aspa chega inteira.
 */
export async function rodarPapeisSql(
  container: StartedTestContainer,
  variaveis: Record<string, string>,
): Promise<{ exitCode: number; output: string }> {
  await container.copyContentToContainer([{ content: readFileSync(PAPEIS_SQL), target: '/tmp/papeis.sql' }]);
  const args = Object.entries(variaveis).flatMap(([nome, valor]) => ['-v', `${nome}=${valor}`]);
  const r = await container.exec(['psql', '-X', '-U', 'postgres', '-d', 'postgres', ...args, '-f', '/tmp/papeis.sql']);
  return { exitCode: r.exitCode, output: r.output };
}

/**
 * O mesmo bootstrap de scripts/postgres/01-papeis.sh: pf_dono é dono do
 * banco, pf_app não é dono de nada, não é superusuário e não tem
 * BYPASSRLS. Os testes conectam como pf_app, senão nenhum teste de
 * RLS prova nada.
 */
export async function prepararPapeis(info: InfoPostgresDeTeste): Promise<void> {
  await comoSuperusuario(
    info,
    'postgres',
    `create role pf_dono login password 'pf_dono'`,
    `create role pf_app login password 'pf_app' nosuperuser nocreatedb nocreaterole noreplication nobypassrls`,
    `create database ${BANCO_MODELO} owner pf_dono`,
    `revoke all on database ${BANCO_MODELO} from public`,
    `grant connect, temporary on database ${BANCO_MODELO} to pf_app`,
  );
  await comoSuperusuario(
    info,
    BANCO_MODELO,
    `revoke all on schema public from public`,
    `grant usage on schema public to pf_app`,
  );
}

/**
 * O mesmo, pelo scripts/postgres/papeis.sql (o do desenvolvimento e do
 * Dokploy), dentro do container: o global-setup usa este, e a suíte inteira
 * prova o script a cada rodada. O prepararPapeis(info) acima continua para
 * quem só tem o endereço.
 */
export async function prepararPapeisPeloScript(container: StartedTestContainer): Promise<void> {
  const r = await rodarPapeisSql(container, { dono_senha: 'pf_dono', app_senha: 'pf_app', banco: BANCO_MODELO });
  if (r.exitCode !== 0) throw new Error(`papeis.sql falhou:\n${r.output}`);
}

/** Clona o banco modelo (já migrado) num banco novo, só deste arquivo de teste. */
export async function clonarModelo(info: InfoPostgresDeTeste, nome: string): Promise<void> {
  // O CONNECT do pf_app no modelo não passa para o clone: é privilégio do banco
  await comoSuperusuario(
    info,
    'postgres',
    `create database ${nome} template ${BANCO_MODELO} owner pf_dono`,
    `revoke all on database ${nome} from public`,
    `grant connect, temporary on database ${nome} to pf_app`,
  );
}

export async function apagarBanco(info: InfoPostgresDeTeste, nome: string): Promise<void> {
  await comoSuperusuario(info, 'postgres', `drop database if exists ${nome} with (force)`);
}

export function urlDe(info: InfoPostgresDeTeste, usuario: 'pf_app' | 'pf_dono', banco: string): string {
  return `postgres://${usuario}:${usuario}@${info.host}:${info.porta}/${banco}`;
}
