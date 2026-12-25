import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';
import { criarBanco, type Banco, type Trx } from '../../src/infra/banco/banco.js';
import { BancoService } from '../../src/infra/banco/banco.service.js';
import { ContextoService } from '../../src/infra/contexto/contexto.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

// lerComoPublico e lerComoPlataforma não podem abrir outra transação, com
// outra conexão do pool, de dentro da transação da requisição: com
// BANCO_POOL_MAX requisições assim ao mesmo tempo, cada uma seguraria a sua
// conexão e esperaria a segunda, e a API inteira pararia. Aqui, um pool de
// UMA conexão: a leitura noutro escopo tem de acontecer na própria transação
// e devolver o contexto da requisição no fim (senão o resto da requisição
// rodaria no escopo da plataforma, enxergando todas as clínicas).
//
// A tabela de dado de clínica da fundação é a auditoria (política de
// fronteira): uma linha de cada clínica, A e B.

let banco: BancoDeTeste;
let pool: Banco;
let servico: BancoService;
let cls: ClsService;
const A = randomUUID();
const B = randomUUID();
const USUARIO_DA_A = randomUUID();

const silencioso = { setContext: () => undefined, warn: () => undefined, error: () => undefined };

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  await banco.dono
    .insertInto('auditoria')
    .values([
      { clinica_id: A, acao: 'semente', recurso: 'teste' },
      { clinica_id: B, acao: 'semente', recurso: 'teste' },
    ])
    .execute();
  pool = criarBanco(banco.urlApp, 1, () => undefined, 2_000);
  cls = new ClsService(new AsyncLocalStorage());
  servico = new BancoService(pool, cls, new ContextoService(cls), silencioso as unknown as PinoLogger);
});

afterAll(async () => {
  await pool.destroy();
  await banco.destruir();
});

/** Uma requisição do gestor da clínica A: a transação nasce com o contexto dele. */
function comoGestorDaA<T>(fn: () => Promise<T>): Promise<T> {
  return cls.run(async () => {
    new ContextoService(cls).definir({
      requestId: 'req-teste',
      usuarioId: USUARIO_DA_A,
      tipoConta: 'staff',
      clinicaId: A,
      papel: 'gestor',
    });
    return servico.transacao(fn);
  });
}

const contextoNoBanco = (db: Banco | Trx) =>
  sql<{ escopo: string; clinica: string; pid: number }>`
    select coalesce(current_setting('app.escopo', true), '') as escopo,
           coalesce(current_setting('app.clinica_id', true), '') as clinica,
           pg_backend_pid() as pid`
    .execute(db)
    .then((r) => r.rows[0]);

/** As clínicas que a conexão enxerga na auditoria (a RLS de fronteira decide) */
const clinicasVistas = async (db: Banco | Trx) =>
  (await db.selectFrom('auditoria').select('clinica_id').distinct().where('clinica_id', 'is not', null).execute())
    .map((p) => p.clinica_id)
    .sort();

const acoesDaB = async () =>
  (await banco.dono.selectFrom('auditoria').select('acao').where('clinica_id', '=', B).orderBy('acao').execute()).map(
    (l) => l.acao,
  );

it('dentro da transação da requisição, ler noutro escopo usa a mesma conexão e devolve o contexto da requisição', async () => {
  const visto = await comoGestorDaA(async () => {
    const antes = await contextoNoBanco(servico.db());
    const publico = await servico.lerComoPublico((db) => contextoNoBanco(db));
    const plataforma = await servico.lerComoPlataforma('teste', async (db) => {
      const todas = await clinicasVistas(db);
      // Uma leitura pública no meio volta ao escopo da plataforma, não ao da requisição
      await servico.lerComoPublico((p) => contextoNoBanco(p));
      return { todas, depoisDaPublica: await clinicasVistas(db) };
    });
    const depois = await contextoNoBanco(servico.db());
    return { antes, publico, plataforma, depois, vistasDepois: await clinicasVistas(servico.db()) };
  });
  expect(visto.publico).toEqual({ escopo: 'publico', clinica: '', pid: visto.antes?.pid });
  expect(visto.plataforma.todas).toEqual([A, B].sort());
  expect(visto.plataforma.depoisDaPublica).toEqual([A, B].sort());
  // De volta à clínica da requisição: a RLS de fronteira esconde a B de novo
  expect(visto.depois).toEqual({ escopo: '', clinica: A, pid: visto.antes?.pid });
  expect(visto.vistasDepois).toEqual([A]);
});

it('a falha dentro da leitura desfaz só o que ela fez e devolve o contexto; a transação da requisição continua', async () => {
  const depois = await comoGestorDaA(async () => {
    await servico.db().insertInto('auditoria').values({ acao: 'gravado-pela-requisicao', recurso: 'teste' }).execute();
    await expect(
      servico.lerComoPlataforma('falha', async (db) => {
        await db.insertInto('auditoria').values({ clinica_id: B, acao: 'nao-pode-ficar', recurso: 'teste' }).execute();
        await sql`select 1 / 0`.execute(db);
      }),
    ).rejects.toThrow(/division by zero/);
    return { contexto: await contextoNoBanco(servico.db()), vistas: await clinicasVistas(servico.db()) };
  });
  expect(depois.contexto).toMatchObject({ escopo: '', clinica: A });
  expect(depois.vistas).toEqual([A]);
  expect(await acoesDaB()).toEqual(['semente']);
  // O que a requisição gravou ficou, com a clínica dela pelo default do contexto
  const daRequisicao = await banco.dono
    .selectFrom('auditoria')
    .select(['clinica_id', 'usuario_id'])
    .where('acao', '=', 'gravado-pela-requisicao')
    .executeTakeFirstOrThrow();
  expect(daRequisicao).toEqual({ clinica_id: A, usuario_id: USUARIO_DA_A });
});

it('fora de transação (depois do commit, rota sem transação), a leitura abre uma transação própria no escopo pedido', async () => {
  const visto = await cls.run(async () => {
    new ContextoService(cls).definir({ requestId: 'depois-do-commit', clinicaId: A });
    return servico.lerComoPlataforma('fora', async (db) => ({
      contexto: await contextoNoBanco(db),
      vistas: await clinicasVistas(db),
    }));
  });
  expect(visto.contexto).toMatchObject({ escopo: 'plataforma', clinica: '' });
  expect(visto.vistas).toEqual([A, B].sort());
});

// Quem grava em paralelo (vários trabalhadores, cada resultado na sua)
// precisa de uma transação de verdade, do pool. Com lerComoPlataforma (que,
// dentro de uma transação, usa a mesma), os trabalhadores dividiriam a
// transação de quem estivesse em volta, com savepoints e contextos trocados
// entre si, e o resultado sumiria quando a de fora desfizesse.
it('emTransacaoPropria, mesmo de dentro da transação da requisição, abre outra do pool no escopo da plataforma: o que ela grava fica, mesmo que a de fora desfaça', async () => {
  const poolMaior = criarBanco(banco.urlApp, 4, () => undefined, 2_000);
  const clsMaior = new ClsService(new AsyncLocalStorage());
  const contextoMaior = new ContextoService(clsMaior);
  const servicoMaior = new BancoService(poolMaior, clsMaior, contextoMaior, silencioso as unknown as PinoLogger);
  const transacaoNoBanco = (db: Banco | Trx) =>
    sql<{ txid: string }>`select txid_current()::text as txid`.execute(db).then((r) => r.rows[0]?.txid);
  let deFora: string | undefined;
  let trabalhadores: Array<{ escopo?: string; txid?: string }> = [];
  try {
    await expect(
      clsMaior.run(async () => {
        contextoMaior.definir({
          requestId: 'req-com-trabalhadores',
          usuarioId: USUARIO_DA_A,
          tipoConta: 'staff',
          clinicaId: A,
          papel: 'gestor',
        });
        return servicoMaior.transacao(async () => {
          deFora = await transacaoNoBanco(servicoMaior.db());
          trabalhadores = await Promise.all(
            [1, 2, 3].map((i) =>
              servicoMaior.emTransacaoPropria(`trabalhador-${i}`, async (db) => {
                const visto = { escopo: (await contextoNoBanco(db))?.escopo, txid: await transacaoNoBanco(db) };
                if (i === 1)
                  await db
                    .insertInto('auditoria')
                    .values({ clinica_id: B, acao: 'gravado-pelo-trabalhador', recurso: 'teste' })
                    .execute();
                return visto;
              }),
            ),
          );
          throw new Error('a requisição desfaz');
        });
      }),
    ).rejects.toThrow('a requisição desfaz');
    expect(trabalhadores).toHaveLength(3);
    for (const t of trabalhadores) {
      expect(t.escopo).toBe('plataforma');
      expect(t.txid).not.toBe(deFora);
    }
    // Cada trabalhador na sua: nenhum dividiu transação com outro
    expect(new Set(trabalhadores.map((t) => t.txid)).size).toBe(3);
    expect(await acoesDaB()).toEqual(['gravado-pelo-trabalhador', 'semente']);
  } finally {
    await poolMaior.destroy();
  }
});
