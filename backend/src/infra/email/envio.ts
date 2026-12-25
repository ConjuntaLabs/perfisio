import nodemailer, { type Transporter } from 'nodemailer';

export interface MensagemDeEmail {
  para: string;
  assunto: string;
  html: string;
  /** O nome que aparece no remetente, no lugar do do EMAIL_REMETENTE (o endereço é sempre o dele) */
  nomeDoRemetente?: string;
  /** Reply-To: para onde vai a resposta (a campanha: o e-mail da clínica) */
  responderPara?: string;
  /** Cabeçalhos a mais (List-Unsubscribe da campanha); valor numa linha só */
  cabecalhos?: Record<string, string>;
}

/** O endereço do remetente configurado ("PerFisio <x@y>" → "x@y") */
export function enderecoDoRemetente(remetente: string): string {
  return /<([^<>]+)>\s*$/.exec(remetente)?.[1]?.trim() ?? remetente.trim();
}

/** O nome do remetente numa linha só, sem os caracteres que quebrariam o cabeçalho */
function nomeSeguro(nome: string): string {
  return nome
    .replace(/[\r\n"<>]+/g, ' ')
    .trim()
    .slice(0, 120);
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
      from: mensagem.nomeDoRemetente
        ? { name: nomeSeguro(mensagem.nomeDoRemetente), address: enderecoDoRemetente(this.remetente) }
        : this.remetente,
      to: mensagem.para,
      subject: mensagem.assunto,
      html: mensagem.html,
      ...(mensagem.responderPara ? { replyTo: mensagem.responderPara } : {}),
      ...(mensagem.cabecalhos
        ? {
            headers: Object.fromEntries(
              Object.entries(mensagem.cabecalhos).map(([nome, valor]) => [nome, valor.replace(/[\r\n]+/g, ' ')]),
            ),
          }
        : {}),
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
