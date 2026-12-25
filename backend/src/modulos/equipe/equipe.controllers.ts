import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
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
import { DaClinica, DoPublico, DoUsuario, SemImpersonacao } from '../../infra/acesso/decoradores.js';
import { SemTransacao } from '../../infra/banco/transacao.interceptor.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { AcessosService } from './acessos.service.js';
import { ConvitesService } from './convites.service.js';
import {
  AcessoDto,
  AlterarFichaDto,
  ConviteDto,
  CriarFichaDto,
  CriarUsuarioDto,
  FiltrosDasFichasDto,
  ImagemDto,
  SlugDisponivelDto,
  SlugDto,
} from './dto.js';
import { naoEncontrado } from './erros.js';
import { FichasService } from './fichas.service.js';
import { FotosService } from './fotos.service.js';

/** O endereço do CDN muda a cada envio: o redirecionamento pode ficar um minuto em cache */
const CACHE_DO_REDIRECIONAMENTO = 'public, max-age=60';

/** As contas da clínica (docs/desenho.md, 4, P2, rotas 6 e 7) */
@Controller('usuarios')
export class UsuariosController {
  constructor(private readonly acessos: AcessosService) {}

  @Get()
  @DaClinica('gestor', 'recepcao')
  listar() {
    return this.acessos.listar();
  }

  @Post()
  @DaClinica('gestor')
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: CriarUsuarioDto) {
    return this.acessos.criarUsuario(dto);
  }
}

/** As fichas da equipe, o acesso, o username, a foto e a galeria (rotas 8–19) */
@Controller('fisios')
export class FisiosController {
  constructor(
    private readonly fichas: FichasService,
    private readonly acessos: AcessosService,
    private readonly fotos: FotosService,
  ) {}

  @Get()
  @DaClinica()
  async listar(@Query() filtros: FiltrosDasFichasDto, @Res({ passthrough: true }) resposta: Response) {
    const { fichas, cortada } = await this.fichas.listar(filtros);
    if (cortada) resposta.setHeader('X-Lista-Cortada', '1');
    return fichas;
  }

  @Get('slug-disponivel')
  @DaClinica()
  slugDisponivel(@Query() consulta: SlugDisponivelDto) {
    return this.fichas.slugDisponivel(consulta.slug, consulta.id);
  }

  @Post()
  @DaClinica('gestor')
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: CriarFichaDto) {
    return this.fichas.criar(dto);
  }

  @Put(':id')
  @DaClinica('gestor')
  alterar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AlterarFichaDto) {
    return this.fichas.alterar(id, dto);
  }

  @Delete(':id')
  @DaClinica('gestor')
  @SemImpersonacao()
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.fichas.excluir(id);
  }

  @Post(':id/acesso')
  @DaClinica('gestor')
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  definirAcesso(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AcessoDto) {
    return this.acessos.definirAcesso(id, dto);
  }

  @Delete(':id/acesso')
  @DaClinica('gestor')
  @SemImpersonacao()
  removerAcesso(@Param('id', ID_DA_ROTA) id: string) {
    return this.acessos.removerAcesso(id);
  }

  @Put(':id/slug')
  @DaClinica('gestor', 'fisio')
  trocarSlug(@Param('id', ID_DA_ROTA) id: string, @Body() dto: SlugDto) {
    return this.fichas.trocarSlug(id, dto.slug);
  }

  /** A imagem chega em base64 (até 6 MB de corpo); a transação abre depois de conferida */
  @Post(':id/foto')
  @DaClinica('gestor')
  @SemTransacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  trocarFoto(@Param('id', ID_DA_ROTA) id: string, @Body() dto: ImagemDto) {
    return this.fotos.trocarFoto(id, dto);
  }

  @Delete(':id/foto')
  @DaClinica('gestor')
  removerFoto(@Param('id', ID_DA_ROTA) id: string) {
    return this.fotos.removerFoto(id);
  }

  @Get(':id/galeria')
  @DaClinica('gestor', 'recepcao')
  galeria(@Param('id', ID_DA_ROTA) id: string) {
    return this.fotos.galeria(id);
  }

  @Post(':id/galeria')
  @DaClinica('gestor')
  @SemTransacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  enviarParaGaleria(@Param('id', ID_DA_ROTA) id: string, @Body() dto: ImagemDto) {
    return this.fotos.enviarParaGaleria(id, dto);
  }
}

/** DELETE /api/fisio-galeria/:id (rota 20) */
@Controller('fisio-galeria')
export class GaleriaController {
  constructor(private readonly fotos: FotosService) {}

  @Delete(':id')
  @DaClinica('gestor')
  apagar(@Param('id', ID_DA_ROTA) id: string) {
    return this.fotos.apagarDaGaleria(id);
  }
}

/** Os convites que a clínica manda (rotas 23–25) */
@Controller('fisios/convites')
export class ConvitesDaClinicaController {
  constructor(private readonly convites: ConvitesService) {}

  @Get()
  @DaClinica('gestor', 'recepcao')
  listar() {
    return this.convites.daClinica();
  }

  @Post()
  @DaClinica('gestor')
  @HttpCode(HttpStatus.OK)
  convidar(@Body() dto: ConviteDto) {
    return this.convites.convidar(dto.email);
  }

  @Delete(':id')
  @DaClinica('gestor')
  cancelar(@Param('id', ID_DA_ROTA) id: string) {
    return this.convites.cancelar(id);
  }
}

/** Os convites para quem está logado, de qualquer clínica (rotas 26 e 27) */
@Controller('convites')
export class ConvitesParaMimController {
  constructor(private readonly convites: ConvitesService) {}

  @Get()
  @DoUsuario()
  listar() {
    return this.convites.paraMim();
  }

  @Post(':id/:acao')
  @DoUsuario()
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  responder(@Param('id', ID_DA_ROTA) id: string, @Param('acao') acao: string) {
    if (acao !== 'aceitar' && acao !== 'recusar') throw naoEncontrado('Ação inválida.');
    return this.convites.responder(id, acao);
  }
}

/**
 * As fotos do perfil público (rotas 21 e 22): 302 para o CDN, só da ficha
 * pública de uma clínica no ar (o escopo público e as políticas `publico`
 * decidem). O <img src>, o og:image e o background-image de hoje continuam
 * funcionando.
 */
@Controller('public')
export class FotosPublicasController {
  constructor(private readonly fotos: FotosService) {}

  @Get('fisio-foto/:id')
  @DoPublico()
  @Redirect()
  @Header('Cache-Control', CACHE_DO_REDIRECIONAMENTO)
  async fotoDoPerfil(@Param('id', ID_DA_ROTA) id: string) {
    return { url: await this.fotos.urlDaFotoPublica(id), statusCode: HttpStatus.FOUND };
  }

  @Get('galeria-foto/:id')
  @DoPublico()
  @Redirect()
  @Header('Cache-Control', CACHE_DO_REDIRECIONAMENTO)
  async fotoDaGaleria(@Param('id', ID_DA_ROTA) id: string) {
    return { url: await this.fotos.urlDaGaleriaPublica(id), statusCode: HttpStatus.FOUND };
  }
}
