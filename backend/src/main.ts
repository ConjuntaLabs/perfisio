import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { CONFIG, type Config } from './config/config.js';
import { configurarApp } from './configurar-app.js';
import { problemaNoAmbienteDaApi } from './infra/banco/conferencia-do-papel.js';

async function iniciar(): Promise<void> {
  // A credencial do dono nunca no processo da API em produção (ela passaria por cima da RLS)
  const problema = problemaNoAmbienteDaApi(process.env);
  if (problema) {
    console.error(problema);
    process.exit(1);
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  const config = app.get<Config>(CONFIG);
  configurarApp(app, config);
  await app.listen(config.PORTA);
}

await iniciar();
