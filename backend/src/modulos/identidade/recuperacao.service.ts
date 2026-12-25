import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { SessoesService, type DonoDaSessao } from '../../infra/acesso/sessoes.service.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { ContextoService, type TipoConta } from '../../infra/contexto/contexto.js';
import { EmailService } from '../../infra/email/email.service.js';
import { Ganchos } from '../../infra/ganchos/ganchos.js';
import { credenciaisDaConta, credenciaisDaEquipe } from './credenciais.js';
import { captchaInvalido, linkExpirado, senhaAtualIncorreta, senhaAtualObrigatoria } from './erros.js';
import { LIMITES, LimitesDaIdentidade } from './limites.js';
import { links } from './links.js';
import { conferirSenha, exigirSenhaValida, hashSenha } from './senhas.js';
import { TokensDeEmailService } from './tokens-de-email.service.js';

export type EstadoDaVerificacao = 'ok' | 'expirado' | 'invalido';

interface DadosDoDono {
  nome: string;
  email: string;
  senha_hash: string | null;
  email_verificado_em: Date | null;
}

function idDo(dono: DonoDaSessao): string {
  return dono.tipo === 'staff' ? dono.usuarioId : dono.contaId;
}

/**
 * O e-mail e a senha das duas contas, a da equipe e a de paciente
 * (docs/desenho.md, 4, P1, rotas 4–9 e 16–18): a verificação do e-mail, o
 * "esqueci a senha", o link de nova senha (que serve também para criar a
 * primeira) e a troca da própria senha. Toda troca de senha derruba as
 * outras sessões e avisa o dono por e-mail.
 */
@Injectable()
export class RecuperacaoService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly sessoes: SessoesService,
    private readonly tokens: TokensDeEmailService,
    private readonly email: EmailService,
    private readonly auditoria: AuditoriaService,
    private readonly ganchos: Ganchos,
    private readonly captcha: Captcha,
    private readonly limites: LimitesDaIdentidade,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** O dono da sessão da requisição */
  donoDoContexto(): DonoDaSessao {
    const { usuarioId, tipoConta } = this.contexto.atual();
    if (!usuarioId || !tipoConta) throw new Error('Rota de conta sem a conta no contexto');
    return tipoConta === 'staff' ? { tipo: 'staff', usuarioId } : { tipo: 'conta', contaId: usuarioId };
  }

  /** GET /api/auth/verificacao (= antigo; o SMTP agora existe sempre) */
  async situacaoDaVerificacao(): Promise<{
    email: string;
    email_verificado: boolean;
    verificado_em: Date | null;
    smtp: true;
  }> {
    const dados = await this.dadosDo(this.donoDoContexto());
    return {
      email: dados.email,
      email_verificado: dados.email_verificado_em !== null,
      verificado_em: dados.email_verificado_em,
      smtp: true,
    };
  }

  /** POST /api/auth/reenviar-verificacao e /api/conta/reenviar-verificacao */
  async reenviarVerificacao(): Promise<{ ok: true; enviado: true; para: string } | { ok: true; jaVerificado: true }> {
    const dono = this.donoDoContexto();
    const dados = await this.dadosDo(dono);
    if (dados.email_verificado_em) return { ok: true, jaVerificado: true };
    await this.limites.exigir(`reenvio:${dono.tipo}:${idDo(dono)}:minuto`, LIMITES.reenvioPorMinuto);
    await this.limites.exigir(`reenvio:${dono.tipo}:${idDo(dono)}:hora`, LIMITES.reenvioPorHora);
    const token = await this.tokens.emitir(dono, 'confirmar_email');
    await this.email.enviarModelo(dono.tipo === 'staff' ? 'confirmar_email' : 'confirmar_email_conta', dados.email, {
      Nome: dados.nome,
      ConfirmationURL:
        dono.tipo === 'staff'
          ? links.verificarEmailDaEquipe(this.config, token)
          : links.verificarEmailDaConta(this.config, token),
    });
    return { ok: true, enviado: true, para: dados.email };
  }

  /**
   * POST /api/auth/verificar-email (das duas contas): marca o e-mail e gasta
   * o token. Sempre 200, com o estado para a página. O link aberto de novo
   * (o clique repetido, o antivírus do e-mail que abre o link antes) diz
   * 'ok' quando a conta já está verificada.
   */
  async verificarEmail(token: string): Promise<{ estado: EstadoDaVerificacao; tipo: TipoConta | null }> {
    await this.limites.exigir(`link:ip:${this.contexto.atual().ip ?? '-'}`, LIMITES.linkPorIp);
    const lido = await this.tokens.ler(token);
    if (!lido || lido.finalidade !== 'confirmar_email') return { estado: 'invalido', tipo: null };
    const { dono } = lido;
    if (lido.usadoEm) {
      const verificado = await this.banco.lerComoPlataforma(
        'verificacao-do-link-usado',
        async () => (await this.dadosDo(dono)).email_verificado_em !== null,
      );
      return { estado: verificado ? 'ok' : 'invalido', tipo: dono.tipo };
    }
    if (!this.tokens.vigente(lido)) return { estado: 'expirado', tipo: dono.tipo };

    await this.entrarComo(dono);
    if (!(await this.tokens.gastar(lido))) return { estado: 'invalido', tipo: dono.tipo };
    const recemVerificado = await this.marcarVerificado(dono);
    if (recemVerificado) {
      await this.auditoria.registrar({
        acao: dono.tipo === 'staff' ? 'usuario.email_verificado' : 'conta.email_verificado',
        recurso: dono.tipo === 'staff' ? 'usuario' : 'conta',
        recursoId: idDo(dono),
      });
    }
    return { estado: 'ok', tipo: dono.tipo };
  }

  /**
   * POST /api/auth/esqueci-senha e /api/conta/esqueci-senha: 202 com a mesma
   * resposta, exista a conta ou não, e o e-mail sai sem segurar a resposta
   * (o tempo não diz quem tem conta). Acima do limite por e-mail, a resposta
   * também é a mesma, sem e-mail.
   */
  async esqueciSenha(tipo: TipoConta, email: string, captcha: string | undefined): Promise<{ ok: true }> {
    const { ip } = this.contexto.atual();
    await this.limites.exigir(`esqueci:ip:${ip ?? '-'}`, LIMITES.esqueciPorIp);
    if (!(await this.captcha.verificar(captcha, ip))) throw captchaInvalido();
    if (!(await this.limites.cabe(`esqueci:${tipo}:${email}`, LIMITES.esqueciPorEmail))) return { ok: true };

    const credenciais =
      tipo === 'staff'
        ? await credenciaisDaEquipe(this.banco.db(), email)
        : await credenciaisDaConta(this.banco.db(), email);
    if (!credenciais || credenciais.bloqueado || credenciais.excluido) return { ok: true };
    const dono: DonoDaSessao =
      tipo === 'staff' ? { tipo, usuarioId: credenciais.id } : { tipo, contaId: credenciais.id };

    // Quem pediu ainda não provou ser o dono: a escrita é estreita, no escopo
    // da plataforma, sem pôr a conta no contexto (nem no registro de acesso)
    const { token, nome } = await this.banco.lerComoPlataforma('esqueci-senha', async () => {
      const dados = await this.dadosDo(dono);
      const emitido = await this.tokens.emitir(dono, 'redefinir_senha');
      await this.auditoria.registrar({
        acao: tipo === 'staff' ? 'usuario.redefinicao_pedida' : 'conta.redefinicao_pedida',
        recurso: tipo === 'staff' ? 'usuario' : 'conta',
        recursoId: credenciais.id,
        ...(tipo === 'staff' ? { usuarioId: credenciais.id } : { contaId: credenciais.id }),
      });
      return { token: emitido, nome: dados.nome };
    });
    await this.email.enviarModelo(
      tipo === 'staff' ? 'redefinir_senha' : 'redefinir_senha_conta',
      email,
      {
        Nome: nome,
        ConfirmationURL:
          tipo === 'staff' ? links.novaSenhaDaEquipe(this.config, token) : links.novaSenhaDaConta(this.config, token),
      },
      { semEsperar: true },
    );
    return { ok: true };
  }

  /**
   * POST /api/auth/redefinir-senha: o link de nova senha (redefinir_senha)
   * e o de criar a primeira (criar_senha), da equipe e da conta. Quem tem o
   * link provou o e-mail: ele fica verificado. Todas as sessões caem.
   */
  async redefinirSenha(token: string, senha: string): Promise<{ ok: true; tipo: TipoConta }> {
    await this.limites.exigir(`link:ip:${this.contexto.atual().ip ?? '-'}`, LIMITES.linkPorIp);
    // A política antes de gastar o link: a senha fraca não queima o token
    exigirSenhaValida(senha);
    const lido = await this.tokens.ler(token);
    if (!lido || lido.finalidade === 'confirmar_email' || !this.tokens.vigente(lido)) throw linkExpirado();
    const { dono } = lido;
    await this.entrarComo(dono);
    if (!(await this.tokens.gastar(lido))) throw linkExpirado();

    await this.gravarSenha(dono, await hashSenha(senha));
    await this.marcarVerificado(dono);
    const revogadas = await this.sessoes.revogarAsMinhas(dono, 'senha_redefinida');
    await this.auditoria.registrar({
      acao: dono.tipo === 'staff' ? 'usuario.senha_definida' : 'conta.senha_definida',
      recurso: dono.tipo === 'staff' ? 'usuario' : 'conta',
      recursoId: idDo(dono),
      detalhes: { via: lido.finalidade, sessoes_revogadas: revogadas },
    });
    await this.avisarSenhaAlterada(dono);
    return { ok: true, tipo: dono.tipo };
  }

  /**
   * PUT /api/auth/senha e /api/conta/senha: a troca da própria senha. A
   * atual é obrigatória quando a conta tem senha (a só-Google cria a
   * primeira sem ela). As outras sessões caem; esta continua.
   */
  async trocarSenha(senhaAtual: string | undefined, novaSenha: string): Promise<{ ok: true }> {
    const dono = this.donoDoContexto();
    await this.limites.exigir(`troca:${dono.tipo}:${idDo(dono)}`, LIMITES.trocaDeSenha);
    exigirSenhaValida(novaSenha, 'nova_senha');
    const dados = await this.dadosDo(dono);
    if (dados.senha_hash) {
      if (!senhaAtual) throw senhaAtualObrigatoria();
      if (!(await conferirSenha(senhaAtual, dados.senha_hash)).confere) throw senhaAtualIncorreta();
    }
    await this.gravarSenha(dono, await hashSenha(novaSenha));
    const revogadas = await this.sessoes.revogarAsMinhas(dono, 'senha_trocada', this.contexto.atual().sessaoId);
    await this.auditoria.registrar({
      acao: dono.tipo === 'staff' ? 'usuario.senha_definida' : 'conta.senha_definida',
      recurso: dono.tipo === 'staff' ? 'usuario' : 'conta',
      recursoId: idDo(dono),
      detalhes: { via: 'troca', sessoes_revogadas: revogadas },
    });
    await this.avisarSenhaAlterada(dono);
    return { ok: true };
  }

  /** Quem tem o link provou ser o dono: a conta entra no contexto (a política `propria`). */
  private async entrarComo(dono: DonoDaSessao): Promise<void> {
    await this.banco.atualizarContexto({ usuarioId: idDo(dono), tipoConta: dono.tipo });
  }

  private async dadosDo(dono: DonoDaSessao): Promise<DadosDoDono> {
    const db = this.banco.db();
    return dono.tipo === 'staff'
      ? db
          .selectFrom('usuarios')
          .select(['nome', 'email', 'senha_hash', 'email_verificado_em'])
          .where('id', '=', dono.usuarioId)
          .executeTakeFirstOrThrow()
      : db
          .selectFrom('contas')
          .select(['nome', 'email', 'senha_hash', 'email_verificado_em'])
          .where('id', '=', dono.contaId)
          .executeTakeFirstOrThrow();
  }

  private async gravarSenha(dono: DonoDaSessao, senhaHash: string): Promise<void> {
    const db = this.banco.db();
    const valores = { senha_hash: senhaHash, senha_alterada_em: sql<Date>`now()` };
    if (dono.tipo === 'staff') {
      await db.updateTable('usuarios').set(valores).where('id', '=', dono.usuarioId).execute();
    } else {
      await db.updateTable('contas').set(valores).where('id', '=', dono.contaId).execute();
    }
  }

  /** Marca o e-mail como verificado; devolve se era a primeira vez (e, na equipe, dispara o gancho). */
  private async marcarVerificado(dono: DonoDaSessao): Promise<boolean> {
    const db = this.banco.db();
    if (dono.tipo === 'conta') {
      const r = await db
        .updateTable('contas')
        .set({ email_verificado_em: sql<Date>`now()` })
        .where('id', '=', dono.contaId)
        .where('email_verificado_em', 'is', null)
        .executeTakeFirst();
      return r.numUpdatedRows > 0n;
    }
    const verificado = await db
      .updateTable('usuarios')
      .set({ email_verificado_em: sql<Date>`now()` })
      .where('id', '=', dono.usuarioId)
      .where('email_verificado_em', 'is', null)
      .returning('email')
      .executeTakeFirst();
    if (!verificado) return false;
    await this.ganchos.disparar('conta-staff-verificada', { usuarioId: dono.usuarioId, email: verificado.email });
    return true;
  }

  private async avisarSenhaAlterada(dono: DonoDaSessao): Promise<void> {
    const dados = await this.dadosDo(dono);
    await this.email.enviarModelo('senha_alterada', dados.email, { Nome: dados.nome });
  }
}
