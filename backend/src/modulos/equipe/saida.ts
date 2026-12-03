import type { Selectable } from 'kysely';
import type { Fisios } from '../../infra/banco/tipos.gerados.js';
import { numeroComoAntes, reaisComoAntes } from '../../infra/numeros/numeros.js';

// A ficha na saída: as colunas do CRUD antigo (SELECT_COLS.fisios, S:3724,
// sem bytea), mais as da Equipe que cruzam clínicas (vinculoFisioSQL,
// S:840) e a URL da foto no CDN. O `numeric` sai em texto, como o `pg` do
// antigo (0.3).

/** As colunas que a saída lê de `fisios` */
export const COLUNAS_DA_FICHA = [
  'id',
  'clinica_id',
  'usuario_id',
  'slug',
  'nome',
  'crefito',
  'esp',
  'cor',
  'comissao',
  'ativo',
  'publico',
  'especialidades',
  'domiciliar',
  'bairro',
  'cidade',
  'lat',
  'lng',
  'valor_consulta',
  'bio',
  'whatsapp',
  'tratamentos',
  'regioes',
  'instagram',
  'foto_chave',
  'foto_tipo',
  'carrega_perfil',
  'criado_em',
] as const satisfies ReadonlyArray<keyof Fisios>;

export type LinhaDaFicha = Pick<Selectable<Fisios>, (typeof COLUNAS_DA_FICHA)[number]>;

/** As colunas da Equipe (app.vinculos_das_fichas) */
export interface VinculosDaFicha {
  fisio_id: string;
  outras_clinicas: number;
  ficha_do_perfil: boolean;
  clinica_do_perfil: string | null;
  login_de_fora: string | null;
}

export interface FichaNaResposta {
  id: string;
  clinica_id: string;
  slug: string | null;
  nome: string;
  crefito: string | null;
  esp: string | null;
  cor: string;
  /** Nula para o fisio nas fichas dos colegas (R13) */
  comissao: string | null;
  ativo: boolean;
  publico: boolean;
  especialidades: string | null;
  domiciliar: boolean;
  bairro: string | null;
  cidade: string | null;
  lat: string | null;
  lng: string | null;
  /** A coluna antiga não existe: o preço que a página pública mostrava (precoExibido, S:4573) */
  preco: string;
  valor_consulta: string | null;
  bio: string | null;
  whatsapp: string | null;
  tratamentos: string | null;
  regioes: string | null;
  instagram: string | null;
  tem_foto: boolean;
  foto_mime: string | null;
  /** Novo: a foto no CDN (a tela de hoje usa /api/public/fisio-foto/:id) */
  foto_url: string | null;
  criado_em: Date;
  outras_clinicas: number;
  ficha_do_perfil: boolean;
  clinica_do_perfil: string | null;
  /** Só para o gestor e a recepção (como o antigo, que nem mandava a chave ao fisio) */
  login_de_fora?: string | null;
}

export interface OpcoesDaSaida {
  /** A URL pública de uma chave do balde público */
  urlPublica: (chave: string) => string;
  vinculos?: VinculosDaFicha;
  /** A comissão sai nula (o fisio vendo a ficha de um colega) */
  semComissao?: boolean;
  /** O papel lê o login de fora (gestor, recepção) */
  comLoginDeFora?: boolean;
}

export function fichaNaResposta(f: LinhaDaFicha, opcoes: OpcoesDaSaida): FichaNaResposta {
  const v = opcoes.vinculos;
  return {
    id: f.id,
    clinica_id: f.clinica_id,
    slug: f.slug,
    nome: f.nome,
    crefito: f.crefito,
    esp: f.esp,
    cor: f.cor,
    comissao: opcoes.semComissao ? null : numeroComoAntes(f.comissao),
    ativo: f.ativo,
    publico: f.publico,
    especialidades: f.especialidades,
    domiciliar: f.domiciliar,
    bairro: f.bairro,
    cidade: f.cidade,
    lat: numeroComoAntes(f.lat),
    lng: numeroComoAntes(f.lng),
    preco: f.valor_consulta === null ? '' : `${reaisComoAntes(f.valor_consulta)} por consulta`,
    valor_consulta: numeroComoAntes(f.valor_consulta),
    bio: f.bio,
    whatsapp: f.whatsapp,
    tratamentos: f.tratamentos,
    regioes: f.regioes,
    instagram: f.instagram,
    tem_foto: f.foto_chave !== null,
    foto_mime: f.foto_tipo,
    foto_url: f.foto_chave ? opcoes.urlPublica(f.foto_chave) : null,
    criado_em: f.criado_em,
    outras_clinicas: v?.outras_clinicas ?? 0,
    ficha_do_perfil: v?.ficha_do_perfil ?? f.carrega_perfil,
    clinica_do_perfil: v?.clinica_do_perfil ?? null,
    ...(opcoes.comLoginDeFora ? { login_de_fora: v?.login_de_fora ?? null } : {}),
  };
}
