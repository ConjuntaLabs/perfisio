import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { DaClinica } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { VersaoOpcional } from '../../infra/versao/versao.js';
import { AgendaService } from './agenda.service.js';
import {
  AlteracaoDaSessaoDto,
  FiltroDasOcupadasDto,
  FiltroDeSessoesDto,
  NovaSessaoDto,
  StatusDaSessaoDto,
} from './dto.js';

/**
 * /api/sessoes: a agenda (docs/desenho.md, 4, P3, rotas 5–10). Na tabela, as
 * sessões da agenda são `agendamentos` (`sessoes` é o login, da P1).
 *
 * - Ler e marcar: toda a equipe (o fisio, só a agenda dele e no nome dele).
 * - Alterar, mudar o status e excluir: a gestão e a recepção (o fisio pede à
 *   recepção, como hoje).
 *
 * A recorrência continua no navegador: um POST por data (L1 §4.4).
 */
@Controller('sessoes')
export class AgendaController {
  constructor(private readonly agenda: AgendaService) {}

  @Get()
  @DaClinica()
  listar(@Query() filtro: FiltroDeSessoesDto, @Res({ passthrough: true }) resposta: Response) {
    return this.agenda.listar(filtro, resposta);
  }

  /** Os horários ocupados dos profissionais desta clínica nas outras clínicas deles */
  @Get('ocupadas')
  @DaClinica()
  ocupadas(@Query() filtro: FiltroDasOcupadasDto) {
    return this.agenda.ocupadas(filtro);
  }

  @Post()
  @DaClinica()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovaSessaoDto) {
    return this.agenda.criar(dto);
  }

  @Put(':id')
  @DaClinica('gestor', 'recepcao')
  @SemIdempotencia()
  alterar(
    @Param('id', ID_DA_ROTA) id: string,
    @Body() dto: AlteracaoDaSessaoDto,
    @VersaoOpcional() versao: string | undefined,
  ) {
    return this.agenda.alterar(id, dto, versao);
  }

  @Patch(':id/status')
  @DaClinica('gestor', 'recepcao')
  @SemIdempotencia()
  mudarStatus(@Param('id', ID_DA_ROTA) id: string, @Body() dto: StatusDaSessaoDto) {
    return this.agenda.mudarStatus(id, dto.status);
  }

  @Delete(':id')
  @DaClinica('gestor', 'recepcao')
  @SemIdempotencia()
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.agenda.excluir(id);
  }
}
