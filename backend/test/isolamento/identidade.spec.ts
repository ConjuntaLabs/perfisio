import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { hashDeToken } from '../../src/infra/cripto/cripto.js';
import type { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comContexto, comoPlataforma } from '../apoio/contexto.js';

// A RLS das tabelas da P1, como pf_app (o papel da API), sem passar pelo
// Nest: a segunda barreira, que vale mesmo que um serviço esqueça o filtro.
// Uma conta da clínica A não lê nem grava nada da clínica B; ninguém lê a
// sessão, o link ou a conta de paciente de outro; e a recepção não mexe em
// acesso nem na credencial de um gestor (R4).

let banco: BancoDeTeste;

// A clínica A: a gestora Ana, a recepcionista Rita e a Nina, conta que a
// clínica criou e que nunca entrou. A clínica B: o gestor Beto.
const A = randomUUID();
const B = randomUUID();
const ANA = randomUUID();
const RITA = randomUUID();
const NINA = randomUUID();
const BETO = randomUUID();
const FICHA_ANA = randomUUID();
const FICHA_BETO = randomUUID();
const CONTA_X = randomUUID();
const CONTA_Y = randomUUID();
const SESSAO_ANA = randomUUID();
const SESSAO_BETO = randomUUID();
const SESSAO_X = randomUUID();

const ana: Partial<ContextoRequisicao> = {
  usuarioId: ANA,
  tipoConta: 'staff',
  clinicaId: A,
  papel: 'gestor',
  fisioId: FICHA_ANA,
  sessaoId: SESSAO_ANA,
};
const rita: Partial<ContextoRequisicao> = { usuarioId: RITA, tipoConta: 'staff', clinicaId: A, papel: 'recepcao' };

function hashQualquer(): string {
  return hashDeToken(randomUUID());
}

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
      {
        id: ANA,
        nome: 'Ana',
        email: 'ana@a.com',
        senha_hash: '$argon2id$v=19$ana',
        ultimo_acesso_em: new Date(),
        clinica_padrao_id: A,
      },
      {
        id: RITA,
        nome: 'Rita',
        email: 'rita@a.com',
        senha_hash: '$argon2id$v=19$rita',
        ultimo_acesso_em: new Date(),
        clinica_padrao_id: A,
      },
      { id: NINA, nome: 'Nina', email: 'nina@a.com', criado_por_clinica_id: A, clinica_padrao_id: A },
      {
        id: BETO,
        nome: 'Beto',
        email: 'beto@b.com',
        senha_hash: '$argon2id$v=19$beto',
        ultimo_acesso_em: new Date(),
        clinica_padrao_id: B,
      },
    ])
    .execute();
  await d
    .insertInto('fisios')
    .values([
      { id: FICHA_ANA, clinica_id: A, usuario_id: ANA, nome: 'Ana' },
      { id: FICHA_BETO, clinica_id: B, usuario_id: BETO, nome: 'Beto' },
    ])
    .execute();
  await d
    .insertInto('membros_clinica')
    .values([
      { clinica_id: A, usuario_id: ANA, papel: 'gestor', fisio_id: FICHA_ANA, origem: 'cadastro' },
      { clinica_id: A, usuario_id: RITA, papel: 'recepcao', origem: 'criado_pela_clinica' },
      { clinica_id: A, usuario_id: NINA, papel: 'recepcao', origem: 'criado_pela_clinica' },
      { clinica_id: B, usuario_id: BETO, papel: 'gestor', fisio_id: FICHA_BETO, origem: 'cadastro' },
    ])
    .execute();
  await d
    .insertInto('contas')
    .values([
      { id: CONTA_X, nome: 'Xavier', email: 'x@paciente.com' },
      { id: CONTA_Y, nome: 'Yara', email: 'y@paciente.com' },
    ])
    .execute();
  const amanha = new Date(Date.now() + 86_400_000);
  await d
    .insertInto('sessoes')
    .values([
      { id: SESSAO_ANA, token_hash: hashQualquer(), tipo: 'staff', usuario_id: ANA, expira_em: amanha },
      { id: SESSAO_BETO, token_hash: hashQualquer(), tipo: 'staff', usuario_id: BETO, expira_em: amanha },
      { id: SESSAO_X, token_hash: hashQualquer(), tipo: 'conta', conta_id: CONTA_X, expira_em: amanha },
    ])
    .execute();
  await d
    .insertInto('tokens_uso_unico')
    .values([
      { finalidade: 'confirmar_email', usuario_id: ANA, hash: hashQualquer(), expira_em: amanha },
      { finalidade: 'confirmar_email', usuario_id: BETO, hash: hashQualquer(), expira_em: amanha },
      { finalidade: 'redefinir_senha', conta_id: CONTA_Y, hash: hashQualquer(), expira_em: amanha },
    ])
    .execute();
});

afterAll(async () => {
  await banco.destruir();
});

const TABELAS_DA_P1 = [
  'clinicas',
  'usuarios',
  'membros_clinica',
  'fisios',
  'contas',
  'sessoes',
  'tokens_uso_unico',
] as const;

describe('as políticas da P1', () => {
  it('cada tabela tem as políticas do desenho (2.3), com os nomes fixos', async () => {
    const { rows } = await sql<{ tabela: string; politica: string; permissiva: string; comando: string }>`
      select tablename as tabela, policyname as politica, permissive as permissiva, cmd as comando
        from pg_policies where schemaname = 'public' order by tablename, policyname`.execute(banco.dono);
    const de = (tabela: string) =>
      rows
        .filter((r) => r.tabela === tabela)
        .map((r) => `${r.politica}:${r.comando}${r.permissiva === 'RESTRICTIVE' ? ':restritiva' : ''}`);
    expect(de('clinicas')).toEqual([
      'da_clinica:SELECT',
      'da_clinica_alteracao:UPDATE',
      'dos_meus_vinculos:SELECT',
      'insercao_da_plataforma:INSERT',
      // a P2: a página pública lê as clínicas no ar
      'publico:SELECT',
    ]);
    expect(de('usuarios')).toEqual([
      'conta_criada_pela_clinica:INSERT',
      'credencial_de_quem_nunca_entrou:UPDATE',
      'da_equipe:SELECT',
      'plataforma:ALL',
      'propria:SELECT',
      'propria_alteracao:UPDATE',
    ]);
    expect(de('membros_clinica')).toEqual([
      'fronteira:ALL',
      'proprios:SELECT',
      'so_o_gestor_altera:UPDATE:restritiva',
      'so_o_gestor_apaga:DELETE:restritiva',
      'so_o_gestor_insere:INSERT:restritiva',
    ]);
    // a P2: o perfil publicado
    expect(de('fisios')).toEqual(['fronteira:ALL', 'publico:SELECT']);
    expect(de('contas')).toEqual(['plataforma:ALL', 'propria:ALL']);
    expect(de('sessoes')).toEqual([
      'impersonacao_da_plataforma:INSERT:restritiva',
      'plataforma:ALL',
      'propria:ALL',
      'so_plataforma_apaga:DELETE:restritiva',
    ]);
    expect(de('tokens_uso_unico')).toEqual(['plataforma:ALL', 'propria:ALL', 'so_plataforma_apaga:DELETE:restritiva']);
  });

  it('sem contexto, o pf_app não lê nenhuma linha da identidade', async () => {
    for (const tabela of TABELAS_DA_P1) {
      const linhas = await comContexto(banco.app, {}, (trx) =>
        trx
          .selectFrom(tabela)
          .select(sql<number>`1`.as('um'))
          .execute(),
      );
      expect(linhas, tabela).toEqual([]);
    }
  });

  it('as funções SECURITY DEFINER têm search_path fixo e não são executáveis pelo PUBLIC', async () => {
    const { rows } = await sql<{ funcao: string; caminho: string | null; publico: boolean }>`
      select p.proname as funcao,
             (select c from unnest(p.proconfig) c where c like 'search_path=%') as caminho,
             p.proacl is null or exists (
               select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'
             ) as publico
        from pg_proc p
       where p.pronamespace = 'app'::regnamespace and p.prosecdef
       order by 1`.execute(banco.dono);
    expect(rows.map((r) => r.funcao)).toEqual(
      expect.arrayContaining([
        'acesso_a_clinica',
        'credenciais_conta',
        'credenciais_staff',
        'manter_um_gestor',
        'revogar_sessoes_de',
        'sessao_do_token',
        'tocar_sessao',
        'token_de_email',
      ]),
    );
    for (const funcao of rows) {
      expect(funcao, funcao.funcao).toMatchObject({
        caminho: expect.stringMatching(/^search_path=(public|migracoes), pg_temp$/),
        publico: false,
      });
    }
  });
});

describe('a fronteira entre clínicas', () => {
  it('a gestora da A lê só a A: a clínica, a equipe, os vínculos e as fichas', async () => {
    const visto = await comContexto(banco.app, ana, async (trx) => ({
      clinicas: (await trx.selectFrom('clinicas').select('id').execute()).map((r) => r.id),
      usuarios: (await trx.selectFrom('usuarios').select('id').execute()).map((r) => r.id).sort(),
      membros: (await trx.selectFrom('membros_clinica').select('clinica_id').execute()).map((r) => r.clinica_id),
      fisios: (await trx.selectFrom('fisios').select('id').execute()).map((r) => r.id),
    }));
    expect(visto.clinicas).toEqual([A]);
    expect(visto.usuarios).toEqual([ANA, NINA, RITA].sort());
    expect(new Set(visto.membros)).toEqual(new Set([A]));
    expect(visto.fisios).toEqual([FICHA_ANA]);
  });

  it('com o contexto da A, nada da B muda: nem a clínica, nem as fichas, nem os vínculos, nem a conta do gestor', async () => {
    await comContexto(banco.app, ana, async (trx) => {
      const clinica = await trx
        .updateTable('clinicas')
        .set({ nome: 'Invadida' })
        .where('id', '=', B)
        .executeTakeFirst();
      const ficha = await trx
        .updateTable('fisios')
        .set({ nome: 'Invadida' })
        .where('id', '=', FICHA_BETO)
        .executeTakeFirst();
      const vinculo = await trx.deleteFrom('membros_clinica').where('clinica_id', '=', B).executeTakeFirst();
      const conta = await trx
        .updateTable('usuarios')
        .set({ nome: 'Invadido' })
        .where('id', '=', BETO)
        .executeTakeFirst();
      expect([clinica.numUpdatedRows, ficha.numUpdatedRows, vinculo.numDeletedRows, conta.numUpdatedRows]).toEqual([
        0n,
        0n,
        0n,
        0n,
      ]);
    });
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx.insertInto('fisios').values({ clinica_id: B, nome: 'Ficha forjada' }).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx
          .insertInto('membros_clinica')
          .values({ clinica_id: B, usuario_id: ANA, papel: 'gestor', fisio_id: null, origem: 'convite' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    // Criar clínica é da plataforma
    await expect(
      comContexto(banco.app, ana, (trx) => trx.insertInto('clinicas').values({ nome: 'Nova' }).execute()),
    ).rejects.toMatchObject({ code: '42501' });
    const beto = await banco.dono
      .selectFrom('usuarios')
      .select('nome')
      .where('id', '=', BETO)
      .executeTakeFirstOrThrow();
    expect(beto.nome).toBe('Beto');
  });

  it('o vínculo só aponta a ficha da própria pessoa, nesta clínica (a FK, conferida no commit)', async () => {
    // Uma ficha da A sem login: ligar o Beto a ela exige a ficha ser dele
    const fichaSemLogin = await banco.dono
      .insertInto('fisios')
      .values({ clinica_id: A, nome: 'Ficha sem login', carrega_perfil: false })
      .returning('id')
      .executeTakeFirstOrThrow();
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx
          .insertInto('membros_clinica')
          .values({ clinica_id: A, usuario_id: BETO, papel: 'fisio', fisio_id: fichaSemLogin.id, origem: 'plataforma' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx
          .insertInto('membros_clinica')
          .values({ clinica_id: A, usuario_id: BETO, papel: 'fisio', fisio_id: FICHA_BETO, origem: 'plataforma' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });
});

describe('a recepção não mexe em acesso nem em credencial (R4)', () => {
  it('a recepção não cria conta, não cria vínculo (gestor ou outro) e não muda papel nem apaga vínculo', async () => {
    await expect(
      comContexto(banco.app, rita, (trx) =>
        trx
          .insertInto('usuarios')
          .values({ nome: 'Nova Gestora', email: `nova-${randomUUID()}@a.com`, criado_por_clinica_id: A })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, rita, (trx) =>
        trx
          .insertInto('membros_clinica')
          .values({ clinica_id: A, usuario_id: BETO, papel: 'gestor', origem: 'criado_pela_clinica' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await comContexto(banco.app, rita, async (trx) => {
      const promovida = await trx
        .updateTable('membros_clinica')
        .set({ papel: 'gestor' })
        .where('usuario_id', '=', RITA)
        .executeTakeFirst();
      const apagada = await trx.deleteFrom('membros_clinica').where('usuario_id', '=', NINA).executeTakeFirst();
      expect([promovida.numUpdatedRows, apagada.numDeletedRows]).toEqual([0n, 0n]);
    });
  });

  it('a senha e o e-mail do gestor não mudam por ninguém da clínica; a conta que a clínica criou e nunca entrou, só pelo gestor', async () => {
    const tentar = (contexto: Partial<ContextoRequisicao>, alvo: string) =>
      comContexto(banco.app, contexto, (trx) =>
        trx
          .updateTable('usuarios')
          .set({ senha_hash: '$argon2id$v=19$trocada', email: `trocado-${randomUUID()}@a.com` })
          .where('id', '=', alvo)
          .executeTakeFirst(),
      );
    expect((await tentar(rita, ANA)).numUpdatedRows).toBe(0n);
    expect((await tentar(rita, NINA)).numUpdatedRows).toBe(0n);
    // Rita já entrou e não foi criada por esta clínica: nem o gestor
    expect((await tentar(ana, RITA)).numUpdatedRows).toBe(0n);
    // Na impersonação, nem a conta que nunca entrou
    expect((await tentar({ ...ana, impersonacao: true }, NINA)).numUpdatedRows).toBe(0n);
    expect((await tentar(ana, NINA)).numUpdatedRows).toBe(1n);
    // Depois que a Nina entra, a credencial é só dela
    await banco.dono.updateTable('usuarios').set({ ultimo_acesso_em: new Date() }).where('id', '=', NINA).execute();
    expect((await tentar(ana, NINA)).numUpdatedRows).toBe(0n);
    const gestora = await banco.dono
      .selectFrom('usuarios')
      .select('senha_hash')
      .where('id', '=', ANA)
      .executeTakeFirstOrThrow();
    expect(gestora.senha_hash).toBe('$argon2id$v=19$ana');
  });

  it('a flag superadmin não se grava como pf_app, nem na plataforma (só o comando de bootstrap, como o dono)', async () => {
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx
          .insertInto('usuarios')
          .values({ nome: 'Falso Admin', email: `falso-${randomUUID()}@a.com`, superadmin: true })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx.updateTable('usuarios').set({ superadmin: true }).where('id', '=', ANA).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx.updateTable('usuarios').set({ superadmin: true }).where('id', '=', ANA).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('sessões, links e contas: cada um, os seus', () => {
  it('a conta lê só as próprias sessões e links; não revoga a de outro; não apaga nem a dela', async () => {
    await comContexto(banco.app, ana, async (trx) => {
      const sessoes = await trx.selectFrom('sessoes').select('id').execute();
      expect(sessoes.map((s) => s.id)).toEqual([SESSAO_ANA]);
      const tokens = await trx.selectFrom('tokens_uso_unico').select('usuario_id').execute();
      expect(tokens.map((t) => t.usuario_id)).toEqual([ANA]);
      const alheia = await trx
        .updateTable('sessoes')
        .set({ revogada_em: new Date(), motivo_revogacao: 'saiu' })
        .where('id', '=', SESSAO_BETO)
        .executeTakeFirst();
      expect(alheia.numUpdatedRows).toBe(0n);
      const apagada = await trx.deleteFrom('sessoes').where('id', '=', SESSAO_ANA).executeTakeFirst();
      expect(apagada.numDeletedRows).toBe(0n);
    });
  });

  it('a conta de paciente lê só a própria conta e sessão; o id dela não vale como conta da equipe', async () => {
    const x: Partial<ContextoRequisicao> = { usuarioId: CONTA_X, tipoConta: 'conta', sessaoId: SESSAO_X };
    await comContexto(banco.app, x, async (trx) => {
      expect(await trx.selectFrom('contas').select('id').execute()).toEqual([{ id: CONTA_X }]);
      expect(await trx.selectFrom('sessoes').select('id').execute()).toEqual([{ id: SESSAO_X }]);
      expect(await trx.selectFrom('tokens_uso_unico').select('id').execute()).toEqual([]);
      expect(await trx.selectFrom('usuarios').select('id').execute()).toEqual([]);
      const outra = await trx
        .updateTable('contas')
        .set({ nome: 'Invadida' })
        .where('id', '=', CONTA_Y)
        .executeTakeFirst();
      expect(outra.numUpdatedRows).toBe(0n);
    });
    // O mesmo id no contexto como staff não abre a conta de paciente
    const comoStaff = await comContexto(banco.app, { usuarioId: CONTA_X, tipoConta: 'staff' }, (trx) =>
      trx.selectFrom('contas').select('id').execute(),
    );
    expect(comoStaff).toEqual([]);
  });

  it('a sessão de impersonação só nasce no escopo da plataforma', async () => {
    await expect(
      comContexto(banco.app, ana, (trx) =>
        trx
          .insertInto('sessoes')
          .values({
            token_hash: hashQualquer(),
            tipo: 'staff',
            usuario_id: ANA,
            expira_em: new Date(Date.now() + 3_600_000),
            impersonacao_clinica_id: B,
          })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await comoPlataforma(banco.app, (trx) =>
      trx
        .insertInto('sessoes')
        .values({
          token_hash: hashQualquer(),
          tipo: 'staff',
          usuario_id: ANA,
          expira_em: new Date(Date.now() + 3_600_000),
          impersonacao_clinica_id: B,
        })
        .execute(),
    );
  });
});

describe('as funções SECURITY DEFINER conferem quem chama', () => {
  it('tocar_sessao só a sessão do contexto; acesso_a_clinica só da própria conta', async () => {
    await expect(
      comContexto(banco.app, ana, (trx) => sql`select app.tocar_sessao(${SESSAO_BETO}::uuid, now(), 30)`.execute(trx)),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, ana, (trx) => sql`select * from app.acesso_a_clinica(${BETO}::uuid, null)`.execute(trx)),
    ).rejects.toMatchObject({ code: '42501' });
    const proprio = await comContexto(banco.app, ana, (trx) =>
      sql<{ clinica_id: string; papel: string }>`select * from app.acesso_a_clinica(${ANA}::uuid, ${B}::uuid)`.execute(
        trx,
      ),
    );
    expect(proprio.rows).toEqual([]);
  });

  it('revogar_sessoes_de: a recepção nunca; o gestor só de quem ficou sem vínculo e é desta clínica; a plataforma, sempre', async () => {
    const revogar = (contexto: Partial<ContextoRequisicao>, alvo: string) =>
      comContexto(banco.app, contexto, (trx) =>
        sql`select app.revogar_sessoes_de(${alvo}::uuid, 'acesso_removido')`.execute(trx),
      );
    await expect(revogar(rita, NINA)).rejects.toMatchObject({ code: '42501' });
    // Beto tem vínculo (e é de outra clínica)
    await expect(revogar(ana, BETO)).rejects.toMatchObject({ code: '42501' });
    // Nina ainda tem o vínculo com a A
    await expect(revogar(ana, NINA)).rejects.toMatchObject({ code: '42501' });
    await expect(revogar({ ...ana, impersonacao: true }, NINA)).rejects.toMatchObject({ code: '42501' });
    const plataforma = await comoPlataforma(banco.app, (trx) =>
      sql<{ n: number }>`select app.revogar_sessoes_de(${BETO}::uuid, 'usuario_removido') as n`.execute(trx),
    );
    expect(plataforma.rows[0]?.n).toBe(1);
  });
});

describe('o último gestor (o gatilho)', () => {
  it('dois rebaixamentos ao mesmo tempo dos dois gestores: um passa, o outro dá ULTIMO_GESTOR (R15)', async () => {
    const C = randomUUID();
    const G1 = randomUUID();
    const G2 = randomUUID();
    await banco.dono.insertInto('clinicas').values({ id: C, nome: 'Clínica C' }).execute();
    await banco.dono
      .insertInto('usuarios')
      .values([
        { id: G1, nome: 'Gestor Um', email: `g1-${C}@c.com` },
        { id: G2, nome: 'Gestor Dois', email: `g2-${C}@c.com` },
      ])
      .execute();
    await banco.dono
      .insertInto('membros_clinica')
      .values([
        { clinica_id: C, usuario_id: G1, papel: 'gestor', origem: 'plataforma' },
        { clinica_id: C, usuario_id: G2, papel: 'gestor', origem: 'plataforma' },
      ])
      .execute();
    const rebaixar = (alvo: string) =>
      comoPlataforma(banco.app, async (trx) => {
        await trx.updateTable('membros_clinica').set({ papel: 'recepcao' }).where('usuario_id', '=', alvo).execute();
        // segura a transação um pouco, para a outra chegar enquanto esta está aberta
        await sql`select pg_sleep(0.2)`.execute(trx);
      });
    const resultados = await Promise.allSettled([rebaixar(G1), rebaixar(G2)]);
    expect(resultados.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const recusa = resultados.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(recusa.reason).toMatchObject({ code: 'P0001', constraint: 'ultimo_gestor' });
    const gestores = await banco.dono
      .selectFrom('membros_clinica')
      .select('usuario_id')
      .where('clinica_id', '=', C)
      .where('papel', '=', 'gestor')
      .execute();
    expect(gestores).toHaveLength(1);
  });
});
