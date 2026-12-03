import { Module } from '@nestjs/common';
import { CONFIG, type Config } from '../../config/config.js';
import { AuthController, MeController } from './auth.controller.js';
import { ContaController } from './conta.controller.js';
import { ContaService } from './conta.service.js';
import { EntradaService } from './entrada.service.js';
import { VerificadorDoGoogle, VerificadorDoGoogleJose } from './google.js';
import { ImpersonacaoService } from './impersonacao.service.js';
import { LimitesDaIdentidade } from './limites.js';
import { MeService } from './me.service.js';
import { RecuperacaoService } from './recuperacao.service.js';
import { RotinasDaIdentidade } from './rotinas.js';
import { TokensDeEmailService } from './tokens-de-email.service.js';

/**
 * P1 — Identidade e acesso (docs/desenho.md, 4): o cadastro, o login (senha
 * e Google), a conta de paciente, os links de e-mail, as senhas, a
 * impersonação e as rotinas da identidade. As sessões e o guard ficam em
 * src/infra/acesso, porque toda rota passa por eles.
 */
@Module({
  controllers: [AuthController, MeController, ContaController],
  providers: [
    {
      provide: VerificadorDoGoogle,
      inject: [CONFIG],
      useFactory: (config: Config) => new VerificadorDoGoogleJose(config.GOOGLE_CLIENT_ID),
    },
    EntradaService,
    ContaService,
    RecuperacaoService,
    MeService,
    ImpersonacaoService,
    TokensDeEmailService,
    LimitesDaIdentidade,
    RotinasDaIdentidade,
  ],
  exports: [EntradaService, ImpersonacaoService, TokensDeEmailService, LimitesDaIdentidade],
})
export class IdentidadeModule {}
