import { HttpStatus } from '@nestjs/common';
import type { Trx } from '../../infra/banco/banco.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { numeroComoAntes, reaisComoAntes } from '../../infra/numeros/numeros.js';
import { slugificar } from '../equipe/slugs.js';

// O que as rotas públicas da P7 dividem: achar o perfil público pelo
// username, pelo uuid ou por um username antigo; o endereço canônico do
// perfil; e o formato das fichas na saída (= antigo, S:4183–4300).

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function profissionalNaoEncontrado(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Profissional não encontrado.', HttpStatus.NOT_FOUND);
}

export function clinicaNaoEncontrada(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Clínica não encontrada.', HttpStatus.NOT_FOUND);
}

/**
 * O endereço do perfil pensado para a busca local (caminhoPerfil, S:4578):
 * /fisioterapeuta-{cidade}/{username}; sem cidade, /fisioterapeuta/{username}.
 */
export function caminhoDoPerfil(f: { slug: string | null; cidade: string | null }): string {
  const cidade = slugificar(f.cidade);
  return cidade ? `/fisioterapeuta-${cidade}/${f.slug ?? ''}` : `/fisioterapeuta/${f.slug ?? ''}`;
}

/** O preço da página pública (precoExibido, S:4571): o valor da consulta, senão nada (a coluna antiga sumiu) */
export function precoExibido(valorConsulta: string | null): string {
  return valorConsulta === null ? '' : `${reaisComoAntes(valorConsulta)} por consulta`;
}

/** O CSV do cadastro como lista, sem os vazios (S:4211) */
export function listaDoCsv(texto: string | null): string[] {
  return (texto ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "Caruaru/PE" → "Caruaru - PE" (cidadeTitulo, S:4580) */
export function cidadeNoTitulo(cidade: string | null): string {
  return (cidade ?? '').trim().replace(/\s*\/\s*/, ' - ');
}

/** O texto cortado para a descrição (resumir, S:4583): espaços colapsados, sem cortar palavra */
export function resumir(texto: string | null | undefined, maximo = 155): string {
  const s = String(texto ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length <= maximo ? s : `${s.slice(0, maximo - 1).replace(/\s\S*$/, '')}…`;
}

export function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] ?? nome;
}

/** O perfil público achado (o essencial para as outras consultas) */
export interface PerfilAchado {
  id: string;
  slug: string | null;
  nome: string;
  clinica_id: string;
  usuario_id: string | null;
  cidade: string | null;
  /** Achado por um username antigo (o caminho pedido não é o atual) */
  peloAntigo: boolean;
}

/**
 * O perfil público pelo username ou pelo uuid (acharFisioPublico, S:4304),
 * no escopo público (a política `publico` de fisios: publicado, ativo, vivo,
 * de clínica no ar). Com `seguirAntigo`, um username antigo leva ao atual
 * (o QR e o cartão impressos continuam valendo).
 */
export async function acharPerfil(
  db: Trx,
  valor: string,
  opcoes: { seguirAntigo?: boolean } = {},
): Promise<PerfilAchado | null> {
  const procurado = valor.trim().toLowerCase();
  if (!procurado || procurado.length > 70) return null;
  const consulta = db.selectFrom('fisios').select(['id', 'slug', 'nome', 'clinica_id', 'usuario_id', 'cidade']);
  const achado = await (
    UUID.test(procurado)
      ? consulta.where((eb) => eb.or([eb('slug', '=', procurado), eb('id', '=', procurado)]))
      : consulta.where('slug', '=', procurado)
  ).executeTakeFirst();
  if (achado) return { ...achado, peloAntigo: false };
  if (!opcoes.seguirAntigo || !/^[a-z0-9-]{3,70}$/.test(procurado)) return null;
  const antigo = await db
    .selectFrom('fisio_slugs_antigos as a')
    .innerJoin('fisios as f', (j) => j.onRef('f.clinica_id', '=', 'a.clinica_id').onRef('f.id', '=', 'a.fisio_id'))
    .select(['f.id', 'f.slug', 'f.nome', 'f.clinica_id', 'f.usuario_id', 'f.cidade'])
    .where('a.slug', '=', procurado)
    .executeTakeFirst();
  return antigo ? { ...antigo, peloAntigo: true } : null;
}

/** As colunas da ficha no cartão do diretório (S:4194) */
export const COLUNAS_DO_CARTAO = [
  'f.id',
  'f.slug',
  'f.nome',
  'f.crefito',
  'f.esp',
  'f.cor',
  'f.especialidades',
  'f.domiciliar',
  'f.bairro',
  'f.cidade',
  'f.valor_consulta',
  'f.bio',
  'f.lat',
  'f.lng',
  'f.foto_chave',
] as const;

export interface LinhaDoCartao {
  id: string;
  slug: string | null;
  nome: string;
  crefito: string | null;
  esp: string | null;
  cor: string;
  especialidades: string | null;
  domiciliar: boolean;
  bairro: string | null;
  cidade: string | null;
  valor_consulta: string | null;
  bio: string | null;
  lat: string | null;
  lng: string | null;
  foto_chave: string | null;
}

/** A ficha no cartão (= antigo): o preço exibido, a URL canônica, as especialidades em lista, lat e lng em número */
export function cartaoDoPerfil(f: LinhaDoCartao, urlPublica: (chave: string) => string) {
  return {
    id: f.id,
    slug: f.slug,
    nome: f.nome,
    crefito: f.crefito,
    esp: f.esp,
    cor: f.cor,
    especialidades: listaDoCsv(f.especialidades),
    domiciliar: f.domiciliar,
    bairro: f.bairro,
    cidade: f.cidade,
    preco: precoExibido(f.valor_consulta),
    valor_consulta: numeroComoAntes(f.valor_consulta),
    bio: f.bio,
    lat: f.lat === null ? null : Number(f.lat),
    lng: f.lng === null ? null : Number(f.lng),
    tem_foto: f.foto_chave !== null,
    /** Novo: a foto no CDN (a tela de hoje usa /api/public/fisio-foto/:id) */
    foto_url: f.foto_chave ? urlPublica(f.foto_chave) : null,
    url: caminhoDoPerfil(f),
  };
}
