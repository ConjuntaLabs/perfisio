// Os produtos de teste da loja (docs/desenho.md, 2.3, P6), só fora da produção.
//
//   npm run seed:loja
//   node dist/src/comandos/seed-loja.js   (no container da homologação)
//
// Usa o DATABASE_URL (o pf_app, no escopo da plataforma). Roda compilado (o
// npm script compila antes): a injeção de dependência do Nest precisa dos
// metadados de decorator que o tsc emite e o tsx não.
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { CONFIG, type Config } from '../config/config.js';
import { BancoService } from '../infra/banco/banco.service.js';
import { semearLoja } from './semear-loja.js';

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
try {
  const resultado = await semearLoja(app.get(BancoService), app.get<Config>(CONFIG));
  if ('erro' in resultado) {
    console.error(resultado.erro);
    process.exitCode = 1;
  } else {
    console.log(`✓ Loja: ${resultado.criados} produtos de teste criados (${resultado.existentes} já existiam).`);
  }
} finally {
  await app.close();
}
