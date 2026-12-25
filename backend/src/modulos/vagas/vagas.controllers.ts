import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DaClinica, DaConta, DoPublico, Publico, SessaoOpcional } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { CandidaturasService } from './candidaturas.service.js';
import { AlteracaoDaVagaDto, CandidaturaDto, FiltroDasVagasDto, NovaVagaDto, StatusDaCandidaturaDto } from './dto.js';
import { VagasService } from './vagas.service.js';

// As vagas (docs/desenho.md, 4, P6, rotas 25–34): o painel é da gestão e da
// recepção (toda clínica, sem add-on); o fisio não chega (matriz 3.2). O
// quadro, a candidatura e a página do código são públicos.

/** O painel (rotas 25–29) */
@Controller('vagas')
@DaClinica('gestor', 'recepcao')
export class VagasController {
  constructor(private readonly vagas: VagasService) {}

  @Get()
  listar(@Res({ passthrough: true }) resposta: Response) {
    return this.vagas.listar(resposta);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  criar(@Body() dto: NovaVagaDto) {
    return this.vagas.criar(dto);
  }

  @Put(':id')
  alterar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AlteracaoDaVagaDto) {
    return this.vagas.alterar(id, dto);
  }

  @Delete(':id')
  remover(@Param('id', ID_DA_ROTA) id: string) {
    return this.vagas.remover(id);
  }

  @Get(':id/candidaturas')
  candidaturas(@Param('id', ID_DA_ROTA) id: string) {
    return this.vagas.candidaturas(id);
  }
}

/** A situação da candidatura (rota 30) */
@Controller('candidaturas')
@DaClinica('gestor', 'recepcao')
export class CandidaturasDoPainelController {
  constructor(private readonly vagas: VagasService) {}

  @Put(':id')
  mudar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: StatusDaCandidaturaDto) {
    return this.vagas.mudarCandidatura(id, dto.status);
  }
}

/** O quadro e a candidatura (rotas 31–33) */
@Controller('public/vagas')
export class VagasPublicasController {
  constructor(private readonly candidaturas: CandidaturasService) {}

  @Get()
  @DoPublico()
  listar(@Query() filtro: FiltroDasVagasDto) {
    return this.candidaturas.publicas(filtro);
  }

  @Get(':slug')
  @DoPublico()
  vaga(@Param('slug') slug: string) {
    return this.candidaturas.publica(slug);
  }

  /** O código não fica guardado na tabela de idempotência */
  @Post(':slug/candidatar')
  @SessaoOpcional('conta')
  @SemIdempotencia()
  @HttpCode(HttpStatus.CREATED)
  candidatar(@Param('slug') slug: string, @Body() dto: CandidaturaDto) {
    return this.candidaturas.candidatar(slug, dto);
  }
}

/** A página do código (rota 34) */
@Controller('public/candidatura')
export class CandidaturaPublicaController {
  constructor(private readonly candidaturas: CandidaturasService) {}

  @Get(':codigo')
  @Publico()
  ler(@Param('codigo') codigo: string) {
    return this.candidaturas.doCodigo(codigo);
  }
}

/** "Minhas candidaturas" da conta (GET /api/conta/candidaturas): o desenho a apagava; o pedido da P6 a mantém, sem o furo L2-6 */
@Controller('conta')
export class CandidaturasDaContaController {
  constructor(private readonly candidaturas: CandidaturasService) {}

  @Get('candidaturas')
  @DaConta()
  candidaturasDaConta() {
    return this.candidaturas.daConta();
  }
}
