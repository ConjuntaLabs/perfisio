import { Injectable } from '@nestjs/common';
import { FUSO_PADRAO, hojeNoFuso } from './datas.js';
import { Relogio } from './relogio.js';

/**
 * As datas de negócio no fuso de Brasília, pelo relógio da API: depois das
 * 21h em Brasília, o "hoje" de UTC já é amanhã. Quando as clínicas tiverem
 * fuso próprio (a parte da clínica), o "hoje" da clínica entra aqui.
 */
@Injectable()
export class Calendario {
  constructor(private readonly relogio: Relogio) {}

  agora(): Date {
    return this.relogio.agora();
  }

  /** 'AAAA-MM-DD' de hoje no fuso dado (America/Sao_Paulo se não houver). */
  hoje(fuso: string = FUSO_PADRAO): string {
    return hojeNoFuso(fuso, this.agora());
  }
}
