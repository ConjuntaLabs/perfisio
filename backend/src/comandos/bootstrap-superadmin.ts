// Um superadmin da plataforma (docs/desenho.md, 3.3).
//
//   npm run bootstrap:superadmin -- --email pessoa@perfisio.com.br --nome "Fulana"
//   node dist/src/comandos/bootstrap-superadmin.js --email … --nome …   (no container)
//
// Precisa do DATABASE_URL_MIGRACOES (o dono do banco): só o dono liga a flag.
// Roda compilado (o npm script compila antes): a injeção de dependência do
// Nest precisa dos metadados de decorator que o tsc emite e o tsx não.
import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { CONFIG, type Config } from '../config/config.js';
import { criarBanco } from '../infra/banco/banco.js';
import { criarSuperadmin } from './criar-superadmin.js';

const { values } = parseArgs({ options: { email: { type: 'string' }, nome: { type: 'string' } } });
if (!values.email || !values.nome) {
  console.error('Uso: npm run bootstrap:superadmin -- --email pessoa@perfisio.com.br --nome "Nome"');
  process.exit(1);
}

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
const config = app.get<Config>(CONFIG);
if (!config.DATABASE_URL_MIGRACOES) {
  console.error('Falta o DATABASE_URL_MIGRACOES (o dono do banco): só ele liga a flag de superadmin.');
  await app.close();
  process.exit(1);
}
const dono = criarBanco(config.DATABASE_URL_MIGRACOES, 1);
try {
  const resultado = await criarSuperadmin(app, dono, values.email, values.nome);
  if ('erro' in resultado) {
    console.error(resultado.erro);
    process.exitCode = 1;
  } else if (resultado.enviado) {
    console.log(`✓ ${resultado.email} é superadmin (usuário ${resultado.usuarioId}).`);
    console.log('  O link para criar a senha (vale 7 dias) foi para o e-mail.');
  } else {
    console.error(`${resultado.email} é superadmin, mas o e-mail não saiu (veja o log). Rode de novo para outro link.`);
    process.exitCode = 1;
  }
} finally {
  await dono.destroy();
  await app.close();
}
