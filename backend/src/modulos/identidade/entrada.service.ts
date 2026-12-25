import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { clinicaDesativada } from '../../infra/acesso/erros.js';
import { lerAcessoAClinica, SessoesService } from '../../infra/acesso/sessoes.service.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { EmailService } from '../../infra/email/email.service.js';
import { Ganchos } from '../../infra/ganchos/ganchos.js';
import { credenciaisDaEquipe } from './credenciais.js';
import type { CadastroDto, EntrarDto, GoogleDto } from './dto.js';
import {
  captchaInvalido,
  contaBloqueada,
  credenciaisInvalidas,
  emailEmUso,
  fichaExcluida,
  semClinica,
  useASenha,
} from './erros.js';
import { nomeDoGoogle, VerificadorDoGoogle } from './google.js';
import { LIMITES, LimitesDaIdentidade } from './limites.js';
import { links } from './links.js';
import { conferirSenha, exigirSenhaValida, hashSenha } from './senhas.js';
import { TokensDeEmailService } from './tokens-de-email.service.js';

/** De onde veio o pedido de entrada (vai para a linha da sessão) */
export interface Origem {
  ip?: string;
  agente?: string;
}

/** O `usuario` das respostas de entrada (= antigo L1 §3.2, mais fisio_id e superadmin) */
export interface UsuarioNaResposta {
  id: string;
  clinica_id: string | null;
  nome: string;
  email: string;
  perfil: string;
  fisio_id: string | null;
  clinica_nome: string | null;
  superadmin: boolean;
  email_verificado: boolean;
}

export interface RespostaDeEntrada {
  token: string;
  usuario: UsuarioNaResposta;
}

export interface NovaClinica {
  clinica: string;
  nome: string;
  email: string;
  senhaHash: string | null;
  googleSub: string | null;
  verificado: boolean;
  origem: 'cadastro' | 'plataforma';
  /** De quem veio a clínica (P6): o ?ref do cadastro, e o e-mail para achar a conversa marcada */
  indicacao?: { email: string; ref: string | null };
  /** O código do claim do diretório (P7): a ficha de /clinicas que a clínica nova assume */
  claim?: string | null;
}

export interface ClinicaCriada {
  clinicaId: string;
  usuarioId: string;
  fichaId: string;
}

/** O nome da clínica de quem entra pelo Google sem dizer qual: "Clínica de {nome}", na regra `nome` */
function clinicaDe(nome: string): string {
  return `Clínica de ${nome}`.slice(0, 120).trim();
}

/**
 * A entrada da equipe: o cadastro da clínica, o login por senha e pelo
 * Google e a saída (docs/desenho.md, 4, P1, rotas 1–3 e 10).
 */
@Injectable()
export class EntradaService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly sessoes: SessoesService,
    private readonly tokens: TokensDeEmailService,
    private readonly email: EmailService,
    private readonly auditoria: AuditoriaService,
    private readonly ganchos: Ganchos,
    private readonly captcha: Captcha,
    private readonly verificadorDoGoogle: VerificadorDoGoogle,
    private readonly limites: LimitesDaIdentidade,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** POST /api/auth/register: a clínica, a conta do gestor, a ficha e o vínculo, já com a sessão. */
  async cadastrar(
    dto: CadastroDto,
    origem: Origem,
  ): Promise<RespostaDeEntrada & { verificacao: { enviado: boolean; para: string } }> {
    await this.limites.exigir(`cadastro:ip:${origem.ip ?? '-'}`, LIMITES.cadastroPorIp);
    if (!(await this.captcha.verificar(dto.captcha, origem.ip))) throw captchaInvalido();
    exigirSenhaValida(dto.senha);
    if (await credenciaisDaEquipe(this.banco.db(), dto.email)) throw emailEmUso();

    const criada = await this.criarClinicaComGestor({
      clinica: dto.clinica,
      nome: dto.nome,
      email: dto.email,
      senhaHash: await hashSenha(dto.senha),
      googleSub: null,
      verificado: false,
      origem: 'cadastro',
      indicacao: { email: dto.email, ref: dto.ref ?? null },
      claim: dto.claim ?? null,
    });
    const resposta = await this.abrirSessao(criada.usuarioId, 'cadastro', origem);
    const token = await this.tokens.emitir({ tipo: 'staff', usuarioId: criada.usuarioId }, 'confirmar_email');
    await this.email.enviarModelo('confirmar_email', dto.email, {
      Nome: dto.nome,
      ConfirmationURL: links.verificarEmailDaEquipe(this.config, token),
    });
    return { ...resposta, verificacao: { enviado: true, para: dto.email } };
  }

  /**
   * POST /api/auth/login. A rota é @SemTransacao: a falha vai para a
   * auditoria numa transação própria (a da requisição seria desfeita pelo
   * erro), sem que a requisição segure outra conexão do pool enquanto isso;
   * só o login que deu certo abre a transação.
   */
  async entrar(dto: EntrarDto, origem: Origem): Promise<RespostaDeEntrada> {
    await this.limites.exigir(`entrar:ip:${origem.ip ?? '-'}`, LIMITES.entrarPorIp);
    await this.limites.exigir(`entrar:email:${dto.email}`, LIMITES.entrarPorEmail);
    const credenciais = await credenciaisDaEquipe(this.banco.conexaoAtual(), dto.email);
    // Sem conta, a conferência custa o mesmo (o hash de disfarce): o tempo não diz quem tem conta
    const { confere, precisaRegravar } = await conferirSenha(dto.senha, credenciais?.senha_hash);
    if (!credenciais || !confere) {
      await this.auditoria.registrarForaDaTransacao({
        acao: 'sessao.entrar_falhou',
        recurso: 'sessao',
        ...(credenciais ? { usuarioId: credenciais.id } : {}),
        detalhes: { motivo: 'credenciais' },
      });
      throw credenciaisInvalidas();
    }
    if (credenciais.bloqueado || credenciais.excluido) {
      await this.auditoria.registrarForaDaTransacao({
        acao: 'sessao.entrar_falhou',
        recurso: 'sessao',
        usuarioId: credenciais.id,
        detalhes: { motivo: 'bloqueada' },
      });
      throw contaBloqueada();
    }
    return this.banco.transacao(() =>
      this.abrirSessao(credenciais.id, 'senha', origem, precisaRegravar ? dto.senha : undefined),
    );
  }

  /**
   * POST /api/auth/google: entra (conta ligada ao Google ou achada pelo
   * e-mail) ou cria a clínica, já verificada. A conta achada pelo e-mail sem
   * verificação perde a senha e as sessões (o pré-sequestro, R23).
   */
  async google(dto: GoogleDto, origem: Origem): Promise<RespostaDeEntrada & { novo: boolean }> {
    await this.limites.exigir(`google:ip:${origem.ip ?? '-'}`, LIMITES.googlePorIp);
    const identidade = await this.verificadorDoGoogle.verificar(dto.credential);
    const credenciais = await credenciaisDaEquipe(this.banco.db(), identidade.email, identidade.sub);

    if (credenciais) {
      // O superadmin entra só pela senha (R14)
      if (credenciais.superadmin) throw useASenha();
      if (credenciais.bloqueado || credenciais.excluido) throw contaBloqueada();
      await this.banco.atualizarContexto({ usuarioId: credenciais.id, tipoConta: 'staff' });
      if (credenciais.google_sub !== identidade.sub) {
        await this.ligarAoGoogle(credenciais.id, identidade.sub, identidade.email, credenciais.email_verificado);
      }
      return { novo: false, ...(await this.abrirSessao(credenciais.id, 'google', origem)) };
    }

    const nome = nomeDoGoogle(identidade);
    const criada = await this.criarClinicaComGestor({
      clinica: dto.clinica || clinicaDe(nome),
      nome,
      email: identidade.email,
      senhaHash: null,
      googleSub: identidade.sub,
      verificado: true,
      origem: 'cadastro',
      indicacao: { email: identidade.email, ref: dto.ref ?? null },
      claim: dto.claim ?? null,
    });
    return { novo: true, ...(await this.abrirSessao(criada.usuarioId, 'google', origem)) };
  }

  /** POST /api/auth/sair: a sessão atual, ou todas; na impersonação, só ela, encerrada na trilha. */
  async sair(todas: boolean): Promise<{ ok: true }> {
    const { usuarioId, sessaoId, impersonacao, clinicaId } = this.contexto.atual();
    if (!usuarioId || !sessaoId) throw new Error('sair sem a sessão no contexto');
    if (impersonacao) {
      await this.sessoes.revogar(sessaoId, 'impersonacao_encerrada');
      await this.auditoria.registrar({
        acao: 'impersonacao.encerrar',
        recurso: 'sessao',
        recursoId: sessaoId,
        ...(clinicaId ? { clinicaId } : {}),
        detalhes: { motivo: 'saiu' },
      });
      return { ok: true };
    }
    if (todas) await this.sessoes.revogarAsMinhas({ tipo: 'staff', usuarioId }, 'saiu');
    else await this.sessoes.revogar(sessaoId, 'saiu');
    await this.auditoria.registrar({
      acao: 'sessao.sair',
      recurso: 'sessao',
      recursoId: sessaoId,
      detalhes: { todas },
    });
    return { ok: true };
  }

  /**
   * Cria a clínica, a conta do gestor (com a clínica padrão), a ficha dele e
   * o vínculo `gestor`, no escopo da plataforma (cria um tenant), e dispara o
   * gancho `clinica-criada` (os slugs da P2, os pacotes da P4) na mesma
   * transação. O contexto volta ao escopo de antes.
   */
  async criarClinicaComGestor(nova: NovaClinica): Promise<ClinicaCriada> {
    const escopoAntes = this.contexto.atual().escopo;
    if (escopoAntes !== 'plataforma') await this.banco.atualizarContexto({ escopo: 'plataforma' });
    const db = this.banco.db();
    const clinica = await db
      .insertInto('clinicas')
      .values({ nome: nova.clinica, email: nova.email })
      .returning('id')
      .executeTakeFirstOrThrow();
    const usuario = await db
      .insertInto('usuarios')
      .values({
        nome: nova.nome,
        email: nova.email,
        senha_hash: nova.senhaHash,
        google_sub: nova.googleSub,
        email_verificado_em: nova.verificado ? sql<Date>`now()` : null,
        clinica_padrao_id: clinica.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const ficha = await db
      .insertInto('fisios')
      .values({ clinica_id: clinica.id, usuario_id: usuario.id, nome: nova.nome, cor: '#0DA189' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('membros_clinica')
      .values({
        clinica_id: clinica.id,
        usuario_id: usuario.id,
        papel: 'gestor',
        fisio_id: ficha.id,
        origem: nova.origem,
      })
      .execute();
    const criada = { clinicaId: clinica.id, usuarioId: usuario.id, fichaId: ficha.id };
    await this.auditoria.registrar({
      acao: 'clinica.criar',
      recurso: 'clinica',
      recursoId: clinica.id,
      clinicaId: clinica.id,
      // No cadastro ainda não há ninguém no contexto: o autor é o gestor que nasceu
      ...(this.contexto.atual().usuarioId ? {} : { usuarioId: usuario.id }),
      detalhes: { origem: nova.origem, ficha_id: ficha.id, usuario_id: usuario.id },
    });
    await this.ganchos.disparar('clinica-criada', {
      ...criada,
      ...(nova.indicacao ? { indicacao: nova.indicacao } : {}),
      ...(nova.claim ? { claim: nova.claim } : {}),
    });
    if (nova.verificado) {
      await this.ganchos.disparar('conta-staff-verificada', { usuarioId: usuario.id, email: nova.email });
    }
    if (escopoAntes !== 'plataforma') await this.banco.atualizarContexto({ escopo: escopoAntes });
    return criada;
  }

  /**
   * A conta achada pelo e-mail passa a entrar também pelo Google. Se o e-mail
   * nunca foi verificado, quem a cadastrou com senha pode não ser o dono do
   * e-mail (o pré-sequestro, R23): a senha deixa de valer e as sessões caem.
   */
  private async ligarAoGoogle(usuarioId: string, sub: string, email: string, verificado: boolean): Promise<void> {
    const db = this.banco.db();
    if (verificado) {
      await db.updateTable('usuarios').set({ google_sub: sub }).where('id', '=', usuarioId).execute();
      return;
    }
    await db
      .updateTable('usuarios')
      .set({ google_sub: sub, senha_hash: null, email_verificado_em: sql<Date>`now()` })
      .where('id', '=', usuarioId)
      .execute();
    const revogadas = await this.sessoes.revogarAsMinhas({ tipo: 'staff', usuarioId }, 'senha_redefinida');
    await this.auditoria.registrar({
      acao: 'usuario.senha_definida',
      recurso: 'usuario',
      recursoId: usuarioId,
      detalhes: { via: 'google_sem_verificacao', senha_apagada: true, sessoes_revogadas: revogadas },
    });
    await this.ganchos.disparar('conta-staff-verificada', { usuarioId, email });
  }

  /**
   * Abre a sessão de quem provou quem é: a conta entra no contexto, a clínica
   * padrão é conferida (o superadmin não tem), e a resposta leva o perfil e a
   * ficha do vínculo nela.
   */
  private async abrirSessao(
    usuarioId: string,
    metodo: 'senha' | 'google' | 'cadastro',
    origem: Origem,
    regravarSenha?: string,
  ): Promise<RespostaDeEntrada> {
    await this.banco.atualizarContexto({ usuarioId, tipoConta: 'staff' });
    const db = this.banco.db();
    const eu = await db
      .selectFrom('usuarios')
      .select(['id', 'nome', 'email', 'superadmin', 'email_verificado_em'])
      .where('id', '=', usuarioId)
      .executeTakeFirstOrThrow();

    let usuario: UsuarioNaResposta = {
      id: eu.id,
      clinica_id: null,
      nome: eu.nome,
      email: eu.email,
      perfil: 'superadmin',
      fisio_id: null,
      clinica_nome: null,
      superadmin: eu.superadmin,
      email_verificado: eu.email_verificado_em !== null,
    };
    if (!eu.superadmin) {
      const acesso = await lerAcessoAClinica(db, usuarioId, null);
      if (!acesso) throw semClinica();
      if (acesso.excluida || !acesso.ativa) throw clinicaDesativada();
      if (acesso.papel === 'fisio' && acesso.fichaExcluida) throw fichaExcluida();
      await this.banco.atualizarContexto({
        clinicaId: acesso.clinicaId,
        papel: acesso.papel,
        fisioId: acesso.fisioId ?? undefined,
      });
      usuario = {
        ...usuario,
        clinica_id: acesso.clinicaId,
        perfil: acesso.papel,
        fisio_id: acesso.fisioId,
        clinica_nome: acesso.clinicaNome,
      };
    }

    const sessao = await this.sessoes.criar({ tipo: 'staff', usuarioId }, origem);
    await this.banco.atualizarContexto({ sessaoId: sessao.sessaoId });
    await db
      .updateTable('usuarios')
      .set({
        ultimo_acesso_em: sql<Date>`now()`,
        ...(regravarSenha ? { senha_hash: await hashSenha(regravarSenha) } : {}),
      })
      .where('id', '=', usuarioId)
      .execute();
    await this.auditoria.registrar({
      acao: 'sessao.entrar',
      recurso: 'sessao',
      recursoId: sessao.sessaoId,
      detalhes: { metodo },
    });
    return { token: sessao.token, usuario };
  }
}
