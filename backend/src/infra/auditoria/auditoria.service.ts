import { Injectable } from '@nestjs/common';
import type { Trx } from '../banco/banco.js';
import { BancoService } from '../banco/banco.service.js';
import { ContextoService } from '../contexto/contexto.js';

export interface EventoDeAuditoria {
  acao: string;
  recurso: string;
  recursoId?: string;
  /** Contexto do evento. Nunca conteúdo clínico (texto de prontuário, evolução) nem senha ou token. */
  detalhes?: Record<string, string | number | boolean | null | string[]>;
  /**
   * De quem é o evento, quando ainda não há usuário no contexto (login,
   * link de e-mail). Sem isto, vale o usuário da equipe da requisição.
   */
  usuarioId?: string;
  /** Idem, para a conta de paciente (sem isto, vale a conta da requisição) */
  contaId?: string;
  /** A clínica do evento, quando não é a clínica ativa (rota da plataforma, cadastro). */
  clinicaId?: string;
}

/**
 * Grava na mesma transação da ação: se a ação for desfeita, o registro
 * também é; se o registro falhar, a ação não acontece. Quem fez, papel,
 * clínica, IP e id da requisição vêm do contexto, pelos defaults da tabela
 * (migrations/0001_fundacao.sql).
 */
@Injectable()
export class AuditoriaService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
  ) {}

  async registrar(evento: EventoDeAuditoria): Promise<void> {
    await this.inserir(this.banco.db(), evento);
  }

  /**
   * Numa transação própria, no escopo da plataforma: o evento fica gravado
   * mesmo que a requisição termine em erro (o login que falhou). O IP vai
   * junto, do contexto da requisição. Só de rota @SemTransacao: de dentro da
   * transação da requisição, seria uma segunda conexão do pool por
   * requisição, e BANCO_POOL_MAX requisições assim parariam a API.
   */
  async registrarForaDaTransacao(evento: EventoDeAuditoria): Promise<void> {
    const { ip } = this.contexto.atual();
    await this.banco.emTransacaoPropria(`auditoria:${evento.acao}`, (trx) => this.inserir(trx, evento, ip));
  }

  private async inserir(db: Trx, evento: EventoDeAuditoria, ip?: string): Promise<void> {
    await db
      .insertInto('auditoria')
      .values({
        acao: evento.acao,
        recurso: evento.recurso,
        recurso_id: evento.recursoId ?? null,
        detalhes: JSON.stringify(evento.detalhes ?? {}),
        ...(evento.usuarioId ? { usuario_id: evento.usuarioId } : {}),
        ...(evento.contaId ? { conta_id: evento.contaId } : {}),
        ...(evento.clinicaId ? { clinica_id: evento.clinicaId } : {}),
        ...(ip ? { ip } : {}),
      })
      .execute();
  }
}
