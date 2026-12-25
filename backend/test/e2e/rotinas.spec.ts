import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import { RotinasService } from '../../src/infra/rotinas/rotinas.service.js';
import { configDeTeste, criarAppDeTeste } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

let banco: BancoDeTeste;
let app: NestExpressApplication;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

const rotinas = () => app.get(RotinasService, { strict: false });

describe('rotinas agendadas', () => {
  it('o expurgo das repetições tira a resposta guardada há mais de 24 h e deixa a recente (no escopo da plataforma, de todas as contas)', async () => {
    await sql`insert into idempotencia (usuario_id, chave, metodo, rota, status, corpo, criado_em) values
      (gen_random_uuid(), 'chave-velha-123', 'POST', '/api/x', 201, '{"nome":"Paciente antigo"}', now() - interval '25 hours'),
      (gen_random_uuid(), 'chave-nova-1234', 'POST', '/api/x', 201, '{"nome":"Paciente novo"}', now() - interval '1 hour')`.execute(
      banco.dono,
    );
    const r = await rotinas().executarAgora('expurgo-de-repeticoes');
    expect(r).toEqual({ executou: true, resultado: { repeticoes: 1 } });
    const resto = await banco.dono.selectFrom('idempotencia').select('chave').execute();
    expect(resto.map((x) => x.chave)).toEqual(['chave-nova-1234']);
    // O /api/saude mostra o estado da rotina nesta instância
    expect(rotinas().estado()['expurgo-de-repeticoes']).toMatchObject({ falhasSeguidas: 0, ultimaFalhaEm: null });
  });

  it('com a rotina rodando em outra instância (trava tomada), esta rodada não executa', async () => {
    let soltar!: () => void;
    const segurando = banco.dono.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended('rotina:expurgo-de-repeticoes', 0))`.execute(trx);
      await new Promise<void>((ok) => (soltar = ok));
    });
    await new Promise((ok) => setTimeout(ok, 100));
    const r = await rotinas().executarAgora('expurgo-de-repeticoes');
    expect(r).toEqual({ executou: false });
    soltar();
    await segurando;
    expect((await rotinas().executarAgora('expurgo-de-repeticoes')).executou).toBe(true);
  });
});
