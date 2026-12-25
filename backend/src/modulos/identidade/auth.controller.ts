import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { DoUsuario, Publico, SemImpersonacao } from '../../infra/acesso/decoradores.js';
import { SemTransacao } from '../../infra/banco/transacao.interceptor.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import {
  CadastroDto,
  EntrarDto,
  EsqueciSenhaDto,
  GoogleDto,
  RedefinirSenhaDto,
  SairDto,
  TrocarSenhaDto,
  VerificarEmailDto,
} from './dto.js';
import { EntradaService, type Origem } from './entrada.service.js';
import { MeService } from './me.service.js';
import { RecuperacaoService } from './recuperacao.service.js';

export function origemDe(requisicao: Request): Origem {
  const agente = requisicao.headers['user-agent'];
  return { ip: requisicao.ip, agente: typeof agente === 'string' ? agente : undefined };
}

/**
 * A entrada da equipe das clínicas (docs/desenho.md, 4, P1, rotas 1–10).
 * O que devolve token não passa pela tabela de idempotência (o token nunca
 * fica guardado).
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly entrada: EntradaService,
    private readonly recuperacao: RecuperacaoService,
  ) {}

  @Post('register')
  @Publico()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  cadastrar(@Body() dto: CadastroDto, @Req() requisicao: Request) {
    return this.entrada.cadastrar(dto, origemDe(requisicao));
  }

  @Post('google')
  @Publico()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  google(@Body() dto: GoogleDto, @Req() requisicao: Request) {
    return this.entrada.google(dto, origemDe(requisicao));
  }

  @Post('login')
  @Publico()
  @SemIdempotencia()
  @SemTransacao()
  @HttpCode(HttpStatus.OK)
  entrar(@Body() dto: EntrarDto, @Req() requisicao: Request) {
    return this.entrada.entrar(dto, origemDe(requisicao));
  }

  @Get('verificacao')
  @DoUsuario()
  verificacao() {
    return this.recuperacao.situacaoDaVerificacao();
  }

  @Post('reenviar-verificacao')
  @DoUsuario()
  @HttpCode(HttpStatus.OK)
  reenviarVerificacao() {
    return this.recuperacao.reenviarVerificacao();
  }

  @Post('verificar-email')
  @Publico()
  @HttpCode(HttpStatus.OK)
  verificarEmail(@Body() dto: VerificarEmailDto) {
    return this.recuperacao.verificarEmail(dto.token);
  }

  @Post('esqueci-senha')
  @Publico()
  @HttpCode(HttpStatus.ACCEPTED)
  esqueciSenha(@Body() dto: EsqueciSenhaDto) {
    return this.recuperacao.esqueciSenha('staff', dto.email, dto.captcha);
  }

  @Post('redefinir-senha')
  @Publico()
  @HttpCode(HttpStatus.OK)
  redefinirSenha(@Body() dto: RedefinirSenhaDto) {
    return this.recuperacao.redefinirSenha(dto.token, dto.senha);
  }

  @Put('senha')
  @DoUsuario()
  @SemImpersonacao()
  trocarSenha(@Body() dto: TrocarSenhaDto) {
    return this.recuperacao.trocarSenha(dto.senha_atual, dto.nova_senha);
  }

  @Post('sair')
  @DoUsuario()
  @HttpCode(HttpStatus.OK)
  sair(@Body() dto: SairDto) {
    return this.entrada.sair(dto.todas === true);
  }
}

/** GET /api/me: quem está logado, na clínica ativa (o X-Clinica, ou a padrão) */
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get()
  @DoUsuario()
  eu() {
    return this.me.eu();
  }
}
