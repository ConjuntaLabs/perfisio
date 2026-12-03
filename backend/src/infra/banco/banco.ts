import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import pg from 'pg';
import type { DB } from './tipos.gerados.js';

export type Banco = Kysely<DB>;
export type Trx = Transaction<DB>;

export const BANCO = Symbol('BANCO');

// Tipos que o node-postgres converteria do jeito errado para este domínio:
//
// - date (1082) viraria Date à meia-noite UTC, e "2026-10-02" apareceria
//   como dia 1 no navegador de Brasília. Data de negócio fica como texto.
// - numeric (1700) já vem como texto: dinheiro não passa por ponto flutuante.
pg.types.setTypeParser(1082, (valor: string) => valor);

/**
 * Quanto uma consulta espera por uma conexão livre do pool antes de falhar.
 * Sem prazo, com o pool cheio, a espera era para sempre: uma rota que pedia
 * uma segunda conexão de dentro da transação da requisição parava a API
 * inteira quando as requisições simultâneas enchiam o pool.
 */
export const ESPERA_POR_CONEXAO_MS = 10_000;

/**
 * O pool do Kysely. `aoErro` recebe a queda de uma conexão (o Postgres
 * reiniciou, a rede piscou, o banco do teste foi apagado), uma vez por
 * conexão, esteja ela parada no pool ou emprestada a uma requisição no meio
 * da transação. O pool já a descarta (a parada na hora; a emprestada, quando
 * volta) e abre outra na próxima consulta. Sem um ouvinte na conexão, o
 * node-postgres lança a queda como exceção não tratada e derruba o processo
 * inteiro; e o pg-pool só repassa ao pool a queda da conexão parada (ao
 * emprestar, ele tira o ouvinte dela, e o Kysely não põe outro).
 */
export function criarBanco(
  url: string,
  max = 10,
  aoErro: (erro: Error) => void = () => undefined,
  esperaMs = ESPERA_POR_CONEXAO_MS,
): Banco {
  const pool = new pg.Pool({
    connectionString: url,
    max,
    application_name: 'perfisio-api',
    connectionTimeoutMillis: esperaMs,
  });
  const avisadas = new WeakSet<pg.PoolClient>();
  const avisar = (erro: Error, cliente: pg.PoolClient) => {
    if (avisadas.has(cliente)) return;
    avisadas.add(cliente);
    aoErro(erro);
  };
  pool.on('connect', (cliente) => cliente.on('error', (erro) => avisar(erro, cliente)));
  pool.on('error', avisar);
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
