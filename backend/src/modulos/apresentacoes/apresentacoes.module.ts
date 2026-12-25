import { Module } from '@nestjs/common';
import { StripeModule } from '../stripe/stripe.module.js';
import {
  AdminApresentadoresController,
  AdminComissoesController,
  AdminDemosController,
  ApresentadoresPublicosController,
  MariController,
  PainelDoApresentadorController,
} from './apresentacoes.controllers.js';
import { ApresentacoesService } from './apresentacoes.service.js';

/**
 * P6 — A apresentação ao vivo (docs/desenho.md, 4, P6, rotas 35–38, e o
 * `main` do antigo): a Mari virou o primeiro de vários apresentadores, cada
 * um com a página, a agenda, o link de indicação e a comissão. A comissão
 * nasce da fatura paga (o tratador `invoice.payment_succeeded` no registro da
 * P5); a indicação, do cadastro (o gancho `clinica-criada`).
 */
@Module({
  imports: [StripeModule],
  controllers: [
    ApresentadoresPublicosController,
    MariController,
    PainelDoApresentadorController,
    AdminApresentadoresController,
    AdminDemosController,
    AdminComissoesController,
  ],
  providers: [ApresentacoesService],
})
export class ApresentacoesModule {}
