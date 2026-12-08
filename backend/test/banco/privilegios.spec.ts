import { sql } from 'kysely';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comoPlataforma } from '../apoio/contexto.js';

// A RLS e as trilhas imutáveis só valem se a API não for dona das tabelas,
// não for superusuária e não tiver BYPASSRLS. Estes testes quebram se alguém
// "simplificar" a conexão da API para o papel dono, ou der a ela um GRANT
// genérico.

// Toda tabela nova entra numa destas listas (ou fica com o DML completo):
// o último teste pega a tabela sem decisão.
const TRILHAS_SO_INSERCAO_E_LEITURA = ['auditoria', 'prontuario_historico'];
// Os modelos de e-mail nascem por migration: a aplicação lê e muda só o texto
const SO_O_TEXTO: Record<string, { pode: string; naoPode: string }> = {
  modelos_email: { pode: 'corpo', naoPode: 'ativo' },
};
// Os privilégios de tabela inteira de cada tabela que não tem o DML completo
// (o UPDATE e o INSERT por coluna ficam de fora daqui: têm teste próprio)
const PRIVILEGIOS_DE_TABELA: Record<string, string[]> = {
  auditoria: ['INSERT', 'SELECT'],
  modelos_email: ['SELECT'],
  // a API insere; a rotina do expurgo (plataforma) apaga; nada lê o IP
  registros_acesso: ['DELETE', 'INSERT'],
  // P1: a clínica nunca se apaga; o UPDATE é por coluna
  clinicas: ['INSERT', 'SELECT'],
  // P1: o INSERT e o UPDATE são por coluna (sem a flag superadmin)
  usuarios: ['SELECT'],
  membros_clinica: ['DELETE', 'INSERT', 'SELECT'],
  // P1: a ficha nunca se apaga (R17)
  fisios: ['INSERT', 'SELECT', 'UPDATE'],
  contas: ['INSERT', 'SELECT', 'UPDATE'],
  // P1: só a rotina da limpeza apaga (a política restritiva); o UPDATE é por coluna
  sessoes: ['DELETE', 'INSERT', 'SELECT'],
  tokens_uso_unico: ['DELETE', 'INSERT', 'SELECT'],
  // P2: o UPDATE é por coluna (o slug antigo e a galeria vão com o perfil; o convite só muda o estado e o dono)
  fisio_slugs_antigos: ['DELETE', 'INSERT', 'SELECT'],
  fisio_fotos: ['DELETE', 'INSERT', 'SELECT'],
  convites_clinica: ['INSERT', 'SELECT'],
  // P2: a referência do IBGE, só leitura
  municipios: ['SELECT'],
  // P3: nada do clínico se apaga de verdade (R9): excluir é excluido_em
  pacientes: ['INSERT', 'SELECT', 'UPDATE'],
  agendamentos: ['INSERT', 'SELECT', 'UPDATE'],
  tratamentos: ['INSERT', 'SELECT', 'UPDATE'],
  evolucoes: ['INSERT', 'SELECT', 'UPDATE'],
  // P3: o arquivo do anexo nunca muda; o UPDATE é por coluna
  anexos: ['INSERT', 'SELECT'],
  // P3: a versão anterior do prontuário, só inserção (pelo gatilho) e leitura
  prontuario_historico: ['INSERT', 'SELECT'],
  // P4: a campanha não se apaga (o histórico do que saiu); só os contadores, o
  // estado e o resultado de cada envio mudam (o UPDATE é por coluna)
  campanhas: ['INSERT', 'SELECT'],
  campanha_envios: ['INSERT', 'SELECT'],
  // P4: o descadastro não se desfaz pela API
  descadastros: ['INSERT', 'SELECT'],
  // P4: a notificação só vira lida (por coluna); a rotina apaga as antigas
  notificacoes: ['DELETE', 'INSERT', 'SELECT'],
  // P5: o evento da Stripe nunca se apaga; o UPDATE é por coluna (só o resultado)
  stripe_eventos: ['INSERT', 'SELECT'],
  // P6: o pedido e a inscrição não se apagam (o histórico do pagamento); só o
  // estado e o pagamento mudam (por coluna). O item do pedido nunca muda
  pedidos: ['INSERT', 'SELECT'],
  pedido_itens: ['INSERT', 'SELECT'],
  inscricoes: ['INSERT', 'SELECT'],
  // P6: a presença sai em cascata com o encontro (a FK, como o dono); a API só marca
  presencas: ['INSERT', 'SELECT'],
  // P6: a candidatura não se apaga; só a situação e o visto mudam
  candidaturas: ['INSERT', 'SELECT'],
  // P6: a conversa marcada e a comissão não se apagam; só a situação muda
  demos: ['INSERT', 'SELECT'],
  comissoes_indicacao: ['INSERT', 'SELECT'],
  // P7: a reserva não muda nem se apaga (as sessões dela, sim); a avaliação muda só a nota e o comentário (por
  // coluna) e a conta a apaga
  reservas: ['INSERT', 'SELECT'],
  avaliacoes: ['DELETE', 'INSERT', 'SELECT'],
  // O diretório do `main`: a ficha muda por coluna (nunca o place_id nem o slug), nunca se apaga; o funil e o
  // pedido de claim também só por coluna
  clinicas_mapa: ['INSERT', 'SELECT'],
  clinicas_mapa_funil: ['INSERT', 'SELECT'],
  clinicas_mapa_claims: ['INSERT', 'SELECT'],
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

  it('no registro de acesso, insere; não lê o IP nem altera; só a plataforma apaga (o expurgo de 6 meses)', async () => {
    await sql`insert into registros_acesso (ip, metodo, rota, status) values ('203.0.113.7', 'GET', '/api/x', 200)`.execute(
      banco.app,
    );
    await expect(sql`select ip from registros_acesso`.execute(banco.app)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`update registros_acesso set status = 500`.execute(banco.app)).rejects.toMatchObject({
      code: '42501',
    });
    // Fora da plataforma, a política não deixa apagar nem ver a data de nada
    const semEscopo = await sql`delete from registros_acesso`.execute(banco.app);
    expect(semEscopo.numAffectedRows).toBe(0n);
    const plataforma = await comoPlataforma(banco.app, (trx) =>
      trx
        .deleteFrom('registros_acesso')
        .where('quando', '<', new Date(Date.now() + 60_000))
        .executeTakeFirst(),
    );
    expect(plataforma.numDeletedRows).toBe(1n);
  });

  it('as colunas que a API grava por coluna: nunca a flag superadmin, nem o id e o dono de uma conta, nem o token da sessão', async () => {
    const colunas = await sql<{ tabela: string; coluna: string; privilegio: string }>`
      select table_name as tabela, column_name as coluna, privilege_type as privilegio
        from information_schema.column_privileges
       where grantee = 'pf_app' and table_schema = 'public'
         and table_name in ('usuarios', 'clinicas', 'sessoes', 'tokens_uso_unico', 'membros_clinica', 'convites_clinica', 'anexos',
                            'campanhas', 'campanha_envios', 'notificacoes', 'stripe_eventos', 'pedidos', 'inscricoes',
                            'presencas', 'candidaturas', 'demos', 'comissoes_indicacao', 'avaliacoes', 'clinicas_mapa',
                            'clinicas_mapa_funil', 'clinicas_mapa_claims')
         and privilege_type in ('INSERT', 'UPDATE')`.execute(banco.dono);
    const de = (tabela: string, privilegio: string) =>
      colunas.rows
        .filter((c) => c.tabela === tabela && c.privilegio === privilegio)
        .map((c) => c.coluna)
        .sort();
    expect(de('usuarios', 'INSERT')).not.toContain('superadmin');
    expect(de('usuarios', 'INSERT')).toContain('email');
    expect(de('usuarios', 'UPDATE')).not.toEqual(expect.arrayContaining(['superadmin']));
    for (const coluna of ['superadmin', 'criado_por_clinica_id', 'id']) {
      expect(de('usuarios', 'UPDATE')).not.toContain(coluna);
    }
    // P2: o cadastro, o perfil, o logo, o domínio e o slug. P5: os planos, a assinatura e o estado, que os
    // gatilhos planos_da_plataforma, assinatura_da_plataforma e estado_da_plataforma deixam só à plataforma
    // P6: a indicação (de quem veio a clínica), que o gatilho indicacao_da_plataforma deixa só à plataforma
    expect(de('clinicas', 'UPDATE')).toEqual([
      'apresentador_id',
      'assinatura_fim',
      'assinatura_status',
      'ativa',
      'cancelamento_pendente_em',
      'cnpj',
      'dominio',
      'dominio_status',
      'dominio_verificado_em',
      'email',
      'endereco',
      'excluida_em',
      'horario',
      'indicada_em',
      'licencas',
      'logo_chave',
      'logo_tipo',
      'nome',
      'perfil',
      'plano_cursos',
      'plano_social',
      'resp_tecnico',
      'slug',
      'stripe_customer_id',
      'stripe_subscription_id',
      'telefone',
    ]);
    // P5: o evento da Stripe só ganha o resultado; o id, o tipo e o carimbo nunca mudam
    expect(de('stripe_eventos', 'UPDATE')).toEqual(['detalhes', 'processado_em', 'resultado']);
    expect(de('convites_clinica', 'UPDATE')).toEqual(['respondido_em', 'status', 'usuario_id']);
    expect(de('sessoes', 'UPDATE')).toEqual(['expira_em', 'motivo_revogacao', 'revogada_em', 'ultimo_uso_em']);
    expect(de('tokens_uso_unico', 'UPDATE')).toEqual(['usado_em']);
    expect(de('membros_clinica', 'UPDATE')).toEqual(['fisio_id', 'papel']);
    // P3: o anexo muda de nome, de ocorrência e é excluído (logicamente); a chave, o tipo e o paciente nunca
    expect(de('anexos', 'UPDATE')).toEqual(['excluido_em', 'excluido_por', 'nome', 'tratamento_id']);
    // P4: a campanha muda só os contadores e o estado (o assunto, o corpo e o total ficam); o
    // envio, só o resultado (o e-mail e o paciente ficam); a notificação, só o lida
    expect(de('campanhas', 'UPDATE')).toEqual(['enviados', 'falhas', 'status']);
    expect(de('campanha_envios', 'UPDATE')).toEqual(['enviado_em', 'erro', 'status', 'tentado_em', 'tentativas']);
    expect(de('notificacoes', 'UPDATE')).toEqual(['lida']);
    // P6: o pedido muda o estado e o pagamento (nunca o valor, o código nem o comprador); a inscrição, o
    // estado, o pagamento e a vaga segura; a presença, as duas marcas; a candidatura, a situação e o visto;
    // a conversa e a comissão, só a situação (e o carimbo do pagamento)
    expect(de('pedidos', 'UPDATE')).toEqual(['pagamento', 'pago_em', 'status', 'stripe_sessao_id']);
    expect(de('inscricoes', 'UPDATE')).toEqual([
      'cancelada_em',
      'cancelada_motivo',
      'confirmada_em',
      'pagamento',
      'segura_vaga_ate',
      'status',
      'stripe_sessao_id',
      'valor_centavos',
    ]);
    expect(de('presencas', 'UPDATE')).toEqual(['confirmada', 'presente']);
    expect(de('candidaturas', 'UPDATE')).toEqual(['status', 'visto_em']);
    expect(de('demos', 'UPDATE')).toEqual(['status']);
    expect(de('comissoes_indicacao', 'UPDATE')).toEqual(['pago_em', 'status']);
    // P7: a avaliação muda a nota e o comentário (o perfil e a conta nunca)
    expect(de('avaliacoes', 'UPDATE')).toEqual(['comentario', 'nota']);
    // O diretório: a ficha muda os dados da listagem, a situação e a clínica (o place_id e o slug, nunca); o
    // funil, a etapa, o responsável e a anotação; o pedido de claim, só o uso
    expect(de('clinicas_mapa', 'UPDATE')).toEqual([
      'bairro',
      'categoria',
      'cep',
      'cidade',
      'clinica_id',
      'endereco',
      'lat',
      'lng',
      'nome',
      'rua',
      'site',
      'status',
      'telefone',
      'tipo',
      'uf',
    ]);
    expect(de('clinicas_mapa_funil', 'UPDATE')).toEqual(['funil', 'obs', 'responsavel_id']);
    expect(de('clinicas_mapa_claims', 'UPDATE')).toEqual(['clinica_id', 'usado_em']);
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
      const esperado = PRIVILEGIOS_DE_TABELA[tabela] ?? dml;
      expect({ tabela, privilegios: privilegios.filter((p) => dml.includes(p)) }).toEqual({
        tabela,
        privilegios: esperado,
      });
    }
  });
});
