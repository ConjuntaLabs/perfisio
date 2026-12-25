import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import type { Trx } from '../../src/infra/banco/banco.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comContexto, comoPlataforma } from '../apoio/contexto.js';

// A RLS, as FKs compostas e os privilégios das 11 tabelas da P4, como pf_app
// (o papel da API), sem passar pelo Nest: a segunda barreira, que vale mesmo
// que um serviço esqueça o filtro de clínica (R6).
//
// A clínica A (gestora Ana, ficha FA) e a clínica B (gestor Beto, ficha FB),
// cada uma com um registro em cada tabela.

let banco: BancoDeTeste;

const A = randomUUID();
const B = randomUUID();
const [ANA, BETO] = [randomUUID(), randomUUID()];
const [FA, FB] = [randomUUID(), randomUUID()];
const [PA, PB] = [randomUUID(), randomUUID()];
const [KA, KB] = [randomUUID(), randomUUID()];
const [CA, CB] = [randomUUID(), randomUUID()];

const staff = (usuarioId: string, clinicaId: string, fisioId: string) =>
  ({ usuarioId, tipoConta: 'staff', clinicaId, papel: 'gestor', fisioId }) satisfies Partial<ContextoRequisicao>;
const ana = staff(ANA, A, FA);
const beto = staff(BETO, B, FB);

const TABELAS = [
  'leads',
  'pacotes',
  'fisio_pacotes',
  'pagamentos',
  'convenios',
  'despesas',
  'campanhas',
  'campanha_envios',
  'descadastros',
  'posts_sociais',
  'notificacoes',
] as const;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  const d = banco.dono;
  await d
    .insertInto('clinicas')
    .values([
      { id: A, nome: 'Clínica A' },
      { id: B, nome: 'Clínica B' },
    ])
    .execute();
  await d
    .insertInto('usuarios')
    .values([
      { id: ANA, nome: 'Ana', email: 'ana@a.com' },
      { id: BETO, nome: 'Beto', email: 'beto@b.com' },
    ])
    .execute();
  await d
    .insertInto('fisios')
    .values([
      { id: FA, clinica_id: A, usuario_id: ANA, nome: 'Ana' },
      { id: FB, clinica_id: B, usuario_id: BETO, nome: 'Beto' },
    ])
    .execute();
  await d
    .insertInto('pacotes')
    .values([
      { id: KA, clinica_id: A, nome: 'Pacote A', valor: 1000, sessoes: 10 },
      { id: KB, clinica_id: B, nome: 'Pacote B', valor: 1000, sessoes: 10 },
    ])
    .execute();
  await d
    .insertInto('pacientes')
    .values([
      { id: PA, clinica_id: A, nome: 'Paciente A', email: 'pa@x.com', pacote_id: KA },
      { id: PB, clinica_id: B, nome: 'Paciente B', email: 'pb@x.com', pacote_id: KB },
    ])
    .execute();
  for (const [clinica, ficha, paciente, pacote, campanha] of [
    [A, FA, PA, KA, CA],
    [B, FB, PB, KB, CB],
  ] as const) {
    await d.insertInto('leads').values({ clinica_id: clinica, nome: 'Lead', fisio_id: ficha }).execute();
    await d
      .insertInto('fisio_pacotes')
      .values({ clinica_id: clinica, fisio_id: ficha, pacote_id: pacote, ativo: true })
      .execute();
    await d
      .insertInto('pagamentos')
      .values({ clinica_id: clinica, paciente_id: paciente, pacote_id: pacote, valor: 10 })
      .execute();
    await d.insertInto('convenios').values({ clinica_id: clinica, nome: 'Unimed' }).execute();
    await d
      .insertInto('despesas')
      .values({ clinica_id: clinica, descricao: 'Aluguel', valor: 10, fisio_id: ficha })
      .execute();
    await d.insertInto('campanhas').values({ id: campanha, clinica_id: clinica, assunto: 'Oi', corpo: 'Oi' }).execute();
    await d
      .insertInto('campanha_envios')
      .values({ clinica_id: clinica, campanha_id: campanha, paciente_id: paciente, email: 'p@x.com' })
      .execute();
    await d.insertInto('descadastros').values({ clinica_id: clinica, email: 'saiu@x.com' }).execute();
    await d.insertInto('posts_sociais').values({ clinica_id: clinica, legenda: 'Post' }).execute();
    await d.insertInto('notificacoes').values({ clinica_id: clinica, fisio_id: ficha, titulo: 'Aviso' }).execute();
  }
});

afterAll(async () => {
  await banco.destruir();
});

async function contar(contexto: Partial<ContextoRequisicao>, tabela: (typeof TABELAS)[number]): Promise<number> {
  return comContexto(banco.app, contexto, async (trx) => {
    const r = await sql<{ n: number }>`select count(*)::int as n from ${sql.table(tabela)}`.execute(trx);
    return r.rows[0]?.n ?? -1;
  });
}

describe('a fronteira entre clínicas em cada tabela da P4', () => {
  it.each(TABELAS)('%s: a clínica vê só a dela; a plataforma vê todas; sem contexto, nada', async (tabela) => {
    const total = await comoPlataforma(banco.app, async (trx) => {
      const r = await sql<{ n: number; a: number }>`
        select count(*)::int as n, count(*) filter (where clinica_id = ${A})::int as a from ${sql.table(tabela)}`.execute(
        trx,
      );
      return r.rows[0] as { n: number; a: number };
    });
    expect(total.a).toBeGreaterThan(0);
    expect(total.n).toBeGreaterThan(total.a);
    expect(await contar(ana, tabela)).toBe(total.a);
    expect(await contar(beto, tabela)).toBe(total.n - total.a);
    expect(await contar({}, tabela)).toBe(0);
    expect(await contar({ escopo: 'publico' }, tabela)).toBe(0);
  });

  it('gravar uma linha com a clínica de outra é recusado pela política (42501)', async () => {
    const tentativas: Array<(trx: Trx) => Promise<unknown>> = [
      (trx) => trx.insertInto('leads').values({ clinica_id: B, nome: 'Forjado' }).execute(),
      (trx) => trx.insertInto('pacotes').values({ clinica_id: B, nome: 'Forjado' }).execute(),
      (trx) => trx.insertInto('pagamentos').values({ clinica_id: B, valor: 1 }).execute(),
      (trx) => trx.insertInto('convenios').values({ clinica_id: B, nome: 'Forjado' }).execute(),
      (trx) => trx.insertInto('despesas').values({ clinica_id: B, descricao: 'Forjado', valor: 1 }).execute(),
      (trx) => trx.insertInto('campanhas').values({ clinica_id: B, assunto: 'Forjado', corpo: 'x' }).execute(),
      (trx) => trx.insertInto('descadastros').values({ clinica_id: B, email: 'forjado@x.com' }).execute(),
      (trx) => trx.insertInto('posts_sociais').values({ clinica_id: B, legenda: 'Forjado' }).execute(),
      (trx) => trx.insertInto('notificacoes').values({ clinica_id: B, titulo: 'Forjado' }).execute(),
    ];
    for (const tentativa of tentativas) {
      await expect(comContexto(banco.app, ana, tentativa)).rejects.toMatchObject({ code: '42501' });
    }
    // O update e o delete cegos na outra clínica não acham nada
    const r = await comContexto(banco.app, ana, async (trx) => ({
      pagamentos: (
        await trx.updateTable('pagamentos').set({ status: 'pago' }).where('clinica_id', '=', B).executeTakeFirst()
      ).numUpdatedRows,
      leads: (await trx.deleteFrom('leads').where('clinica_id', '=', B).executeTakeFirst()).numDeletedRows,
      pacotes: (await trx.deleteFrom('pacotes').where('id', '=', KB).executeTakeFirst()).numDeletedRows,
    }));
    expect(r).toEqual({ pagamentos: 0n, leads: 0n, pacotes: 0n });
  });
});

describe('as FKs compostas: nenhuma referência atravessa clínica (R6)', () => {
  const FK = { code: '23503' };
  const daA = (fn: (trx: Trx) => Promise<unknown>) => comContexto(banco.app, ana, fn);

  it.each<[string, (trx: Trx) => Promise<unknown>]>([
    [
      'pacientes.pacote_id → pacote da B',
      (trx) => trx.updateTable('pacientes').set({ pacote_id: KB }).where('id', '=', PA).execute(),
    ],
    [
      'leads.fisio_id → ficha da B',
      (trx) => trx.insertInto('leads').values({ clinica_id: A, nome: 'Lead', fisio_id: FB }).execute(),
    ],
    [
      'leads.paciente_id → paciente da B',
      (trx) => trx.insertInto('leads').values({ clinica_id: A, nome: 'Lead', paciente_id: PB }).execute(),
    ],
    [
      'fisio_pacotes → pacote da B',
      (trx) =>
        trx.insertInto('fisio_pacotes').values({ clinica_id: A, fisio_id: FA, pacote_id: KB, ativo: true }).execute(),
    ],
    [
      'pagamentos.paciente_id → paciente da B',
      (trx) => trx.insertInto('pagamentos').values({ clinica_id: A, paciente_id: PB, valor: 1 }).execute(),
    ],
    [
      'pagamentos.pacote_id → pacote da B',
      (trx) => trx.insertInto('pagamentos').values({ clinica_id: A, pacote_id: KB, valor: 1 }).execute(),
    ],
    [
      'despesas.fisio_id → ficha da B',
      (trx) =>
        trx.insertInto('despesas').values({ clinica_id: A, descricao: 'Repasse', valor: 1, fisio_id: FB }).execute(),
    ],
    [
      'campanha_envios.campanha_id → campanha da B',
      (trx) =>
        trx
          .insertInto('campanha_envios')
          .values({ clinica_id: A, campanha_id: CB, paciente_id: PA, email: 'z@x.com' })
          .execute(),
    ],
    [
      'campanha_envios.paciente_id → paciente da B',
      (trx) =>
        trx
          .insertInto('campanha_envios')
          .values({ clinica_id: A, campanha_id: CA, paciente_id: PB, email: 'z@x.com' })
          .execute(),
    ],
    [
      'notificacoes.fisio_id → ficha da B',
      (trx) => trx.insertInto('notificacoes').values({ clinica_id: A, fisio_id: FB, titulo: 'x' }).execute(),
    ],
  ])('%s', async (_caso, gravar) => {
    await expect(daA(gravar)).rejects.toMatchObject(FK);
  });

  it('apagar o pacote solta o paciente (set null só do pacote_id: a clínica fica) e apaga as escolhas do perfil', async () => {
    const pacote = randomUUID();
    const paciente = randomUUID();
    await daA(async (trx) => {
      await trx.insertInto('pacotes').values({ id: pacote, clinica_id: A, nome: 'Pacote Temporário' }).execute();
      await trx
        .insertInto('pacientes')
        .values({ id: paciente, clinica_id: A, nome: 'Paciente Solto', pacote_id: pacote })
        .execute();
      await trx
        .insertInto('fisio_pacotes')
        .values({ clinica_id: A, fisio_id: FA, pacote_id: pacote, ativo: true })
        .execute();
      await trx.deleteFrom('pacotes').where('id', '=', pacote).execute();
    });
    const p = await banco.dono
      .selectFrom('pacientes')
      .select(['clinica_id', 'pacote_id'])
      .where('id', '=', paciente)
      .executeTakeFirstOrThrow();
    expect(p).toEqual({ clinica_id: A, pacote_id: null });
    expect(
      await banco.dono.selectFrom('fisio_pacotes').select('ativo').where('pacote_id', '=', pacote).execute(),
    ).toEqual([]);
  });
});

describe('as unicidades que seguram as corridas (R15, R16)', () => {
  const DUPLICADO = { code: '23505' };
  const daA = (fn: (trx: Trx) => Promise<unknown>) => comContexto(banco.app, ana, fn);

  it('o nome do pacote e o do convênio, sem diferença de maiúsculas', async () => {
    await expect(
      daA((trx) => trx.insertInto('pacotes').values({ clinica_id: A, nome: 'PACOTE A' }).execute()),
    ).rejects.toMatchObject({ ...DUPLICADO, constraint: 'pacotes_nome_por_clinica' });
    await expect(
      daA((trx) => trx.insertInto('convenios').values({ clinica_id: A, nome: 'unimed' }).execute()),
    ).rejects.toMatchObject({ ...DUPLICADO, constraint: 'convenios_nome_por_clinica' });
  });

  it('um lead por paciente convertido; uma comissão gerada por profissional e mês', async () => {
    await daA((trx) =>
      trx.insertInto('leads').values({ clinica_id: A, nome: 'Convertido', paciente_id: PA }).execute(),
    );
    await expect(
      daA((trx) => trx.insertInto('leads').values({ clinica_id: A, nome: 'De Novo', paciente_id: PA }).execute()),
    ).rejects.toMatchObject({ ...DUPLICADO, constraint: 'leads_um_por_paciente' });
    const comissao = {
      clinica_id: A,
      descricao: 'Comissão',
      categoria: 'comissao',
      fisio_id: FA,
      competencia: '2026-10',
      valor: 100,
      origem: 'comissao_gerada',
    };
    await daA((trx) => trx.insertInto('despesas').values(comissao).execute());
    await expect(daA((trx) => trx.insertInto('despesas').values(comissao).execute())).rejects.toMatchObject({
      ...DUPLICADO,
      constraint: 'despesas_uma_comissao_gerada',
    });
    // A despesa manual do mesmo mês não esbarra no índice
    await daA((trx) =>
      trx
        .insertInto('despesas')
        .values({ ...comissao, origem: 'manual' })
        .execute(),
    );
  });
});

describe('o que a API não faz nessas tabelas (GRANT)', () => {
  it('a campanha não se apaga nem muda o texto; o descadastro não se desfaz; a notificação só vira lida', async () => {
    const NEGADO = { code: '42501' };
    const comandos = [
      sql`delete from campanhas`,
      sql`update campanhas set assunto = 'outro'`,
      sql`update campanhas set total = 0`,
      sql`delete from campanha_envios`,
      sql`update campanha_envios set email = 'x@y.z'`,
      sql`delete from descadastros`,
      sql`update descadastros set email = 'x@y.z'`,
      sql`update notificacoes set titulo = 'outro'`,
    ];
    for (const comando of comandos) {
      await expect(comContexto(banco.app, ana, (trx) => comando.execute(trx))).rejects.toMatchObject(NEGADO);
    }
    const lidas = await comContexto(banco.app, ana, (trx) =>
      trx.updateTable('notificacoes').set({ lida: true }).executeTakeFirst(),
    );
    expect(lidas.numUpdatedRows).toBe(1n);
  });
});

describe('os índices cobrem as listas e a fila (R27)', () => {
  // Com tabelas pequenas, o planejador escolhe qualquer índice que sirva: o
  // que importa é nunca varrer a tabela inteira
  it.each([
    [
      'os leads',
      sql`select id from leads where clinica_id = ${A} order by criado_em desc, id desc`,
      ['idx_leads_lista'],
    ],
    ['os pacotes', sql`select id from pacotes where clinica_id = ${A} order by criado_em, id`, ['idx_pacotes_lista']],
    [
      'as cobranças',
      sql`select id from pagamentos where clinica_id = ${A} order by vencimento nulls last`,
      ['idx_pagamentos_vencimento'],
    ],
    [
      'as despesas',
      sql`select id from despesas where clinica_id = ${A} order by criado_em, id`,
      ['idx_despesas_lista'],
    ],
    [
      'as campanhas',
      sql`select id from campanhas where clinica_id = ${A} order by criado_em desc, id desc`,
      ['idx_campanhas_lista'],
    ],
    [
      'a fila das campanhas',
      sql`select id from campanha_envios where status = 'pendente' order by criado_em limit 200`,
      ['idx_campanha_envios_fila', 'idx_campanha_envios_pendentes', 'idx_campanha_envios_email'],
    ],
    [
      'o sino',
      sql`select id from notificacoes where clinica_id = ${A} order by criado_em desc limit 30`,
      ['idx_notificacoes_clinica', 'idx_notificacoes_ficha'],
    ],
  ])('%s', async (_lista, consulta, indices) => {
    const plano = await banco.dono.transaction().execute(async (trx) => {
      await sql`set local enable_seqscan = off`.execute(trx);
      const r = await sql<{ 'QUERY PLAN': string }>`explain ${consulta}`.execute(trx);
      return r.rows.map((l) => l['QUERY PLAN']).join('\n');
    });
    expect(plano).not.toContain('Seq Scan');
    expect(indices.some((indice) => plano.includes(indice))).toBe(true);
  });
});
