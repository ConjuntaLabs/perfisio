import { sql } from 'kysely';
import { criarBanco, type Banco } from '../../src/infra/banco/banco.js';
import { aplicarContexto } from '../../src/infra/banco/contexto-postgres.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

let banco: BancoDeTeste;
let umaConexao: Banco;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  // Pool de uma conexão só: a próxima transação pega a MESMA conexão
  umaConexao = criarBanco(banco.urlApp, 1);
});

afterAll(async () => {
  await umaConexao.destroy();
  await banco.destruir();
});

describe('contexto da requisição no Postgres', () => {
  it('não vaza para a próxima requisição que reusa a conexão do pool', async () => {
    await umaConexao.transaction().execute(async (trx) => {
      await aplicarContexto(trx, {
        requestId: 'req-a',
        usuarioId: '11111111-1111-4111-8111-111111111111',
        clinicaId: '22222222-2222-4222-8222-222222222222',
        papel: 'gestor',
        escopo: 'plataforma',
      });
    });

    // Fora de transação, na mesma conexão: se o set_config não fosse local,
    // a requisição seguinte herdaria usuário e clínica da anterior.
    const depois = await sql<{
      usuario: string | null;
      clinica: string | null;
      papel: string | null;
      escopo: string | null;
    }>`
      select app.usuario_atual() as usuario, app.clinica_atual() as clinica, app.papel_atual() as papel,
             app.escopo_atual() as escopo`.execute(umaConexao);
    expect(depois.rows[0]).toEqual({ usuario: null, clinica: null, papel: null, escopo: null });
  });

  it('parâmetro já usado na conexão vale NULL, não quebra o cast para uuid', async () => {
    // Depois do primeiro set_config, current_setting volta '' e não NULL;
    // sem o nullif, ''::uuid derrubaria toda leitura do contexto.
    await umaConexao.transaction().execute(async (trx) => {
      await aplicarContexto(trx, { requestId: 'req-b' });
      const resultado = await sql<{ usuario: string | null }>`select app.usuario_atual() as usuario`.execute(trx);
      expect(resultado.rows[0]?.usuario).toBeNull();
    });
  });

  it('a auditoria carimba quem chamou a partir do contexto, sem o serviço repetir', async () => {
    const usuarioId = '33333333-3333-4333-8333-333333333333';
    const clinicaId = '44444444-4444-4444-8444-444444444444';
    await umaConexao.transaction().execute(async (trx) => {
      await aplicarContexto(trx, {
        requestId: 'req-auditoria',
        usuarioId,
        tipoConta: 'staff',
        clinicaId,
        papel: 'gestor',
        ip: '203.0.113.7',
      });
      await trx.insertInto('auditoria').values({ acao: 'testar', recurso: 'teste' }).execute();
    });

    const linha = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'clinica_id', 'papel', 'request_id', sql<string>`host(ip)`.as('ip')])
      .where('acao', '=', 'testar')
      .executeTakeFirstOrThrow();
    expect(linha).toEqual({
      usuario_id: usuarioId,
      clinica_id: clinicaId,
      papel: 'gestor',
      request_id: 'req-auditoria',
      ip: '203.0.113.7',
    });
  });
});
