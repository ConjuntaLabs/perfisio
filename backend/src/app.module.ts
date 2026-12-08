import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Request } from 'express';
import { ClsModule } from 'nestjs-cls';
import { LoggerModule } from 'nestjs-pino';
import { CONFIG, type Config } from './config/config.js';
import { ConfigModule } from './config/config.module.js';
import { AcessoGuard } from './infra/acesso/acesso.guard.js';
import { AcessoModule } from './infra/acesso/acesso.module.js';
import { ArquivosModule } from './infra/arquivos/arquivos.module.js';
import { AuditoriaModule } from './infra/auditoria/auditoria.module.js';
import { BancoModule } from './infra/banco/banco.module.js';
import { CaptchaModule } from './infra/captcha/captcha.js';
import { CodigosModule } from './infra/codigos/codigos.js';
import type { ContextoRequisicao } from './infra/contexto/contexto.js';
import { ContextoModule } from './infra/contexto/contexto.module.js';
import { CorsModule } from './infra/cors/cors.module.js';
import { CriptoModule } from './infra/cripto/cripto.module.js';
import { DatasModule } from './infra/datas/datas.module.js';
import { EmailModule } from './infra/email/email.module.js';
import { FiltroDeErros } from './infra/erros/filtro-de-erros.js';
import { GanchosModule } from './infra/ganchos/ganchos.js';
import { criarValidacao } from './infra/erros/validacao.js';
import { IdempotenciaModule } from './infra/idempotencia/idempotencia.module.js';
import { LimitesModule } from './infra/limites/limitador.js';
import { configurarLogs, idDaRequisicao } from './infra/logs/logs.js';
import { RegistroDeAcessoMiddleware } from './infra/registro-de-acesso/registro-de-acesso.middleware.js';
import { RotinasModule } from './infra/rotinas/rotinas.module.js';
import { SaudeController } from './infra/saude/saude.controller.js';
import { AdminModule } from './modulos/admin/admin.module.js';
import { ApresentacoesModule } from './modulos/apresentacoes/apresentacoes.module.js';
import { ClinicaModule } from './modulos/clinica/clinica.module.js';
import { ClinicasMapaModule } from './modulos/clinicas-mapa/clinicas-mapa.module.js';
import { ClinicoModule } from './modulos/clinico/clinico.module.js';
import { ComercialModule } from './modulos/comercial/comercial.module.js';
import { CursosModule } from './modulos/cursos/cursos.module.js';
import { EquipeModule } from './modulos/equipe/equipe.module.js';
import { IdentidadeModule } from './modulos/identidade/identidade.module.js';
import { LojaModule } from './modulos/loja/loja.module.js';
import { MarketingModule } from './modulos/marketing/marketing.module.js';
import { NotificacoesModule } from './modulos/notificacoes/notificacoes.module.js';
import { PublicoModule } from './modulos/publico/publico.module.js';
import { StripeModule } from './modulos/stripe/stripe.module.js';
import { VagasModule } from './modulos/vagas/vagas.module.js';

// A infraestrutura e os módulos de negócio, um por parte (README.md,
// "Próximas partes"): a P1, identidade e acesso; a P2, clínica e equipe;
// a P3, clínico; a P4, comercial e financeiro (comercial, marketing e o sino);
// a P5, a Stripe e o admin da plataforma; a P6, a loja, os cursos, as vagas e
// a apresentação ao vivo (a Mari e os apresentadores); a P7, o público e o
// SEO (o diretório, o agendamento online, as avaliações) e o diretório de
// clínicas do `main` (o claim e o CRM).
@Module({
  imports: [
    ConfigModule,
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        generateId: true,
        idGenerator: (requisicao: Request) => idDaRequisicao(requisicao),
        setup: (cls, requisicao: Request) => {
          const contexto: ContextoRequisicao = { requestId: idDaRequisicao(requisicao), ip: requisicao.ip };
          cls.set('contexto', contexto);
        },
      },
    }),
    LoggerModule.forRootAsync({
      inject: [CONFIG],
      useFactory: (config: Config) => configurarLogs(config),
    }),
    // Limite padrão por IP, em memória (uma instância). Login, 2FA e links
    // de e-mail têm limites próprios por conta (infra/limites); com mais de
    // uma instância, o armazenamento passa a ser compartilhado (Redis).
    ThrottlerModule.forRoot({ throttlers: [{ name: 'padrao', ttl: 60_000, limit: 300 }] }),
    ContextoModule,
    BancoModule,
    DatasModule,
    CorsModule,
    AuditoriaModule,
    ArquivosModule,
    RotinasModule,
    CriptoModule,
    LimitesModule,
    EmailModule,
    CaptchaModule,
    CodigosModule,
    GanchosModule,
    AcessoModule,
    IdempotenciaModule,
    IdentidadeModule,
    ClinicaModule,
    EquipeModule,
    ClinicoModule,
    // P4
    ComercialModule,
    MarketingModule,
    NotificacoesModule,
    // P5
    StripeModule,
    AdminModule,
    // P6
    LojaModule,
    CursosModule,
    VagasModule,
    ApresentacoesModule,
    // P7, e o diretório de clínicas do `main` do antigo
    PublicoModule,
    ClinicasMapaModule,
  ],
  controllers: [SaudeController],
  providers: [
    { provide: APP_FILTER, useClass: FiltroDeErros },
    { provide: APP_PIPE, useFactory: criarValidacao },
    // Nesta ordem: o limite barra a enxurrada antes de o acesso consultar o banco
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: AcessoGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RegistroDeAcessoMiddleware).forRoutes('{*caminho}');
  }
}
