import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Redirect, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DaClinica, DaPlataforma, Publico, SemImpersonacao } from '../../infra/acesso/decoradores.js';
import { SemTransacao } from '../../infra/banco/transacao.interceptor.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { CampanhasService } from './campanhas.service.js';
import { DescadastroService } from './descadastro.service.js';
import {
  AjustesDoPostDto,
  AlteracaoDoPostSocialDto,
  DescadastroDto,
  NovaCampanhaDto,
  NovoPostSocialDto,
} from './dto.js';
import { SocialService } from './social.service.js';

// O marketing e as redes sociais (docs/desenho.md, 4, P4, rotas 26–37): da
// gestão e da recepção (a impersonação lê as campanhas e não manda; aprova e
// pede ajuste de post). O fisio não chega (matriz 3.2). Os posts são criados
// pela plataforma.

/** GET /api/marketing/status (rota 26) */
@Controller('marketing')
export class MarketingController {
  constructor(private readonly campanhas: CampanhasService) {}

  @Get('status')
  @DaClinica('gestor', 'recepcao')
  status() {
    return this.campanhas.status();
  }
}

/** /api/campanhas (rotas 27 e 28) */
@Controller('campanhas')
export class CampanhasController {
  constructor(private readonly campanhas: CampanhasService) {}

  @Get()
  @DaClinica('gestor', 'recepcao')
  listar(@Res({ passthrough: true }) resposta: Response) {
    return this.campanhas.listar(resposta);
  }

  /** Põe na fila e responde na hora (`status: 'enviando'`); a rotina `campanhas` manda */
  @Post('enviar')
  @DaClinica('gestor', 'recepcao')
  @SemImpersonacao()
  @HttpCode(HttpStatus.OK)
  enviar(@Body() dto: NovaCampanhaDto) {
    return this.campanhas.enviar(dto);
  }
}

/** POST /api/public/descadastro (rota 29, nova): a página do link do rodapé chama */
@Controller('public')
export class DescadastroController {
  constructor(private readonly descadastro: DescadastroService) {}

  @Post('descadastro')
  @Publico()
  @HttpCode(HttpStatus.OK)
  descadastrar(@Body() dto: DescadastroDto) {
    return this.descadastro.descadastrar(dto);
  }
}

/** As aprovações da clínica (rotas 30–33) */
@Controller('social')
@DaClinica('gestor', 'recepcao')
export class SocialController {
  constructor(private readonly social: SocialService) {}

  @Get()
  listar() {
    return this.social.daClinica();
  }

  /**
   * 302 para a URL assinada de 2 minutos. Fica para os links antigos; a tela
   * nova usa a `imagem_url` da lista. Só com o Bearer no header: o `?t=` com
   * o token na URL não vale mais (R10).
   */
  @Get(':id/imagem')
  @Redirect()
  async imagem(@Param('id', ID_DA_ROTA) id: string) {
    return { url: await this.social.urlDaImagem(id), statusCode: HttpStatus.FOUND };
  }

  @Post(':id/aprovar')
  @HttpCode(HttpStatus.OK)
  aprovar(@Param('id', ID_DA_ROTA) id: string) {
    return this.social.aprovar(id);
  }

  @Post(':id/ajustes')
  @HttpCode(HttpStatus.OK)
  ajustes(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AjustesDoPostDto) {
    return this.social.pedirAjustes(id, dto.comentario);
  }
}

/** Os posts das clínicas, no painel do superadmin (rotas 34–37) */
@Controller('admin/social')
@DaPlataforma()
export class AdminSocialController {
  constructor(private readonly social: SocialService) {}

  @Get()
  listar() {
    return this.social.todos();
  }

  /** A imagem chega em base64 (até 6 MB de corpo); a transação abre depois de conferida */
  @Post()
  @SemTransacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: NovoPostSocialDto) {
    return this.social.criar(dto);
  }

  @Put(':id')
  alterar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AlteracaoDoPostSocialDto) {
    return this.social.alterar(id, dto);
  }

  @Delete(':id')
  excluir(@Param('id', ID_DA_ROTA) id: string) {
    return this.social.excluir(id);
  }
}
