import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { BancoService } from '../banco/banco.service.js';
import { EmailService } from '../email/email.service.js';
import { HORA, Limitador, type RegraDeLimite } from '../limites/limitador.js';

/** O código reenviado: 3 por e-mail por dia (docs/desenho.md, 4, P6, "E-mail repetido") */
export const REENVIOS_POR_EMAIL: RegraDeLimite = { limite: 3, janelaMs: 24 * HORA };

export interface CodigoParaReenviar {
  /** O primeiro nome de quem se inscreveu (ou se candidatou) da primeira vez */
  Nome: string;
  /** "se inscrever em Pilates clínico", "se candidatar a Fisioterapeuta ortopédico" */
  OQue: string;
  Codigo: string;
  /** A página do código, do SITE_URL */
  Link: string;
}

/**
 * O e-mail repetido na inscrição e na candidatura (L2-6): a resposta é um
 * 409 sem o código, e o código vai só para a caixa do e-mail que já estava
 * registrado (o modelo `codigo_reenviado`), no máximo 3 vezes por e-mail por
 * dia (acima, nada sai, e o 409 é o mesmo). A requisição termina em erro e a
 * transação dela é desfeita: o e-mail sai já, em segundo plano, sem esperar
 * o commit (o código já existia; nada do que ele diz é desfeito).
 */
@Injectable()
export class ReenvioDeCodigo {
  constructor(
    private readonly email: EmailService,
    private readonly limitador: Limitador,
    private readonly banco: BancoService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext('ReenvioDeCodigo');
  }

  async reenviar(para: string, variaveis: CodigoParaReenviar): Promise<void> {
    const situacao = await this.limitador.registrar(`codigo-reenviado:${para.toLowerCase()}`, REENVIOS_POR_EMAIL);
    if (!situacao.permitido) {
      this.logger.info('Código não reenviado: o e-mail já recebeu 3 hoje');
      return;
    }
    const montado = await this.email.montarModelo('codigo_reenviado', para, { ...variaveis });
    if ('retido' in montado) return;
    this.banco.emSegundoPlano('email:codigo_reenviado', () =>
      this.email.enviarJa(montado.mensagem, 'codigo_reenviado'),
    );
  }
}
