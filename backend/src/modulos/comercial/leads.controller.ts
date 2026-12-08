import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DaClinica } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { VersaoOpcional } from '../../infra/versao/versao.js';
import { AlteracaoDoLeadDto, FiltroDeLeadsDto, NovoLeadDto } from './dto.js';
import { LeadsService } from './leads.service.js';

/**
 * /api/leads (docs/desenho.md, 4, P4, rotas 1–5): o CRM é da gestão e da
 * recepção (e da impersonação); o fisio não chega (matriz 3.2).
 */
@Controller('leads')
@DaClinica('gestor', 'recepcao')
export class LeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Get()
  listar(@Query() filtro: FiltroDeLeadsDto, @Res({ passthrough: true }) resposta: Response) {
    return this.leads.listar(filtro, resposta);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovoLeadDto) {
    return this.leads.criar(dto);
  }

  @Put(':id')
  alterar(
    @Param('id', ID_DA_ROTA) id: string,
    @Body() dto: AlteracaoDoLeadDto,
    @VersaoOpcional() versao: string | undefined,
  ) {
    return this.leads.alterar(id, dto, versao);
  }

  @Delete(':id')
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.leads.excluir(id);
  }

  /** A resposta é o paciente criado: dado de paciente não vai para a tabela de idempotência */
  @Post(':id/converter')
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  converter(@Param('id', ID_DA_ROTA) id: string) {
    return this.leads.converter(id);
  }
}
