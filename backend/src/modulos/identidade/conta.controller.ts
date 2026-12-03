import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { DaConta, Publico } from '../../infra/acesso/decoradores.js';
import { SemTransacao } from '../../infra/banco/transacao.interceptor.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { origemDe } from './auth.controller.js';
import { ContaService } from './conta.service.js';
import { EntrarDto, EsqueciSenhaDto, GoogleDaContaDto, RegistroDaContaDto, SairDto, TrocarSenhaDto } from './dto.js';
import { RecuperacaoService } from './recuperacao.service.js';

/**
 * A conta de paciente, aluno e candidato (docs/desenho.md, 4, P1, rotas
 * 12–19). O token dela (pfc_) só abre estas rotas.
 */
@Controller('conta')
export class ContaController {
  constructor(
    private readonly contas: ContaService,
    private readonly recuperacao: RecuperacaoService,
  ) {}

  @Post('registrar')
  @Publico()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  registrar(@Body() dto: RegistroDaContaDto, @Req() requisicao: Request) {
    return this.contas.registrar(dto, origemDe(requisicao));
  }

  @Post('login')
  @Publico()
  @SemIdempotencia()
  @SemTransacao()
  @HttpCode(HttpStatus.OK)
  entrar(@Body() dto: EntrarDto, @Req() requisicao: Request) {
    return this.contas.entrar(dto, origemDe(requisicao));
  }

  @Get('me')
  @DaConta()
  eu() {
    return this.contas.eu();
  }

  @Post('google')
  @Publico()
  @SemIdempotencia()
  @HttpCode(HttpStatus.OK)
  google(@Body() dto: GoogleDaContaDto, @Req() requisicao: Request) {
    return this.contas.google(dto, origemDe(requisicao));
  }

  @Post('reenviar-verificacao')
  @DaConta()
  @HttpCode(HttpStatus.OK)
  reenviarVerificacao() {
    return this.recuperacao.reenviarVerificacao();
  }

  @Post('esqueci-senha')
  @Publico()
  @HttpCode(HttpStatus.ACCEPTED)
  esqueciSenha(@Body() dto: EsqueciSenhaDto) {
    return this.recuperacao.esqueciSenha('conta', dto.email, dto.captcha);
  }

  @Put('senha')
  @DaConta()
  trocarSenha(@Body() dto: TrocarSenhaDto) {
    return this.recuperacao.trocarSenha(dto.senha_atual, dto.nova_senha);
  }

  @Post('sair')
  @DaConta()
  @HttpCode(HttpStatus.OK)
  sair(@Body() dto: SairDto) {
    return this.contas.sair(dto.todas === true);
  }
}
