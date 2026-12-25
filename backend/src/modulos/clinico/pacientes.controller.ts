import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DaClinica } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { VersaoOpcional } from '../../infra/versao/versao.js';
import { AlteracaoDoPacienteDto, FiltroDePacientesDto, NovoPacienteDto } from './dto.js';
import { PacientesService } from './pacientes.service.js';

/**
 * /api/pacientes (docs/desenho.md, 4, P3, rotas 1–4). Toda a equipe lê,
 * cadastra e altera (o fisio, só os pacientes dele, sem mexer no
 * responsável nem no pacote); só o gestor exclui, e a exclusão é lógica. As
 * escritas não vão para a tabela de idempotência (dado de paciente).
 */
@Controller('pacientes')
export class PacientesController {
  constructor(private readonly pacientes: PacientesService) {}

  @Get()
  @DaClinica()
  listar(@Query() filtro: FiltroDePacientesDto, @Res({ passthrough: true }) resposta: Response) {
    return this.pacientes.listar(filtro, resposta);
  }

  @Post()
  @DaClinica()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovoPacienteDto) {
    return this.pacientes.criar(dto);
  }

  @Put(':id')
  @DaClinica()
  @SemIdempotencia()
  alterar(
    @Param('id', ID_DA_ROTA) id: string,
    @Body() dto: AlteracaoDoPacienteDto,
    @VersaoOpcional() versao: string | undefined,
  ) {
    return this.pacientes.alterar(id, dto, versao);
  }

  @Delete(':id')
  @DaClinica('gestor')
  @SemIdempotencia()
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.pacientes.excluir(id);
  }
}
