import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Request } from 'express';
import { sql } from 'kysely';
import {
  DaClinica,
  DaConta,
  DaPlataforma,
  DoUsuario,
  SemImpersonacao,
  SessaoOpcional,
} from '../../src/infra/acesso/decoradores.js';
import { SessoesService } from '../../src/infra/acesso/sessoes.service.js';
import { AuditoriaService } from '../../src/infra/auditoria/auditoria.service.js';
import { BancoService } from '../../src/infra/banco/banco.service.js';
import { ContextoService } from '../../src/infra/contexto/contexto.js';
import { ID_DA_ROTA } from '../../src/infra/ids/ids.js';
import { ImpersonacaoService } from '../../src/modulos/identidade/impersonacao.service.js';

/**
 * Rotas só dos testes, com os decoradores de acesso da P1, para exercitar o
 * guard e as revogações antes de as partes seguintes terem as rotas de
 * verdade (a P2 remove acessos; a P5 desativa clínicas e impersona). Cada
 * uma devolve o que o guard pôs no contexto e o que chegou ao Postgres.
 */
@Controller('_p1')
export class ControleDeAcessoP1 {
  constructor(
    private readonly contexto: ContextoService,
    private readonly banco: BancoService,
    private readonly sessoes: SessoesService,
    private readonly auditoria: AuditoriaService,
    private readonly modulos: ModuleRef,
  ) {}

  @Get('so-gestor')
  @DaClinica('gestor')
  soGestor() {
    return this.noBanco();
  }

  @Get('qualquer-papel')
  @DaClinica()
  qualquerPapel() {
    return this.noBanco();
  }

  @Post('acao-auditada')
  @DaClinica()
  @HttpCode(200)
  async acaoAuditada() {
    await this.auditoria.registrar({ acao: 'teste.acao', recurso: 'teste' });
    return this.noBanco();
  }

  @Get('plataforma')
  @DaPlataforma()
  plataforma() {
    return this.noBanco();
  }

  @Post('so-fora-da-impersonacao')
  @DoUsuario()
  @SemImpersonacao()
  @HttpCode(200)
  soForaDaImpersonacao() {
    return { ok: true };
  }

  @Get('conta-verificada')
  @DaConta({ verificada: true })
  contaVerificada() {
    return this.noBanco();
  }

  @Get('sessao-opcional')
  @SessaoOpcional('staff')
  sessaoOpcional() {
    const { usuarioId, tipoConta } = this.contexto.atual();
    return { usuarioId: usuarioId ?? null, tipoConta: tipoConta ?? null };
  }

  /** A P5: POST /api/admin/clinicas/:id/impersonar */
  @Post('impersonar/:id')
  @DaPlataforma()
  @HttpCode(200)
  impersonar(
    @Param('id', ID_DA_ROTA) clinicaId: string,
    @Body() corpo: { motivo?: string } | undefined,
    @Req() requisicao: Request,
  ) {
    return this.modulos
      .get(ImpersonacaoService, { strict: false })
      .iniciar(clinicaId, corpo?.motivo ?? null, { ip: requisicao.ip });
  }

  /** A P2: o gestor tira o acesso de alguém da clínica (DELETE /api/fisios/:id/acesso) */
  @Delete('acesso/:usuarioId')
  @DaClinica('gestor')
  @SemImpersonacao()
  async removerAcesso(@Param('usuarioId', ID_DA_ROTA) usuarioId: string) {
    const r = await this.banco
      .db()
      .deleteFrom('membros_clinica')
      .where('usuario_id', '=', usuarioId)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .executeTakeFirst();
    return { removido: Number(r.numDeletedRows), revogadas: await this.sessoes.aoRemoverAcesso(usuarioId) };
  }

  /**
   * Um serviço que esqueceu o filtro da clínica: apaga o vínculo da pessoa
   * onde quer que esteja. A RLS (fronteira) só deixa apagar o da clínica ativa.
   */
  @Delete('acesso-sem-filtro/:usuarioId')
  @DaClinica('gestor')
  async removerSemFiltro(@Param('usuarioId', ID_DA_ROTA) usuarioId: string) {
    const r = await this.banco
      .db()
      .deleteFrom('membros_clinica')
      .where('usuario_id', '=', usuarioId)
      .executeTakeFirst();
    return { removido: Number(r.numDeletedRows) };
  }

  /** A P5: depois de desativar (ou excluir) a clínica, as sessões que só serviam a ela caem */
  @Post('tirar-do-ar/:id')
  @DaPlataforma()
  @HttpCode(200)
  async tirarDoAr(@Param('id', ID_DA_ROTA) clinicaId: string) {
    return { revogadas: await this.sessoes.aoTirarClinicaDoAr(clinicaId, 'clinica_desativada') };
  }

  private async noBanco() {
    const { rows } = await sql<Record<string, unknown>>`
      select app.usuario_atual() as usuario, app.usuario_staff_atual() as staff, app.conta_atual() as conta,
             app.tipo_conta_atual() as tipo, app.clinica_atual() as clinica, app.papel_atual() as papel,
             app.fisio_atual() as fisio, app.sessao_atual() as sessao, app.impersonando() as impersonando,
             app.escopo_atual() as escopo`.execute(this.banco.db());
    return rows[0];
  }
}
