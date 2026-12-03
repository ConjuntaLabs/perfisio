import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { SessoesService } from '../../infra/acesso/sessoes.service.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { EmailService } from '../../infra/email/email.service.js';
import { credenciaisDaConta } from './credenciais.js';
import type { EntrarDto, GoogleDaContaDto, RegistroDaContaDto } from './dto.js';
import type { Origem } from './entrada.service.js';
import { captchaInvalido, contaBloqueada, contaSoGoogle, credenciaisInvalidas, emailEmUso } from './erros.js';
import { nomeDoGoogle, VerificadorDoGoogle } from './google.js';
import { LIMITES, LimitesDaIdentidade } from './limites.js';
import { links } from './links.js';
import { conferirSenha, exigirSenhaValida, hashSenha } from './senhas.js';
import { TokensDeEmailService } from './tokens-de-email.service.js';

/** A `conta` das respostas (= antigo L1 §3.1, mais email_verificado) */
export interface ContaNaResposta {
  id: string;
  nome: string;
  email: string;
  telefone: string | null;
  email_verificado: boolean;
}

/**
 * A conta de paciente, aluno ou candidato (docs/desenho.md, 4, P1, rotas
 * 12–15 e 19), separada da equipe: outra tabela, outro tipo de sessão
 * (pfc_), e o token dela não abre nenhuma rota da equipe.
 */
@Injectable()
export class ContaService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly sessoes: SessoesService,
    private readonly tokens: TokensDeEmailService,
    private readonly email: EmailService,
    private readonly auditoria: AuditoriaService,
    private readonly captcha: Captcha,
    private readonly verificadorDoGoogle: VerificadorDoGoogle,
    private readonly limites: LimitesDaIdentidade,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** POST /api/conta/registrar */
  async registrar(dto: RegistroDaContaDto, origem: Origem): Promise<{ token: string; conta: ContaNaResposta }> {
    await this.limites.exigir(`cadastro-conta:ip:${origem.ip ?? '-'}`, LIMITES.cadastroPorIp);
    if (!(await this.captcha.verificar(dto.captcha, origem.ip))) throw captchaInvalido();
    exigirSenhaValida(dto.senha);
    if (await credenciaisDaConta(this.banco.db(), dto.email)) throw emailEmUso();

    // O id nasce aqui e a conta entra no contexto antes do insert (a política `propria`)
    const contaId = randomUUID();
    await this.banco.atualizarContexto({ usuarioId: contaId, tipoConta: 'conta' });
    await this.banco
      .db()
      .insertInto('contas')
      .values({
        id: contaId,
        nome: dto.nome,
        email: dto.email,
        telefone: dto.telefone ?? null,
        senha_hash: await hashSenha(dto.senha),
        ultimo_acesso_em: sql<Date>`now()`,
      })
      .execute();
    const resposta = await this.abrirSessao(contaId, 'cadastro', origem);
    const token = await this.tokens.emitir({ tipo: 'conta', contaId }, 'confirmar_email');
    await this.email.enviarModelo('confirmar_email_conta', dto.email, {
      Nome: dto.nome,
      ConfirmationURL: links.verificarEmailDaConta(this.config, token),
    });
    return resposta;
  }

  /** POST /api/conta/login (@SemTransacao, como o da equipe: a falha é auditada numa transação própria) */
  async entrar(dto: EntrarDto, origem: Origem): Promise<{ token: string; conta: ContaNaResposta }> {
    await this.limites.exigir(`entrar-conta:ip:${origem.ip ?? '-'}`, LIMITES.entrarPorIp);
    await this.limites.exigir(`entrar-conta:email:${dto.email}`, LIMITES.entrarPorEmail);
    const credenciais = await credenciaisDaConta(this.banco.conexaoAtual(), dto.email);
    // = antigo: a conta só do Google avisa o caminho certo (S:1004)
    if (credenciais && !credenciais.senha_hash) throw contaSoGoogle();
    const { confere, precisaRegravar } = await conferirSenha(dto.senha, credenciais?.senha_hash);
    if (!credenciais || !confere) {
      await this.auditoria.registrarForaDaTransacao({
        acao: 'sessao.entrar_falhou',
        recurso: 'sessao',
        ...(credenciais ? { contaId: credenciais.id } : {}),
        detalhes: { motivo: 'credenciais', tipo: 'conta' },
      });
      throw credenciaisInvalidas();
    }
    if (credenciais.bloqueado) throw contaBloqueada();
    return this.banco.transacao(async () => {
      await this.banco.atualizarContexto({ usuarioId: credenciais.id, tipoConta: 'conta' });
      return this.abrirSessao(credenciais.id, 'senha', origem, precisaRegravar ? dto.senha : undefined);
    });
  }

  /**
   * POST /api/conta/google: como o da equipe, sem clínica. A conta achada
   * pelo e-mail sem verificação perde a senha e as sessões (R23).
   */
  async google(dto: GoogleDaContaDto, origem: Origem): Promise<{ token: string; conta: ContaNaResposta }> {
    await this.limites.exigir(`google-conta:ip:${origem.ip ?? '-'}`, LIMITES.googlePorIp);
    const identidade = await this.verificadorDoGoogle.verificar(dto.credential);
    const credenciais = await credenciaisDaConta(this.banco.db(), identidade.email, identidade.sub);
    const db = this.banco.db();

    if (credenciais) {
      if (credenciais.bloqueado) throw contaBloqueada();
      await this.banco.atualizarContexto({ usuarioId: credenciais.id, tipoConta: 'conta' });
      const peloEmail = credenciais.google_sub !== identidade.sub;
      const preSequestro = peloEmail && !credenciais.email_verificado;
      await db
        .updateTable('contas')
        .set({
          google_sub: identidade.sub,
          ...(identidade.foto ? { foto_url: identidade.foto } : {}),
          ...(preSequestro ? { senha_hash: null, email_verificado_em: sql<Date>`now()` } : {}),
        })
        .where('id', '=', credenciais.id)
        .execute();
      if (preSequestro) {
        const revogadas = await this.sessoes.revogarAsMinhas(
          { tipo: 'conta', contaId: credenciais.id },
          'senha_redefinida',
        );
        await this.auditoria.registrar({
          acao: 'conta.senha_definida',
          recurso: 'conta',
          recursoId: credenciais.id,
          detalhes: { via: 'google_sem_verificacao', senha_apagada: true, sessoes_revogadas: revogadas },
        });
      }
      return this.abrirSessao(credenciais.id, 'google', origem);
    }

    const contaId = randomUUID();
    await this.banco.atualizarContexto({ usuarioId: contaId, tipoConta: 'conta' });
    await db
      .insertInto('contas')
      .values({
        id: contaId,
        nome: nomeDoGoogle(identidade),
        email: identidade.email,
        google_sub: identidade.sub,
        foto_url: identidade.foto,
        email_verificado_em: sql<Date>`now()`,
        ultimo_acesso_em: sql<Date>`now()`,
      })
      .execute();
    return this.abrirSessao(contaId, 'google', origem);
  }

  /** GET /api/conta/me */
  async eu(): Promise<{ conta: ContaNaResposta }> {
    return { conta: await this.contaNaResposta(this.contaDoContexto()) };
  }

  /** POST /api/conta/sair */
  async sair(todas: boolean): Promise<{ ok: true }> {
    const contaId = this.contaDoContexto();
    const { sessaoId } = this.contexto.atual();
    if (todas || !sessaoId) await this.sessoes.revogarAsMinhas({ tipo: 'conta', contaId }, 'saiu');
    else await this.sessoes.revogar(sessaoId, 'saiu');
    await this.auditoria.registrar({
      acao: 'sessao.sair',
      recurso: 'sessao',
      ...(sessaoId ? { recursoId: sessaoId } : {}),
      detalhes: { todas, tipo: 'conta' },
    });
    return { ok: true };
  }

  private contaDoContexto(): string {
    const { usuarioId, tipoConta } = this.contexto.atual();
    if (!usuarioId || tipoConta !== 'conta') throw new Error('Rota da conta sem a conta no contexto');
    return usuarioId;
  }

  private async contaNaResposta(contaId: string): Promise<ContaNaResposta> {
    const conta = await this.banco
      .db()
      .selectFrom('contas')
      .select(['id', 'nome', 'email', 'telefone', 'email_verificado_em'])
      .where('id', '=', contaId)
      .executeTakeFirstOrThrow();
    return {
      id: conta.id,
      nome: conta.nome,
      email: conta.email,
      telefone: conta.telefone,
      email_verificado: conta.email_verificado_em !== null,
    };
  }

  /** A conta já está no contexto (provou quem é): grava a sessão e o último acesso. */
  private async abrirSessao(
    contaId: string,
    metodo: 'senha' | 'google' | 'cadastro',
    origem: Origem,
    regravarSenha?: string,
  ): Promise<{ token: string; conta: ContaNaResposta }> {
    const sessao = await this.sessoes.criar({ tipo: 'conta', contaId }, origem);
    await this.banco.atualizarContexto({ sessaoId: sessao.sessaoId });
    await this.banco
      .db()
      .updateTable('contas')
      .set({
        ultimo_acesso_em: sql<Date>`now()`,
        ...(regravarSenha ? { senha_hash: await hashSenha(regravarSenha) } : {}),
      })
      .where('id', '=', contaId)
      .execute();
    await this.auditoria.registrar({
      acao: 'sessao.entrar',
      recurso: 'sessao',
      recursoId: sessao.sessaoId,
      detalhes: { metodo, tipo: 'conta' },
    });
    return { token: sessao.token, conta: await this.contaNaResposta(contaId) };
  }
}
