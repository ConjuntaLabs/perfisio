import { sql } from 'kysely';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

// A RLS e as trilhas imutáveis só valem se a API não for dona das tabelas,
// não for superusuária e não tiver BYPASSRLS. Estes testes quebram se alguém
// "simplificar" a conexão da API para o papel dono, ou der a ela um GRANT
// genérico.

// Toda tabela nova entra numa destas listas (ou fica com o DML completo):
// o último teste pega a tabela sem decisão.
const TRILHAS_SO_INSERCAO_E_LEITURA = ['auditoria'];
const SO_INSERCAO = ['registros_acesso'];
// Os modelos de e-mail nascem por migration: a aplicação lê e muda só o texto
const SO_O_TEXTO: Record<string, { pode: string; naoPode: string }> = {
  modelos_email: { pode: 'corpo', naoPode: 'ativo' },
};

let banco: BancoDeTeste;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
});

afterAll(async () => {
  await banco.destruir();
});

describe('papel da aplicação (pf_app)', () => {
  it('não é superusuário, não tem BYPASSRLS, não cria papel nem banco e não é dono de nenhuma tabela', async () => {
    const papel = await sql<Record<string, boolean>>`
      select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user`.execute(
      banco.app,
    );
    expect(papel.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });

    const proprias = await sql<{ tablename: string }>`
      select tablename from pg_tables where schemaname = 'public' and tableowner = current_user`.execute(banco.app);
    expect(proprias.rows).toEqual([]);
  });

  it('não roda DDL: não cria, altera nem apaga tabela, schema, função ou índice', async () => {
    const comandos = [
      sql`create table invasora (id int)`,
      sql`create table app.invasora (id int)`,
      sql`create schema invasor`,
      sql`alter table auditoria add column extra text`,
      sql`alter table auditoria disable row level security`,
      sql`drop policy fronteira on auditoria`,
      sql`drop table registros_acesso`,
      sql`truncate idempotencia`,
      sql`create index idx_invasor on auditoria (acao)`,
      sql`create function app.invasora() returns int language sql as $$ select 1 $$`,
      sql`create or replace function app.na_fronteira(clinica uuid) returns boolean language sql as $$ select true $$`,
    ];
    for (const comando of comandos) {
      // 42501: sem privilégio (o objeto existe; o que barra é o papel)
      await expect(comando.execute(banco.app), comando.compile(banco.app).sql).rejects.toMatchObject({
        code: '42501',
      });
    }
    // E nada mudou: a tabela invasora não existe, a RLS da auditoria continua ligada
    const { rows } = await sql<{ invasora: boolean; rls: boolean }>`
      select to_regclass('public.invasora') is not null as invasora,
             (select relrowsecurity from pg_class where oid = 'public.auditoria'::regclass) as rls`.execute(banco.dono);
    expect(rows[0]).toEqual({ invasora: false, rls: true });
  });

  it('não altera nem apaga as trilhas de auditoria', async () => {
    for (const tabela of TRILHAS_SO_INSERCAO_E_LEITURA) {
      await expect(sql`update ${sql.table(tabela)} set id = id`.execute(banco.app)).rejects.toMatchObject({
        code: '42501',
      });
      await expect(sql`delete from ${sql.table(tabela)}`.execute(banco.app)).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('só insere no registro de acesso: não lê, não altera, não apaga', async () => {
    for (const tabela of SO_INSERCAO) {
      await sql`insert into ${sql.table(tabela)} (ip, metodo, rota, status) values ('203.0.113.7', 'GET', '/api/x', 200)`.execute(
        banco.app,
      );
      await expect(sql`select 1 from ${sql.table(tabela)}`.execute(banco.app)).rejects.toMatchObject({ code: '42501' });
      await expect(sql`update ${sql.table(tabela)} set status = 500`.execute(banco.app)).rejects.toMatchObject({
        code: '42501',
      });
      await expect(sql`delete from ${sql.table(tabela)}`.execute(banco.app)).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('os modelos de e-mail: a aplicação muda só o texto; não cria nem apaga modelo, nem liga o desativado', async () => {
    for (const [tabela, { pode, naoPode }] of Object.entries(SO_O_TEXTO)) {
      await sql`update ${sql.table(tabela)} set ${sql.ref(pode)} = ${sql.ref(pode)} where false`.execute(banco.app);
      await expect(
        sql`update ${sql.table(tabela)} set ${sql.ref(naoPode)} = ${sql.ref(naoPode)} where false`.execute(banco.app),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(sql`insert into ${sql.table(tabela)} default values`.execute(banco.app)).rejects.toMatchObject({
        code: '42501',
      });
      await expect(sql`delete from ${sql.table(tabela)}`.execute(banco.app)).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('não alcança o histórico de migrations nem a função que instala os gatilhos', async () => {
    await expect(sql`delete from migracoes.kysely_migration`.execute(banco.app)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(sql`select app.instalar_triggers('auditoria')`.execute(banco.app)).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('toda tabela tem privilégios decididos: DML completo, ou a regra da trilha', async () => {
    // Pega tabela nova criada sem GRANT (a API quebraria) ou trilha que
    // ganhou UPDATE/DELETE por um grant genérico.
    const linhas = await sql<{ tabela: string; privilegios: string[] }>`
      select t.tablename as tabela,
             coalesce(array_agg(g.privilege_type::text order by g.privilege_type)
                      filter (where g.privilege_type is not null), '{}') as privilegios
        from pg_tables t
        left join information_schema.role_table_grants g
          on g.table_schema = t.schemaname and g.table_name = t.tablename and g.grantee = 'pf_app'
       where t.schemaname = 'public'
       group by t.tablename`.execute(banco.dono);

    expect(linhas.rows.length).toBeGreaterThan(0);
    for (const { tabela, privilegios } of linhas.rows) {
      const dml = ['DELETE', 'INSERT', 'SELECT', 'UPDATE'];
      const esperado = TRILHAS_SO_INSERCAO_E_LEITURA.includes(tabela)
        ? ['INSERT', 'SELECT']
        : SO_INSERCAO.includes(tabela)
          ? ['INSERT']
          : tabela in SO_O_TEXTO
            ? ['SELECT']
            : dml;
      expect({ tabela, privilegios: privilegios.filter((p) => dml.includes(p)) }).toEqual({
        tabela,
        privilegios: esperado,
      });
    }
  });
});
