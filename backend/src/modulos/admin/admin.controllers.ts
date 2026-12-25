import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DaPlataforma } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { cortarNoTeto } from '../../infra/listas/teto.js';
import { AlterarFichaDto, SlugDto } from '../equipe/dto.js';
import { origemDe } from '../identidade/auth.controller.js';
import { AdminClinicasService } from './clinicas.service.js';
import {
  AlterarClinicaAdminDto,
  AtivaDto,
  CriarClinicaDto,
  CriarFichaAdminDto,
  CriarUsuarioAdminDto,
  ImpersonarDto,
  SenhaAdminDto,
} from './dto.js';
import { AdminFichasService } from './fichas.service.js';
import { AdminUsuariosService } from './usuarios.service.js';

// O painel do superadmin (docs/desenho.md, 4, P5, rotas 10–26). Toda rota é
// @DaPlataforma: a flag superadmin lida no banco a cada requisição, fora da
// impersonação (403 NAO_NA_IMPERSONACAO), no escopo da plataforma. A conta
// de clínica recebe 403, em qualquer caixa do caminho (R0, R14).

/** As clínicas e as métricas (rotas 10–18) */
@Controller('admin')
export class AdminClinicasController {
  constructor(private readonly clinicas: AdminClinicasService) {}

  @Get('clinicas')
  @DaPlataforma()
  async listar(@Res({ passthrough: true }) resposta: Response) {
    return cortarNoTeto(await this.clinicas.listar(), resposta);
  }

  @Get('metricas')
  @DaPlataforma()
  metricas() {
    return this.clinicas.metricas();
  }

  @Post('clinicas')
  @DaPlataforma()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: CriarClinicaDto) {
    return this.clinicas.criar(dto);
  }

  @Get('clinicas/:id')
  @DaPlataforma()
  detalhe(@Param('id', ID_DA_ROTA) id: string) {
    return this.clinicas.detalhe(id);
  }

  @Put('clinicas/:id')
  @DaPlataforma()
  alterar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AlterarClinicaAdminDto) {
    return this.clinicas.alterar(id, dto);
  }

  @Patch('clinicas/:id')
  @DaPlataforma()
  mudarAtiva(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AtivaDto) {
    return this.clinicas.mudarAtiva(id, dto.ativa);
  }

  @Delete('clinicas/:id')
  @DaPlataforma()
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.clinicas.excluir(id);
  }

  @Post('clinicas/:id/restaurar')
  @DaPlataforma()
  @HttpCode(HttpStatus.OK)
  restaurar(@Param('id', ID_DA_ROTA) id: string) {
    return this.clinicas.restaurar(id);
  }

  /** O token da impersonação não fica guardado na tabela de idempotência */
  @Post('clinicas/:id/impersonar')
  @DaPlataforma()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  impersonar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: ImpersonarDto, @Req() requisicao: Request) {
    return this.clinicas.impersonar(id, dto.motivo ?? null, origemDe(requisicao));
  }
}

/** As fichas de todas as clínicas (rotas 19–24) */
@Controller('admin/fisios')
export class AdminFichasController {
  constructor(private readonly fichas: AdminFichasService) {}

  @Get()
  @DaPlataforma()
  async listar(@Res({ passthrough: true }) resposta: Response) {
    return cortarNoTeto(await this.fichas.listar(), resposta);
  }

  @Post()
  @DaPlataforma()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: CriarFichaAdminDto) {
    return this.fichas.criar(dto);
  }

  @Put(':id')
  @DaPlataforma()
  alterar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AlterarFichaDto) {
    return this.fichas.alterar(id, dto);
  }

  @Delete(':id')
  @DaPlataforma()
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.fichas.excluir(id);
  }

  @Post(':id/restaurar')
  @DaPlataforma()
  @HttpCode(HttpStatus.OK)
  restaurar(@Param('id', ID_DA_ROTA) id: string) {
    return this.fichas.restaurar(id);
  }

  @Put(':id/slug')
  @DaPlataforma()
  trocarSlug(@Param('id', ID_DA_ROTA) id: string, @Body() dto: SlugDto) {
    return this.fichas.trocarSlug(id, dto.slug);
  }
}

/** As contas da equipe (rotas 25 e 26) */
@Controller('admin/usuarios')
export class AdminUsuariosController {
  constructor(private readonly usuarios: AdminUsuariosService) {}

  @Post()
  @DaPlataforma()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: CriarUsuarioAdminDto) {
    return this.usuarios.criar(dto);
  }

  @Put(':id/senha')
  @DaPlataforma()
  trocarSenha(@Param('id', ID_DA_ROTA) id: string, @Body() dto: SenhaAdminDto) {
    return this.usuarios.trocarSenha(id, dto.senha);
  }
}
