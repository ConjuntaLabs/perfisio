import { Global, Injectable, Module } from '@nestjs/common';

/**
 * Os acontecimentos que outros módulos precisam saber, na mesma transação
 * de quem os provoca, sem que um módulo importe o outro (o cadastro da
 * identidade não conhece os slugs da equipe nem os pacotes do comercial).
 * Cada módulo interessado registra o tratamento no onModuleInit.
 */
export interface EventosDeGancho {
  /**
   * Uma clínica nasceu, com a ficha e a conta do gestor (o cadastro, o
   * Google, o admin). A P2 faz os slugs da clínica e da ficha; a P4, os
   * pacotes de exemplo; a P6, a indicação (de quem veio a clínica: só o
   * cadastro e o Google mandam `indicacao`); a P7, a agenda online ligada e a
   * ficha do diretório assumida (o `claim` do cadastro e do Google).
   * Disparado no escopo da plataforma.
   */
  'clinica-criada': {
    clinicaId: string;
    fichaId: string;
    usuarioId: string;
    /** O e-mail do cadastro e o ?ref guardado no navegador (o slug de quem apresentou) */
    indicacao?: { email: string; ref: string | null };
    /** O código do pedido de claim do diretório (?claim=CLI-…): a ficha de /clinicas que esta clínica assume (P7) */
    claim?: string | null;
  };
  /**
   * Uma conta da equipe passou a ter o e-mail verificado (o link, o Google,
   * a senha criada pelo link). A P2 liga a ela os convites que esperavam
   * esse e-mail (R18).
   */
  'conta-staff-verificada': { usuarioId: string; email: string };
}

type Tratamento<E extends keyof EventosDeGancho> = (dados: EventosDeGancho[E]) => Promise<unknown>;

@Injectable()
export class Ganchos {
  private readonly tratamentos = new Map<keyof EventosDeGancho, Array<Tratamento<keyof EventosDeGancho>>>();

  registrar<E extends keyof EventosDeGancho>(evento: E, tratamento: Tratamento<E>): void {
    const lista = this.tratamentos.get(evento) ?? [];
    lista.push(tratamento as Tratamento<keyof EventosDeGancho>);
    this.tratamentos.set(evento, lista);
  }

  /** Roda os tratamentos em ordem, na transação de quem dispara: erro em um desfaz a ação inteira. */
  async disparar<E extends keyof EventosDeGancho>(evento: E, dados: EventosDeGancho[E]): Promise<void> {
    for (const tratamento of this.tratamentos.get(evento) ?? []) await tratamento(dados);
  }
}

@Global()
@Module({ providers: [Ganchos], exports: [Ganchos] })
export class GanchosModule {}
