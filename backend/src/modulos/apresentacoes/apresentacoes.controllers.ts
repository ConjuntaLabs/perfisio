import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { DaPlataforma, DoPublico, Publico } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { ApresentacoesService } from './apresentacoes.service.js';
import {
  AlteracaoDoApresentadorDto,
  ConversaDto,
  FiltroDasComissoesDto,
  IntervaloDaAgendaDto,
  NovoApresentadorDto,
  StatusDaComissaoDto,
  StatusDaConversaDto,
} from './dto.js';

// A apresentação ao vivo (o desenho, 4, P6, rotas 35–38, e o `main` do
// antigo, 4c6e479 e e35e05a): a agenda de cada apresentador, os endereços
// antigos da Mari, o painel privado de quem apresenta e o admin (quem
// apresenta, as conversas e as comissões), só da plataforma.

/** Quem apresenta e a agenda de cada um (`main`) */
@Controller('public/apresentadores')
export class ApresentadoresPublicosController {
  constructor(private readonly apresentacoes: ApresentacoesService) {}

  @Get()
  @DoPublico()
  listar() {
    return this.apresentacoes.publicos();
  }

  @Get(':slug/agenda')
  @DoPublico()
  agenda(@Param('slug') slug: string, @Query() intervalo: IntervaloDaAgendaDto) {
    return this.apresentacoes.agenda(slug, intervalo);
  }

  @Post(':slug/agendar')
  @DoPublico()
  @SemIdempotencia()
  @HttpCode(HttpStatus.CREATED)
  agendar(@Param('slug') slug: string, @Body() dto: ConversaDto) {
    return this.apresentacoes.marcar(slug, dto);
  }
}

/** Os endereços antigos da Mari (rotas 35 e 36): a pessoa do MARI_SLUG */
@Controller('public/mari')
export class MariController {
  constructor(private readonly apresentacoes: ApresentacoesService) {}

  @Get('agenda')
  @DoPublico()
  agenda(@Query() intervalo: IntervaloDaAgendaDto) {
    return this.apresentacoes.agenda(null, intervalo);
  }

  @Post('agendar')
  @DoPublico()
  @SemIdempotencia()
  @HttpCode(HttpStatus.CREATED)
  agendar(@Body() dto: ConversaDto) {
    return this.apresentacoes.marcar(null, dto);
  }
}

/** O painel privado de quem apresenta (`main`): /meus-resultados/<chave> */
@Controller('public/apresentador')
export class PainelDoApresentadorController {
  constructor(private readonly apresentacoes: ApresentacoesService) {}

  @Get(':chave/painel')
  @Publico()
  painel(@Param('chave') chave: string) {
    return this.apresentacoes.painel(chave);
  }
}

/** Quem apresenta, no admin (`main`) */
@Controller('admin/apresentadores')
export class AdminApresentadoresController {
  constructor(private readonly apresentacoes: ApresentacoesService) {}

  @Get()
  @DaPlataforma()
  listar() {
    return this.apresentacoes.todos();
  }

  /** A chave do painel volta na resposta (o superadmin manda à pessoa): não fica na tabela de idempotência */
  @Post()
  @DaPlataforma()
  @SemIdempotencia()
  @HttpCode(HttpStatus.CREATED)
  criar(@Body() dto: NovoApresentadorDto) {
    return this.apresentacoes.criar(dto);
  }

  @Put(':id')
  @DaPlataforma()
  alterar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AlteracaoDoApresentadorDto) {
    return this.apresentacoes.alterar(id, dto);
  }

  @Delete(':id')
  @DaPlataforma()
  remover(@Param('id', ID_DA_ROTA) id: string) {
    return this.apresentacoes.remover(id);
  }
}

/** As conversas marcadas (rotas 37 e 38) */
@Controller('admin/demos')
export class AdminDemosController {
  constructor(private readonly apresentacoes: ApresentacoesService) {}

  @Get()
  @DaPlataforma()
  listar() {
    return this.apresentacoes.conversas();
  }

  @Put(':id')
  @DaPlataforma()
  mudar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: StatusDaConversaDto) {
    return this.apresentacoes.mudarConversa(id, dto.status);
  }
}

/** As comissões da indicação (`main`) */
@Controller('admin/comissoes')
export class AdminComissoesController {
  constructor(private readonly apresentacoes: ApresentacoesService) {}

  @Get()
  @DaPlataforma()
  listar(@Query() filtro: FiltroDasComissoesDto) {
    return this.apresentacoes.comissoes(filtro);
  }

  @Put(':id')
  @DaPlataforma()
  mudar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: StatusDaComissaoDto) {
    return this.apresentacoes.mudarComissao(id, dto.status);
  }
}
