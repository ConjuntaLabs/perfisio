import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ComPlano, DaClinica, DaConta, DoPublico, Publico, SessaoOpcional } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { CursosService } from './cursos.service.js';
import {
  AlteracaoDoCursoDto,
  ChamadaDto,
  FiltroDosCursosDto,
  InscricaoDto,
  NovoCursoDto,
  PresencaDoAlunoDto,
  StatusDaInscricaoDto,
} from './dto.js';
import { InscricoesService } from './inscricoes.service.js';

// Os cursos (docs/desenho.md, 4, P6, rotas 13–24): o painel é da gestão e da
// recepção, com o add-on de cursos (@ComPlano: 403 `sem_plano_cursos`); o
// fisio não chega (matriz 3.2). O diretório, a inscrição e a página do
// código são públicos.

/** O painel (rotas 13–17) */
@Controller('cursos')
@DaClinica('gestor', 'recepcao')
@ComPlano('cursos')
export class CursosController {
  constructor(private readonly cursos: CursosService) {}

  @Get()
  listar(@Res({ passthrough: true }) resposta: Response) {
    return this.cursos.listar(resposta);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  criar(@Body() dto: NovoCursoDto) {
    return this.cursos.criar(dto);
  }

  @Put(':id')
  alterar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AlteracaoDoCursoDto) {
    return this.cursos.alterar(id, dto);
  }

  @Delete(':id')
  remover(@Param('id', ID_DA_ROTA) id: string) {
    return this.cursos.remover(id);
  }

  @Get(':id/inscricoes')
  inscritos(@Param('id', ID_DA_ROTA) id: string) {
    return this.cursos.inscritos(id);
  }
}

/** A situação da inscrição (rota 18) */
@Controller('inscricoes')
@DaClinica('gestor', 'recepcao')
@ComPlano('cursos')
export class InscricoesDoPainelController {
  constructor(private readonly cursos: CursosService) {}

  @Put(':id')
  mudar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: StatusDaInscricaoDto) {
    return this.cursos.mudarInscricao(id, dto.status);
  }
}

/** A chamada do encontro (rota 19) */
@Controller('encontros')
@DaClinica('gestor', 'recepcao')
@ComPlano('cursos')
export class EncontrosController {
  constructor(private readonly cursos: CursosService) {}

  @Post(':id/chamada')
  @HttpCode(HttpStatus.OK)
  chamada(@Param('id', ID_DA_ROTA) id: string, @Body() dto: ChamadaDto) {
    return this.cursos.chamada(id, dto);
  }
}

/** O diretório e a inscrição (rotas 20–22) */
@Controller('public/cursos')
export class CursosPublicosController {
  constructor(private readonly inscricoes: InscricoesService) {}

  @Get()
  @DoPublico()
  listar(@Query() filtro: FiltroDosCursosDto) {
    return this.inscricoes.publicos(filtro);
  }

  @Get(':slug')
  @DoPublico()
  curso(@Param('slug') slug: string) {
    return this.inscricoes.publico(slug);
  }

  /** O código e o link do Checkout não ficam guardados na tabela de idempotência */
  @Post(':slug/inscrever')
  @SessaoOpcional('conta')
  @SemIdempotencia()
  @HttpCode(HttpStatus.CREATED)
  inscrever(@Param('slug') slug: string, @Body() dto: InscricaoDto) {
    return this.inscricoes.inscrever(slug, dto);
  }
}

/** A página do código (rotas 23 e 24) */
@Controller('public/inscricao')
export class InscricaoPublicaController {
  constructor(private readonly inscricoes: InscricoesService) {}

  @Get(':codigo')
  @Publico()
  ler(@Param('codigo') codigo: string) {
    return this.inscricoes.doCodigo(codigo);
  }

  @Post(':codigo/presenca')
  @Publico()
  @HttpCode(HttpStatus.OK)
  presenca(@Param('codigo') codigo: string, @Body() dto: PresencaDoAlunoDto) {
    return this.inscricoes.presenca(codigo, dto);
  }
}

/** "Meus cursos" da conta de aluno (GET /api/conta/cursos): o desenho a apagava; o pedido da P6 a mantém, sem o furo L2-6 */
@Controller('conta')
export class CursosDaContaController {
  constructor(private readonly inscricoes: InscricoesService) {}

  @Get('cursos')
  @DaConta()
  cursos() {
    return this.inscricoes.daConta();
  }
}
