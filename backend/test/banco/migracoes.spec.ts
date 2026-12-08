import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { migrarParaUltima, ProvedorMigracoesSql } from '../../src/infra/banco/migrador.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

const PASTA_MIGRATIONS = join(import.meta.dirname, '..', '..', 'migrations');

describe('provedor de migrations', () => {
  let pasta: string;

  beforeEach(async () => {
    pasta = await mkdtemp(join(tmpdir(), 'pf-migrations-'));
  });

  afterEach(async () => {
    await rm(pasta, { recursive: true, force: true });
  });

  it('recusa duas migrations com o mesmo número (o caso das duas 0046)', async () => {
    await writeFile(join(pasta, '0046_especialidade_palavra_inteira.sql'), 'select 1;');
    await writeFile(join(pasta, '0046_precos_servicos.sql'), 'select 1;');
    await expect(new ProvedorMigracoesSql(pasta).getMigrations()).rejects.toThrow(/Duas migrations com o número 0046/);
  });

  it('recusa nome fora do padrão, em vez de ordenar de um jeito inesperado', async () => {
    await writeFile(join(pasta, '7_sem_zeros.sql'), 'select 1;');
    await expect(new ProvedorMigracoesSql(pasta).getMigrations()).rejects.toThrow(/Nome de migration inválido/);
  });
});

describe('migrations do projeto', () => {
  let banco: BancoDeTeste;

  beforeAll(async () => {
    banco = await criarBancoDeTeste();
  });

  afterAll(async () => {
    await banco.destruir();
  });

  it('rodar de novo num banco já migrado não aplica nada nem falha', async () => {
    const { error, results } = await migrarParaUltima(banco.dono, PASTA_MIGRATIONS);
    expect(error).toBeUndefined();
    expect(results).toEqual([]);
  });

  it('nenhuma coluna tem data padrão avaliada no fuso do banco (UTC)', async () => {
    // current_date roda no fuso da sessão: depois das 21h em Brasília, a
    // data padrão já é amanhã. A data de negócio vem do serviço.
    const colunas = await sql<{ coluna: string }>`
      select table_name || '.' || column_name as coluna
        from information_schema.columns
       where table_schema = 'public' and column_default ilike '%current_date%'`.execute(banco.dono);
    expect(colunas.rows).toEqual([]);
  });

  it('toda tabela que não é trilha só de inserção tem atualizado_em mantido por trigger', async () => {
    // Sem isto, o PATCH com controle de versão (If-Match) não enxerga a alteração
    const semControle = await sql<{ tabela: string }>`
      select t.tablename as tabela
        from pg_tables t
       where t.schemaname = 'public'
         and t.tablename not in ('auditoria', 'registros_acesso', 'prontuario_historico')
         and not exists (
           select 1 from pg_trigger g
            where g.tgrelid = ('public.' || t.tablename)::regclass
              and g.tgname = 'trg_tocar_atualizado_em')`.execute(banco.dono);
    expect(semControle.rows).toEqual([]);

    const modelo = await banco.dono
      .insertInto('modelos_email')
      .values({ chave: 'teste', nome: 'Teste', assunto: 'A', corpo: 'C', assunto_padrao: 'A', corpo_padrao: 'C' })
      .returning(['chave', 'atualizado_em'])
      .executeTakeFirstOrThrow();
    await new Promise((resolver) => setTimeout(resolver, 20));
    const depois = await banco.dono
      .updateTable('modelos_email')
      .set({ assunto: 'B' })
      .where('chave', '=', modelo.chave)
      .returning('atualizado_em')
      .executeTakeFirstOrThrow();
    expect(depois.atualizado_em.getTime()).toBeGreaterThan(modelo.atualizado_em.getTime());
  });

  it('as funções do contexto leem o set_config da transação; parâmetro vazio vale NULL', async () => {
    const r = await banco.app.transaction().execute(async (trx) => {
      await sql`select set_config('app.usuario_id', '11111111-1111-4111-8111-111111111111', true),
                       set_config('app.clinica_id', '', true),
                       set_config('app.papel', 'gestor', true),
                       set_config('app.escopo', 'plataforma', true),
                       set_config('app.ip', '203.0.113.7', true),
                       set_config('app.request_id', 'req-teste-123', true)`.execute(trx);
      const { rows } = await sql<Record<string, string | boolean | null>>`
        select app.usuario_atual()::text as usuario, app.clinica_atual()::text as clinica, app.papel_atual() as papel,
               app.escopo_atual() as escopo, host(app.ip_atual()) as ip, app.request_id_atual() as requisicao,
               app.na_fronteira('22222222-2222-4222-8222-222222222222') as fronteira`.execute(trx);
      return rows[0];
    });
    expect(r).toEqual({
      usuario: '11111111-1111-4111-8111-111111111111',
      clinica: null,
      papel: 'gestor',
      escopo: 'plataforma',
      ip: '203.0.113.7',
      requisicao: 'req-teste-123',
      // o escopo da plataforma cruza a fronteira
      fronteira: true,
    });
  });
});
