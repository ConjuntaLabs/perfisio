import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { DaClinica, Publico, SemImpersonacao } from '../../infra/acesso/decoradores.js';
import { SemTransacao } from '../../infra/banco/transacao.interceptor.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { AssinaturasService } from './assinaturas.service.js';
import { AddOnDto, CheckoutDto } from './dto.js';
import { catalogo, LIMITE_GRATIS } from './planos.js';
import { StripeService } from './stripe.service.js';
import { WebhookDaStripe } from './webhook.service.js';

/** O catálogo público da página de planos (docs/desenho.md, 4, P5, rota 1) */
@Controller('public')
export class PlanosPublicosController {
  constructor(private readonly stripe: StripeService) {}

  @Get('planos')
  @Publico()
  @SemTransacao()
  planos() {
    return { pagamento: this.stripe.ligada(), limite_gratis: LIMITE_GRATIS, planos: catalogo() };
  }
}

/**
 * A assinatura da clínica (rotas 2–8). Só o gestor; fora a leitura, nada
 * disso na impersonação (matriz 3.2: o superadmin vendo como a clínica não
 * mexe na assinatura). O que abre a Stripe não guarda resposta de
 * idempotência (a URL do Checkout é de uso único).
 */
@Controller('billing')
export class BillingController {
  constructor(private readonly assinaturas: AssinaturasService) {}

  @Get()
  @DaClinica('gestor')
  ler() {
    return this.assinaturas.ler();
  }

  @Post('checkout')
  @DaClinica('gestor')
  @SemImpersonacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  checkout(@Body() dto: CheckoutDto) {
    return this.assinaturas.checkout(dto.social === true);
  }

  @Post('portal')
  @DaClinica('gestor')
  @SemImpersonacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  portal() {
    return this.assinaturas.portal();
  }

  @Post('licencas')
  @DaClinica('gestor')
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  licencas() {
    return this.assinaturas.ajustarLicencas();
  }

  @Post('social')
  @DaClinica('gestor')
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  async social(@Body() dto: AddOnDto) {
    return { ok: true, plano_social: await this.assinaturas.addOn('social', dto.ativo !== false) };
  }

  @Post('cursos')
  @DaClinica('gestor')
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  async cursos(@Body() dto: AddOnDto) {
    return { ok: true, plano_cursos: await this.assinaturas.addOn('cursos', dto.ativo !== false) };
  }

  /**
   * A volta do Checkout (app/assinatura.html?ok=1). O desenho (4, P5, rota 8)
   * a deixa sem @SemImpersonacao, mas a matriz 3.2 tira da impersonação todo
   * o "sincronizar": vale a matriz, a mais restritiva.
   */
  @Post('sincronizar')
  @DaClinica('gestor')
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  sincronizar() {
    return this.assinaturas.sincronizarDaClinica();
  }
}

/**
 * O webhook da Stripe (rota 9): sem login e sem captcha (a assinatura é a
 * prova), com o corpo cru (o parser próprio de configurar-app.ts) e a
 * transação aberta pelo serviço, depois da assinatura conferida.
 */
@Controller('stripe')
export class WebhookController {
  constructor(private readonly webhook: WebhookDaStripe) {}

  @Post('webhook')
  @Publico()
  @SemTransacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  receber(@Req() requisicao: Request, @Headers('stripe-signature') assinatura: string | undefined) {
    return this.webhook.receber(requisicao.body, assinatura);
  }
}
