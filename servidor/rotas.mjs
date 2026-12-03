// ============================================================
// A tabela de rotas do `front`: para cada (host, caminho), o que sai.
// Funções puras: sem rede, sem disco. Quem existe ou não no disco chega por
// `existe(rel)` (o Set da lista de publicação), e se o host é de uma clínica
// chega por `clinica` (a consulta à API, feita antes).
//
// A ordem é a do desenho §4.7.2, que imita o servidor antigo (L2 §3.1):
//   1. /api/*: proxy, em qualquer host;
//   2. apex: 301 para o site;
//   3. host curto: /, robots.txt, /assets/ e /{slug}; o resto vai ao site;
//   4. site: os caminhos do sistema vão ao app (301);
//   5. app: / abre o login; o que não é do sistema vai ao site (301);
//   6. domínio de clínica: / é a página da clínica; o sistema vai ao app;
//      host que a API não reconhece dá 404 seco;
//   7. páginas (as que a P7 monta com <head>), 8. redirecionamentos de
//      legado, 9. arquivo da lista, 10. 404 com index.html (clinica.html no
//      domínio de clínica).
//
// Uma decisão é um destes:
//   { tipo: 'api' }
//   { tipo: 'redireciona', status, destino }
//   { tipo: 'pagina', arquivo, status, seo, perfil }   → passa pelo seo.mjs
//   { tipo: 'arquivo', arquivo, perfil }
//   { tipo: 'texto', corpo, tipoConteudo, perfil }     (robots.txt)
//   { tipo: 'sitemap' }
//   { tipo: 'nao-encontrado', arquivo|null, perfil }   (null = 404 seco)
//   { tipo: 'indisponivel' }                           (a API não respondeu sobre o host)
//   { tipo: 'metodo-nao-permitido' }
// ============================================================

import path from 'node:path';
import { SLUGS_DOS_POSTS } from './blog.mjs';
import { PERFIS } from './cabecalhos.mjs';
import { segmentoSeguro } from './publicacao.mjs';

// ---------- o endereço pedido ----------

/**
 * Separa e decodifica o alvo do pedido (`req.url`), segmento por segmento.
 *   { ok: true, caminho, caminhoBruto, consulta, urlBruta }
 *   { ok: false, status: 400 }  escape malformado, ou byte fora do ASCII visível
 *   { ok: false, status: 404 }  segmento vazio (//), que começa com ".", ou que
 *                               decodificado tem "/", "\" ou NUL (%2f, %5c, %00)
 * O `caminho` decodificado é o que a tabela e a lista de publicação olham;
 * os redirecionamentos para outro host levam a `urlBruta`, como veio.
 */
export function analisarUrl(urlBruta) {
  if (typeof urlBruta !== 'string' || !urlBruta.startsWith('/')) return { ok: false, status: 400 };
  if (/[^\x21-\x7e]/.test(urlBruta)) return { ok: false, status: 400 };
  const i = urlBruta.indexOf('?');
  const caminhoBruto = i < 0 ? urlBruta : urlBruta.slice(0, i);
  const consulta = i < 0 ? '' : urlBruta.slice(i + 1);
  const brutos = caminhoBruto.split('/').slice(1);
  const segs = [];
  for (let k = 0; k < brutos.length; k++) {
    let s;
    try { s = decodeURIComponent(brutos[k]); } catch { return { ok: false, status: 400 }; }
    if (s === '' && k === brutos.length - 1) { segs.push(''); continue; } // a raiz e a barra no fim
    if (!segmentoSeguro(s)) return { ok: false, status: 404 };
    segs.push(s);
  }
  return { ok: true, caminho: `/${segs.join('/')}`, caminhoBruto, consulta, urlBruta };
}

/** O pedido vai para a API (o roteamento da API ignora maiúsculas, desenho §0.1) */
export const ehDaApi = caminhoBruto => /^\/api(?:\/|$)/i.test(caminhoBruto);

// ---------- os caminhos do sistema (moram no host do app) ----------

/** L2 §3.1 (`ehDoSistema`, S:4513) mais as páginas novas do desenho §4.7.2 */
export function ehDoSistema(caminho) {
  return caminho === '/login' || caminho === '/login.html'
    || caminho.startsWith('/cadastro') || caminho.startsWith('/verificar-email')
    || caminho.startsWith('/nova-senha')
    || caminho.startsWith('/app/') || caminho.startsWith('/admin');
}

// ---------- redirecionamentos de formato e de legado ----------

/** Cada página pública tem UM endereço (HTML_CANONICO, S:5186) */
export const HTML_CANONICO = new Map([
  ['/index.html', '/'], ['/planos', '/planos.html'], ['/cadastro.html', '/cadastro'], ['/loja.html', '/loja'],
  ['/fale-com-a-mari.html', '/fale-com-a-mari'], ['/fale-com-mari', '/fale-com-a-mari'],
  ['/cursos.html', '/cursos'],
  ['/site-para-fisioterapeutas.html', '/site-para-fisioterapeutas'], ['/blog.html', '/blog'],
  ...SLUGS_DOS_POSTS.map(s => [`/${s}.html`, `/blog/${s}`]),
]);

/** O endereço antigo do WordPress, na raiz: /{post} → /blog/{post} (S:5013) */
const POSTS_NA_RAIZ = new Set(SLUGS_DOS_POSTS.map(s => `/${s}`));

/** A barra no fim do WordPress (S:4725): só nas rotas de conteúdo */
const ROTAS_DE_CONTEUDO = new Set(['/site-para-fisioterapeutas', '/blog', '/loja', '/fale-com-a-mari', '/cursos', '/vagas',
  ...SLUGS_DOS_POSTS.map(s => `/blog/${s}`)]);
const PREFIXOS_DE_CONTEUDO = ['/loja/', '/curso/', '/inscricao/', '/vaga/', '/candidatura/'];

function semBarraNoFim(caminho) {
  if (!/^\/[a-z0-9-]+(\/[a-z0-9-]+)?\/$/.test(caminho)) return null;
  const sem = caminho.slice(0, -1);
  return ROTAS_DE_CONTEUDO.has(sem) || PREFIXOS_DE_CONTEUDO.some(p => sem.startsWith(p)) ? sem : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idDaConsulta = consulta => {
  const id = new URLSearchParams(consulta).get('id');
  return id && UUID.test(id) ? id.toLowerCase() : null;
};

// ---------- as páginas (desenho §4.7.2, item 7) ----------
// `seo` é o que a P7 vai buscar em GET /api/public/seo/<endpoint>[/<slug>]
// para montar o <head> e o window.__PF (seo.mjs). Hoje a página sai crua.
// `exemplo` é um endereço que cai na rota (os testes usam).

const geral = () => ({ endpoint: 'geral' });

export const PAGINAS = [
  { nome: 'inicio', re: /^\/$/, arquivo: 'index.html', seo: geral, exemplo: '/' },
  { nome: 'planos', re: /^\/planos\.html$/, arquivo: 'planos.html', seo: () => ({ fixo: 'planos' }), exemplo: '/planos.html' },
  { nome: 'cursos', re: /^\/cursos$/, arquivo: 'cursos.html', seo: geral, exemplo: '/cursos' },
  { nome: 'vagas', re: /^\/vagas$/, arquivo: 'vagas.html', seo: geral, exemplo: '/vagas' },
  { nome: 'loja', re: /^\/loja$/, arquivo: 'loja.html', seo: geral, exemplo: '/loja' },
  { nome: 'curso', re: /^\/curso\/([^/]+)$/, arquivo: 'curso.html', seo: m => ({ endpoint: 'curso', slug: m[1] }), exemplo: '/curso/pilates-clinico' },
  { nome: 'vaga', re: /^\/vaga\/([^/]+)$/, arquivo: 'vaga.html', seo: m => ({ endpoint: 'vaga', slug: m[1] }), exemplo: '/vaga/fisio-pelotas' },
  { nome: 'produto', re: /^\/loja\/([^/]+)$/, arquivo: 'produto.html', seo: m => ({ endpoint: 'produto', slug: m[1] }), exemplo: '/loja/faixa-elastica' },
  { nome: 'inscricao', re: /^\/inscricao\/([^/]+)$/, arquivo: 'inscricao.html', seo: m => ({ pf: { codigo: m[1] } }), perfil: PERFIS.comCodigo, exemplo: '/inscricao/PF-ABC123' },
  { nome: 'candidatura', re: /^\/candidatura\/([^/]+)$/, arquivo: 'candidatura.html', seo: m => ({ pf: { codigo: m[1] } }), perfil: PERFIS.comCodigo, exemplo: '/candidatura/PF-ABC123' },
  { nome: 'mari', re: /^\/fale-com-a-mari$/, arquivo: 'fale-com-a-mari.html', seo: () => ({ endpoint: 'geral', mari: true }), exemplo: '/fale-com-a-mari' },
  { nome: 'site-para-fisioterapeutas', re: /^\/site-para-fisioterapeutas$/, arquivo: 'site-para-fisioterapeutas.html', seo: () => ({ fixo: 'site-para-fisioterapeutas' }), exemplo: '/site-para-fisioterapeutas' },
  { nome: 'blog', re: /^\/blog$/, arquivo: 'blog.html', seo: () => ({ fixo: 'blog' }), exemplo: '/blog' },
  ...SLUGS_DOS_POSTS.map(s => ({
    nome: `post:${s}`, re: new RegExp(`^/blog/${s}$`), arquivo: `${s}.html`, seo: () => ({ post: s }), exemplo: `/blog/${s}`,
  })),
  { nome: 'cidade', re: /^\/fisioterapeutas-em-([^/]+)$/, arquivo: 'cidade.html', seo: m => ({ endpoint: 'cidade', slug: m[1] }), exemplo: '/fisioterapeutas-em-pelotas-rs' },
  { nome: 'perfil', re: /^\/fisioterapeuta-([^/]+)\/([^/]+)$/, arquivo: 'fisio.html', seo: m => ({ endpoint: 'perfil', slug: m[2], cidade: m[1] }), exemplo: '/fisioterapeuta-pelotas-rs/mariane-lapinski' },
  { nome: 'perfil-antigo', re: /^\/fisioterapeuta\/([^/]+)$/, arquivo: 'fisio.html', seo: m => ({ endpoint: 'perfil', slug: m[1] }), exemplo: '/fisioterapeuta/mariane-lapinski' },
  { nome: 'clinica', re: /^\/clinica\/([^/]+)$/, arquivo: 'clinica.html', seo: m => ({ endpoint: 'clinica', slug: m[1] }), exemplo: '/clinica/clinica-movimento' },
  // as do sistema (só chegam aqui no host do app) e o descadastro (no site)
  { nome: 'verificar-email', re: /^\/verificar-email$/, arquivo: 'verificar-email.html', seo: (m, c) => ({ verificarEmail: new URLSearchParams(c).get('t') }), perfil: PERFIS.comToken, exemplo: '/verificar-email?t=abc' },
  { nome: 'nova-senha', re: /^\/nova-senha$/, arquivo: 'nova-senha.html', seo: () => null, perfil: PERFIS.comToken, exemplo: '/nova-senha?t=abc' },
  { nome: 'descadastro', re: /^\/descadastro$/, arquivo: 'descadastro.html', seo: () => null, perfil: PERFIS.comToken, exemplo: '/descadastro?c=1&e=2&h=3' },
  // legado (S:5130, S:5137): com ?id=<uuid>, a P7 manda 301 para o endereço
  // canônico; sem id (ou até a P7), o HTML sai cru, fora do índice
  { nome: 'fisio-legado', re: /^\/fisio\.html$/, arquivo: 'fisio.html', seo: (m, c) => (idDaConsulta(c) ? { endpoint: 'perfil', slug: idDaConsulta(c), legado: true } : null), perfil: PERFIS.htmlCru, exemplo: '/fisio.html?id=00000000-0000-4000-8000-000000000000' },
  { nome: 'clinica-legado', re: /^\/clinica\.html$/, arquivo: 'clinica.html', seo: (m, c) => (idDaConsulta(c) ? { endpoint: 'clinica', slug: idDaConsulta(c), legado: true } : null), perfil: PERFIS.htmlCru, exemplo: '/clinica.html?id=00000000-0000-4000-8000-000000000000' },
];

function acharPagina(caminho, consulta) {
  for (const p of PAGINAS) {
    const m = p.re.exec(caminho);
    if (m) return { pagina: p, seo: p.seo(m, consulta) ?? null };
  }
  return null;
}

// ---------- robots.txt (L2 §3.3; desenho §4.7.2) ----------

export function textoDoRobots(classe, config) {
  if (config.ambiente === 'homologacao' || classe === 'app') return 'User-agent: *\nDisallow: /\n';
  if (classe === 'curto') return `User-agent: *\nDisallow:\n\nSitemap: ${config.siteUrl}/sitemap.xml\n`;
  // site e domínio de clínica: /app/ e /admin/ saem do índice pelo X-Robots-Tag
  return `User-agent: *\nAllow: /\nAllow: /api/public/\nDisallow: /api/\n\nSitemap: ${config.siteUrl}/sitemap.xml\n`;
}

// ---------- os construtores de decisão ----------

const comConsulta = (destino, consulta) => (consulta ? `${destino}?${consulta}` : destino);
const redireciona = (status, destino) => ({ tipo: 'redireciona', status, destino });
const robots = (classe, config) => ({
  tipo: 'texto', corpo: textoDoRobots(classe, config), tipoConteudo: 'text/plain; charset=utf-8', perfil: PERFIS.texto,
});
const arquivo = rel => ({
  tipo: 'arquivo', arquivo: rel,
  perfil: rel.endsWith('.html') ? PERFIS.htmlCru : null,
});
const naoEncontrado = arq => ({ tipo: 'nao-encontrado', arquivo: arq, perfil: PERFIS.erro });

/**
 * O arquivo da lista para o caminho: o nome exato, o nome + ".html" (o
 * `extensions: ['html']` do express.static: /login → login.html) e o
 * index.html da pasta (/admin/ → admin/index.html; /admin leva 301 a /admin/).
 */
function estatico(caminho, consulta, existe) {
  const rel = caminho.slice(1);
  if (!rel) return null;
  if (rel.endsWith('/')) return existe(`${rel}index.html`) ? arquivo(`${rel}index.html`) : null;
  if (existe(rel)) return arquivo(rel);
  if (!path.posix.extname(rel) && existe(`${rel}.html`)) return arquivo(`${rel}.html`);
  if (existe(`${rel}/index.html`)) return redireciona(301, comConsulta(`${caminho}/`, consulta));
  return null;
}

/** As páginas, os redirecionamentos de formato e os arquivos: o que o site, o app e a clínica têm em comum */
function conteudo({ caminho, consulta }, { config, existe }, classe, arquivo404) {
  if (caminho === '/robots.txt') return robots(classe, config);
  if (caminho === '/sitemap.xml') return { tipo: 'sitemap' };

  const semBarra = semBarraNoFim(caminho);
  if (semBarra) return redireciona(301, comConsulta(semBarra, consulta));
  const canonico = HTML_CANONICO.get(caminho);
  if (canonico) return redireciona(301, comConsulta(canonico, consulta));
  if (POSTS_NA_RAIZ.has(caminho)) return redireciona(301, comConsulta(`/blog${caminho}`, consulta));

  const achada = acharPagina(caminho, consulta);
  if (achada) {
    const { pagina, seo } = achada;
    if (!existe(pagina.arquivo)) return naoEncontrado(arquivo404);
    return { tipo: 'pagina', arquivo: pagina.arquivo, status: 200, seo, perfil: pagina.perfil ?? PERFIS.publica, rota: pagina.nome };
  }
  return estatico(caminho, consulta, existe) ?? naoEncontrado(arquivo404);
}

// ---------- a decisão ----------

const SLUG_CURTO = /^\/([a-z0-9-]{2,70})\/?$/;

/**
 * @param {{ metodo: string, classe: string, url: ReturnType<typeof analisarUrl> }} pedido
 * @param {{ config: object, existe: (rel: string) => boolean,
 *           clinica?: { estado: 'clinica'|'nao'|'indisponivel', clinica?: { id, slug, nome } } | null }} ctx
 */
export function decidir({ metodo, classe, url }, ctx) {
  const { config } = ctx;
  const { caminho, caminhoBruto, consulta, urlBruta } = url;

  // 1. a API, em qualquer host (inclusive o domínio de clínica)
  if (ehDaApi(caminhoBruto)) return { tipo: 'api' };
  if (metodo !== 'GET' && metodo !== 'HEAD') return { tipo: 'metodo-nao-permitido' };

  switch (classe) {
    // 2. perfisio.com.br → www
    case 'apex':
      return redireciona(301, config.siteUrl + urlBruta);

    // 3. o link curto do perfil
    case 'curto': {
      if (caminho === '/') return redireciona(302, `${config.siteUrl}/`);
      if (caminho === '/robots.txt') return robots('curto', config);
      if (caminho.startsWith('/assets/')) return estatico(caminho, consulta, ctx.existe) ?? naoEncontrado(null);
      const m = SLUG_CURTO.exec(caminho);
      if (!m) return redireciona(302, `${config.siteUrl}/`);
      if (!ctx.existe('perfil-curto.html')) return naoEncontrado(null);
      return { tipo: 'pagina', arquivo: 'perfil-curto.html', status: 200, seo: { endpoint: 'curto', slug: m[1] }, perfil: PERFIS.publica, rota: 'curto' };
    }

    // 4. o site: login, cadastro e painel moram no app
    case 'site':
      if (ehDoSistema(caminho)) return redireciona(301, config.appUrl + urlBruta);
      return conteudo(url, ctx, 'site', 'index.html');

    // 5. o app: abre no login; o que não é do sistema vai ao site
    case 'app':
      if (caminho === '/') return redireciona(302, '/login.html');
      if (caminho === '/robots.txt') return robots('app', config);
      if (!ehDoSistema(caminho) && !caminho.startsWith('/assets/')) return redireciona(301, config.siteUrl + urlBruta);
      return conteudo(url, ctx, 'app', 'index.html');

    // 6. o domínio próprio de uma clínica
    default: {
      const c = ctx.clinica;
      if (c?.estado === 'indisponivel') return { tipo: 'indisponivel' };
      if (c?.estado !== 'clinica') return naoEncontrado(null);
      if (ehDoSistema(caminho)) return redireciona(301, config.appUrl + urlBruta);
      if (caminho === '/') {
        if (!ctx.existe('clinica.html')) return naoEncontrado(null);
        return { tipo: 'pagina', arquivo: 'clinica.html', status: 200, seo: { endpoint: 'clinica', slug: c.clinica?.slug ?? null, dominio: true }, perfil: PERFIS.publica, rota: 'clinica-do-dominio' };
      }
      return conteudo(url, ctx, 'clinica', 'clinica.html');
    }
  }
}
