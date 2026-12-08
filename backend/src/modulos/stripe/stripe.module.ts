import { Module } from '@nestjs/common';
import { CONFIG, type Config } from '../../config/config.js';
import { NotificacoesModule } from '../notificacoes/notificacoes.module.js';
import { AssinaturasService } from './assinaturas.service.js';
import { CheckoutAvulso } from './checkout-avulso.js';
import { ClienteStripe, ClienteStripeHttp } from './cliente-stripe.js';
import { SinoDaClinica, SinoDasNotificacoes } from './sino.js';
import { BillingController, PlanosPublicosController, WebhookController } from './stripe.controllers.js';
import { StripeService } from './stripe.service.js';
import { WebhookDaStripe } from './webhook.service.js';

/**
 * P5 — A Stripe (docs/desenho.md, 4, P5, rotas 1–9): o catálogo, a
 * assinatura da clínica, o webhook assinado e idempotente com o registro de
 * tratadores (StripeService.aoEvento, que a P6 estende com a loja, os cursos
 * e a comissão da indicação), o Checkout avulso da P6 (CheckoutAvulso) e a
 * rotina `assinaturas`.
 *
 * `SinoDaClinica`: o aviso do pagamento recusado vai para o sino da clínica
 * pelas notificações da P4 (SinoDasNotificacoes).
 */
@Module({
  imports: [NotificacoesModule],
  controllers: [PlanosPublicosController, BillingController, WebhookController],
  providers: [
    {
      provide: ClienteStripe,
      inject: [CONFIG],
      useFactory: (config: Config) => new ClienteStripeHttp(config.STRIPE_SECRET_KEY),
    },
    { provide: SinoDaClinica, useClass: SinoDasNotificacoes },
    StripeService,
    AssinaturasService,
    WebhookDaStripe,
    CheckoutAvulso,
  ],
  exports: [StripeService, AssinaturasService, CheckoutAvulso],
})
export class StripeModule {}
