import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import type { DB } from '../../src/infra/banco/tipos.gerados.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comContexto, comoPlataforma } from '../apoio/contexto.js';

// A RLS e as constraints das tabelas da P3, como pf_app (o papel da API),
// sem passar pelo Nest: a segunda barreira, que vale mesmo que um serviço
// esqueça o filtro (R0, R6, R9, R13).
//
// A clínica A: a gestora Ana, a recepcionista Rita, os fisios Fábio (ficha
// FA) e Carla (ficha FC). A clínica B: o gestor Beto (ficha FB). O paciente
// PA1 é do Fábio, o PA2 da Carla, o PB1 da clínica B.

let banco: BancoDeTeste;

const A = randomUUID();
const B = randomUUID();
const [ANA, RITA, FABIO, CARLA, BETO, SARA] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];
const [FA, FC, FB] = [randomUUID(), randomUUID(), randomUUID()];
const [PA1, PA2, PB1] = [randomUUID(), randomUUID(), randomUUID()];
const [TA1, TA2, TB1] = [randomUUID(), randomUUID(), randomUUID()];
const [SA1, SA2, SB1] = [randomUUID(), randomUUID(), randomUUID()];
const [EA1, EA2, EB1] = [randomUUID(), randomUUID(), randomUUID()];
const [XA1, XA2, XB1] = [randomUUID(), randomUUID(), randomUUID()];

const staff = (usuarioId: string, clinicaId: string, papel: 'gestor' | 'recepcao' | 'fisio', fisioId?: string) =>
  ({ usuarioId, tipoConta: 'staff', clinicaId, papel, fisioId }) satisfies Partial<ContextoRequisicao>;
const ana = staff(ANA, A, 'gestor');
const rita = staff(RITA, A, 'recepcao');
const fabio = staff(FABIO, A, 'fisio', FA);
const beto = staff(BETO, B, 'gestor', FB);
const sara: Partial<ContextoRequisicao> = { ...staff(SARA, A, 'gestor'), impersonacao: true };

const chave = (clinica: string, paciente: string, id: string) => `anexos/${clinica}/${paciente}/${id}.pdf`;

const TABELAS = ['pacientes', 'agendamentos', 'tratamentos', 'evolucoes', 'anexos', 'prontuario_historico'] as const;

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
      { id: RITA, nome: 'Rita', email: 'rita@a.com' },
      { id: FABIO, nome: 'Fábio', email: 'fabio@a.com' },
      { id: CARLA, nome: 'Carla', email: 'carla@a.com' },
      { id: BETO, nome: 'Beto', email: 'beto@b.com' },
      { id: SARA, nome: 'Sara', email: 'sara@perfisio.com', superadmin: true },
    ])
    .execute();
  await d
    .insertInto('fisios')
    .values([
      { id: FA, clinica_id: A, usuario_id: FABIO, nome: 'Fábio' },
      { id: FC, clinica_id: A, usuario_id: CARLA, nome: 'Carla' },
      { id: FB, clinica_id: B, usuario_id: BETO, nome: 'Beto' },
    ])
    .execute();
  await d
    .insertInto('pacientes')
    .values([
      { id: PA1, clinica_id: A, nome: 'Paciente do Fábio', fisio_id: FA },
      { id: PA2, clinica_id: A, nome: 'Paciente da Carla', fisio_id: FC },
      { id: PB1, clinica_id: B, nome: 'Paciente da B', fisio_id: FB },
    ])
    .execute();
  await d
    .insertInto('tratamentos')
    .values([
      { id: TA1, clinica_id: A, paciente_id: PA1, titulo: 'Ombro', inicio: '2026-09-01' },
      { id: TA2, clinica_id: A, paciente_id: PA2, titulo: 'Joelho', inicio: '2026-09-01' },
      { id: TB1, clinica_id: B, paciente_id: PB1, titulo: 'Coluna', inicio: '2026-09-01' },
    ])
    .execute();
  await d
    .insertInto('agendamentos')
    .values([
      { id: SA1, clinica_id: A, fisio_id: FA, paciente_id: PA1, tratamento_id: TA1, data: '2026-10-01', hora: '08:00' },
      { id: SA2, clinica_id: A, fisio_id: FC, paciente_id: PA2, data: '2026-10-01', hora: '09:00' },
      { id: SB1, clinica_id: B, fisio_id: FB, paciente_id: PB1, data: '2026-10-01', hora: '10:00' },
    ])
    .execute();
  await d
    .insertInto('evolucoes')
    .values([
      { id: EA1, clinica_id: A, paciente_id: PA1, data: '2026-10-01', s: 'S1', criado_por: FABIO },
      { id: EA2, clinica_id: A, paciente_id: PA2, data: '2026-10-01', s: 'S2', criado_por: CARLA },
      { id: EB1, clinica_id: B, paciente_id: PB1, data: '2026-10-01', s: 'S3', criado_por: BETO },
    ])
    .execute();
  const anexo = (id: string, clinica: string, paciente: string, por: string) => ({
    id,
    clinica_id: clinica,
    paciente_id: paciente,
    nome: 'exame.pdf',
    tipo: 'application/pdf',
    tamanho: 100,
    chave: chave(clinica, paciente, id),
    criado_por: por,
  });
  await d
    .insertInto('anexos')
    .values([anexo(XA1, A, PA1, FABIO), anexo(XA2, A, PA2, CARLA), anexo(XB1, B, PB1, BETO)])
    .execute();
  // Uma versão no histórico de cada clínica (o gatilho grava)
  await d.updateTable('tratamentos').set({ descricao: 'v2' }).where('id', 'in', [TA1, TB1]).execute();
});

afterAll(async () => {
  await banco.destruir();
});

function ids(linhas: Array<{ id: string }>): string[] {
  return linhas.map((l) => l.id).sort();
}

async function contar(db: Kysely<DB>, contexto: Partial<ContextoRequisicao>, tabela: (typeof TABELAS)[number]) {
  return comContexto(db, contexto, async (trx) => {
    const r = await sql<{ n: number }>`select count(*)::int as n from ${sql.table(tabela)}`.execute(trx);
    return r.rows[0]?.n ?? -1;
  });
}

describe('a fronteira entre clínicas em cada tabela da P3', () => {
  it.each(TABELAS)('%s: a clínica vê só a dela; a plataforma vê todas', async (tabela) => {
    const total = await comoPlataforma(banco.app, async (trx) => {
      const r = await sql<{ n: number; a: number }>`
        select count(*)::int as n, count(*) filter (where clinica_id = ${A})::int as a from ${sql.table(tabela)}`.execute(
        trx,
      );
      return r.rows[0] as { n: number; a: number };
    });
    expect(total.n).toBeGreaterThan(total.a);
    expect(await contar(banco.app, ana, tabela)).toBe(total.a);
    expect(await contar(banco.app, beto, tabela)).toBe(total.n - total.a);
    // Sem contexto: nada
    expect(await contar(banco.app, {}, tabela)).toBe(0);
  });

  it('gravar uma linha com a clínica de outra é recusado pela política (42501)', async () => {
    const tentativas: Array<(trx: Parameters<Parameters<typeof comContexto>[2]>[0]) => Promise<unknown>> = [
      (trx) => trx.insertInto('pacientes').values({ clinica_id: B, nome: 'Forjado' }).execute(),
      (trx) =>
        trx
          .insertInto('agendamentos')
          .values({ clinica_id: B, fisio_id: FB, data: '2026-10-02', hora: '08:00' })
          .execute(),
      (trx) =>
        trx
          .insertInto('tratamentos')
          .values({ clinica_id: B, paciente_id: PB1, titulo: 'Ombro', inicio: '2026-10-01' })
          .execute(),
      (trx) =>
        trx
          .insertInto('evolucoes')
          .values({ clinica_id: B, paciente_id: PB1, data: '2026-10-01', criado_por: ANA })
          .execute(),
    ];
    for (const tentativa of tentativas) {
      await expect(comContexto(banco.app, ana, tentativa)).rejects.toMatchObject({ code: '42501' });
    }
    // E o update cego da outra clínica não acha nada (o furo antigo do saldo, R6)
    const r = await comContexto(banco.app, ana, (trx) =>
      trx
        .updateTable('pacientes')
        .set({ sessoes_feitas: sql`sessoes_feitas + 1` })
        .where('id', '=', PB1)
        .executeTakeFirst(),
    );
    expect(r.numUpdatedRows).toBe(0n);
  });
});

describe('as FKs compostas e triplas: nenhuma referência atravessa clínica ou paciente (R6, R13)', () => {
  const FK = { code: '23503' };
  const daA = (fn: Parameters<typeof comContexto>[2]) => comContexto(banco.app, ana, fn);

  it('pacientes: a ficha de outra clínica', async () => {
    await expect(
      daA((trx) =>
        trx.insertInto('pacientes').values({ clinica_id: A, nome: 'Paciente Novo', fisio_id: FB }).execute(),
      ),
    ).rejects.toMatchObject(FK);
  });

  it('agendamentos: paciente e ficha de outra clínica; a ocorrência de outro paciente', async () => {
    const base = { clinica_id: A, data: '2026-10-03', hora: '08:00' };
    await expect(
      daA((trx) =>
        trx
          .insertInto('agendamentos')
          .values({ ...base, fisio_id: FA, paciente_id: PB1 })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
    await expect(
      daA((trx) =>
        trx
          .insertInto('agendamentos')
          .values({ ...base, fisio_id: FB })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
    await expect(
      daA((trx) =>
        trx
          .insertInto('agendamentos')
          .values({ ...base, fisio_id: FA, paciente_id: PA1, tratamento_id: TA2 })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
    await expect(
      daA((trx) =>
        trx
          .insertInto('agendamentos')
          .values({ ...base, fisio_id: FA, paciente_id: PA1, tratamento_id: TB1 })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
  });

  it('tratamentos: paciente e ficha de outra clínica', async () => {
    const base = { clinica_id: A, titulo: 'Ombro', inicio: '2026-10-01' };
    await expect(
      daA((trx) =>
        trx
          .insertInto('tratamentos')
          .values({ ...base, paciente_id: PB1 })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
    await expect(
      daA((trx) =>
        trx
          .insertInto('tratamentos')
          .values({ ...base, paciente_id: PA1, fisio_id: FB })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
  });

  it('evoluções: paciente de outra clínica; ocorrência e sessão de outro paciente; ficha de outra clínica', async () => {
    const base = { clinica_id: A, data: '2026-10-01', criado_por: ANA };
    await expect(
      daA((trx) =>
        trx
          .insertInto('evolucoes')
          .values({ ...base, paciente_id: PB1 })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
    await expect(
      daA((trx) =>
        trx
          .insertInto('evolucoes')
          .values({ ...base, paciente_id: PA1, tratamento_id: TA2 })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
    await expect(
      daA((trx) =>
        trx
          .insertInto('evolucoes')
          .values({ ...base, paciente_id: PA1, agendamento_id: SA2 })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
    await expect(
      daA((trx) =>
        trx
          .insertInto('evolucoes')
          .values({ ...base, paciente_id: PA1, agendamento_id: SB1 })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
    await expect(
      daA((trx) =>
        trx
          .insertInto('evolucoes')
          .values({ ...base, paciente_id: PA1, fisio_id: FB })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
  });

  it('anexos: paciente de outra clínica; ocorrência de outro paciente', async () => {
    const id = randomUUID();
    const base = { id, clinica_id: A, nome: 'a.pdf', tipo: 'application/pdf', tamanho: 1, criado_por: ANA };
    await expect(
      daA((trx) =>
        trx
          .insertInto('anexos')
          .values({ ...base, paciente_id: PB1, chave: chave(A, PB1, id) })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
    await expect(
      daA((trx) =>
        trx
          .insertInto('anexos')
          .values({ ...base, paciente_id: PA1, tratamento_id: TA2, chave: chave(A, PA1, id) })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
  });

  it('o histórico: paciente de outra clínica', async () => {
    await expect(
      daA((trx) =>
        trx
          .insertInto('prontuario_historico')
          .values({
            clinica_id: A,
            recurso: 'evolucao',
            recurso_id: EA1,
            paciente_id: PB1,
            acao: 'alteracao',
            versao: '{}',
          })
          .execute(),
      ),
    ).rejects.toMatchObject(FK);
  });
});

describe('o alcance do fisio (alcance_do_fisio, restritiva): nem um serviço sem filtro abre o paciente alheio (R0)', () => {
  it('a consulta crua no contexto do fisio só vê os pacientes dele, as sessões dele e o prontuário deles', async () => {
    await comContexto(banco.app, fabio, async (trx) => {
      expect(ids(await trx.selectFrom('pacientes').select('id').execute())).toEqual([PA1]);
      expect(ids(await trx.selectFrom('agendamentos').select('id').execute())).toEqual([SA1]);
      expect(ids(await trx.selectFrom('tratamentos').select('id').execute())).toEqual([TA1]);
      expect(ids(await trx.selectFrom('evolucoes').select('id').execute())).toEqual([EA1]);
      expect(ids(await trx.selectFrom('anexos').select('id').execute())).toEqual([XA1]);
    });
  });

  it('o paciente que teve sessão com ele entra no alcance; a sessão excluída tira', async () => {
    const sessao = await banco.dono
      .insertInto('agendamentos')
      .values({ clinica_id: A, fisio_id: FA, paciente_id: PA2, data: '2026-10-05', hora: '08:00' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const ve = () =>
      comContexto(banco.app, fabio, async (trx) => ids(await trx.selectFrom('pacientes').select('id').execute()));
    expect(await ve()).toEqual([PA1, PA2].sort());
    await banco.dono.updateTable('agendamentos').set({ excluido_em: new Date() }).where('id', '=', sessao.id).execute();
    expect(await ve()).toEqual([PA1]);
  });

  it('o fisio não grava no prontuário nem no paciente alheio, nem marca no nome do colega', async () => {
    await expect(
      comContexto(banco.app, fabio, (trx) =>
        trx
          .insertInto('evolucoes')
          .values({ clinica_id: A, paciente_id: PA2, data: '2026-10-01', criado_por: FABIO })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, fabio, (trx) =>
        trx
          .insertInto('agendamentos')
          .values({ clinica_id: A, fisio_id: FC, data: '2026-10-02', hora: '08:00' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const alterou = await comContexto(banco.app, fabio, (trx) =>
      trx.updateTable('pacientes').set({ obs: 'mexido' }).where('id', '=', PA2).executeTakeFirst(),
    );
    expect(alterou.numUpdatedRows).toBe(0n);
  });

  it('app.paciente_do_fisio_atual só responde pela clínica ativa e pelo fisio do contexto', async () => {
    const resposta = (contexto: Partial<ContextoRequisicao>, clinica: string, paciente: string) =>
      comContexto(banco.app, contexto, async (trx) => {
        const r = await sql<{ ok: boolean }>`select app.paciente_do_fisio_atual(${clinica}, ${paciente}) as ok`.execute(
          trx,
        );
        return r.rows[0]?.ok;
      });
    expect(await resposta(fabio, A, PA1)).toBe(true);
    expect(await resposta(fabio, A, PA2)).toBe(false);
    expect(await resposta(fabio, B, PB1)).toBe(false);
    expect(await resposta(ana, A, PA1)).toBe(false);
  });
});

describe('a recepção e a impersonação não leem conteúdo clínico (sem_recepcao, sem_impersonacao)', () => {
  it.each([
    ['a recepção', rita],
    ['a impersonação', sara],
  ])('%s: zero linhas de evoluções, anexos e histórico; não grava neles', async (_quem, contexto) => {
    for (const tabela of ['evolucoes', 'anexos', 'prontuario_historico'] as const) {
      expect(await contar(banco.app, contexto, tabela)).toBe(0);
    }
    await expect(
      comContexto(banco.app, contexto, (trx) =>
        trx
          .insertInto('evolucoes')
          .values({ clinica_id: A, paciente_id: PA1, data: '2026-10-01', criado_por: ANA })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    // Os pacientes, a agenda e os tratamentos continuam (o serviço tira a avaliação)
    expect(await contar(banco.app, contexto, 'pacientes')).toBeGreaterThan(0);
    expect(await contar(banco.app, contexto, 'tratamentos')).toBeGreaterThan(0);
  });

  it('a gestão (fora da impersonação) lê o prontuário da clínica', async () => {
    expect(await contar(banco.app, ana, 'evolucoes')).toBeGreaterThan(0);
    expect(await contar(banco.app, ana, 'prontuario_historico')).toBeGreaterThan(0);
  });
});

describe('o prontuário nunca é apagado de verdade (R9)', () => {
  it.each(TABELAS)('delete from %s como pf_app: permissão negada', async (tabela) => {
    await expect(
      comoPlataforma(banco.app, (trx) => sql`delete from ${sql.table(tabela)}`.execute(trx)),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('o histórico não se altera; o anexo não troca de arquivo, de tipo nem de paciente', async () => {
    await expect(
      comoPlataforma(banco.app, (trx) => sql`update prontuario_historico set acao = 'alteracao'`.execute(trx)),
    ).rejects.toMatchObject({ code: '42501' });
    for (const coluna of ['chave', 'tipo', 'tamanho', 'paciente_id', 'clinica_id']) {
      await expect(
        comContexto(banco.app, ana, (trx) =>
          sql`update anexos set ${sql.ref(coluna)} = ${sql.ref(coluna)}`.execute(trx),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    }
    const nome = await comContexto(banco.app, ana, (trx) =>
      trx.updateTable('anexos').set({ nome: 'renomeado.pdf' }).where('id', '=', XA1).executeTakeFirst(),
    );
    expect(nome.numUpdatedRows).toBe(1n);
  });

  it('cada alteração guarda a versão anterior, com quem alterou; a exclusão lógica também', async () => {
    await comContexto(banco.app, fabio, (trx) =>
      trx.updateTable('evolucoes').set({ s: 'S1 corrigido' }).where('id', '=', EA1).execute(),
    );
    await comContexto(banco.app, fabio, (trx) =>
      trx
        .updateTable('evolucoes')
        .set({ excluido_em: new Date(), excluido_por: FABIO })
        .where('id', '=', EA1)
        .execute(),
    );
    const versoes = await banco.dono
      .selectFrom('prontuario_historico')
      .select(['recurso', 'acao', 'versao', 'alterado_por', 'clinica_id', 'paciente_id'])
      .where('recurso_id', '=', EA1)
      .orderBy('alterado_em')
      .execute();
    expect(versoes.map((v) => [v.recurso, v.acao, (v.versao as { s: string }).s, v.alterado_por])).toEqual([
      ['evolucao', 'alteracao', 'S1', FABIO],
      ['evolucao', 'exclusao', 'S1 corrigido', FABIO],
    ]);
    expect(versoes[0]).toMatchObject({ clinica_id: A, paciente_id: PA1 });
  });

  it('o paciente de uma linha do prontuário não muda (gatilho paciente_imutavel, R13)', async () => {
    for (const [tabela, id] of [
      ['tratamentos', TA2],
      ['evolucoes', EA2],
    ] as const) {
      await expect(
        comContexto(banco.app, ana, (trx) =>
          sql`update ${sql.table(tabela)} set paciente_id = ${PA1} where id = ${id}`.execute(trx),
        ),
      ).rejects.toMatchObject({ code: 'P0001', constraint: 'paciente_imutavel' });
    }
  });
});

describe('as CHECKs do prontuário', () => {
  it('a avaliação só com as chaves da tela, todas texto de até 10.000 caracteres', async () => {
    const inserir = (avaliacao: unknown) =>
      comContexto(banco.app, ana, (trx) =>
        trx
          .insertInto('tratamentos')
          .values({
            clinica_id: A,
            paciente_id: PA1,
            titulo: 'Teste',
            inicio: '2026-10-01',
            avaliacao: JSON.stringify(avaliacao),
          })
          .execute(),
      );
    await inserir({ hma: 'ok', conduta: '' });
    for (const ruim of [{ script: 'x' }, { hma: 1 }, { hma: 'x'.repeat(10_001) }, ['lista']]) {
      await expect(inserir(ruim)).rejects.toMatchObject({ code: '23514', constraint: 'tratamentos_avaliacao_check' });
    }
  });

  it('a chave do anexo presa à clínica, ao paciente, ao id e ao tipo; a EVA de 0 a 10', async () => {
    const id = randomUUID();
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx
          .insertInto('anexos')
          .values({
            id,
            clinica_id: A,
            paciente_id: PA1,
            nome: 'a',
            tipo: 'image/png',
            tamanho: 1,
            chave: chave(A, PA1, id),
            criado_por: ANA,
          })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'anexos_chave_check' });
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx
          .insertInto('evolucoes')
          .values({ clinica_id: A, paciente_id: PA1, data: '2026-10-01', eva: 11, criado_por: ANA })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('nenhuma coluna bytea no banco: arquivo mora no S3 (R19)', async () => {
    const r = await sql<{ coluna: string }>`
      select table_name || '.' || column_name as coluna
        from information_schema.columns
       where table_schema = 'public' and data_type = 'bytea'`.execute(banco.dono);
    expect(r.rows).toEqual([]);
  });
});

describe('app.ocupacao_da_pessoa: a única leitura de agenda entre clínicas (2.6)', () => {
  // O Beto atende também na clínica A (ficha FBA): a A pergunta pelas sessões dele na B
  const FBA = randomUUID();
  beforeAll(async () => {
    await banco.dono
      .insertInto('fisios')
      .values({ id: FBA, clinica_id: A, usuario_id: BETO, nome: 'Beto na A', carrega_perfil: false })
      .execute();
    await banco.dono
      .insertInto('agendamentos')
      .values([
        { clinica_id: B, fisio_id: FB, data: '2026-10-01', hora: '14:00', status: 'cancelada' },
        { clinica_id: B, fisio_id: FB, data: '2026-10-01', hora: '16:00', excluido_em: new Date() },
      ])
      .execute();
  });

  const ocupacao = (
    contexto: Partial<ContextoRequisicao>,
    usuario: string | null,
    ficha: string | null,
    de = '2026-10-01',
    ate = '2026-10-31',
  ) =>
    comContexto(banco.app, contexto, async (trx) => {
      const r = await sql<
        Record<string, unknown>
      >`select * from app.ocupacao_da_pessoa(${usuario}, ${ficha}, ${de}::date, ${ate}::date)`.execute(trx);
      return r.rows;
    });

  it('a clínica onde a pessoa tem ficha vê data, hora, duração e clínica de todas (sem paciente, sem o nome da outra clínica)', async () => {
    const linhas = await ocupacao(ana, BETO, FBA);
    expect(linhas).toEqual([
      { data: '2026-10-01', hora: '10:00:00', duracao_min: 50, clinica_id: B, clinica_nome: null },
    ]);
  });

  it('a própria pessoa vê o nome da clínica', async () => {
    const linhas = await ocupacao({ ...beto }, BETO, FB);
    expect(linhas).toEqual([expect.objectContaining({ clinica_id: B, clinica_nome: 'Clínica B' })]);
  });

  it('a clínica sem ficha da pessoa não pergunta (42501); o intervalo vai até 62 dias (22023)', async () => {
    // A clínica B não tem ficha do Fábio
    await expect(ocupacao(staff(BETO, B, 'gestor'), FABIO, FA)).rejects.toMatchObject({ code: '42501' });
    // Sem a pessoa, só a ficha: a ficha precisa ser da clínica ativa
    await expect(ocupacao(ana, null, FB)).rejects.toMatchObject({ code: '42501' });
    // Sem contexto nenhum
    await expect(ocupacao({}, BETO, FB)).rejects.toMatchObject({ code: '42501' });
    await expect(ocupacao(ana, BETO, FBA, '2026-10-01', '2026-12-03')).rejects.toMatchObject({ code: '22023' });
    await expect(ocupacao(ana, BETO, FBA, '2026-10-31', '2026-10-01')).rejects.toMatchObject({ code: '22023' });
  });
});

describe('os índices cobrem as listas principais (R27)', () => {
  it.each([
    [
      'a agenda do período',
      sql`select id from agendamentos where clinica_id = ${A} and excluido_em is null and data between '2026-10-01' and '2026-10-31' order by data, hora`,
      'idx_agendamentos_dia',
    ],
    [
      'os pacientes da clínica',
      sql`select id from pacientes where clinica_id = ${A} and excluido_em is null order by criado_em, id`,
      'idx_pacientes_lista',
    ],
    [
      'as evoluções do paciente',
      sql`select id from evolucoes where clinica_id = ${A} and paciente_id = ${PA1} and excluido_em is null order by data desc`,
      'idx_evolucoes_paciente',
    ],
    [
      'os anexos do paciente',
      sql`select id from anexos where clinica_id = ${A} and paciente_id = ${PA1} and excluido_em is null`,
      'idx_anexos_paciente',
    ],
  ])('%s', async (_lista, consulta, indice) => {
    const plano = await banco.dono.transaction().execute(async (trx) => {
      await sql`set local enable_seqscan = off`.execute(trx);
      const r = await sql<{ 'QUERY PLAN': string }>`explain ${consulta}`.execute(trx);
      return r.rows.map((l) => l['QUERY PLAN']).join('\n');
    });
    expect(plano).toContain(indice);
  });
});
