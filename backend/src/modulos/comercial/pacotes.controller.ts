import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DaClinica } from '../../infra/acesso/decoradores.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { VersaoOpcional } from '../../infra/versao/versao.js';
import { AlteracaoDoPacoteDto, NovoPacoteDto, PacotesDaFichaDto } from './dto.js';
import { PacotesService } from './pacotes.service.js';

/**
 * /api/pacotes (docs/desenho.md, 4, P4, rotas 6–9): toda a equipe lê o
 * catálogo (a agenda, os pacientes e o financeiro usam); só o gestor muda.
 */
@Controller('pacotes')
export class PacotesController {
  constructor(private readonly pacotes: PacotesService) {}

  @Get()
  @DaClinica()
  listar(@Res({ passthrough: true }) resposta: Response) {
    return this.pacotes.listar(resposta);
  }

  @Post()
  @DaClinica('gestor')
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovoPacoteDto) {
    return this.pacotes.criar(dto);
  }

  @Put(':id')
  @DaClinica('gestor')
  alterar(
    @Param('id', ID_DA_ROTA) id: string,
    @Body() dto: AlteracaoDoPacoteDto,
    @VersaoOpcional() versao: string | undefined,
  ) {
    return this.pacotes.alterar(id, dto, versao);
  }

  @Delete(':id')
  @DaClinica('gestor')
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.pacotes.excluir(id);
  }
}

/** Os pacotes que cada profissional mostra no perfil público (rotas 10 e 11) */
@Controller('fisios')
export class PacotesDaFichaController {
  constructor(private readonly pacotes: PacotesService) {}

  @Get(':id/pacotes')
  @DaClinica('gestor', 'recepcao')
  listar(@Param('id', ID_DA_ROTA) id: string) {
    return this.pacotes.daFicha(id);
  }

  @Put(':id/pacotes')
  @DaClinica('gestor')
  definir(@Param('id', ID_DA_ROTA) id: string, @Body() dto: PacotesDaFichaDto) {
    return this.pacotes.definirDaFicha(id, dto.ativos);
  }
}
