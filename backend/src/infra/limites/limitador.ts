import { Global, HttpStatus, Module, type OnModuleDestroy } from '@nestjs/common';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';

export interface RegraDeLimite {
  limite: number;
  janelaMs: number;
}

export interface SituacaoDoLimite {
  /** true = ainda dentro do limite */
  permitido: boolean;
  tentarEmSegundos: number;
}

/**
 * Limite de tentativas por chave (IP, e-mail, usuário), para login, 2FA e
 * links de e-mail. Em memória enquanto houver uma instância só; com mais de
 * uma, a implementação passa a ser compartilhada (Redis), com a mesma
 * interface.
 */
export abstract class Limitador {
  /** Conta uma tentativa e diz se ela ainda cabe no limite. */
  abstract registrar(chave: string, regra: RegraDeLimite): Promise<SituacaoDoLimite>;
  /** Só olha, sem contar. Para quando só a falha conta (código de 2FA errado). */
  abstract consultar(chave: string, regra: RegraDeLimite): Promise<SituacaoDoLimite>;
  abstract zerar(chave: string): Promise<void>;
}

interface Janela {
  contagem: number;
  terminaEm: number;
}

export class LimitadorEmMemoria extends Limitador implements OnModuleDestroy {
  private readonly janelas = new Map<string, Janela>();
  private readonly limpeza: NodeJS.Timeout;

  constructor(private readonly agora: () => number = Date.now) {
    super();
    this.limpeza = setInterval(() => this.limparVencidas(), 60_000);
    this.limpeza.unref();
  }

  async registrar(chave: string, regra: RegraDeLimite): Promise<SituacaoDoLimite> {
    const agora = this.agora();
    let janela = this.janelas.get(chave);
    if (!janela || janela.terminaEm <= agora) {
      janela = { contagem: 0, terminaEm: agora + regra.janelaMs };
      this.janelas.set(chave, janela);
    }
    janela.contagem += 1;
    return this.situacao(janela, regra, agora);
  }

  async consultar(chave: string, regra: RegraDeLimite): Promise<SituacaoDoLimite> {
    const agora = this.agora();
    const janela = this.janelas.get(chave);
    if (!janela || janela.terminaEm <= agora) {
      return { permitido: true, tentarEmSegundos: 0 };
    }
    // Consultar não conta: dentro do limite enquanto não o atingiu
    return janela.contagem >= regra.limite
      ? { permitido: false, tentarEmSegundos: Math.ceil((janela.terminaEm - agora) / 1000) }
      : { permitido: true, tentarEmSegundos: 0 };
  }

  async zerar(chave: string): Promise<void> {
    this.janelas.delete(chave);
  }

  /** Esquece todas as contagens (testes) */
  limpar(): void {
    this.janelas.clear();
  }

  onModuleDestroy(): void {
    clearInterval(this.limpeza);
  }

  private situacao(janela: Janela, regra: RegraDeLimite, agora: number): SituacaoDoLimite {
    return janela.contagem > regra.limite
      ? { permitido: false, tentarEmSegundos: Math.ceil((janela.terminaEm - agora) / 1000) }
      : { permitido: true, tentarEmSegundos: 0 };
  }

  private limparVencidas(): void {
    const agora = this.agora();
    for (const [chave, janela] of this.janelas) {
      if (janela.terminaEm <= agora) this.janelas.delete(chave);
    }
  }
}

/** 429 em português, com o tempo de espera. */
export function erroDeLimite(situacao: SituacaoDoLimite): ErroDeNegocio {
  const minutos = Math.max(1, Math.ceil(situacao.tentarEmSegundos / 60));
  return new ErroDeNegocio(
    'LIMITE_DE_TENTATIVAS',
    `Muitas tentativas. Tente de novo em ${minutos} ${minutos === 1 ? 'minuto' : 'minutos'}.`,
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

export const MINUTO = 60_000;
export const HORA = 60 * MINUTO;

@Global()
@Module({
  providers: [{ provide: Limitador, useFactory: () => new LimitadorEmMemoria() }],
  exports: [Limitador],
})
export class LimitesModule {}
