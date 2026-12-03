import nodemailer, { type Transporter } from 'nodemailer';

export interface MensagemDeEmail {
  para: string;
  assunto: string;
  html: string;
}

/**
 * Quem entrega o e-mail. SMTP serve para qualquer provedor (SES, Postmark e
 * afins falam SMTP); no desenvolvimento, o Mailpit do docker-compose; nos
 * testes, uma caixa em memória.
 */
export abstract class EnvioDeEmail {
  abstract enviar(mensagem: MensagemDeEmail): Promise<void>;
}

export class EnvioSmtp extends EnvioDeEmail {
  private readonly transporte: Transporter;

  constructor(
    url: string,
    private readonly remetente: string,
  ) {
    super();
    this.transporte = nodemailer.createTransport(url);
  }

  async enviar(mensagem: MensagemDeEmail): Promise<void> {
    await this.transporte.sendMail({
      from: this.remetente,
      to: mensagem.para,
      subject: mensagem.assunto,
      html: mensagem.html,
    });
  }
}

/** Para os testes: guarda o que seria enviado. */
export class CaixaDeSaidaEmMemoria extends EnvioDeEmail {
  readonly enviados: MensagemDeEmail[] = [];

  async enviar(mensagem: MensagemDeEmail): Promise<void> {
    this.enviados.push(mensagem);
  }

  /** O último e-mail para `para`, ou undefined */
  ultimoPara(para: string): MensagemDeEmail | undefined {
    return this.enviados.filter((m) => m.para === para).at(-1);
  }

  esvaziar(): void {
    this.enviados.length = 0;
  }
}
