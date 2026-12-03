import { Injectable } from '@nestjs/common';
import { erroDeLimite, HORA, Limitador, MINUTO, type RegraDeLimite } from '../../infra/limites/limitador.js';

/** Os limites da P1 (docs/desenho.md, "Limites da P1"), por IP e por e-mail ou conta. */
export const LIMITES = {
  entrarPorIp: { limite: 30, janelaMs: 15 * MINUTO },
  entrarPorEmail: { limite: 10, janelaMs: 15 * MINUTO },
  googlePorIp: { limite: 30, janelaMs: 15 * MINUTO },
  cadastroPorIp: { limite: 5, janelaMs: HORA },
  esqueciPorIp: { limite: 10, janelaMs: HORA },
  esqueciPorEmail: { limite: 3, janelaMs: HORA },
  reenvioPorMinuto: { limite: 1, janelaMs: MINUTO },
  reenvioPorHora: { limite: 5, janelaMs: HORA },
  linkPorIp: { limite: 30, janelaMs: HORA },
  trocaDeSenha: { limite: 5, janelaMs: 15 * MINUTO },
} satisfies Record<string, RegraDeLimite>;

@Injectable()
export class LimitesDaIdentidade {
  constructor(private readonly limitador: Limitador) {}

  /** Conta a tentativa; acima do limite, 429 LIMITE_DE_TENTATIVAS. */
  async exigir(chave: string, regra: RegraDeLimite): Promise<void> {
    const situacao = await this.limitador.registrar(chave, regra);
    if (!situacao.permitido) throw erroDeLimite(situacao);
  }

  /** Conta a tentativa e diz se cabe, sem erro (quando a resposta precisa ser a mesma). */
  async cabe(chave: string, regra: RegraDeLimite): Promise<boolean> {
    return (await this.limitador.registrar(chave, regra)).permitido;
  }
}
