import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DaClinica, SemImpersonacao } from '../../infra/acesso/decoradores.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { VersaoOpcional } from '../../infra/versao/versao.js';
import { ComissoesService } from './comissoes.service.js';
import { ConveniosService } from './convenios.service.js';
import { DespesasService } from './despesas.service.js';
import {
  AlteracaoDaDespesaDto,
  AlteracaoDoConvenioDto,
  AlteracaoDoPagamentoDto,
  FiltroDeDespesasDto,
  FiltroDePagamentosDto,
  GerarComissoesDto,
  MesDasComissoesDto,
  NovaDespesaDto,
  NovoConvenioDto,
  NovoPagamentoDto,
} from './dto.js';
import { PagamentosService } from './pagamentos.service.js';

// O financeiro (docs/desenho.md, 4, P4, rotas 12–25): contas a receber
// (pagamentos), convênios e contas a pagar (despesas) são da gestão e da
// recepção (e da impersonação); as comissões, só da gestão. O fisio não
// chega a nenhuma (matriz 3.2).

/** /api/pagamentos (rotas 12–15) */
@Controller('pagamentos')
@DaClinica('gestor', 'recepcao')
export class PagamentosController {
  constructor(private readonly pagamentos: PagamentosService) {}

  @Get()
  listar(@Query() filtro: FiltroDePagamentosDto, @Res({ passthrough: true }) resposta: Response) {
    return this.pagamentos.listar(filtro, resposta);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovoPagamentoDto) {
    return this.pagamentos.criar(dto);
  }

  @Put(':id')
  alterar(
    @Param('id', ID_DA_ROTA) id: string,
    @Body() dto: AlteracaoDoPagamentoDto,
    @VersaoOpcional() versao: string | undefined,
  ) {
    return this.pagamentos.alterar(id, dto, versao);
  }

  @Delete(':id')
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.pagamentos.excluir(id);
  }
}

/** /api/convenios (rotas 16–19) */
@Controller('convenios')
@DaClinica('gestor', 'recepcao')
export class ConveniosController {
  constructor(private readonly convenios: ConveniosService) {}

  @Get()
  listar(@Res({ passthrough: true }) resposta: Response) {
    return this.convenios.listar(resposta);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovoConvenioDto) {
    return this.convenios.criar(dto);
  }

  @Put(':id')
  alterar(
    @Param('id', ID_DA_ROTA) id: string,
    @Body() dto: AlteracaoDoConvenioDto,
    @VersaoOpcional() versao: string | undefined,
  ) {
    return this.convenios.alterar(id, dto, versao);
  }

  @Delete(':id')
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.convenios.excluir(id);
  }
}

/** /api/despesas (rotas 20–23) */
@Controller('despesas')
@DaClinica('gestor', 'recepcao')
export class DespesasController {
  constructor(private readonly despesas: DespesasService) {}

  @Get()
  listar(@Query() filtro: FiltroDeDespesasDto, @Res({ passthrough: true }) resposta: Response) {
    return this.despesas.listar(filtro, resposta);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovaDespesaDto) {
    return this.despesas.criar(dto);
  }

  @Put(':id')
  alterar(
    @Param('id', ID_DA_ROTA) id: string,
    @Body() dto: AlteracaoDaDespesaDto,
    @VersaoOpcional() versao: string | undefined,
  ) {
    return this.despesas.alterar(id, dto, versao);
  }

  @Delete(':id')
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.despesas.excluir(id);
  }
}

/** /api/financeiro/comissoes (rotas 24 e 25): só a gestão (a recepção não: 10, item 3) */
@Controller('financeiro/comissoes')
@DaClinica('gestor')
export class ComissoesController {
  constructor(private readonly comissoes: ComissoesService) {}

  @Get()
  doMes(@Query() consulta: MesDasComissoesDto) {
    return this.comissoes.doMes(consulta.mes);
  }

  /** Lança contas a pagar: a impersonação do suporte não gera (rota 25) */
  @Post('gerar')
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  gerar(@Body() dto: GerarComissoesDto) {
    return this.comissoes.gerar(dto.mes, dto.vencimento);
  }
}
