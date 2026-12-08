import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { DaPlataforma, DoPublico, Publico } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { ClinicasMapaService } from './clinicas-mapa.service.js';
import { CrmService } from './crm.service.js';
import {
  AlteracaoDoFunilDto,
  ClaimDto,
  FiltroDasCidadesDto,
  FiltroDoAdminDto,
  FiltroDoCrmDto,
  FiltroDoDiretorioDto,
  SituacaoDaFichaDto,
} from './dto.js';

// O diretório de clínicas do `main` do antigo (3e19717, bae5ae8, d84a0bf,
// e35e05a, 937f503): o quadro público em /clinicas, o claim ("é a minha
// clínica"), o código que preenche o cadastro, os dados das duas páginas para
// o `front` e, no superadmin, as fichas e o CRM (só a plataforma).

/** O quadro público e o claim (as mesmas rotas e respostas do `main`) */
@Controller('public/clinicas-mapa')
export class ClinicasMapaPublicoController {
  constructor(private readonly diretorio: ClinicasMapaService) {}

  @Get()
  @DoPublico()
  quadro(@Query() filtro: FiltroDoDiretorioDto) {
    return this.diretorio.quadro(filtro);
  }

  @Get('filtros')
  @DoPublico()
  filtros(@Query() filtro: FiltroDasCidadesDto) {
    return this.diretorio.filtros(filtro);
  }

  @Get(':slug')
  @DoPublico()
  ficha(@Param('slug') slug: string) {
    return this.diretorio.ficha(slug);
  }

  /** O código só nesta resposta (201) e no e-mail da equipe: não fica na tabela de idempotência */
  @Post(':slug/claim')
  @DoPublico()
  @SemIdempotencia()
  @HttpCode(HttpStatus.CREATED)
  claim(@Param('slug') slug: string, @Body() dto: ClaimDto) {
    return this.diretorio.pedirClaim(slug, dto);
  }
}

/** O cadastro lê o pedido pelo código (= `main`) */
@Controller('public/claim')
export class ClaimPublicoController {
  constructor(private readonly diretorio: ClinicasMapaService) {}

  @Get(':codigo')
  @Publico()
  ler(@Param('codigo') codigo: string) {
    return this.diretorio.doCodigo(codigo);
  }
}

/** Os dados de SEO das páginas do diretório (/clinicas e /clinicas/:slug), para o `front` */
@Controller('public/seo')
export class SeoDoDiretorioController {
  constructor(private readonly diretorio: ClinicasMapaService) {}

  @Get('clinicas')
  @Publico()
  quadro() {
    return this.diretorio.seoDoQuadro();
  }

  @Get('clinica-mapa/:slug')
  @DoPublico()
  ficha(@Param('slug') slug: string) {
    return this.diretorio.seoDaFicha(slug);
  }
}

/** As fichas no superadmin (= `main`) */
@Controller('admin/clinicas-mapa')
export class AdminClinicasMapaController {
  constructor(private readonly crm: CrmService) {}

  @Get()
  @DaPlataforma()
  listar(@Query() filtro: FiltroDoAdminDto) {
    return this.crm.fichas(filtro);
  }

  @Put(':id')
  @DaPlataforma()
  mudar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: SituacaoDaFichaDto) {
    return this.crm.mudarSituacao(id, dto.status);
  }
}

/** O CRM do comercial (= `main`, e35e05a) */
@Controller('admin/crm')
export class AdminCrmController {
  constructor(private readonly crm: CrmService) {}

  @Get()
  @DaPlataforma()
  listar(@Query() filtro: FiltroDoCrmDto) {
    return this.crm.crm(filtro);
  }

  @Put(':id')
  @DaPlataforma()
  mudar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AlteracaoDoFunilDto) {
    return this.crm.mudarFunil(id, dto);
  }
}
