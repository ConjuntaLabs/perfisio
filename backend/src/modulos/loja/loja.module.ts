import { Module } from '@nestjs/common';
import { NotificacoesModule } from '../notificacoes/notificacoes.module.js';
import { StripeModule } from '../stripe/stripe.module.js';
import {
  AdminPedidosController,
  AdminProdutosController,
  LojaController,
  LojaPublicaController,
} from './loja.controllers.js';
import { PedidosService } from './pedidos.service.js';
import { ProdutosService } from './produtos.service.js';

/**
 * P6 — A loja (docs/desenho.md, 4, P6, rotas 1–12): o catálogo global da
 * plataforma, os pedidos (do visitante e da clínica de quem compra, com o
 * desconto de quem usa o sistema) e o pagamento pelo Checkout avulso da
 * Stripe, confirmado pelo webhook (os tratadores registrados no
 * StripeService.aoEvento). O sino da clínica pelo AvisoNaClinica da P4.
 */
@Module({
  imports: [StripeModule, NotificacoesModule],
  controllers: [LojaPublicaController, LojaController, AdminProdutosController, AdminPedidosController],
  providers: [ProdutosService, PedidosService],
  // O SEO do produto (P7) lê o mesmo produto da vitrine
  exports: [ProdutosService],
})
export class LojaModule {}
