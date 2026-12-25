import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comContexto, comoPlataforma, naClinica } from '../apoio/contexto.js';

// A RLS é a rede de segurança embaixo das regras do Nest: com o papel da
// aplicação (pf_app), um serviço que esquecesse o filtro de clínica (ou de
// conta) ainda assim só enxergaria e só gravaria o que o contexto permite.
// E ela só protege a tabela em que está ligada: a tabela nova sem RLS quebra
// aqui, antes de chegar à produção.

let banco: BancoDeTeste;
const A = randomUUID();
const B = randomUUID();

beforeAll(async () => {
  banco = await criarBancoDeTeste();
});

afterAll(async () => {
  await banco.destruir();
});

describe('RLS em toda tabela', () => {
  it('toda tabela do schema public tem a RLS ligada e pelo menos uma política (tabela nova sem elas quebra aqui)', async () => {
    const tabelas = await sql<{ tabela: string; rls: boolean; politicas: number }>`
      select c.relname as tabela, c.relrowsecurity as rls,
             (select count(*)::int from pg_policy p where p.polrelid = c.oid) as politicas
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p')
       order by c.relname`.execute(banco.dono);
    // A fundação já tem tabelas: uma consulta que não achasse nenhuma passaria sem provar nada
    expect(tabelas.rows.map((t) => t.tabela)).toEqual(
      expect.arrayContaining(['auditoria', 'idempotencia', 'modelos_email', 'registros_acesso']),
    );
    const semRls = tabelas.rows.filter((t) => !t.rls || t.politicas === 0);
    expect(semRls).toEqual([]);
  });

  it('nenhum schema além do public e do migracoes guarda tabela (o app só tem funções) (a regra acima não deixa escapar nada)', async () => {
    const fora = await sql<{ tabela: string }>`
      select n.nspname || '.' || c.relname as tabela
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p')
         and n.nspname not in ('public', 'migracoes', 'pg_catalog', 'information_schema')
         and n.nspname not like 'pg_toast%'`.execute(banco.dono);
    expect(fora.rows).toEqual([]);
  });
});

describe('auditoria (fronteira entre clínicas)', () => {
  it('a clínica lê só a dela; evento sem clínica (login) só a plataforma lê; gravar na outra clínica é recusado', async () => {
    await naClinica(banco.app, A, (trx) =>
      trx.insertInto('auditoria').values({ acao: 'teste_a', recurso: 'teste' }).execute(),
    );
    await naClinica(banco.app, B, (trx) =>
      trx.insertInto('auditoria').values({ acao: 'teste_b', recurso: 'teste' }).execute(),
    );
    await comContexto(banco.app, {}, (trx) =>
      trx.insertInto('auditoria').values({ acao: 'teste_login', recurso: 'sessao' }).execute(),
    );
    const acoes = (linhas: Array<{ acao: string }>) => linhas.map((l) => l.acao).sort();
    const daA = await naClinica(banco.app, A, (trx) => trx.selectFrom('auditoria').select('acao').execute());
    expect(acoes(daA)).toEqual(['teste_a']);
    const semClinica = await comContexto(banco.app, {}, (trx) => trx.selectFrom('auditoria').select('acao').execute());
    expect(semClinica).toEqual([]);
    const plataforma = await comoPlataforma(banco.app, (trx) => trx.selectFrom('auditoria').select('acao').execute());
    expect(acoes(plataforma)).toEqual(['teste_a', 'teste_b', 'teste_login']);
    await expect(
      naClinica(banco.app, A, (trx) =>
        trx.insertInto('auditoria').values({ acao: 'forjado', recurso: 'teste', clinica_id: B }).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('os defaults carimbam a clínica, o usuário e o papel do contexto, sem o serviço repetir', async () => {
    const usuarioId = randomUUID();
    await comContexto(
      banco.app,
      { clinicaId: A, usuarioId, tipoConta: 'staff', papel: 'fisio', requestId: 'req-carimbo' },
      (trx) => trx.insertInto('auditoria').values({ acao: 'carimbo', recurso: 'teste' }).execute(),
    );
    const linha = await banco.dono
      .selectFrom('auditoria')
      .select(['clinica_id', 'usuario_id', 'papel', 'request_id'])
      .where('acao', '=', 'carimbo')
      .executeTakeFirstOrThrow();
    expect(linha).toEqual({ clinica_id: A, usuario_id: usuarioId, papel: 'fisio', request_id: 'req-carimbo' });
  });
});

describe('idempotência (cada conta, as próprias respostas)', () => {
  const ana = randomUUID();
  const bia = randomUUID();
  const resposta = (usuarioId: string, chave: string) => ({
    usuario_id: usuarioId,
    chave,
    metodo: 'POST',
    rota: '/api/x',
  });

  it('cada conta lê, muda e apaga só as dela; gravar em nome de outra é recusado', async () => {
    await comContexto(banco.app, { usuarioId: ana }, (trx) =>
      trx.insertInto('idempotencia').values(resposta(ana, 'chave-da-ana')).execute(),
    );
    await comContexto(banco.app, { usuarioId: bia }, (trx) =>
      trx.insertInto('idempotencia').values(resposta(bia, 'chave-da-bia')).execute(),
    );
    const daAna = await comContexto(banco.app, { usuarioId: ana }, (trx) =>
      trx.selectFrom('idempotencia').select('chave').execute(),
    );
    expect(daAna).toEqual([{ chave: 'chave-da-ana' }]);
    const mexeuNaDaBia = await comContexto(banco.app, { usuarioId: ana }, (trx) =>
      trx.updateTable('idempotencia').set({ status: 500 }).where('chave', '=', 'chave-da-bia').executeTakeFirst(),
    );
    expect(mexeuNaDaBia.numUpdatedRows).toBe(0n);
    const apagouADaBia = await comContexto(banco.app, { usuarioId: ana }, (trx) =>
      trx.deleteFrom('idempotencia').where('chave', '=', 'chave-da-bia').executeTakeFirst(),
    );
    expect(apagouADaBia.numDeletedRows).toBe(0n);
    await expect(
      comContexto(banco.app, { usuarioId: ana }, (trx) =>
        trx.insertInto('idempotencia').values(resposta(bia, 'forjada-pela-ana')).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    // Sem usuário no contexto, nada aparece
    expect(await comContexto(banco.app, {}, (trx) => trx.selectFrom('idempotencia').select('chave').execute())).toEqual(
      [],
    );
  });

  it('a plataforma (a rotina do expurgo) enxerga e apaga as de todos', async () => {
    const todas = await comoPlataforma(banco.app, (trx) => trx.selectFrom('idempotencia').select('chave').execute());
    expect(todas.map((t) => t.chave).sort()).toEqual(['chave-da-ana', 'chave-da-bia']);
    const apagadas = await comoPlataforma(banco.app, (trx) => trx.deleteFrom('idempotencia').executeTakeFirst());
    expect(apagadas.numDeletedRows).toBe(2n);
  });
});

describe('modelos de e-mail', () => {
  it('qualquer contexto lê; só a plataforma muda o texto', async () => {
    await banco.dono
      .insertInto('modelos_email')
      .values({
        chave: 'teste',
        nome: 'Teste',
        assunto: 'Oi',
        corpo: 'Corpo',
        assunto_padrao: 'Oi',
        corpo_padrao: 'Corpo',
      })
      .execute();
    expect(
      await comContexto(banco.app, {}, (trx) =>
        trx.selectFrom('modelos_email').select('chave').where('chave', '=', 'teste').execute(),
      ),
    ).toEqual([{ chave: 'teste' }]);
    const daClinica = await naClinica(banco.app, A, (trx) =>
      trx
        .updateTable('modelos_email')
        .set({ corpo: 'Mudado pela clínica' })
        .where('chave', '=', 'teste')
        .executeTakeFirst(),
    );
    expect(daClinica.numUpdatedRows).toBe(0n);
    const daPlataforma = await comoPlataforma(banco.app, (trx) =>
      trx
        .updateTable('modelos_email')
        .set({ corpo: 'Mudado pela plataforma' })
        .where('chave', '=', 'teste')
        .executeTakeFirst(),
    );
    expect(daPlataforma.numUpdatedRows).toBe(1n);
  });
});
