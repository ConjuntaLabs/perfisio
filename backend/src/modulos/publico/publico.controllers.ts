import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DaConta, DoPublico, Publico } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { AgendamentoOnlineService } from './agendamento.service.js';
import { AvaliacoesService } from './avaliacoes.service.js';
import { DiretorioService, hostDaRequisicao } from './diretorio.service.js';
import {
  AgendarDto,
  AvaliacaoDto,
  CaminhoDoPerfilDto,
  CancelarDto,
  FiltroDosProfissionaisDto,
  HostDto,
  IntervaloDaAgendaDto,
  LeadDaClinicaDto,
  LeadDoProfissionalDto,
  RemarcarDto,
} from './dto.js';
import { LeadsPublicosService } from './leads-publicos.service.js';
import { QrCodesService } from './qrcodes.service.js';
import { SeoService } from './seo.service.js';

// O público da P7 (docs/desenho.md, 4.7.1, rotas 1–29): o diretório e os
// perfis, a clínica do domínio próprio, o QR code, o agendamento online e a
// reserva pelo código, os contatos do site, as avaliações e os dados das
// páginas de SEO. O que lê dado das clínicas é @DoPublico (o escopo público:
// só o que as políticas `publico` liberam); o que tem código é @Publico; o
// que é da conta de paciente é @DaConta.

/** O diretório e os perfis (rotas 1–6) */
@Controller('public')
export class DiretorioPublicoController {
  constructor(private readonly diretorio: DiretorioService) {}

  @Get('config')
  @Publico()
  configuracao() {
    return this.diretorio.configuracao();
  }

  @Get('cidades')
  @DoPublico()
  cidades() {
    return this.diretorio.cidades();
  }

  @Get('profissionais')
  @DoPublico()
  profissionais(@Query() filtro: FiltroDosProfissionaisDto) {
    return this.diretorio.profissionais(filtro);
  }

  @Get('profissionais/:id')
  @DoPublico()
  perfil(@Param('id') valor: string) {
    return this.diretorio.perfil(valor);
  }

  @Get('clinicas/:id')
  @DoPublico()
  clinica(@Param('id') valor: string) {
    return this.diretorio.clinica(valor);
  }

  /** O host vem do X-Forwarded-Host que o `front` põe (ou do ?host=) */
  @Get('clinica-do-host')
  @DoPublico()
  async clinicaDoHost(@Query() consulta: HostDto, @Req() requisicao: Request) {
    const clinica = await this.diretorio.clinicaDoHost(hostDaRequisicao(requisicao, consulta.host ?? undefined));
    return { id: clinica.id };
  }
}

/** O QR code do cartaz da clínica e do perfil (rotas 18 e 19): SVG, um dia em cache; 404 com o SVG vazio */
@Controller('public')
export class QrCodesController {
  constructor(private readonly qrcodes: QrCodesService) {}

  @Get('qrcode/:arquivo')
  @DoPublico()
  async doPerfil(@Param('arquivo') arquivo: string, @Res() resposta: Response) {
    this.qrcodes.responder(resposta, await this.qrcodes.doPerfil(arquivo));
  }

  @Get('qrcode-clinica/:arquivo')
  @DoPublico()
  async daClinica(@Param('arquivo') arquivo: string, @Res() resposta: Response) {
    this.qrcodes.responder(resposta, await this.qrcodes.daClinica(arquivo));
  }
}

/** A agenda pública, o agendamento online e a reserva pelo código (rotas 7–11) */
@Controller('public')
export class AgendamentoPublicoController {
  constructor(private readonly agendamento: AgendamentoOnlineService) {}

  @Get('agenda/:fisioId')
  @DoPublico()
  agenda(@Param('fisioId') valor: string, @Query() intervalo: IntervaloDaAgendaDto) {
    return this.agendamento.agenda(valor, intervalo);
  }

  /** O código da reserva não fica guardado na tabela de idempotência */
  @Post('agendar')
  @DaConta({ verificada: true })
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  agendar(@Body() dto: AgendarDto) {
    return this.agendamento.agendar(dto);
  }

  @Get('reserva/:codigo')
  @Publico()
  reserva(@Param('codigo') codigo: string) {
    return this.agendamento.reserva(codigo);
  }

  @Post('reserva/:codigo/remarcar')
  @Publico()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  remarcar(@Param('codigo') codigo: string, @Body() dto: RemarcarDto) {
    return this.agendamento.remarcar(codigo, dto);
  }

  @Post('reserva/:codigo/cancelar')
  @Publico()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  cancelar(@Param('codigo') codigo: string, @Body() dto: CancelarDto) {
    return this.agendamento.cancelar(codigo, dto);
  }
}

/** Os contatos do site (rotas 12 e 13) */
@Controller('public')
export class LeadsPublicosController {
  constructor(private readonly leads: LeadsPublicosService) {}

  @Post('leads-profissional')
  @DoPublico()
  @HttpCode(HttpStatus.OK)
  doProfissional(@Body() dto: LeadDoProfissionalDto) {
    return this.leads.doProfissional(dto);
  }

  @Post('leads')
  @DoPublico()
  @HttpCode(HttpStatus.OK)
  daClinica(@Body() dto: LeadDaClinicaDto) {
    return this.leads.daClinica(dto);
  }
}

/** As avaliações públicas de um perfil (rota 14) */
@Controller('public/avaliacoes')
export class AvaliacoesPublicasController {
  constructor(private readonly avaliacoes: AvaliacoesService) {}

  @Get(':fisio')
  @DoPublico()
  listar(@Param('fisio') valor: string) {
    return this.avaliacoes.publicas(valor);
  }
}

/** A avaliação da conta (rotas 15–17) */
@Controller('avaliacoes')
export class AvaliacoesDaContaController {
  constructor(private readonly avaliacoes: AvaliacoesService) {}

  /** A avaliação ou `null` em JSON (= antigo): o Nest mandaria o corpo vazio no lugar do null */
  @Get(':fisio/minha')
  @DaConta()
  async minha(@Param('fisio') valor: string, @Res() resposta: Response) {
    resposta.json(await this.avaliacoes.minha(valor));
  }

  @Post()
  @DaConta({ verificada: true })
  @HttpCode(HttpStatus.OK)
  gravar(@Body() dto: AvaliacaoDto) {
    return this.avaliacoes.gravar(dto);
  }

  @Delete(':fisio')
  @DaConta()
  apagar(@Param('fisio') valor: string) {
    return this.avaliacoes.apagar(valor);
  }
}

/** Os dados das páginas de SEO (rotas 20–29, e a das páginas dos apresentadores do `main`) */
@Controller('public/seo')
export class SeoController {
  constructor(private readonly seo: SeoService) {}

  @Get('perfil/:slug')
  @DoPublico()
  perfil(@Param('slug') slug: string, @Query() caminho: CaminhoDoPerfilDto) {
    return this.seo.perfil(slug, caminho.cidade);
  }

  @Get('curto/:slug')
  @DoPublico()
  curto(@Param('slug') slug: string) {
    return this.seo.curto(slug);
  }

  @Get('clinica/:slug')
  @DoPublico()
  clinica(@Param('slug') slug: string) {
    return this.seo.clinica(slug);
  }

  @Get('cidade/:slug')
  @DoPublico()
  cidade(@Param('slug') slug: string) {
    return this.seo.cidade(slug);
  }

  @Get('curso/:slug')
  @DoPublico()
  curso(@Param('slug') slug: string) {
    return this.seo.curso(slug);
  }

  @Get('vaga/:slug')
  @DoPublico()
  vaga(@Param('slug') slug: string) {
    return this.seo.vaga(slug);
  }

  @Get('produto/:slug')
  @DoPublico()
  produto(@Param('slug') slug: string) {
    return this.seo.produto(slug);
  }

  @Get('geral')
  @Publico()
  geral() {
    return this.seo.geral();
  }

  @Get('apresentador/:slug')
  @DoPublico()
  apresentador(@Param('slug') slug: string) {
    return this.seo.apresentador(slug);
  }

  @Get('sitemap')
  @DoPublico()
  sitemap() {
    return this.seo.sitemap();
  }

  @Get('host')
  @DoPublico()
  host(@Query() consulta: HostDto, @Req() requisicao: Request) {
    return this.seo.host(hostDaRequisicao(requisicao, consulta.host ?? undefined));
  }
}
