import { Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { DaClinica, SemImpersonacao } from '../../infra/acesso/decoradores.js';
import { NotificacoesService } from './notificacoes.service.js';

/**
 * O sino (docs/desenho.md, 4, P4, rotas 38 e 39): toda a equipe; o fisio só
 * as dele. A impersonação do suporte lê e não marca como lida (matriz 3.2:
 * "L"), para o aviso não sumir do sino de quem trabalha na clínica.
 */
@Controller('notificacoes')
export class NotificacoesController {
  constructor(private readonly notificacoes: NotificacoesService) {}

  @Get()
  @DaClinica()
  doSino() {
    return this.notificacoes.doSino();
  }

  @Post('lidas')
  @DaClinica()
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  marcarLidas() {
    return this.notificacoes.marcarLidas();
  }
}
