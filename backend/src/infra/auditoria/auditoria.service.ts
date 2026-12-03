import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service.js';

export interface EventoDeAuditoria {
  acao: string;
  recurso: string;
  recursoId?: string;
  /** Contexto do evento. Nunca conteúdo clínico (texto de prontuário, evolução) nem senha ou token. */
  detalhes?: Record<string, string | number | boolean | null | string[]>;
  /**
   * De quem é o evento, quando ainda não há usuário no contexto (login,
   * link de e-mail). Sem isto, vale o usuário da requisição.
   */
  usuarioId?: string;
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
  constructor(private readonly banco: BancoService) {}

  async registrar(evento: EventoDeAuditoria): Promise<void> {
    await this.banco
      .db()
      .insertInto('auditoria')
      .values({
        acao: evento.acao,
        recurso: evento.recurso,
        recurso_id: evento.recursoId ?? null,
        detalhes: JSON.stringify(evento.detalhes ?? {}),
        ...(evento.usuarioId ? { usuario_id: evento.usuarioId } : {}),
        ...(evento.clinicaId ? { clinica_id: evento.clinicaId } : {}),
      })
      .execute();
  }
}
