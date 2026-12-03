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
  Redirect,
} from '@nestjs/common';
import { DaClinica, DoPublico, SemImpersonacao } from '../../infra/acesso/decoradores.js';
import { SemTransacao } from '../../infra/banco/transacao.interceptor.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ClinicaService } from './clinica.service.js';
import { DominioService } from './dominio.service.js';
import { AlterarClinicaDto, DominioDto, LogoDto } from './dto.js';

/** A clínica ativa (docs/desenho.md, 4, P2, rotas 1–4) */
@Controller('clinica')
export class ClinicaController {
  constructor(private readonly clinica: ClinicaService) {}

  @Get()
  @DaClinica()
  ler() {
    return this.clinica.ler();
  }

  @Put()
  @DaClinica('gestor')
  alterar(@Body() dto: AlterarClinicaDto) {
    return this.clinica.alterar(dto);
  }

  /** A imagem chega em base64 (até 6 MB de corpo); a transação abre depois de conferida */
  @Post('logo')
  @DaClinica('gestor')
  @SemTransacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  trocarLogo(@Body() dto: LogoDto) {
    return this.clinica.trocarLogo(dto);
  }

  @Delete('logo')
  @DaClinica('gestor')
  removerLogo() {
    return this.clinica.removerLogo();
  }
}

/** O logo da clínica no ar, para os cartões e a página pública (rota 5): 302 para o CDN */
@Controller('public')
export class LogoPublicoController {
  constructor(private readonly clinica: ClinicaService) {}

  @Get('clinica-logo/:id')
  @DoPublico()
  @Redirect()
  @Header('Cache-Control', 'public, max-age=60')
  async logo(@Param('id') slugOuId: string) {
    return { url: await this.clinica.urlDoLogoPublico(slugOuId.toLowerCase()), statusCode: HttpStatus.FOUND };
  }
}

/** O domínio próprio da clínica (rotas 28–31) */
@Controller('dominio')
export class DominioController {
  constructor(private readonly dominio: DominioService) {}

  @Get()
  @DaClinica('gestor')
  ler() {
    return this.dominio.ler();
  }

  @Put()
  @DaClinica('gestor')
  @SemImpersonacao()
  definir(@Body() dto: DominioDto) {
    return this.dominio.definir(dto.dominio);
  }

  @Delete()
  @DaClinica('gestor')
  @SemImpersonacao()
  remover() {
    return this.dominio.remover();
  }

  @Post('verificar')
  @DaClinica('gestor')
  @SemTransacao()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  verificar() {
    return this.dominio.verificar();
  }
}
