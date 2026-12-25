import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ExpurgoDeRepeticoes } from './expurgo.js';
import { IdempotenciaInterceptor } from './idempotencia.interceptor.js';

// Interceptor global: só age em escrita com o header Idempotency-Key e com
// usuário no contexto. A transação é a mesma da requisição (BancoService
// reaproveita a que já estiver aberta). A rotina diária apaga o que passou
// das 24 h de validade.
@Global()
@Module({
  providers: [{ provide: APP_INTERCEPTOR, useClass: IdempotenciaInterceptor }, ExpurgoDeRepeticoes],
})
export class IdempotenciaModule {}
