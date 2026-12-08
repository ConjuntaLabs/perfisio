import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comContexto, comoPlataforma } from '../apoio/contexto.js';

// A RLS, as FKs e as funções das tabelas da P7 e do diretório do `main`,
// como pf_app (o papel da API), sem passar pelo Nest: a segunda barreira,
// que vale mesmo que um serviço esqueça o filtro.
//
// - reservas: a fronteira da clínica; a conta lê as dela; o público, nada;
// - avaliacoes: a conta mexe só nas dela; o público e a clínica, nada direto
//   (a lista sai por app.avaliacoes_do_perfil);
// - pacotes e fisio_pacotes: o público lê só os da clínica com ficha pública;
// - clinicas_mapa: o público lê o que não está oculto e não grava; o funil e
//   os pedidos de claim são só da plataforma (o público só insere o pedido).
//
// A clínica A (Ana, ficha FA pública) e a B (Beto, ficha FB escondida).

let banco: BancoDeTeste;
const A = randomUUID();
const B = randomUUID();
const [ANA, BETO] = [randomUUID(), randomUUID()];
const [FA, FB] = [randomUUID(), randomUUID()];
const [PAC_A, PAC_B] = [randomUUID(), randomUUID()];
const [RES_A, RES_B] = [randomUUID(), randomUUID()];
const [CONTA_1, CONTA_2] = [randomUUID(), randomUUID()];
const [PK_A, PK_B] = [randomUUID(), randomUUID()];
const [MAPA_NOVA, MAPA_OCULTA] = [randomUUID(), randomUUID()];
const SESSAO_A = randomUUID();

const publico = { escopo: 'publico' } satisfies Partial<ContextoRequisicao>;
const naClinica = (clinicaId: string, usuarioId: string) =>
  ({ clinicaId, usuarioId, tipoConta: 'staff', papel: 'gestor' }) satisfies Partial<ContextoRequisicao>;
const daConta = (contaId: string) => ({ usuarioId: contaId, tipoConta: 'conta' }) satisfies Partial<ContextoRequisicao>;

let hashes = 0;
const hash = () => (++hashes).toString(16).padStart(64, '0');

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
      { id: FA, clinica_id: A, usuario_id: ANA, nome: 'Ana', slug: 'ana-publica', publico: true },
      { id: FB, clinica_id: B, usuario_id: BETO, nome: 'Beto' },
    ])
    .execute();
  await d
    .insertInto('contas')
    .values([
      { id: CONTA_1, nome: 'Conta Um', email: 'um@x.com' },
      { id: CONTA_2, nome: 'Conta Dois', email: 'dois@x.com' },
    ])
    .execute();
  await d
    .insertInto('pacientes')
    .values([
      { id: PAC_A, clinica_id: A, nome: 'Paciente A', conta_id: CONTA_1 },
      { id: PAC_B, clinica_id: B, nome: 'Paciente B' },
    ])
    .execute();
  for (const [id, clinica, paciente, ficha, conta] of [
    [RES_A, A, PAC_A, FA, CONTA_1],
    [RES_B, B, PAC_B, FB, CONTA_2],
  ] as const) {
    await d
      .insertInto('reservas')
      .values({
        id,
        clinica_id: clinica,
        paciente_id: paciente,
        fisio_id: ficha,
        conta_id: conta,
        codigo_hash: hash(),
        codigo_cifrado: 'v1.cifrado-de-teste',
      })
      .execute();
  }
  await d
    .insertInto('agendamentos')
    .values({
      id: SESSAO_A,
      clinica_id: A,
      paciente_id: PAC_A,
      fisio_id: FA,
      data: '2030-01-10',
      hora: '09:00',
      origem: 'site',
      reserva_id: RES_A,
    })
    .execute();
  await d
    .insertInto('pacotes')
    .values([
      { id: PK_A, clinica_id: A, nome: 'Pacote A', valor: 100 },
      { id: PK_B, clinica_id: B, nome: 'Pacote B', valor: 100 },
    ])
    .execute();
  await d
    .insertInto('fisio_pacotes')
    .values([
      { clinica_id: A, fisio_id: FA, pacote_id: PK_A, ativo: true },
      { clinica_id: B, fisio_id: FB, pacote_id: PK_B, ativo: true },
    ])
    .execute();
  await d
    .insertInto('avaliacoes')
    .values([
      { fisio_id: FA, conta_id: CONTA_1, nota: 5 },
      { fisio_id: FA, conta_id: CONTA_2, nota: 3 },
    ])
    .execute();
  await d
    .insertInto('clinicas_mapa')
    .values([
      { id: MAPA_NOVA, place_id: 'ChIJ_nova_aa', slug: 'mapa-nova', nome: 'Nova' },
      { id: MAPA_OCULTA, place_id: 'ChIJ_oculta_aa', slug: 'mapa-oculta', nome: '-', status: 'oculta' },
    ])
    .execute();
  await d
    .insertInto('clinicas_mapa_funil')
    .values({ clinica_mapa_id: MAPA_NOVA, funil: 'contato', obs: 'Segredo do comercial' })
    .execute();
  await d
    .insertInto('clinicas_mapa_claims')
    .values({
      clinica_mapa_id: MAPA_NOVA,
      codigo_hash: hash(),
      codigo_cifrado: 'v1.cifrado-de-teste',
      nome: 'Quem Pediu',
      email: 'pediu@x.com',
      telefone: '(81) 99999-0000',
    })
    .execute();
});

afterAll(async () => {
  await banco.destruir();
});

const ids = (linhas: Array<{ id: string }>) => linhas.map((l) => l.id).sort();

describe('reservas', () => {
  it('a clínica lê só as dela; a conta, só as dela; o público e a outra conta, nada', async () => {
    const ler = (c: Partial<ContextoRequisicao>) =>
      comContexto(banco.app, c, (trx) => trx.selectFrom('reservas').select('id').execute());
    expect(ids(await ler(naClinica(A, ANA)))).toEqual([RES_A]);
    expect(ids(await ler(daConta(CONTA_1)))).toEqual([RES_A]);
    expect(ids(await ler(daConta(CONTA_2)))).toEqual([RES_B]);
    expect(await ler(publico)).toEqual([]);
    expect(ids(await comoPlataforma(banco.app, (trx) => trx.selectFrom('reservas').select('id').execute()))).toEqual(
      [RES_A, RES_B].sort(),
    );
  });

  it('gravar na outra clínica é recusado; a reserva não muda nem se apaga; a sessão não aponta a reserva de outra clínica (a FK composta)', async () => {
    await expect(
      comContexto(banco.app, naClinica(A, ANA), (trx) =>
        trx
          .insertInto('reservas')
          .values({
            clinica_id: B,
            paciente_id: PAC_B,
            fisio_id: FB,
            conta_id: CONTA_1,
            codigo_hash: hash(),
            codigo_cifrado: 'v1.x-de-teste',
          })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, naClinica(A, ANA), (trx) =>
        trx.updateTable('reservas').set({ conta_id: CONTA_2 }).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, naClinica(A, ANA), (trx) => trx.deleteFrom('reservas').execute()),
    ).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      banco.dono
        .insertInto('agendamentos')
        .values({ clinica_id: A, fisio_id: FA, data: '2030-01-11', hora: '09:00', origem: 'site', reserva_id: RES_B })
        .execute(),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      banco.dono
        .insertInto('agendamentos')
        .values({ clinica_id: A, fisio_id: FA, data: '2030-01-11', hora: '09:00', reserva_id: RES_A })
        .execute(),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('avaliacoes', () => {
  it('a conta lê, muda e apaga só a dela; gravar em nome de outra é recusado; o público e a clínica não leem direto; a plataforma lê', async () => {
    const minhas = await comContexto(banco.app, daConta(CONTA_1), (trx) =>
      trx.selectFrom('avaliacoes').select('conta_id').execute(),
    );
    expect(minhas).toEqual([{ conta_id: CONTA_1 }]);
    const mudou = await comContexto(banco.app, daConta(CONTA_1), (trx) =>
      trx.updateTable('avaliacoes').set({ nota: 1 }).where('conta_id', '=', CONTA_2).executeTakeFirst(),
    );
    expect(mudou.numUpdatedRows).toBe(0n);
    const apagou = await comContexto(banco.app, daConta(CONTA_1), (trx) =>
      trx.deleteFrom('avaliacoes').where('conta_id', '=', CONTA_2).executeTakeFirst(),
    );
    expect(apagou.numDeletedRows).toBe(0n);
    await expect(
      comContexto(banco.app, daConta(CONTA_1), (trx) =>
        trx.insertInto('avaliacoes').values({ fisio_id: FB, conta_id: CONTA_2, nota: 1 }).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    for (const contexto of [publico, naClinica(A, ANA)]) {
      expect(
        await comContexto(banco.app, contexto, (trx) => trx.selectFrom('avaliacoes').select('id').execute()),
      ).toEqual([]);
    }
    expect(await comoPlataforma(banco.app, (trx) => trx.selectFrom('avaliacoes').select('id').execute())).toHaveLength(
      2,
    );
    await expect(
      comoPlataforma(banco.app, (trx) => trx.updateTable('avaliacoes').set({ nota: 1 }).execute()),
    ).resolves.toMatchObject([{ numUpdatedRows: 0n }]);
  });

  it('app.avaliacoes_do_perfil: só do perfil público, só o primeiro nome', async () => {
    const lista = await comContexto(banco.app, publico, (trx) =>
      sql<{
        primeiro_nome: string;
      }>`select primeiro_nome from app.avaliacoes_do_perfil(${FA}::uuid, '2030-01-01')`.execute(trx),
    );
    expect(lista.rows.map((r) => r.primeiro_nome).sort()).toEqual(['Conta', 'Conta']);
    const escondida = await comContexto(banco.app, publico, (trx) =>
      sql`select * from app.avaliacoes_do_perfil(${FB}::uuid, '2030-01-01')`.execute(trx),
    );
    expect(escondida.rows).toEqual([]);
  });
});

describe('os pacotes do perfil (as políticas `publico` da 0070)', () => {
  it('o público lê os pacotes e as escolhas da clínica com ficha pública; os da outra, não', async () => {
    const pacotes = await comContexto(banco.app, publico, (trx) => trx.selectFrom('pacotes').select('id').execute());
    expect(ids(pacotes)).toEqual([PK_A]);
    const escolhas = await comContexto(banco.app, publico, (trx) =>
      trx.selectFrom('fisio_pacotes').select('pacote_id').execute(),
    );
    expect(escolhas).toEqual([{ pacote_id: PK_A }]);
    await expect(
      comContexto(banco.app, publico, (trx) => trx.updateTable('pacotes').set({ valor: 1 }).execute()),
    ).resolves.toMatchObject([{ numUpdatedRows: 0n }]);
  });
});

describe('as funções do público', () => {
  it('a ocupação da pessoa no escopo público: só com a ficha pública e a pessoa dela; senão 42501', async () => {
    const ocupacao = (usuario: string | null, ficha: string) =>
      comContexto(banco.app, publico, (trx) =>
        sql`select * from app.ocupacao_da_pessoa(${usuario}::uuid, ${ficha}::uuid, '2030-01-01', '2030-01-31')`.execute(
          trx,
        ),
      );
    expect((await ocupacao(ANA, FA)).rows).toHaveLength(1);
    await expect(ocupacao(BETO, FB)).rejects.toMatchObject({ code: '42501' });
    // A ficha pública com a pessoa de outra ficha não abre a agenda daquela pessoa
    await expect(ocupacao(BETO, FA)).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, daConta(CONTA_1), (trx) =>
        sql`select * from app.ocupacao_da_pessoa(${ANA}::uuid, ${FA}::uuid, '2030-01-01', '2030-01-31')`.execute(trx),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('os locais e a equipe pública: nada da ficha escondida; a reserva e a agenda dela só com o hash do código', async () => {
    const locais = await comContexto(banco.app, publico, (trx) =>
      sql`select * from app.locais_da_pessoa(${FB}::uuid)`.execute(trx),
    );
    expect(locais.rows).toEqual([]);
    const equipe = await comContexto(banco.app, publico, (trx) =>
      sql`select * from app.equipe_publica(${B}::uuid)`.execute(trx),
    );
    expect(equipe.rows).toEqual([]);
    const reserva = await comContexto(banco.app, {}, (trx) =>
      sql`select * from app.reserva_do_codigo(${'f'.repeat(64)}, '2020-01-01')`.execute(trx),
    );
    expect(reserva.rows).toEqual([]);
    const agenda = await comContexto(banco.app, {}, (trx) =>
      sql`select * from app.ocupacao_da_reserva(${'f'.repeat(64)}, ${SESSAO_A}::uuid, '2030-01-10')`.execute(trx),
    );
    expect(agenda.rows).toEqual([]);
  });
});

describe('o diretório de clínicas (o `main`)', () => {
  it('o público lê as fichas que não estão ocultas e não grava; o funil e os pedidos de claim não aparecem para ele nem para a clínica', async () => {
    const fichas = await comContexto(banco.app, publico, (trx) =>
      trx.selectFrom('clinicas_mapa').select('id').execute(),
    );
    expect(ids(fichas)).toEqual([MAPA_NOVA]);
    for (const contexto of [publico, naClinica(A, ANA), daConta(CONTA_1)]) {
      expect(
        await comContexto(banco.app, contexto, (trx) => trx.selectFrom('clinicas_mapa_funil').selectAll().execute()),
      ).toEqual([]);
      expect(
        await comContexto(banco.app, contexto, (trx) => trx.selectFrom('clinicas_mapa_claims').selectAll().execute()),
      ).toEqual([]);
    }
    expect(
      await comContexto(banco.app, naClinica(A, ANA), (trx) => trx.selectFrom('clinicas_mapa').select('id').execute()),
    ).toEqual([]);
    await expect(
      comContexto(banco.app, publico, (trx) => trx.updateTable('clinicas_mapa').set({ status: 'oculta' }).execute()),
    ).resolves.toMatchObject([{ numUpdatedRows: 0n }]);
    await expect(
      comContexto(banco.app, publico, (trx) =>
        trx
          .insertInto('clinicas_mapa')
          .values({ place_id: 'ChIJ_forjada', slug: 'forjada', nome: 'Forjada' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, publico, (trx) =>
        trx.insertInto('clinicas_mapa_funil').values({ clinica_mapa_id: MAPA_NOVA }).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('o pedido de claim: o público só insere o novo (nunca usado nem ligado a clínica); a função do funil só no público e na plataforma', async () => {
    const pedido = (extra: Record<string, unknown>) =>
      comContexto(banco.app, publico, (trx) =>
        trx
          .insertInto('clinicas_mapa_claims')
          .values({
            clinica_mapa_id: MAPA_NOVA,
            codigo_hash: hash(),
            codigo_cifrado: 'v1.cifrado-de-teste',
            nome: 'Outra Pessoa',
            email: 'outra@x.com',
            telefone: '(81) 98888-0000',
            ...extra,
          })
          .execute(),
      );
    await expect(pedido({})).resolves.toBeDefined();
    await expect(pedido({ usado_em: new Date(), clinica_id: A })).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, publico, (trx) =>
        trx.updateTable('clinicas_mapa_claims').set({ usado_em: new Date(), clinica_id: A }).execute(),
      ),
    ).resolves.toMatchObject([{ numUpdatedRows: 0n }]);
    await expect(
      comContexto(banco.app, naClinica(A, ANA), (trx) =>
        sql`select app.registrar_claim(${MAPA_NOVA}::uuid)`.execute(trx),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, naClinica(A, ANA), (trx) =>
        sql`select app.registrar_conversa_da_ficha(${MAPA_NOVA}::uuid, null)`.execute(trx),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    // O claim de agora não volta o funil que já andou
    await comContexto(banco.app, publico, (trx) => sql`select app.registrar_claim(${MAPA_NOVA}::uuid)`.execute(trx));
    const funil = await banco.dono
      .selectFrom('clinicas_mapa_funil')
      .select('funil')
      .where('clinica_mapa_id', '=', MAPA_NOVA)
      .executeTakeFirstOrThrow();
    expect(funil.funil).toBe('contato');
  });

  it('a ficha assumida tem a clínica, e só ela tem (a CHECK)', async () => {
    await expect(
      banco.dono.updateTable('clinicas_mapa').set({ status: 'claimada' }).where('id', '=', MAPA_NOVA).execute(),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      banco.dono.updateTable('clinicas_mapa').set({ clinica_id: A }).where('id', '=', MAPA_NOVA).execute(),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
