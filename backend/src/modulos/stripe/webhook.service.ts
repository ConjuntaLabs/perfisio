import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { conferirAssinaturaDoWebhook } from './assinatura-do-webhook.js';
import { assinaturaInvalida, eventoInvalido, webhookDesligado } from './erros.js';
import { combinarDesfechos, lerEvento, type DesfechoDoEvento, type EventoDaStripe } from './eventos.js';
import { StripeService } from './stripe.service.js';

/** O que aconteceu com uma entrega (vai para o log) */
export type Entrega = 'tratado' | 'repetido';

/**
 * O webhook da Stripe (docs/desenho.md, 4, P5, "Processamento do webhook"):
 *
 * 1. confere a assinatura sobre o corpo cru (sem ela, ou fora da janela de
 *    5 minutos, 400): não há caminho sem assinatura (R3);
 * 2. abre a transação no escopo da plataforma e grava o evento
 *    (`insert … on conflict do nothing`). Se ele já existe, trava a linha: a
 *    entrega simultânea do mesmo evento espera a primeira terminar e, com
 *    ela confirmada, responde 200 sem tratar de novo;
 * 3. roda os tratadores do tipo (StripeService.aoEvento) e grava o
 *    resultado. Sem tratador, `ignorado`;
 * 4. uma exceção desfaz tudo, inclusive o evento, e a resposta é 500: a
 *    Stripe reenvia (R24). A divergência esperada não é exceção: fica
 *    `divergente`, no log, e a resposta é 200.
 */
@Injectable()
export class WebhookDaStripe {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly stripe: StripeService,
    private readonly relogio: Relogio,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('WebhookDaStripe');
  }

  async receber(corpo: unknown, assinatura: string | undefined): Promise<{ recebido: true }> {
    const segredo = this.config.STRIPE_WEBHOOK_SECRET;
    if (!segredo) throw webhookDesligado();
    if (!Buffer.isBuffer(corpo)) throw assinaturaInvalida();
    if (!conferirAssinaturaDoWebhook(corpo, assinatura, segredo, this.relogio.agora())) throw assinaturaInvalida();
    const evento = lerEvento(corpo);
    if (!evento) throw eventoInvalido();

    // Só depois da assinatura conferida: o evento é da Stripe, que fala pela plataforma
    this.contexto.definir({ escopo: 'plataforma' });
    const { entrega, desfecho } = await this.banco.transacao(() => this.tratar(evento));
    this.logger.info(
      { evento: evento.id, tipo: evento.type, entrega, resultado: desfecho?.resultado },
      'Webhook da Stripe recebido',
    );
    return { recebido: true };
  }

  private async tratar(evento: EventoDaStripe): Promise<{ entrega: Entrega; desfecho?: DesfechoDoEvento }> {
    const db = this.banco.db();
    const novo = await db
      .insertInto('stripe_eventos')
      .values({ id: evento.id, tipo: evento.type, criado_na_stripe: new Date(evento.created * 1000) })
      .onConflict((oc) => oc.column('id').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!novo) {
      // A outra entrega já confirmou (o insert esperou por ela): trava a linha e confere
      const gravado = await db
        .selectFrom('stripe_eventos')
        .select(['processado_em'])
        .where('id', '=', evento.id)
        .forUpdate()
        .executeTakeFirst();
      if (gravado?.processado_em) return { entrega: 'repetido' };
    }

    const desfechos: Array<DesfechoDoEvento | undefined> = [];
    for (const tratador of this.stripe.tratadoresDe(evento.type)) desfechos.push(await tratador(evento));
    const desfecho = combinarDesfechos(desfechos);
    await db
      .updateTable('stripe_eventos')
      .set({
        processado_em: sql<Date>`now()`,
        resultado: desfecho.resultado,
        detalhes: JSON.stringify(desfecho.detalhes ?? {}),
      })
      .where('id', '=', evento.id)
      .execute();
    if (desfecho.resultado === 'divergente') {
      this.logger.warn({ evento: evento.id, tipo: evento.type, detalhes: desfecho.detalhes }, 'Evento divergente');
    }
    return { entrega: 'tratado', desfecho };
  }
}
