import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Redirect,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { DaClinica, SemImpersonacao } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { VersaoOpcional } from '../../infra/versao/versao.js';
import { AnexosService } from './anexos.service.js';
import {
  AlteracaoDaEvolucaoDto,
  AlteracaoDoTratamentoDto,
  ExclusaoDaEvolucaoDto,
  FiltroDeAnexosDto,
  FiltroDeEvolucoesDto,
  FiltroDeTratamentosDto,
  NovaEvolucaoDto,
  NovoAnexoDto,
  NovoTratamentoDto,
} from './dto.js';
import { EvolucoesService } from './evolucoes.service.js';
import { TratamentosService } from './tratamentos.service.js';

// O prontuário (docs/desenho.md, 4, P3, rotas 11–22, e a matriz 3.2): o
// gestor e o fisio (dos pacientes dele) leem e escrevem. A recepção e a
// impersonação do superadmin leem só os tratamentos, sem a avaliação; não
// leem evolução nem anexo (o decorador aqui, as políticas restritivas no
// banco). Nada do prontuário vai para a tabela de idempotência.

/** /api/tratamentos: as ocorrências */
@Controller('tratamentos')
export class TratamentosController {
  constructor(private readonly tratamentos: TratamentosService) {}

  @Get()
  @DaClinica()
  listar(@Query() filtro: FiltroDeTratamentosDto, @Res({ passthrough: true }) resposta: Response) {
    return this.tratamentos.listar(filtro, resposta);
  }

  @Post()
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovoTratamentoDto) {
    return this.tratamentos.criar(dto);
  }

  @Put(':id')
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  @SemIdempotencia()
  alterar(
    @Param('id', ID_DA_ROTA) id: string,
    @Body() dto: AlteracaoDoTratamentoDto,
    @VersaoOpcional() versao: string | undefined,
  ) {
    return this.tratamentos.alterar(id, dto, versao);
  }

  @Delete(':id')
  @DaClinica('gestor')
  @SemImpersonacao()
  @SemIdempotencia()
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.tratamentos.excluir(id);
  }
}

/** /api/evolucoes: o SOAP */
@Controller('evolucoes')
export class EvolucoesController {
  constructor(private readonly evolucoes: EvolucoesService) {}

  @Get()
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  listar(@Query() filtro: FiltroDeEvolucoesDto, @Res({ passthrough: true }) resposta: Response) {
    return this.evolucoes.listar(filtro, resposta);
  }

  @Post()
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovaEvolucaoDto) {
    return this.evolucoes.criar(dto);
  }

  @Put(':id')
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  @SemIdempotencia()
  alterar(
    @Param('id', ID_DA_ROTA) id: string,
    @Body() dto: AlteracaoDaEvolucaoDto,
    @VersaoOpcional() versao: string | undefined,
  ) {
    return this.evolucoes.alterar(id, dto, versao);
  }

  /** O motivo vem na consulta (?motivo=) ou no corpo */
  @Delete(':id')
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  @SemIdempotencia()
  excluir(
    @Param('id', ID_DA_ROTA) id: string,
    @Query() naConsulta: ExclusaoDaEvolucaoDto,
    @Body() noCorpo: ExclusaoDaEvolucaoDto,
  ) {
    return this.evolucoes.excluir(id, noCorpo?.motivo ?? naConsulta?.motivo ?? null);
  }
}

/** /api/anexos: fotos e exames, no balde privado */
@Controller('anexos')
export class AnexosController {
  constructor(private readonly anexos: AnexosService) {}

  @Get()
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  listar(@Query() filtro: FiltroDeAnexosDto) {
    return this.anexos.listar(filtro);
  }

  /** O corpo em base64 vai até 12 MB (configurarApp); o arquivo, até 8 MB */
  @Post()
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovoAnexoDto) {
    return this.anexos.criar(dto);
  }

  /**
   * 302 para a URL assinada de 2 minutos. Fica para os links antigos; a
   * tela nova usa o `url` da lista. Só com o Bearer no header: o `?t=` com o
   * token na URL não vale mais (R10).
   */
  @Get(':id/arquivo')
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  @Redirect()
  async arquivo(@Param('id', ID_DA_ROTA) id: string) {
    return { url: await this.anexos.abrir(id), statusCode: HttpStatus.FOUND };
  }

  @Delete(':id')
  @DaClinica('gestor', 'fisio')
  @SemImpersonacao()
  @SemIdempotencia()
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.anexos.excluir(id);
  }
}
