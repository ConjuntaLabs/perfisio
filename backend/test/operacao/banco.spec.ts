import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { privilegiosDoBanco } from '../../scripts/banco/privilegios.js';
import { criarBanco, type Banco } from '../../src/infra/banco/banco.js';
import { migrarParaUltima } from '../../src/infra/banco/migrador.js';
import { rodarPapeisSql } from '../apoio/postgres.js';

// O banco de operação: os papéis (o papeis.sql do docker-compose, dos testes
// e do Dokploy) e o privilegios.sql em sincronia com as migrations. Um
// Postgres só deste arquivo, porque os scripts rodam DENTRO do container (o
// psql e o pg_dump do servidor, como no Dokploy). Os casos rodam em ordem: o
// primeiro cria os papéis.

const RAIZ = join(import.meta.dirname, '..', '..');
const PASTA_DO_BANCO = join(RAIZ, 'scripts', 'banco');

let container: StartedPostgreSqlContainer;
let origem: Banco | undefined;

function url(usuario: string, senha: string, banco: string): string {
  return `postgres://${encodeURIComponent(usuario)}:${encodeURIComponent(senha)}@${container.getHost()}:${container.getPort()}/${banco}`;
}

async function conecta(usuario: string, senha: string, banco: string): Promise<boolean> {
  const cliente = new pg.Client({ connectionString: url(usuario, senha, banco) });
  try {
    await cliente.connect();
    await cliente.query('select 1');
    return true;
  } catch {
    return false;
  } finally {
    await cliente.end().catch(() => undefined);
  }
}

async function consulta<T>(banco: string, texto: string): Promise<T[]> {
  const cliente = new pg.Client({ connectionString: url('postgres', 'postgres', banco) });
  await cliente.connect();
  try {
    return (await cliente.query(texto)).rows as T[];
  } finally {
    await cliente.end();
  }
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:17.11-alpine')
    .withUsername('postgres')
    .withPassword('postgres')
    .withDatabase('postgres')
    .start();
}, 180_000);

afterAll(async () => {
  await origem?.destroy();
  await container?.stop();
});

describe('papeis.sql', () => {
  it('rodado duas vezes não falha; a senha com aspas chega inteira (é o psql que põe o literal, não o shell); a segunda vez não troca senha', async () => {
    const dono = `d'ono "com" aspas`;
    const app = `a'pp; drop role postgres; --`;
    const primeira = await rodarPapeisSql(container, { dono_senha: dono, app_senha: app });
    expect(primeira.exitCode, primeira.output).toBe(0);
    const segunda = await rodarPapeisSql(container, { dono_senha: 'outra', app_senha: 'outra' });
    expect(segunda.exitCode, segunda.output).toBe(0);
    expect(await conecta('pf_dono', dono, 'perfisio')).toBe(true);
    expect(await conecta('pf_app', app, 'perfisio')).toBe(true);
    expect(await conecta('pf_app', 'outra', 'perfisio')).toBe(false);
    expect(await conecta('postgres', 'postgres', 'postgres')).toBe(true);

    // trocar_senhas troca a senha dos papéis que já existiam
    const troca = await rodarPapeisSql(container, { dono_senha: 'pf_dono', app_senha: 'pf_app', trocar_senhas: '1' });
    expect(troca.exitCode, troca.output).toBe(0);
    expect(await conecta('pf_app', 'pf_app', 'perfisio')).toBe(true);
    expect(await conecta('pf_app', app, 'perfisio')).toBe(false);
  });

  it('os atributos do pf_app são os da RLS (sem superusuário, BYPASSRLS nem criação), reafirmados se alguém os ligou à mão; o banco é do pf_dono', async () => {
    await consulta('postgres', 'alter role pf_app bypassrls createdb');
    const r = await rodarPapeisSql(container, {});
    expect(r.exitCode, r.output).toBe(0);
    const [papel] = await consulta<Record<string, boolean>>(
      'postgres',
      `select rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolcanlogin from pg_roles where rolname = 'pf_app'`,
    );
    expect(papel).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolcanlogin: true,
    });
    const [banco] = await consulta<{ dono: string; app: boolean; publico: boolean }>(
      'postgres',
      `select pg_get_userbyid(datdba) as dono, has_database_privilege('pf_app', 'perfisio', 'CONNECT') as app,
              has_database_privilege('public', 'perfisio', 'CONNECT') as publico
         from pg_database where datname = 'perfisio'`,
    );
    expect(banco).toEqual({ dono: 'pf_dono', app: true, publico: false });
    // recriar a homologação: o banco apagado volta com o mesmo script, sem recriar os papéis
    const outro = await rodarPapeisSql(container, { banco: 'perfisio_recriado' });
    expect(outro.exitCode, outro.output).toBe(0);
    expect(await conecta('pf_app', 'pf_app', 'perfisio_recriado')).toBe(true);
  });
});

describe('privilegios.sql', () => {
  it('em sincronia: regerado de um banco recém-migrado, é igual ao versionado (migration que muda privilégio sem regerar falha aqui)', async () => {
    const dono = criarBanco(url('pf_dono', 'pf_dono', 'perfisio'), 2);
    origem = dono;
    const { error } = await migrarParaUltima(dono, join(RAIZ, 'migrations'));
    if (error) throw error;
    const gerado = await privilegiosDoBanco(container, 'perfisio');
    expect(gerado).toBe(readFileSync(join(PASTA_DO_BANCO, 'privilegios.sql'), 'utf8'));
    expect(gerado).toMatch(/^-- ultima-migracao: \d{4}_[a-z0-9_]+$/m);
  });
});
