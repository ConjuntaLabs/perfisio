import { sql } from 'kysely';
import pg from 'pg';
import { inject } from 'vitest';
import { criarBanco } from '../../src/infra/banco/banco.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

// Uma conexão parada no pool cai (o Postgres reiniciou, a rede piscou, o
// banco do teste foi apagado com o pool ainda fechando): sem ouvinte de
// erro no pool, o node-postgres lança a queda como exceção não tratada e
// derruba a API inteira (e a rodada de testes termina com erro mesmo com
// todos os testes passando). Com o ouvinte, o pool descarta a conexão e a
// próxima consulta abre outra.

let banco: BancoDeTeste;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
});

afterAll(async () => {
  await banco.destruir();
});

/** O superusuário derruba a conexão do processo `pid` (pg_terminate_backend). */
async function derrubar(pid: number | undefined): Promise<void> {
  const info = inject('postgres');
  const superusuario = new pg.Client({
    host: info.host,
    port: info.porta,
    user: info.superusuario.usuario,
    password: info.superusuario.senha,
    database: 'postgres',
  });
  await superusuario.connect();
  try {
    await superusuario.query('select pg_terminate_backend($1)', [pid]);
  } finally {
    await superusuario.end();
  }
}

it('a conexão parada que cai vai para o aviso e não derruba o processo; a próxima consulta abre outra', async () => {
  const erros: Error[] = [];
  const db = criarBanco(banco.urlApp, 1, (erro) => erros.push(erro));
  try {
    const antes = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db);
    const pid = antes.rows[0]?.pid;
    // a conexão voltou ao pool, parada; o superusuário a derruba
    await derrubar(pid);
    await vi.waitFor(() => expect(erros).toHaveLength(1));
    expect(erros[0]).toMatchObject({ code: '57P01' });
    const depois = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db);
    expect(depois.rows[0]?.pid).not.toBe(pid);
  } finally {
    await db.destroy();
  }
});

// A conexão EMPRESTADA também cai: toda requisição segura uma durante o
// handler inteiro (a transação da requisição), e o Postgres pode reiniciar
// ou trocar de máquina entre duas consultas. O pg-pool tira o ouvinte dele
// ao emprestar a conexão, o Kysely não põe outro, e a queda virava exceção
// não tratada: a API caía inteira por causa de uma requisição.
it('a conexão em uso (transação aberta, entre duas consultas) que cai vai para o aviso, uma vez, sem exceção não tratada', async () => {
  const avisos: Error[] = [];
  const naoTratados: unknown[] = [];
  const pegar = (erro: unknown) => void naoTratados.push(erro);
  process.prependListener('uncaughtException', pegar);
  const db = criarBanco(banco.urlApp, 2, (erro) => avisos.push(erro));
  try {
    const transacao = db.transaction().execute(async (trx) => {
      const r = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx);
      await derrubar(r.rows[0]?.pid);
      // o handler esperando outra coisa (um e-mail, o armazenamento) com a transação aberta
      await new Promise((ok) => setTimeout(ok, 500));
      await sql`select 1`.execute(trx);
    });
    await expect(transacao).rejects.toThrow();
    await new Promise((ok) => setTimeout(ok, 200));
    // O pool descartou a conexão morta: a próxima consulta abre outra
    const depois = await sql<{ ok: number }>`select 1 as ok`.execute(db);
    expect(depois.rows[0]?.ok).toBe(1);
  } finally {
    process.removeListener('uncaughtException', pegar);
    await db.destroy().catch(() => undefined);
  }
  expect({ naoTratados: naoTratados.map(String), avisos: avisos.map((a) => (a as { code?: string }).code) }).toEqual({
    naoTratados: [],
    avisos: ['57P01'],
  });
});

// Pool cheio (uma requisição segurando cada conexão): quem pede outra
// recebe erro no prazo, em vez de esperar para sempre. Sem prazo, uma rota
// que pedia uma segunda conexão de dentro da transação travava a API
// inteira quando as requisições simultâneas enchiam o pool.
it('com o pool cheio, pedir outra conexão falha no prazo em vez de esperar para sempre', async () => {
  const db = criarBanco(banco.urlApp, 1, () => undefined, 300);
  let soltar!: () => void;
  let avisarQueSegura!: () => void;
  const segura = new Promise<void>((ok) => {
    avisarQueSegura = ok;
  });
  const segurando = db.transaction().execute(async (trx) => {
    await sql`select 1`.execute(trx);
    await new Promise<void>((ok) => {
      soltar = ok;
      avisarQueSegura();
    });
  });
  try {
    await segura;
    const inicio = Date.now();
    const segunda = sql`select 1`.execute(db).then(
      () => 'conectou',
      (erro: Error) => erro.message,
    );
    const nunca = new Promise<string>((ok) => setTimeout(() => ok('esperou para sempre'), 5_000));
    expect(await Promise.race([segunda, nunca])).toMatch(/timeout/i);
    expect(Date.now() - inicio).toBeLessThan(3_000);
  } finally {
    soltar();
    await segurando;
    await db.destroy();
  }
});
