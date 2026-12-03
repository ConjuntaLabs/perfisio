import { Injectable } from '@nestjs/common';

/**
 * O relógio da API. Toda decisão de negócio que depende de "agora" (o dia
 * de hoje, vencido, a sessão de hoje) pergunta aqui e manda o instante para
 * o SQL como parâmetro: nos testes, o relógio para num instante escolhido
 * (23h30 em Brasília, por exemplo), o que o now() do banco não deixa fazer.
 * Carimbos (criado_em, *_em) seguem vindo do banco.
 */
@Injectable()
export class Relogio {
  agora(): Date {
    return new Date();
  }
}

/** Para os testes: parado num instante escolhido, ou andando com o tempo real quando solto. */
export class RelogioDeTeste extends Relogio {
  private instante: Date | undefined;

  override agora(): Date {
    return this.instante ? new Date(this.instante) : new Date();
  }

  fixar(instante: Date | string): void {
    this.instante = new Date(instante);
  }

  avancar(ms: number): void {
    this.instante = new Date(this.agora().getTime() + ms);
  }

  soltar(): void {
    this.instante = undefined;
  }
}
