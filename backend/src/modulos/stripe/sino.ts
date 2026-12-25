import { Injectable } from '@nestjs/common';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { NotificacoesService } from '../notificacoes/notificacoes.service.js';

/** Um aviso para o sino da clínica, sem `fisio_id`: o gestor e a recepção veem */
export interface AvisoDaClinica {
  clinicaId: string;
  titulo: string;
  texto?: string;
  /** Só caminho do próprio site (o `linkSeguro` das notificações) */
  link?: string;
}

/**
 * O sino da clínica, do ponto de vista da assinatura: o pagamento recusado
 * (invoice.payment_failed) avisa a gestão (docs/desenho.md, 4, P5). A porta
 * fica separada para os tratadores do webhook não dependerem do módulo das
 * notificações.
 */
export abstract class SinoDaClinica {
  /** Na transação de quem chama: a falha desfaz a ação (o webhook responde 500 e a Stripe reenvia) */
  abstract avisar(aviso: AvisoDaClinica): Promise<void>;
}

/**
 * O sino de verdade: `NotificacoesService.notificar` da P4 (tipo `info`), na
 * transação do evento, com a clínica do aviso no contexto e fora do escopo
 * da plataforma, como as escritas públicas numa clínica (2.6): a linha passa
 * pela fronteira daquela clínica e de nenhuma outra. O contexto de antes
 * volta no fim.
 */
@Injectable()
export class SinoDasNotificacoes extends SinoDaClinica {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly notificacoes: NotificacoesService,
  ) {
    super();
  }

  async avisar(aviso: AvisoDaClinica): Promise<void> {
    const { clinicaId, escopo } = this.contexto.atual();
    await this.banco.atualizarContexto({ clinicaId: aviso.clinicaId, escopo: undefined });
    try {
      await this.notificacoes.notificar({
        clinicaId: aviso.clinicaId,
        tipo: 'info',
        titulo: aviso.titulo,
        texto: aviso.texto ?? null,
        link: aviso.link ?? null,
      });
    } catch (erro) {
      // A transação vai ser desfeita (e pode estar abortada): só o contexto em memória volta
      this.contexto.definir({ clinicaId, escopo });
      throw erro;
    }
    await this.banco.atualizarContexto({ clinicaId, escopo });
  }
}
