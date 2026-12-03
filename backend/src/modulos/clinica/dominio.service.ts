import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { dnsAponta, hostsDoSistema, normalizarDominio, ResolvedorDeDns, type ConferenciaDoDns } from './dominios.js';

/** Até 10 conferências do DNS por clínica por hora */
export const VERIFICACOES_POR_HORA = { limite: 10, janelaMs: HORA };

const MOTIVO_DO_REGISTRO = 'O domínio é adicionado à mão no Dokploy (Application → Domains)';

/**
 * O domínio próprio da clínica (docs/desenho.md, 4, P2, rotas 28–31): o
 * gestor grava o domínio (pendente), aponta o CNAME para o DOMINIO_ALVO e
 * manda conferir; o DNS certo o ativa. Um domínio é de uma clínica só (a
 * UNIQUE do banco: 409 DOMINIO_EM_USO); os hosts do sistema nunca.
 */
@Injectable()
export class DominioService {
  private readonly sistema: Set<string>;

  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly dns: ResolvedorDeDns,
    private readonly limitador: Limitador,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('Dominio');
    this.sistema = hostsDoSistema(config);
  }

  /** GET /api/dominio (= antigo) */
  async ler(): Promise<{
    nome: string;
    dominio: string | null;
    dominio_status: string;
    dominio_verificado_em: Date | null;
    alvo: string;
    automatico: false;
  }> {
    const clinica = await this.banco
      .db()
      .selectFrom('clinicas')
      .select(['nome', 'dominio', 'dominio_status', 'dominio_verificado_em'])
      .where('id', '=', this.contexto.clinicaObrigatoria())
      .executeTakeFirstOrThrow();
    return { ...clinica, alvo: this.config.DOMINIO_ALVO, automatico: false };
  }

  /** PUT /api/dominio: o domínio limpo, pendente até o DNS apontar. */
  async definir(bruto: string): Promise<{
    ok: true;
    dominio: string;
    alvo: string;
    status: 'pendente';
    registro: { automatico: false; motivo: string };
  }> {
    const sufixos = this.config.AMBIENTE === 'producao' ? [] : this.config.DOMINIOS_DE_TESTE;
    const dominio = normalizarDominio(bruto, this.sistema, sufixos);
    if (!dominio) {
      throw new ErroDeNegocio(
        'DOMINIO_INVALIDO',
        'Domínio inválido. Use algo como clinicamovimente.com.br',
        HttpStatus.UNPROCESSABLE_ENTITY,
        'dominio',
      );
    }
    const clinicaId = this.contexto.clinicaObrigatoria();
    await this.banco
      .db()
      .updateTable('clinicas')
      .set({ dominio, dominio_status: 'pendente', dominio_verificado_em: null })
      .where('id', '=', clinicaId)
      .execute();
    await this.auditoria.registrar({
      acao: 'dominio.alterar',
      recurso: 'clinica',
      recursoId: clinicaId,
      detalhes: { dominio },
    });
    // Não há integração por API: o certificado sai quando alguém cadastra o domínio no Dokploy
    this.logger.warn({ dominio }, 'Domínio próprio salvo: adicione-o no Dokploy (Domains) para emitir o certificado');
    return {
      ok: true,
      dominio,
      alvo: this.config.DOMINIO_ALVO,
      status: 'pendente',
      registro: { automatico: false, motivo: MOTIVO_DO_REGISTRO },
    };
  }

  /** DELETE /api/dominio: volta a `nenhum`. */
  async remover(): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    await this.banco
      .db()
      .updateTable('clinicas')
      .set({ dominio: null, dominio_status: 'nenhum', dominio_verificado_em: null })
      .where('id', '=', clinicaId)
      .execute();
    await this.auditoria.registrar({ acao: 'dominio.remover', recurso: 'clinica', recursoId: clinicaId });
    return { ok: true };
  }

  /**
   * POST /api/dominio/verificar (a rota é @SemTransacao): o DNS é consultado
   * fora de transação (pode levar segundos); se aponta, o domínio que
   * continua gravado vira `ativo`.
   */
  async verificar(): Promise<ConferenciaDoDns & { dominio: string; alvo: string; status: 'ativo' | 'pendente' }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const limite = await this.limitador.registrar(`dominio:verificar:${clinicaId}`, VERIFICACOES_POR_HORA);
    if (!limite.permitido) throw erroDeLimite(limite);
    const atual = await this.banco.transacao(() =>
      this.banco.db().selectFrom('clinicas').select('dominio').where('id', '=', clinicaId).executeTakeFirstOrThrow(),
    );
    if (!atual.dominio) {
      throw new ErroDeNegocio('SEM_DOMINIO', 'Nenhum domínio configurado.', HttpStatus.BAD_REQUEST);
    }
    const dominio = atual.dominio;
    const conferencia = await dnsAponta(this.dns, dominio, this.config.DOMINIO_ALVO);
    if (conferencia.ok) {
      await this.banco.transacao(async () => {
        const ativado = await this.banco
          .db()
          .updateTable('clinicas')
          .set({ dominio_status: 'ativo', dominio_verificado_em: sql<Date>`now()` })
          .where('id', '=', clinicaId)
          .where('dominio', '=', dominio)
          .executeTakeFirst();
        if (ativado.numUpdatedRows > 0n) {
          await this.auditoria.registrar({
            acao: 'dominio.ativar',
            recurso: 'clinica',
            recursoId: clinicaId,
            detalhes: { dominio, via: conferencia.via },
          });
        }
      });
    }
    return {
      ...conferencia,
      dominio,
      alvo: this.config.DOMINIO_ALVO,
      status: conferencia.ok ? 'ativo' : 'pendente',
    };
  }
}
