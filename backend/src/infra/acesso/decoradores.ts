import { SetMetadata } from '@nestjs/common';
import type { Papel, TipoConta } from '../contexto/contexto.js';

/** A regra de acesso de cada rota: uma só, lida pelo AcessoGuard (docs/desenho.md, 3.1). */
export const ACESSO = 'acesso:regra';
export const SEM_IMPERSONACAO = 'acesso:sem-impersonacao';
export const PLANO = 'acesso:plano';

/** Os add-ons da clínica (clinicas.plano_social, plano_cursos), que a P5 mantém pela Stripe e pelo superadmin */
export type PlanoDaClinica = 'social' | 'cursos';

export type RegraDeAcesso =
  /** Sem login; `escopoPublico`: a transação roda no escopo 'publico' */
  | { tipo: 'publico'; escopoPublico: boolean }
  /** Qualquer um; com um Bearer válido do tipo, a sessão entra no contexto */
  | { tipo: 'sessao-opcional'; conta: TipoConta }
  /** Sessão de conta de paciente, aluno ou candidato */
  | { tipo: 'conta'; verificada: boolean }
  /** Sessão da equipe; a clínica entra no contexto quando o X-Clinica (ou a padrão) vale */
  | { tipo: 'usuario' }
  /** Sessão da equipe com vínculo na clínica ativa; papéis vazios = qualquer um */
  | { tipo: 'clinica'; papeis: Papel[] }
  /** O superadmin, no escopo 'plataforma' */
  | { tipo: 'plataforma' };

/**
 * Rota sem login (saúde, cadastro, entrar, link de e-mail). Sem um decorador
 * de acesso, toda rota responde 401: o padrão é fechado.
 */
export const Publico = () => SetMetadata(ACESSO, { tipo: 'publico', escopoPublico: false } satisfies RegraDeAcesso);

/**
 * Rota sem login que lê dado das clínicas (o diretório, o perfil público). A
 * transação roda no escopo 'publico': o banco só entrega o que as políticas
 * públicas liberam (perfil publicado, clínica ativa).
 */
export const DoPublico = () => SetMetadata(ACESSO, { tipo: 'publico', escopoPublico: true } satisfies RegraDeAcesso);

/**
 * Rota aberta que reconhece quem está logado: com um Bearer válido do tipo,
 * a sessão entra no contexto; um token inválido, vencido ou de outro tipo
 * vale como visitante (o antigo, S:2682).
 */
export const SessaoOpcional = (conta: TipoConta) =>
  SetMetadata(ACESSO, { tipo: 'sessao-opcional', conta } satisfies RegraDeAcesso);

/**
 * Rota da conta de paciente, aluno ou candidato: só a sessão `conta` passa, e
 * ela não passa em nenhuma outra rota. Com `verificada`, só com o e-mail
 * verificado (403 EMAIL_NAO_VERIFICADO).
 */
export const DaConta = (opcoes: { verificada?: boolean } = {}) =>
  SetMetadata(ACESSO, { tipo: 'conta', verificada: opcoes.verificada ?? false } satisfies RegraDeAcesso);

/**
 * Rota da própria conta da equipe (o /api/me, a senha, sair). Vale com a
 * sessão de impersonação. Com o X-Clinica (ou a clínica padrão) válido, a
 * clínica também entra no contexto, como no @DaClinica.
 */
export const DoUsuario = () => SetMetadata(ACESSO, { tipo: 'usuario' } satisfies RegraDeAcesso);

/**
 * Rota de dado de clínica: sessão da equipe com vínculo na clínica ativa (o
 * X-Clinica, ou a padrão), clínica ativa e não excluída e, para o fisio, a
 * ficha viva. Com papéis, só eles passam (lista de permitidos).
 */
export const DaClinica = (...papeis: Papel[]) =>
  SetMetadata(ACESSO, { tipo: 'clinica', papeis } satisfies RegraDeAcesso);

/**
 * Rota do superadmin (/api/admin/*): a flag é lida no banco a cada
 * requisição, fora de impersonação, e a transação roda no escopo da
 * plataforma.
 */
export const DaPlataforma = () => SetMetadata(ACESSO, { tipo: 'plataforma' } satisfies RegraDeAcesso);

/**
 * Junto com @DaClinica ou @DoUsuario: a sessão de impersonação recebe 403
 * NAO_NA_IMPERSONACAO (trocar senha, mexer em acesso, assinatura).
 */
export const SemImpersonacao = () => SetMetadata(SEM_IMPERSONACAO, true);

/**
 * Junto com @DaClinica: a clínica ativa precisa ter o add-on contratado
 * (lido a cada requisição, em app.acesso_a_clinica). Sem ele, 403
 * `sem_plano_cursos` (o código que o front compara literalmente) ou
 * `SEM_PLANO_SOCIAL`. Para as rotas dos cursos (P6).
 */
export const ComPlano = (plano: PlanoDaClinica) => SetMetadata(PLANO, plano);
