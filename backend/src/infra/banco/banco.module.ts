import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { BANCO, criarBanco } from './banco.js';
import { BancoService } from './banco.service.js';
import { ConferenciaDasMigracoes, PASTA_DAS_MIGRACOES, pastaDasMigracoes } from './conferencia-das-migracoes.js';
import { ConferenciaDoPapel } from './conferencia-do-papel.js';
import { TransacaoInterceptor } from './transacao.interceptor.js';

@Global()
@Module({
  providers: [
    {
      provide: BANCO,
      inject: [CONFIG, PinoLogger],
      useFactory: (config: Config, logger: PinoLogger) => {
        logger.setContext('Banco');
        return criarBanco(config.DATABASE_URL, config.BANCO_POOL_MAX, (erro) =>
          logger.warn({ err: erro }, 'Uma conexão com o banco caiu; o pool a descarta e a próxima consulta abre outra'),
        );
      },
    },
    BancoService,
    { provide: APP_INTERCEPTOR, useClass: TransacaoInterceptor },
    // Na subida: migration pendente não deixa a API subir
    { provide: PASTA_DAS_MIGRACOES, useFactory: () => pastaDasMigracoes() },
    ConferenciaDasMigracoes,
    // Em produção: o DATABASE_URL não pode ser o dono nem um papel que passa por cima da RLS
    ConferenciaDoPapel,
  ],
  exports: [BancoService],
})
export class BancoModule {}
