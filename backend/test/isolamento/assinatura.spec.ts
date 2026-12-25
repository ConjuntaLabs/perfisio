import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comContexto, comoPlataforma } from '../apoio/contexto.js';

// A P5 como pf_app (o papel da API), sem passar pelo Nest: a segunda
// barreira. Os eventos da Stripe são só da plataforma; os planos, a
// assinatura e o estado da clínica só mudam no escopo da plataforma, nem
// pelo gestor, nem pela impersonação, nem por um serviço que esqueça a regra.

let banco: BancoDeTeste;
const A = randomUUID();
const B = randomUUID();
const ANA = randomUUID();

const gestorDaA: Partial<ContextoRequisicao> = { usuarioId: ANA, tipoConta: 'staff', clinicaId: A, papel: 'gestor' };
const impersonandoA: Partial<ContextoRequisicao> = { ...gestorDaA, impersonacao: true };

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  await banco.dono
    .insertInto('clinicas')
    .values([
      { id: A, nome: 'Clínica A' },
      { id: B, nome: 'Clínica B' },
    ])
    .execute();
  await banco.dono
    .insertInto('stripe_eventos')
    .values({
      id: 'evt_existente',
      tipo: 'invoice.paid',
      criado_na_stripe: new Date(),
      processado_em: new Date(),
      resultado: 'processado',
    })
    .execute();
});

afterAll(async () => {
  await banco.destruir();
});

describe('as políticas e os gatilhos da P5', () => {
  it('stripe_eventos tem só a so_plataforma; clinicas ganha os três gatilhos das colunas da plataforma', async () => {
    const politicas = await sql<{ politica: string; comando: string }>`
      select policyname as politica, cmd as comando from pg_policies
       where schemaname = 'public' and tablename = 'stripe_eventos'`.execute(banco.dono);
    expect(politicas.rows).toEqual([{ politica: 'so_plataforma', comando: 'ALL' }]);
    const gatilhos = await sql<{ nome: string }>`
      select tgname as nome from pg_trigger
       where tgrelid = 'public.clinicas'::regclass and not tgisinternal
       order by tgname`.execute(banco.dono);
    expect(gatilhos.rows.map((g) => g.nome)).toEqual(
      expect.arrayContaining(['assinatura_da_plataforma', 'estado_da_plataforma', 'planos_da_plataforma']),
    );
  });
});

describe('stripe_eventos: só a plataforma', () => {
  it('a clínica, o público e quem não tem contexto não leem nem gravam evento', async () => {
    for (const contexto of [gestorDaA, { escopo: 'publico' as const }, {}]) {
      const lidos = await comContexto(banco.app, contexto, (trx) =>
        trx.selectFrom('stripe_eventos').select('id').execute(),
      );
      expect(lidos).toEqual([]);
      await expect(
        comContexto(banco.app, contexto, (trx) =>
          trx
            .insertInto('stripe_eventos')
            .values({
              id: `evt_forjado${randomUUID().slice(0, 8)}`,
              tipo: 'checkout.session.completed',
              criado_na_stripe: new Date(),
            })
            .execute(),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('a plataforma lê e grava; o id, o tipo e o carimbo nunca mudam; nada se apaga', async () => {
    await comoPlataforma(banco.app, (trx) =>
      trx
        .insertInto('stripe_eventos')
        .values({ id: 'evt_daplataforma', tipo: 'invoice.paid', criado_na_stripe: new Date() })
        .execute(),
    );
    const lidos = await comoPlataforma(banco.app, (trx) =>
      trx.selectFrom('stripe_eventos').select('id').orderBy('id').execute(),
    );
    expect(lidos.map((l) => l.id)).toEqual(['evt_daplataforma', 'evt_existente']);
    await comoPlataforma(banco.app, (trx) =>
      trx
        .updateTable('stripe_eventos')
        .set({ processado_em: new Date(), resultado: 'ignorado', detalhes: JSON.stringify({ motivo: 'teste' }) })
        .where('id', '=', 'evt_daplataforma')
        .execute(),
    );
    for (const comando of [
      sql`update stripe_eventos set id = 'evt_outro' where id = 'evt_existente'`,
      sql`update stripe_eventos set tipo = 'x.y'`,
      sql`update stripe_eventos set criado_na_stripe = now()`,
      sql`delete from stripe_eventos`,
    ]) {
      await expect(comoPlataforma(banco.app, (trx) => comando.execute(trx))).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('o evento sem resultado não fica tratado, nem o contrário (a CHECK)', async () => {
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx
          .insertInto('stripe_eventos')
          .values({ id: 'evt_meio', tipo: 'a.b', criado_na_stripe: new Date(), processado_em: new Date() })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('os planos, a assinatura e o estado da clínica: só a plataforma muda', () => {
  const colunas = [
    { plano_social: true },
    { plano_cursos: true },
    { stripe_customer_id: 'cus_forjado' },
    { assinatura_fim: new Date() },
    { ativa: false },
    { excluida_em: new Date(), ativa: false },
  ] as const;

  it('o gestor e a impersonação recebem 42501 em cada coluna; o cadastro da clínica continua mudando', async () => {
    for (const contexto of [gestorDaA, impersonandoA]) {
      for (const valores of colunas) {
        await expect(
          comContexto(banco.app, contexto, (trx) =>
            trx.updateTable('clinicas').set(valores).where('id', '=', A).execute(),
          ),
          JSON.stringify(valores),
        ).rejects.toMatchObject({ code: '42501' });
      }
      const nome = await comContexto(banco.app, contexto, (trx) =>
        trx.updateTable('clinicas').set({ nome: 'Clínica A Renomeada' }).where('id', '=', A).executeTakeFirst(),
      );
      expect(nome.numUpdatedRows).toBe(1n);
    }
    // A outra clínica nem aparece para a A (a RLS escolhe a linha antes do gatilho)
    const naB = await comContexto(banco.app, gestorDaA, (trx) =>
      trx.updateTable('clinicas').set({ plano_social: true }).where('id', '=', B).executeTakeFirst(),
    );
    expect(naB.numUpdatedRows).toBe(0n);
    const c = await banco.dono.selectFrom('clinicas').selectAll().where('id', '=', A).executeTakeFirstOrThrow();
    expect(c).toMatchObject({ plano_social: false, plano_cursos: false, stripe_customer_id: null, ativa: true });
  });

  it('a assinatura gravada sem ser viva, ou licença sem assinatura, a CHECK recusa', async () => {
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx.updateTable('clinicas').set({ licencas: 3 }).where('id', '=', A).execute(),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx.updateTable('clinicas').set({ cancelamento_pendente_em: new Date() }).where('id', '=', A).execute(),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('a plataforma muda os planos, a assinatura e o estado', async () => {
    const r = await comoPlataforma(banco.app, (trx) =>
      trx
        .updateTable('clinicas')
        .set({
          plano_social: true,
          plano_cursos: true,
          stripe_customer_id: 'cus_daplataforma',
          stripe_subscription_id: 'sub_daplataforma',
          assinatura_status: 'active',
          licencas: 2,
          ativa: false,
        })
        .where('id', '=', B)
        .executeTakeFirst(),
    );
    expect(r.numUpdatedRows).toBe(1n);
    expect(
      await banco.dono
        .selectFrom('clinicas')
        .select(['plano_social', 'licencas', 'ativa'])
        .where('id', '=', B)
        .executeTakeFirstOrThrow(),
    ).toEqual({ plano_social: true, licencas: 2, ativa: false });
  });
});
