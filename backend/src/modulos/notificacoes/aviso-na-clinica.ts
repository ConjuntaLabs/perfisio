import { Injectable } from '@nestjs/common';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { NotificacoesService, type NovaNotificacao } from './notificacoes.service.js';

/**
 * O aviso no sino de uma clínica, de onde quer que se esteja: o webhook e o
 * admin (no escopo da plataforma), a rota pública (sem clínica). Grava pelo
 * `notificar()` na transação de quem chama, com a clínica do aviso no
 * contexto e fora do escopo da plataforma (as escritas públicas numa
 * clínica, docs/desenho.md, 2.6): a linha passa pela fronteira daquela
 * clínica e de nenhuma outra. O contexto de antes volta no fim. É o que o
 * SinoDasNotificacoes da P5 faz, para qualquer tipo de aviso (o pedido, a
 * inscrição e a candidatura da P6).
 */
@Injectable()
export class AvisoNaClinica {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly notificacoes: NotificacoesService,
  ) {}

  async avisar(nova: NovaNotificacao): Promise<void> {
    const { clinicaId, escopo } = this.contexto.atual();
    if (clinicaId === nova.clinicaId && escopo === undefined) {
      await this.notificacoes.notificar(nova);
      return;
    }
    await this.banco.atualizarContexto({ clinicaId: nova.clinicaId, escopo: undefined });
    try {
      await this.notificacoes.notificar(nova);
    } catch (erro) {
      // A transação vai ser desfeita (e pode estar abortada): só o contexto em memória volta
      this.contexto.definir({ clinicaId, escopo });
      throw erro;
    }
    await this.banco.atualizarContexto({ clinicaId, escopo });
  }
}
