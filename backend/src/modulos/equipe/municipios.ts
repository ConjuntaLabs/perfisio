import type { Trx } from '../../infra/banco/banco.js';
import { cidadeForaDaLista } from './erros.js';

// A cidade do profissional é um município do IBGE, gravada como "Cidade/UF"
// (normalizarCidade, S:1481–1501): a tela manda "Caruaru/PE", mas a pessoa
// pode ter digitado "caruaru - pe" ou "Caruaru, PE". A lista está na tabela
// municipios (a 0021).

const ACENTOS = /[̀-ͯ]/g;
const CIDADE_E_UF = /^(.*?)\s*[/,\-–]\s*([A-Za-z]{2})$/;

/** O nome para comparar: sem acento, sem maiúsculas, só letras e números separados por um espaço */
export function chaveDoMunicipio(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(ACENTOS, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** "Cidade/UF" do IBGE, ou 422 CIDADE_INVALIDA. */
export async function normalizarCidade(db: Trx, bruto: string): Promise<string> {
  const partes = CIDADE_E_UF.exec(bruto.trim());
  if (!partes?.[1] || !partes[2]) throw cidadeForaDaLista();
  const uf = partes[2].toUpperCase();
  const procurada = chaveDoMunicipio(partes[1]);
  const doEstado = await db.selectFrom('municipios').select('nome').where('uf', '=', uf).execute();
  const achada = doEstado.find((m) => chaveDoMunicipio(m.nome) === procurada);
  if (!achada) throw cidadeForaDaLista();
  return `${achada.nome}/${uf}`;
}
