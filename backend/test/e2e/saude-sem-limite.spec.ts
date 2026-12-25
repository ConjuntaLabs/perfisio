import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { configDeTeste, criarAppDeTeste } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

// O @SkipThrottle() sem nome só pula um limite chamado "default", e o limite
// global se chama "padrao" (app.module.ts): sem o nome, a saúde (o
// HEALTHCHECK da imagem e as conferências do deploy) cairia no limite de 300
// por minuto por IP, como qualquer rota.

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

it('a saúde não entra no limite global por IP', async () => {
  for (let i = 0; i < 310; i++) await request(app.getHttpServer()).get('/api/saude/vivo').expect(200);
  for (let i = 0; i < 310; i++) await request(app.getHttpServer()).get('/api/saude').expect(200);
});
