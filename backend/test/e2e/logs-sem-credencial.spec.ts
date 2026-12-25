import { Writable } from 'node:stream';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import request from 'supertest';
import { configurarLogs } from '../../src/infra/logs/logs.js';
import { CAPTCHA_VALIDO, caixaDeSaida, configDeTeste, criarAppDeTeste } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comToken, emailNovo, SENHA, tokenDoUltimoEmail } from '../apoio/identidade.js';

// Os tokens nunca vão para o log (R10, R22): nem o Bearer da sessão, nem o
// link de e-mail, nem a senha. O fluxo inteiro da identidade roda com o log
// ligado e a saída é conferida, linha por linha.

let banco: BancoDeTeste;
let app: NestExpressApplication;
const linhas: string[] = [];

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  const config = configDeTeste(banco.urlApp, { LOG_NIVEL: 'info' });
  const saida = new Writable({
    write(pedaco: Buffer, _codificacao, pronto) {
      linhas.push(pedaco.toString());
      pronto();
    },
  });
  app = await criarAppDeTeste(
    config,
    [],
    [[PARAMS_PROVIDER_TOKEN, { pinoHttp: [configurarLogs(config).pinoHttp, saida] }]],
  );
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

it('o cadastro, o login, o link do e-mail e a nova senha não deixam token nem senha no log', async () => {
  const email = emailNovo('log');
  const cadastro = await request(app.getHttpServer())
    .post('/api/auth/register')
    .send({ clinica: 'Clínica Log', nome: 'Lia Log', email, senha: SENHA, captcha: CAPTCHA_VALIDO })
    .expect(200);
  const sessao = cadastro.body.token as string;
  const confirmacao = tokenDoUltimoEmail(caixaDeSaida(app), email);
  await request(app.getHttpServer()).get('/api/me').set(comToken(sessao)).expect(200);
  // O token na URL não vale, e a query não vai para o log
  await request(app.getHttpServer()).get(`/api/me?t=${sessao}`).expect(401);
  await request(app.getHttpServer()).post('/api/auth/verificar-email').send({ token: confirmacao }).expect(200);
  await request(app.getHttpServer()).post('/api/auth/login').send({ email, senha: 'senha-errada-1' }).expect(401);
  const login = await request(app.getHttpServer()).post('/api/auth/login').send({ email, senha: SENHA }).expect(200);
  await request(app.getHttpServer())
    .post('/api/auth/esqueci-senha')
    .send({ email, captcha: CAPTCHA_VALIDO })
    .expect(202);
  await vi.waitFor(() => expect(caixaDeSaida(app).ultimoPara(email)?.assunto).toBe('Redefina sua senha do PerFisio'));
  const redefinicao = tokenDoUltimoEmail(caixaDeSaida(app), email);
  await request(app.getHttpServer())
    .post('/api/auth/redefinir-senha')
    .send({ token: redefinicao, senha: 'nova-senha-do-log-1' })
    .expect(200);

  const log = linhas.join('');
  // O log existe (senão o teste não provaria nada): uma linha por requisição, com a rota
  expect(log).toContain('"rota":"/api/auth/register"');
  expect(log).toContain('"rota":"/api/me"');
  for (const segredo of [
    sessao,
    login.body.token as string,
    confirmacao,
    redefinicao,
    SENHA,
    'nova-senha-do-log-1',
    'senha-errada-1',
    'Bearer',
  ]) {
    expect(log, segredo.slice(0, 12)).not.toContain(segredo);
  }
});
