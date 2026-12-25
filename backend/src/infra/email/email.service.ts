import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { BancoService } from '../banco/banco.service.js';
import { EnvioDeEmail, type MensagemDeEmail } from './envio.js';
import { renderizarAssunto, renderizarHtml } from './modelos.js';

/**
 * A chave de um modelo de modelos_email. Cada parte que manda e-mail cria o
 * seu numa migration e acrescenta a chave aqui, para o compilador pegar a
 * chave errada.
 */
export type ModeloDeEmail =
  // P1, identidade e acesso (0011)
  | 'confirmar_email'
  | 'confirmar_email_conta'
  | 'redefinir_senha'
  | 'redefinir_senha_conta'
  | 'criar_senha'
  | 'senha_alterada'
  // P2: o convite de outra clínica (0022)
  | 'convite_clinica'
  | 'convite_clinica_sem_conta'
  // P4: a moldura da campanha da clínica (0042)
  | 'campanha'
  // P6: a loja, os cursos, as vagas e a apresentação ao vivo (0064)
  | 'pedido_recebido'
  | 'inscricao_recebida'
  | 'inscricao_confirmada'
  | 'candidatura_recebida'
  | 'codigo_reenviado'
  | 'mari_nova_conversa'
  | 'mari_confirmacao'
  // P7: o agendamento online (0071) e o claim do diretório (0076)
  | 'reserva_confirmada'
  | 'lembrete_de_sessao'
  | 'claim_recebido';

export interface OpcoesDeEnvio {
  /**
   * Não segura a resposta esperando o SMTP: o envio sai depois do commit, em
   * segundo plano. Para a rota cuja resposta não pode demorar mais quando o
   * e-mail sai (o "esqueci a senha": o tempo diria se a conta existe).
   */
  semEsperar?: boolean;
  /** Reply-To: para onde vai a resposta (a confirmação da conversa: o e-mail de quem apresenta) */
  responderPara?: string;
}

/**
 * O destino entra na lista do EMAIL_SO_PARA (o endereço inteiro, ou
 * "@dominio" para o domínio todo)? Lista vazia = todos (produção).
 */
export function destinoPermitido(para: string, lista: readonly string[]): boolean {
  if (lista.length === 0) return true;
  const destino = para.trim().toLowerCase();
  return lista.some((item) => {
    const permitido = item.trim().toLowerCase();
    return permitido.startsWith('@') ? destino.endsWith(permitido) : destino === permitido;
  });
}

@Injectable()
export class EmailService {
  constructor(
    private readonly banco: BancoService,
    private readonly envio: EnvioDeEmail,
    @Inject(CONFIG) private readonly config: Config,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext('Email');
  }

  /**
   * Renderiza o modelo que a plataforma mantém no admin e agenda o envio para
   * depois do commit: se a ação for desfeita, o e-mail não sai (um link de
   * confirmação para um token que não existe só confundiria).
   *
   * Modelo desligado (ativo = false) não é enviado.
   */
  async enviarModelo(
    chave: ModeloDeEmail,
    para: string,
    variaveis: Record<string, string> = {},
    opcoes: OpcoesDeEnvio = {},
  ): Promise<void> {
    const montado = await this.montarModelo(chave, para, variaveis);
    if ('retido' in montado) return;
    const mensagem = opcoes.responderPara
      ? { ...montado.mensagem, responderPara: opcoes.responderPara }
      : montado.mensagem;
    const enviar = async () => {
      await this.envio.enviar(mensagem);
      // Só o modelo vai para o log: o endereço é dado pessoal
      this.logger.info({ modelo: chave }, 'E-mail enviado');
    };
    await this.banco.depoisDoCommit(() => {
      if (!opcoes.semEsperar) return enviar();
      // Rastreado pelo BancoService: o desligamento espera o envio; a falha vai para o log
      this.banco.emSegundoPlano(`email:${chave}`, enviar);
    });
  }

  /**
   * O e-mail montado, sem enviar: para quem precisa saber se saiu (um
   * comando que manda direto pelo EnvioDeEmail e conta só o que o SMTP
   * aceitou). `retido` diz por que não há o que enviar.
   */
  async montarModelo(
    chave: ModeloDeEmail,
    para: string,
    variaveis: Record<string, string> = {},
    /** As variáveis já em HTML seguro, montadas pelo servidor (renderizarHtml) */
    html: Record<string, string> = {},
  ): Promise<{ mensagem: MensagemDeEmail } | { retido: string }> {
    // Na transação de quem chama, se houver: outra conexão do pool de dentro dela travava a API com o pool cheio
    const modelo = await this.banco
      .conexaoAtual()
      .selectFrom('modelos_email')
      .select(['assunto', 'corpo', 'ativo'])
      .where('chave', '=', chave)
      .executeTakeFirst();
    if (!modelo) {
      this.logger.error({ modelo: chave }, 'Modelo de e-mail não existe');
      return { retido: 'o modelo não existe' };
    }
    if (!modelo.ativo) {
      this.logger.info({ modelo: chave }, 'Modelo de e-mail desligado: não enviado');
      return { retido: 'o modelo está desligado' };
    }
    // Homologação com SMTP de verdade: só a lista recebe; o resto fica no log, sem o endereço
    if (!destinoPermitido(para, this.config.EMAIL_SO_PARA)) {
      this.logger.info({ modelo: chave }, 'E-mail retido: o destino está fora do EMAIL_SO_PARA');
      return { retido: 'o destino está fora do EMAIL_SO_PARA' };
    }
    const valores = { SiteURL: this.config.APP_URL, Email: para, ...variaveis };
    return {
      mensagem: {
        para,
        assunto: renderizarAssunto(modelo.assunto, valores),
        html: renderizarHtml(modelo.corpo, valores, html),
      },
    };
  }

  /**
   * Manda já, sem esperar commit nenhum, e deixa a falha subir: para quem
   * grava o resultado de cada envio (a rotina das campanhas, que manda
   * depois do commit da rodada e anota enviado ou falhou).
   */
  async enviarJa(mensagem: MensagemDeEmail, rotulo: string): Promise<void> {
    await this.envio.enviar(mensagem);
    this.logger.info({ modelo: rotulo }, 'E-mail enviado');
  }
}
