import { Module } from '@nestjs/common';
import { AvisoNaClinica } from './aviso-na-clinica.js';
import { NotificacoesController } from './notificacoes.controller.js';
import { NotificacoesService } from './notificacoes.service.js';

/**
 * P4 — O sino do painel (docs/desenho.md, 4, P4, rotas 38 e 39). Exporta o
 * NotificacoesService: a P6 (pedido, inscrição, candidatura) e a P7
 * (agendamento online, lead do site, avaliação) importam este módulo e
 * chamam `notificar()` na transação delas (ou o AvisoNaClinica, que põe a
 * clínica do aviso no contexto de quem está fora dela: o webhook, o admin, a
 * rota pública). A rotina notificacoes-antigas apaga o que passou do prazo.
 */
@Module({
  controllers: [NotificacoesController],
  providers: [NotificacoesService, AvisoNaClinica],
  exports: [NotificacoesService, AvisoNaClinica],
})
export class NotificacoesModule {}
