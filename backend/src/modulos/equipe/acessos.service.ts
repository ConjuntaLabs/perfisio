import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { SessoesService } from '../../infra/acesso/sessoes.service.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService, type Papel } from '../../infra/contexto/contexto.js';
import { EmailService } from '../../infra/email/email.service.js';
import { links } from '../identidade/links.js';
import { exigirSenhaValida, hashSenha } from '../identidade/senhas.js';
import { TokensDeEmailService } from '../identidade/tokens-de-email.service.js';
import { CriacaoDeFicha } from './criacao-de-ficha.js';
import type { AcessoDto, CriarUsuarioDto } from './dto.js';
import {
  acessoDeGestor,
  atendeEmOutraClinica,
  contaProtegida,
  emailJaTemConta,
  fichaInvalida,
  fichaJaTemLogin,
  naoEncontrado,
  proprioAcesso,
} from './erros.js';

/** A conta da equipe achada pelo e-mail, em qualquer clínica (só o que as regras precisam) */
interface ContaExistente {
  id: string;
  verificada: boolean;
  superadmin: boolean;
  bloqueada: boolean;
}

/** A conta ligada a uma ficha, com o que decide se a clínica pode mexer nela (R4) */
interface ContaDaFicha {
  id: string;
  email: string;
  criado_por_clinica_id: string | null;
  ultimo_acesso_em: Date | null;
  superadmin: boolean;
  /** Gestor em alguma clínica */
  gestor: boolean;
  /** Tem vínculo ou ficha viva em outra clínica */
  em_outra_clinica: boolean;
}

export interface NovaConta {
  nome: string;
  email: string;
  senha: string | null;
  papel: Papel;
  /** A ficha desta clínica que passa a ser da pessoa (e do vínculo) */
  fichaId: string | null;
  /** Quem criou o vínculo: a clínica (o padrão) ou a plataforma (o admin, P5) */
  origem?: 'criado_pela_clinica' | 'plataforma';
}

/** GET /api/usuarios (= antigo L1 §3.3) */
export interface UsuarioDaClinica {
  id: string;
  nome: string;
  email: string;
  perfil: string;
  fisio_id: string | null;
  fisio_nome: string | null;
  ultimo_acesso: Date | null;
  criado_em: Date;
}

export interface AcessoNaResposta {
  criado: boolean;
  usuario_id: string | null;
  email: string;
  /** Nunca a senha (R22): a tela já ignora o campo nulo */
  senha: null;
  perfil: string;
  /** Saiu o e-mail de criar a senha: a conta nova sem senha, ou o e-mail trocado sem senha */
  convite_enviado: boolean;
}

// As cores da ficha criada junto com o acesso de fisioterapeuta (CORES_FISIO, S:1425)
const CORES = ['#0DA189', '#2D7DD2', '#7C5CBF', '#D9820B', '#C2456B'];

/**
 * Os acessos da equipe (docs/desenho.md, 4, P2, rotas 6, 7, 12 e 13): as
 * contas que a clínica cria, o vínculo de cada uma e quem pode mexer em
 * quê. Só o gestor, fora da impersonação; nunca a conta de outro gestor, nem
 * a de quem já entrou ou que outra clínica criou (R4). E-mail que já tem
 * conta não ganha outra: a pessoa vem pelo convite.
 */
@Injectable()
export class AcessosService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly tokens: TokensDeEmailService,
    private readonly email: EmailService,
    private readonly sessoes: SessoesService,
    private readonly criacao: CriacaoDeFicha,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** GET /api/usuarios: os vínculos da clínica, menos os que vieram por convite (aparecem como login_de_fora). */
  async listar(): Promise<UsuarioDaClinica[]> {
    return this.banco
      .db()
      .selectFrom('membros_clinica as m')
      .innerJoin('usuarios as u', 'u.id', 'm.usuario_id')
      .leftJoin('fisios as f', (j) => j.onRef('f.clinica_id', '=', 'm.clinica_id').onRef('f.id', '=', 'm.fisio_id'))
      .select([
        'u.id',
        'u.nome',
        'u.email',
        'm.papel as perfil',
        'm.fisio_id',
        'f.nome as fisio_nome',
        'u.ultimo_acesso_em as ultimo_acesso',
        'u.criado_em',
      ])
      .where('m.clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('m.origem', '<>', 'convite')
      .orderBy('m.criado_em')
      .orderBy('m.id')
      .limit(5_000)
      .execute();
  }

  /**
   * POST /api/usuarios: a conta nova, com o papel; o fisio sem ficha ganha
   * uma. O admin (P5) cria pela mesma regra, com a origem `plataforma`.
   */
  async criarUsuario(
    dto: CriarUsuarioDto,
    origem: 'criado_pela_clinica' | 'plataforma' = 'criado_pela_clinica',
  ): Promise<{
    id: string;
    nome: string;
    email: string;
    perfil: Papel;
    fisio_id: string | null;
    fisio_criado?: true;
  }> {
    const senha = dto.senha || null;
    if (senha) exigirSenhaValida(senha);
    let fichaId = dto.fisio_id ?? null;
    if (fichaId) await this.exigirFichaSemLogin(fichaId);
    if (await this.contaPorEmail(dto.email)) throw emailJaTemConta();
    let fichaCriada = false;
    if (!fichaId && dto.perfil === 'fisio') {
      fichaId = (
        await this.criacao.criar({ nome: dto.nome, cor: CORES[Math.floor(Math.random() * CORES.length)] ?? '#0DA189' })
      ).id;
      fichaCriada = true;
    }
    const { usuarioId } = await this.criarConta({
      nome: dto.nome,
      email: dto.email,
      senha,
      papel: dto.perfil,
      fichaId,
      origem,
    });
    return {
      id: usuarioId,
      nome: dto.nome,
      email: dto.email,
      perfil: dto.perfil,
      fisio_id: fichaId,
      ...(fichaCriada ? { fisio_criado: true as const } : {}),
    };
  }

  /**
   * A conta da equipe com este e-mail, em qualquer clínica. A leitura cruza
   * clínicas de propósito (o e-mail é único no sistema) e é estreita: uma
   * linha, pelo e-mail.
   */
  async contaPorEmail(email: string): Promise<ContaExistente | undefined> {
    const conta = await this.banco.lerComoPlataforma('conta-pelo-email', (db) =>
      db
        .selectFrom('usuarios')
        .select(['id', 'email_verificado_em', 'superadmin', 'bloqueado_em', 'excluido_em'])
        .where('email', '=', email)
        .executeTakeFirst(),
    );
    return conta
      ? {
          id: conta.id,
          verificada: conta.email_verificado_em !== null,
          superadmin: conta.superadmin,
          bloqueada: conta.bloqueado_em !== null || conta.excluido_em !== null,
        }
      : undefined;
  }

  /**
   * Cria a conta que a clínica cadastrou: o usuário (criado por ela, com ela
   * como clínica padrão), a ficha passa a ser da pessoa, e o vínculo com o
   * papel. Sem senha, o e-mail `criar_senha` (o link vale 7 dias e confirma
   * o e-mail). Com senha, a pessoa confirma o e-mail pelo aviso do painel.
   * O id nasce aqui: o insert com RETURNING não acharia a linha (a política
   * da_equipe só mostra quem já tem vínculo).
   */
  async criarConta(nova: NovaConta): Promise<{ usuarioId: string; conviteEnviado: boolean }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const usuarioId = randomUUID();
    await db
      .insertInto('usuarios')
      .values({
        id: usuarioId,
        nome: nova.nome,
        email: nova.email,
        senha_hash: nova.senha ? await hashSenha(nova.senha) : null,
        senha_alterada_em: nova.senha ? sql<Date>`now()` : null,
        criado_por_clinica_id: clinicaId,
        clinica_padrao_id: clinicaId,
      })
      .execute();
    if (nova.fichaId) {
      await db.updateTable('fisios').set({ usuario_id: usuarioId }).where('id', '=', nova.fichaId).execute();
    }
    await db
      .insertInto('membros_clinica')
      .values({
        clinica_id: clinicaId,
        usuario_id: usuarioId,
        papel: nova.papel,
        fisio_id: nova.fichaId,
        origem: nova.origem ?? 'criado_pela_clinica',
      })
      .execute();
    await this.auditoria.registrar({
      acao: 'usuario.criar',
      recurso: 'usuario',
      recursoId: usuarioId,
      detalhes: { papel: nova.papel, ficha_id: nova.fichaId, com_senha: nova.senha !== null },
    });
    await this.auditoria.registrar({
      acao: 'membro.criar',
      recurso: 'membro',
      recursoId: usuarioId,
      detalhes: { papel: nova.papel, ficha_id: nova.fichaId, origem: nova.origem ?? 'criado_pela_clinica' },
    });
    if (nova.senha) return { usuarioId, conviteEnviado: false };
    await this.mandarCriarSenha(usuarioId, nova.nome, nova.email);
    return { usuarioId, conviteEnviado: true };
  }

  /**
   * POST /api/fisios/:id/acesso. A ficha sem login ganha conta e vínculo
   * `fisio`. A ficha com login: o acesso que foi removido volta (o mesmo
   * e-mail); o e-mail e a senha só mudam na conta que esta clínica criou,
   * que nunca entrou e não é de gestor (R4; a política
   * credencial_de_quem_nunca_entrou também recusa).
   */
  async definirAcesso(fichaId: string, dto: AcessoDto): Promise<AcessoNaResposta> {
    const senha = dto.senha || null;
    if (senha) exigirSenhaValida(senha);
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const ficha = await db
      .selectFrom('fisios')
      .select(['id', 'nome', 'usuario_id'])
      .where('id', '=', fichaId)
      .where('clinica_id', '=', clinicaId)
      .where('excluido_em', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (!ficha) throw naoEncontrado();

    if (!ficha.usuario_id) {
      if (await this.contaPorEmail(dto.email)) throw emailJaTemConta();
      const { usuarioId, conviteEnviado } = await this.criarConta({
        nome: ficha.nome,
        email: dto.email,
        senha,
        papel: 'fisio',
        fichaId: ficha.id,
      });
      return {
        criado: true,
        usuario_id: usuarioId,
        email: dto.email,
        senha: null,
        perfil: 'fisio',
        convite_enviado: conviteEnviado,
      };
    }

    const conta = await this.contaDaFicha(ficha.usuario_id);
    if (conta.em_outra_clinica) throw atendeEmOutraClinica('mudar');
    const vinculo = await db
      .selectFrom('membros_clinica')
      .select(['id', 'papel', 'fisio_id'])
      .where('clinica_id', '=', clinicaId)
      .where('usuario_id', '=', conta.id)
      .executeTakeFirst();
    if (conta.gestor || conta.superadmin) throw contaProtegida();
    const mudaEmail = dto.email !== conta.email.toLowerCase();
    const podeMexer = conta.criado_por_clinica_id === clinicaId && conta.ultimo_acesso_em === null;
    if ((mudaEmail || senha) && !podeMexer) throw contaProtegida();

    let criado = false;
    if (!vinculo) {
      // O acesso que esta clínica removeu volta à mesma conta (a ficha guarda de quem é)
      await db
        .insertInto('membros_clinica')
        .values({
          clinica_id: clinicaId,
          usuario_id: conta.id,
          papel: 'fisio',
          fisio_id: ficha.id,
          origem: 'criado_pela_clinica',
        })
        .execute();
      await this.auditoria.registrar({
        acao: 'membro.criar',
        recurso: 'membro',
        recursoId: conta.id,
        detalhes: { papel: 'fisio', ficha_id: ficha.id, origem: 'acesso_restaurado' },
      });
      criado = true;
    }
    if (mudaEmail || senha) {
      if (mudaEmail && (await this.contaPorEmail(dto.email))) throw emailJaTemConta();
      const alterada = await db
        .updateTable('usuarios')
        .set({
          ...(mudaEmail ? { email: dto.email, email_verificado_em: null } : {}),
          ...(senha ? { senha_hash: await hashSenha(senha), senha_alterada_em: sql<Date>`now()` } : {}),
        })
        .where('id', '=', conta.id)
        .executeTakeFirst();
      // A política do banco é a segunda barreira: zero linhas = ela recusou
      if (alterada.numUpdatedRows !== 1n) throw contaProtegida();
      if (mudaEmail) {
        await this.auditoria.registrar({ acao: 'usuario.email_alterado', recurso: 'usuario', recursoId: conta.id });
      }
      if (senha) {
        await this.auditoria.registrar({
          acao: 'usuario.senha_definida',
          recurso: 'usuario',
          recursoId: conta.id,
          detalhes: { via: 'clinica' },
        });
      } else {
        // O e-mail novo recebe o link de criar a senha; o do e-mail antigo morre
        await this.mandarCriarSenha(conta.id, ficha.nome, dto.email);
      }
    }
    return {
      criado,
      usuario_id: conta.id,
      email: dto.email,
      senha: null,
      perfil: vinculo?.papel ?? 'fisio',
      // O link só sai quando o e-mail muda sem senha (o bloco acima)
      convite_enviado: mudaEmail && !senha,
    };
  }

  /**
   * DELETE /api/fisios/:id/acesso: apaga o vínculo que aponta a ficha. Nunca
   * o próprio, nunca o de um gestor, nem o de quem atende em outra clínica
   * (S:1552–1566). A ficha continua da pessoa. Se a conta ficou sem vínculo
   * nenhum, as sessões dela caem (R1).
   */
  async removerAcesso(fichaId: string): Promise<{ ok: true; removido: boolean }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const ficha = await db
      .selectFrom('fisios')
      .select('id')
      .where('id', '=', fichaId)
      .where('clinica_id', '=', clinicaId)
      .where('excluido_em', 'is', null)
      .executeTakeFirst();
    if (!ficha) throw naoEncontrado();
    const vinculo = await db
      .selectFrom('membros_clinica')
      .select(['id', 'usuario_id', 'papel'])
      .where('clinica_id', '=', clinicaId)
      .where('fisio_id', '=', ficha.id)
      .executeTakeFirst();
    if (!vinculo) return { ok: true, removido: false };
    if (vinculo.usuario_id === this.contexto.usuarioObrigatorio()) throw proprioAcesso();
    if (vinculo.papel === 'gestor') throw acessoDeGestor();
    if ((await this.contaDaFicha(vinculo.usuario_id)).em_outra_clinica) throw atendeEmOutraClinica('remover');
    await db.deleteFrom('membros_clinica').where('id', '=', vinculo.id).execute();
    const revogadas = await this.sessoes.aoRemoverAcesso(vinculo.usuario_id);
    await this.auditoria.registrar({
      acao: 'membro.remover',
      recurso: 'membro',
      recursoId: vinculo.usuario_id,
      detalhes: { ficha_id: ficha.id, papel: vinculo.papel, sessoes_revogadas: revogadas },
    });
    return { ok: true, removido: true };
  }

  /** O fisio_id de POST /api/usuarios: uma ficha viva desta clínica, ainda sem login. */
  private async exigirFichaSemLogin(fichaId: string): Promise<void> {
    const db = this.banco.db();
    const ficha = await db
      .selectFrom('fisios')
      .select(['id', 'usuario_id'])
      .where('id', '=', fichaId)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('excluido_em', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (!ficha) throw fichaInvalida();
    const vinculo = await db
      .selectFrom('membros_clinica')
      .select('id')
      .where('fisio_id', '=', fichaId)
      .executeTakeFirst();
    if (ficha.usuario_id || vinculo) throw fichaJaTemLogin();
  }

  /**
   * A conta ligada a uma ficha desta clínica, com o que decide o que a
   * clínica pode fazer com ela. Cruza clínicas de propósito (a conta pode
   * estar em outras) e é estreita: uma conta.
   */
  private async contaDaFicha(usuarioId: string): Promise<ContaDaFicha> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    return this.banco.lerComoPlataforma('conta-da-ficha', async (db) => {
      const conta = await db
        .selectFrom('usuarios')
        .select(['id', 'email', 'criado_por_clinica_id', 'ultimo_acesso_em', 'superadmin'])
        .where('id', '=', usuarioId)
        .executeTakeFirstOrThrow();
      const gestor = await db
        .selectFrom('membros_clinica')
        .select('id')
        .where('usuario_id', '=', usuarioId)
        .where('papel', '=', 'gestor')
        .executeTakeFirst();
      const vinculoFora = await db
        .selectFrom('membros_clinica')
        .select('id')
        .where('usuario_id', '=', usuarioId)
        .where('clinica_id', '<>', clinicaId)
        .executeTakeFirst();
      const fichaFora = await db
        .selectFrom('fisios')
        .select('id')
        .where('usuario_id', '=', usuarioId)
        .where('clinica_id', '<>', clinicaId)
        .where('excluido_em', 'is', null)
        .executeTakeFirst();
      return {
        ...conta,
        gestor: gestor !== undefined,
        em_outra_clinica: vinculoFora !== undefined || fichaFora !== undefined,
      };
    });
  }

  /**
   * O link de criar a senha (7 dias), do APP_URL. O token é de outra conta:
   * a emissão grava no escopo da plataforma (a política `propria` só deixa
   * cada conta emitir os seus), dentro da transação da requisição.
   */
  private async mandarCriarSenha(usuarioId: string, nome: string, email: string): Promise<void> {
    const token = await this.banco.lerComoPlataforma('criar-senha', () =>
      this.tokens.emitir({ tipo: 'staff', usuarioId }, 'criar_senha'),
    );
    await this.email.enviarModelo('criar_senha', email, {
      Nome: nome,
      ConfirmationURL: links.novaSenhaDaEquipe(this.config, token),
    });
  }
}
