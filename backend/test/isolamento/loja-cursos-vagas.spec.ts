import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comContexto, comoPlataforma } from '../apoio/contexto.js';

// A RLS, as FKs compostas e os gatilhos das 13 tabelas da P6 (a loja, os
// cursos, as vagas, a apresentação), como pf_app (o papel da API), sem passar
// pelo Nest: a segunda barreira, que vale mesmo que um serviço esqueça o
// filtro de clínica (R6, L2-12). E o público: só o que as políticas
// `publico`/`vitrine` liberam, nunca o link da aula (L2-3) nem uma
// inscrição, candidatura, pedido ou conversa.
//
// A clínica A (gestora Ana, ficha FA) e a clínica B (gestor Beto, ficha FB),
// cada uma com um registro em cada tabela.

let banco: BancoDeTeste;

const A = randomUUID();
const B = randomUUID();
const [ANA, BETO] = [randomUUID(), randomUUID()];
const [FA, FB] = [randomUUID(), randomUUID()];
const [CURSO_A, CURSO_B, CURSO_A2] = [randomUUID(), randomUUID(), randomUUID()];
const [ENC_A, ENC_B, ENC_A2] = [randomUUID(), randomUUID(), randomUUID()];
const [INS_A, INS_B, INS_A2] = [randomUUID(), randomUUID(), randomUUID()];
const [VAGA_A, VAGA_B] = [randomUUID(), randomUUID()];
const [PED_A, PED_B, PED_VISITANTE] = [randomUUID(), randomUUID(), randomUUID()];
const [AP_ATIVO, AP_FORA] = [randomUUID(), randomUUID()];
const CONTA = randomUUID();

const staff = (usuarioId: string, clinicaId: string, fisioId: string) =>
  ({ usuarioId, tipoConta: 'staff', clinicaId, papel: 'gestor', fisioId }) satisfies Partial<ContextoRequisicao>;
const ana = staff(ANA, A, FA);
const beto = staff(BETO, B, FB);
const publico = { escopo: 'publico' } satisfies Partial<ContextoRequisicao>;

const DA_CLINICA = [
  'pedidos',
  'pedido_itens',
  'cursos',
  'curso_links',
  'curso_encontros',
  'inscricoes',
  'presencas',
  'vagas',
  'candidaturas',
] as const;
type Tabela = (typeof DA_CLINICA)[number] | 'produtos' | 'apresentadores' | 'demos' | 'comissoes_indicacao';

let hashes = 0;
const hash = () => (++hashes).toString(16).padStart(64, '0');

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  const d = banco.dono;
  await d
    .insertInto('clinicas')
    .values([
      { id: A, nome: 'Clínica A', plano_cursos: true },
      { id: B, nome: 'Clínica B', plano_cursos: true },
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
  await d.insertInto('contas').values({ id: CONTA, nome: 'Conta', email: 'conta@x.com' }).execute();
  await d
    .insertInto('produtos')
    .values([
      { slug: 'ativo', nome: 'Produto Ativo', preco: 10 },
      { slug: 'inativo', nome: 'Produto Inativo', preco: 10, ativo: false },
    ])
    .execute();
  for (const [id, clinica] of [
    [PED_A, A],
    [PED_B, B],
    [PED_VISITANTE, null],
  ] as const) {
    await d
      .insertInto('pedidos')
      .values({
        id,
        codigo_hash: hash(),
        codigo_cifrado: 'v1.cifrado-de-teste',
        clinica_id: clinica,
        nome: 'Comprador',
        email: 'c@x.com',
        telefone: '(11) 98888-7777',
        endereco: 'Rua das Flores, 1',
        cidade: 'Pelotas',
        total: 10,
        valor_centavos: 1000,
      })
      .execute();
    await d
      .insertInto('pedido_itens')
      .values({ pedido_id: id, clinica_id: clinica, nome: 'Item', qtd: 1, preco: 10 })
      .execute();
  }
  for (const [curso, clinica, ficha, encontro, inscricao, publicado] of [
    [CURSO_A, A, FA, ENC_A, INS_A, true],
    [CURSO_B, B, FB, ENC_B, INS_B, true],
    [CURSO_A2, A, FA, ENC_A2, INS_A2, false],
  ] as const) {
    await d
      .insertInto('cursos')
      .values({
        id: curso,
        clinica_id: clinica,
        fisio_id: ficha,
        slug: `curso-${curso}`,
        titulo: 'Curso de Teste',
        publicado,
        modalidade: 'online',
      })
      .execute();
    await d
      .insertInto('curso_links')
      .values({ clinica_id: clinica, curso_id: curso, link_online: 'https://aula.exemplo.com' })
      .execute();
    await d
      .insertInto('curso_encontros')
      .values({ id: encontro, clinica_id: clinica, curso_id: curso, data: '2030-01-01', ordem: 1 })
      .execute();
    await d
      .insertInto('inscricoes')
      .values({
        id: inscricao,
        clinica_id: clinica,
        curso_id: curso,
        codigo_hash: hash(),
        codigo_cifrado: 'v1.cifrado-de-teste',
        nome: 'Aluna',
        email: 'aluna@x.com',
        telefone: '(11) 97777-6666',
        status: 'confirmada',
        conta_id: clinica === A ? CONTA : null,
      })
      .execute();
    await d
      .insertInto('presencas')
      .values({ clinica_id: clinica, curso_id: curso, encontro_id: encontro, inscricao_id: inscricao, presente: true })
      .execute();
  }
  for (const [vaga, clinica] of [
    [VAGA_A, A],
    [VAGA_B, B],
  ] as const) {
    await d
      .insertInto('vagas')
      .values({ id: vaga, clinica_id: clinica, slug: `vaga-${vaga}`, titulo: 'Vaga de Teste', publicado: true })
      .execute();
    await d
      .insertInto('candidaturas')
      .values({
        clinica_id: clinica,
        vaga_id: vaga,
        codigo_hash: hash(),
        codigo_cifrado: 'v1.cifrado-de-teste',
        nome: 'Candidata',
        email: 'cand@x.com',
        telefone: '(11) 96666-5555',
      })
      .execute();
  }
  await d
    .insertInto('vagas')
    .values({ clinica_id: A, slug: 'vaga-vencida', titulo: 'Vaga Vencida', publicado: true, expira_em: '2000-01-01' })
    .execute();
  for (const [id, ativo] of [
    [AP_ATIVO, true],
    [AP_FORA, false],
  ] as const) {
    await d
      .insertInto('apresentadores')
      .values({
        id,
        slug: `ap-${ativo ? 'ativo' : 'fora'}`,
        nome: 'Apresentador',
        email: 'ap@perfisio.com.br',
        ativo,
        chave_hash: hash(),
        chave_cifrada: 'v1.cifrado-de-teste',
      })
      .execute();
    await d
      .insertInto('demos')
      .values({
        apresentador_id: id,
        codigo: `DEMO-${ativo ? 'AAAAAAAA' : 'BBBBBBBB'}`,
        nome: 'Lead',
        email: 'lead@x.com',
        whatsapp: '(11) 95555-4444',
        data: '2030-01-07',
        hora: '09:00',
      })
      .execute();
  }
  await d
    .insertInto('comissoes_indicacao')
    .values({
      apresentador_id: AP_ATIVO,
      clinica_id: A,
      referencia: 'in_isolamento',
      base: 100,
      percentual: 20,
      valor: 20,
      competencia: '2026-12-01',
    })
    .execute();
});

afterAll(async () => {
  await banco.destruir();
});

async function contar(contexto: Partial<ContextoRequisicao>, tabela: Tabela): Promise<number> {
  return comContexto(banco.app, contexto, async (trx) => {
    const r = await sql<{ n: number }>`select count(*)::int as n from ${sql.table(tabela)}`.execute(trx);
    return r.rows[0]?.n ?? -1;
  });
}

describe('a fronteira das tabelas de clínica da P6 (R6)', () => {
  it.each(DA_CLINICA)('%s: a clínica vê só as dela; sem contexto, nada; a plataforma vê todas', async (tabela) => {
    const daA = await contar(ana, tabela);
    const daB = await contar(beto, tabela);
    const todas = await contar({ escopo: 'plataforma' }, tabela);
    expect(daA).toBeGreaterThan(0);
    expect(daB).toBeGreaterThan(0);
    // O pedido do visitante (sem clínica) só a plataforma vê
    expect(todas).toBe(daA + daB + (tabela === 'pedidos' || tabela === 'pedido_itens' ? 1 : 0));
    expect(await contar({}, tabela)).toBe(0);
  });

  it('gravar na outra clínica é recusado (a política); apontar o instrutor, o curso ou a vaga da outra clínica, também (as FKs compostas, L2-12)', async () => {
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx.insertInto('cursos').values({ clinica_id: B, slug: 'invasor', titulo: 'Invasor' }).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx
          .insertInto('cursos')
          .values({ clinica_id: A, fisio_id: FB, slug: 'instrutor-alheio', titulo: 'Instrutor alheio' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx
          .insertInto('candidaturas')
          .values({
            clinica_id: A,
            vaga_id: VAGA_B,
            codigo_hash: hash(),
            codigo_cifrado: 'v1.x-de-teste',
            nome: 'Xis',
            email: 'x@x.com',
            telefone: '(11) 96666-5555',
          })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23503' });
    // A chamada com a inscrição de outro curso (mesmo da mesma clínica) não entra
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx
          .insertInto('presencas')
          .values({ clinica_id: A, curso_id: CURSO_A, encontro_id: ENC_A, inscricao_id: INS_A2 })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23503' });
    // O item de pedido de clínica não troca de clínica
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx
          .insertInto('pedido_itens')
          .values({ pedido_id: PED_B, clinica_id: A, nome: 'Xis', qtd: 1, preco: 1 })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23503' });
    const mexeu = await comContexto(banco.app, ana, (trx) =>
      trx.updateTable('vagas').set({ aberta: false }).where('id', '=', VAGA_B).executeTakeFirst(),
    );
    expect(mexeu.numUpdatedRows).toBe(0n);
  });
});

describe('o escopo público', () => {
  it('lê o curso do diretório e os encontros dele, a vaga no prazo, o produto ativo e o apresentador ativo; nunca o link, a inscrição, a presença, a candidatura, o pedido, a conversa nem a comissão', async () => {
    expect(await contar(publico, 'cursos')).toBe(2);
    expect(await contar(publico, 'curso_encontros')).toBe(2);
    expect(await contar(publico, 'curso_links')).toBe(0);
    expect(await contar(publico, 'inscricoes')).toBe(0);
    expect(await contar(publico, 'presencas')).toBe(0);
    expect(await contar(publico, 'vagas')).toBe(2);
    expect(await contar(publico, 'candidaturas')).toBe(0);
    expect(await contar(publico, 'pedidos')).toBe(0);
    expect(await contar(publico, 'pedido_itens')).toBe(0);
    expect(await contar(publico, 'produtos')).toBe(1);
    expect(await contar(publico, 'apresentadores')).toBe(1);
    expect(await contar(publico, 'demos')).toBe(0);
    expect(await contar(publico, 'comissoes_indicacao')).toBe(0);
  });

  it('sem o plano de cursos, ou com a clínica fora do ar, o curso sai do diretório', async () => {
    await banco.dono.updateTable('clinicas').set({ plano_cursos: false }).where('id', '=', B).execute();
    expect(await contar(publico, 'cursos')).toBe(1);
    await banco.dono.updateTable('clinicas').set({ plano_cursos: true, ativa: false }).where('id', '=', B).execute();
    expect(await contar(publico, 'cursos')).toBe(1);
    expect(await contar(publico, 'vagas')).toBe(1);
    await banco.dono.updateTable('clinicas').set({ ativa: true }).where('id', '=', B).execute();
  });

  it('o pedido do visitante: só sem clínica, sem conta e novo; a conversa nova: só marcada; e nada volta para ler', async () => {
    const pedido = (valores: Record<string, unknown>) =>
      comContexto(banco.app, publico, (trx) =>
        trx
          .insertInto('pedidos')
          .values({
            codigo_hash: hash(),
            codigo_cifrado: 'v1.cifrado-de-teste',
            nome: 'Visitante',
            email: 'v@x.com',
            telefone: '(11) 98888-7777',
            endereco: 'Rua das Flores, 2',
            cidade: 'Pelotas',
            total: 1,
            valor_centavos: 100,
            ...valores,
          })
          .execute(),
      );
    await pedido({});
    await expect(pedido({ clinica_id: A })).rejects.toMatchObject({ code: '42501' });
    await expect(pedido({ status: 'pago' })).rejects.toMatchObject({ code: '42501' });
    const demo = (status: string) =>
      comContexto(banco.app, publico, (trx) =>
        trx
          .insertInto('demos')
          .values({
            apresentador_id: AP_ATIVO,
            codigo: `DEMO-${status === 'marcada' ? 'CCCCCCCC' : 'DDDDDDDD'}`,
            nome: 'Lead',
            email: 'l@x.com',
            whatsapp: '(11) 95555-4444',
            data: '2030-01-08',
            hora: '09:00',
            status,
          })
          .execute(),
      );
    await demo('marcada');
    await expect(demo('feita')).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, publico, (trx) => trx.updateTable('demos').set({ status: 'cancelada' }).execute()),
    ).resolves.toEqual([expect.objectContaining({ numUpdatedRows: 0n })]);
  });
});

describe('o que só a plataforma escreve', () => {
  it('o catálogo, os apresentadores, as conversas e as comissões: a clínica não grava nem muda nada; a plataforma, sim', async () => {
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx.insertInto('produtos').values({ slug: 'da-clinica', nome: 'Da Clínica' }).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    for (const tabela of ['produtos', 'apresentadores'] as const) {
      const r = await comContexto(banco.app, ana, (trx) =>
        trx.updateTable(tabela).set({ nome: 'Mudado' }).executeTakeFirst(),
      );
      expect({ tabela, mudou: r.numUpdatedRows }).toEqual({ tabela, mudou: 0n });
    }
    const conversas = await comContexto(banco.app, ana, (trx) =>
      trx.updateTable('demos').set({ status: 'feita' }).executeTakeFirst(),
    );
    expect(conversas.numUpdatedRows).toBe(0n);
    const comissoes = await comContexto(banco.app, ana, (trx) =>
      trx.updateTable('comissoes_indicacao').set({ status: 'cancelada' }).executeTakeFirst(),
    );
    expect(comissoes.numUpdatedRows).toBe(0n);
    expect(await contar(ana, 'comissoes_indicacao')).toBe(0);
    const plataforma = await comoPlataforma(banco.app, (trx) =>
      trx.updateTable('produtos').set({ estoque: 5 }).where('slug', '=', 'ativo').executeTakeFirst(),
    );
    expect(plataforma.numUpdatedRows).toBe(1n);
  });

  it('a indicação da clínica (de quem veio, desde quando) só muda no escopo da plataforma: o gestor recebe 42501 (o gatilho indicacao_da_plataforma)', async () => {
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx
          .updateTable('clinicas')
          .set({ apresentador_id: AP_ATIVO, indicada_em: new Date() })
          .where('id', '=', A)
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const r = await comoPlataforma(banco.app, (trx) =>
      trx
        .updateTable('clinicas')
        .set({ apresentador_id: AP_ATIVO, indicada_em: new Date() })
        .where('id', '=', A)
        .executeTakeFirst(),
    );
    expect(r.numUpdatedRows).toBe(1n);
    // A coerência: o apresentador e a data andam juntos
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx.updateTable('clinicas').set({ indicada_em: null }).where('id', '=', A).execute(),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('as funções que cruzam a fronteira (2.2)', () => {
  it('a inscrição pelo código dá o link online só confirmada; as vagas ocupadas e o instrutor só do curso do diretório; os cursos da conta só da própria conta', async () => {
    const inscricao = async (h: string) =>
      comContexto(
        banco.app,
        publico,
        async (trx) =>
          (
            await sql<{
              status: string;
              link_online: string | null;
            }>`select status, link_online from app.inscricao_do_codigo(${h})`.execute(trx)
          ).rows,
      );
    const { codigo_hash: hashA } = await banco.dono
      .selectFrom('inscricoes')
      .select('codigo_hash')
      .where('id', '=', INS_A)
      .executeTakeFirstOrThrow();
    expect(await inscricao(hashA)).toEqual([{ status: 'confirmada', link_online: 'https://aula.exemplo.com' }]);
    await banco.dono.updateTable('inscricoes').set({ status: 'pendente' }).where('id', '=', INS_A).execute();
    expect(await inscricao(hashA)).toEqual([{ status: 'pendente', link_online: null }]);
    await banco.dono.updateTable('inscricoes').set({ status: 'confirmada' }).where('id', '=', INS_A).execute();
    expect(await inscricao('f'.repeat(64))).toEqual([]);

    const ocupadas = (contexto: Partial<ContextoRequisicao>, curso: string) =>
      comContexto(
        banco.app,
        contexto,
        async (trx) =>
          (await sql<{ n: number | null }>`select app.vagas_ocupadas(${curso}::uuid, now()) as n`.execute(trx)).rows[0]
            ?.n,
      );
    expect(await ocupadas(publico, CURSO_A)).toBe(1);
    // O rascunho: só a clínica dele vê a contagem
    expect(await ocupadas(publico, CURSO_A2)).toBeNull();
    expect(await ocupadas(beto, CURSO_A2)).toBeNull();
    expect(await ocupadas(ana, CURSO_A2)).toBe(1);
    const instrutor = (curso: string) =>
      comContexto(
        banco.app,
        publico,
        async (trx) =>
          (
            await sql<{
              nome: string;
              slug: string | null;
            }>`select nome, slug from app.instrutor_do_curso(${curso}::uuid)`.execute(trx)
          ).rows,
      );
    expect(await instrutor(CURSO_A)).toEqual([{ nome: 'Ana', slug: null }]);
    expect(await instrutor(CURSO_A2)).toEqual([]);

    const daConta = (contexto: Partial<ContextoRequisicao>) =>
      comContexto(
        banco.app,
        contexto,
        async (trx) => (await sql`select * from app.cursos_da_conta()`.execute(trx)).rows.length,
      );
    expect(await daConta({ usuarioId: CONTA, tipoConta: 'conta' })).toBe(2);
    expect(await daConta({})).toBe(0);
    expect(await daConta({ usuarioId: ANA, tipoConta: 'staff' })).toBe(0);
  });

  it('os horários tomados só do apresentador ativo, sem quem marcou; o painel só com a chave', async () => {
    const tomados = (ap: string) =>
      comContexto(
        banco.app,
        publico,
        async (trx) =>
          (
            await sql`select * from app.horarios_ocupados(${ap}::uuid, '2030-01-01'::date, '2030-01-31'::date)`.execute(
              trx,
            )
          ).rows,
      );
    // A de 07/01 (a do começo) e a de 08/01 (a que o público marcou acima)
    expect(await tomados(AP_ATIVO)).toEqual([
      { data: '2030-01-07', hora: '09:00:00' },
      { data: '2030-01-08', hora: '09:00:00' },
    ]);
    expect(await tomados(AP_FORA)).toEqual([]);
    await expect(
      comContexto(banco.app, publico, (trx) =>
        sql`select * from app.horarios_ocupados(${AP_ATIVO}::uuid, '2030-01-01'::date, '2032-01-01'::date)`.execute(
          trx,
        ),
      ),
    ).rejects.toMatchObject({ code: '22023' });
    const painel = await comContexto(
      banco.app,
      publico,
      async (trx) =>
        (await sql<{ p: unknown }>`select app.painel_do_apresentador(${'0'.repeat(64)}) as p`.execute(trx)).rows[0]?.p,
    );
    expect(painel).toBeNull();
  });
});
