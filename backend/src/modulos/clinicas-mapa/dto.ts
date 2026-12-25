import { CampoEmail, CampoNome, CampoTelefone, CampoToken } from '../../infra/campos/campos.js';
import { CampoId, CampoLista, CampoTexto } from '../../infra/campos/valores.js';

// As entradas do diretório de clínicas, do claim e do CRM (o `main` do
// antigo), com as regras de campo de 0.2. Os filtros das listas são tolerantes
// como no `main` (o que não serve é ignorado); o que grava confere tudo.

export const STATUS_DO_MAPA = ['nova', 'claim_pendente', 'claimada', 'oculta'] as const;
/** O que o superadmin muda à mão: "claimada" só o cadastro faz (com a clínica que nasceu) */
export const STATUS_DO_ADMIN = ['nova', 'claim_pendente', 'oculta'] as const;
export const ETAPAS_DO_FUNIL = ['nova', 'contato', 'apresentacao', 'proposta', 'cliente', 'perdida'] as const;

/** GET /api/public/clinicas-mapa */
export class FiltroDoDiretorioDto {
  @CampoTexto('o estado', { maximo: 20 })
  uf?: string | null;

  @CampoTexto('a cidade', { maximo: 120 })
  cidade?: string | null;

  @CampoTexto('o tipo', { maximo: 20 })
  tipo?: string | null;

  @CampoTexto('a busca', { maximo: 80 })
  q?: string | null;

  @CampoTexto('a página', { maximo: 6 })
  pagina?: string | null;
}

/** GET /api/public/clinicas-mapa/filtros */
export class FiltroDasCidadesDto {
  @CampoTexto('o estado', { maximo: 20 })
  uf?: string | null;
}

/** POST /api/public/clinicas-mapa/:slug/claim */
export class ClaimDto {
  @CampoNome('o seu nome')
  nome!: string;

  @CampoEmail()
  email!: string;

  @CampoTelefone()
  telefone!: string;

  @CampoTexto('o seu papel na clínica', { maximo: 120, semMarcacao: true })
  cargo?: string | null;

  @CampoTexto('a observação', { maximo: 1000, variasLinhas: true })
  obs?: string | null;

  @CampoToken({ opcional: true })
  captcha?: string;
}

/** GET /api/admin/clinicas-mapa */
export class FiltroDoAdminDto {
  @CampoTexto('a situação', { maximo: 20 })
  status?: string | null;

  @CampoTexto('a busca', { maximo: 80 })
  q?: string | null;

  @CampoTexto('o limite', { maximo: 6 })
  limite?: string | null;
}

/** PUT /api/admin/clinicas-mapa/:id */
export class SituacaoDaFichaDto {
  @CampoLista('a situação', STATUS_DO_ADMIN, { obrigatorio: true })
  status!: string;
}

/** GET /api/admin/crm */
export class FiltroDoCrmDto {
  /** "1" = todas as fichas, inclusive as que não saíram de "nova" */
  @CampoTexto('o tudo', { maximo: 1 })
  tudo?: string | null;

  @CampoId('o responsável')
  responsavel?: string | null;

  @CampoTexto('a busca', { maximo: 80 })
  q?: string | null;
}

/** PUT /api/admin/crm/:id: ausente não muda; o responsável e a anotação aceitam null (limpa) */
export class AlteracaoDoFunilDto {
  @CampoLista('a etapa', ETAPAS_DO_FUNIL, { obrigatorioSePresente: true })
  funil?: string;

  @CampoId('o responsável')
  responsavel_id?: string | null;

  @CampoTexto('a anotação', { maximo: 2000, variasLinhas: true })
  obs?: string | null;
}
