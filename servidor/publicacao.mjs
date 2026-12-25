// ============================================================
// A lista de publicação: o que o `front` serve do repositório (L2-1).
//
// O servidor antigo fazia `express.static(server/..)` e servia o repositório
// inteiro: `/server/server.js`, `/package.json`, `/node_modules/**`. Aqui é
// o contrário: só sai o que esta lista nomeia, e mais nada.
//
// Como a lista é aplicada:
//   1. na subida, `listarPublicados()` percorre SÓ as pastas que a lista cita
//      (a raiz, `app/`, `admin/`, `assets/`), sem seguir link simbólico, e
//      guarda num Set o caminho relativo de cada arquivo que passa em
//      `publicado()`;
//   2. a cada pedido, o arquivo só é servido se o caminho decodificado for
//      um item EXATO desse Set (maiúscula conta). O caminho do pedido nunca
//      vira caminho de disco por concatenação: `..`, `%2e`, `%2f`, `\`,
//      `%00` e maiúscula não têm como chegar a um arquivo fora da lista.
//
// Página nova na raiz entra em PAGINAS_DA_RAIZ; o resto de `app/*.html` e
// de `assets/**` entra sozinho.
// ============================================================

import fs from 'node:fs';
import path from 'node:path';
import { SLUGS_DOS_POSTS } from './blog.mjs';

/** As páginas da raiz, sem o `.html` (desenho §4.7.2) */
export const PAGINAS_DA_RAIZ = [
  'index', 'login', 'cadastro', 'verificar-email', 'planos', 'cursos', 'curso', 'vagas', 'vaga',
  'inscricao', 'candidatura', 'loja', 'produto', 'fisio', 'perfil-curto',
  'clinica', 'cidade', 'blog', 'site-para-fisioterapeutas', ...SLUGS_DOS_POSTS,
  // as do `main`: a apresentação ao vivo (era fale-com-a-mari), o diretório de clínicas e o painel de quem apresenta
  'apresentacao', 'clinicas', 'clinica-mapa', 'meus-resultados',
  // as novas do desenho §8.1, item 9
  'nova-senha', 'descadastro',
];

/** As páginas da lista que ainda não existem no repositório (o teste aceita a falta só destas) */
export const PAGINAS_A_CRIAR = [];

/** O tipo de cada extensão publicada. Extensão fora daqui não é servida */
export const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.vtt': 'text/vtt; charset=utf-8',
  '.pdf': 'application/pdf',
};

/** Pastas que nunca saem, em qualquer profundidade */
const PASTAS_PROIBIDAS = new Set(['server', 'servidor', 'backend', 'docs', 'node_modules']);

/** Nomes de arquivo que nunca saem, em qualquer pasta */
const NOMES_PROIBIDOS = [/^package.*\.json$/i, /^dockerfile/i, /\.md$/i, /\.map$/i];

const RAIZ_PUBLICADA = new Set(PAGINAS_DA_RAIZ.map(p => `${p}.html`));

/** O segmento de caminho é seguro: não vazio, sem `.` no começo, sem barra invertida e sem NUL */
export function segmentoSeguro(seg) {
  return typeof seg === 'string' && seg.length > 0 && !seg.startsWith('.')
    && !seg.includes('\\') && !seg.includes('\0') && !seg.includes('/');
}

/** O tipo do arquivo pela extensão (minúscula), ou null */
export function tipoDe(rel) {
  return TIPOS[path.posix.extname(rel).toLowerCase()] ?? null;
}

/**
 * O caminho relativo (`assets/js/api.js`, sem barra no começo) está na lista.
 * Só olha o texto: quem confere se o arquivo existe é `listarPublicados`.
 */
export function publicado(rel) {
  if (typeof rel !== 'string' || !rel) return false;
  const segs = rel.split('/');
  if (!segs.every(segmentoSeguro)) return false;
  if (segs.slice(0, -1).some(s => PASTAS_PROIBIDAS.has(s))) return false;
  const nome = segs[segs.length - 1];
  if (NOMES_PROIBIDOS.some(re => re.test(nome))) return false;
  if (!tipoDe(rel)) return false;

  if (segs.length === 1) return RAIZ_PUBLICADA.has(nome);
  const [pasta] = segs;
  if (pasta === 'app') return segs.length === 2 && nome.endsWith('.html');
  if (pasta === 'admin') return rel === 'admin/index.html';
  if (pasta === 'assets') return true;
  return false;
}

/** As pastas da raiz que a lista cita (só elas são percorridas) */
const PASTAS_PUBLICADAS = ['app', 'admin', 'assets'];

/**
 * Os arquivos publicados que existem em `raiz`: um Set de caminhos relativos.
 * Não segue link simbólico e não entra em pasta oculta.
 */
export function listarPublicados(raiz) {
  const achados = new Set();
  const visitar = (pastaRel) => {
    let itens;
    try { itens = fs.readdirSync(path.join(raiz, pastaRel), { withFileTypes: true }); } catch { return; }
    for (const item of itens) {
      if (item.name.startsWith('.')) continue;
      const rel = pastaRel ? `${pastaRel}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (pastaRel || PASTAS_PUBLICADAS.includes(item.name)) visitar(rel);
      } else if (item.isFile() && publicado(rel)) {
        achados.add(rel);
      }
    }
  };
  visitar('');
  return achados;
}
