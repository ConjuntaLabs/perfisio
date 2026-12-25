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
//   7. páginas (as que o seo.mjs monta com <head>), 8. redirecionamentos de
//      legado, 9. arquivo da lista, 10. 404 com index.html (clinica.html no
//      domínio de clínica).
// Em todo host (menos o apex), /assets/js/ambiente.js é gerado: os
// endereços do ambiente para as telas (PF.urls, PF.linkCurto).
//
// Uma decisão é um destes:
//   { tipo: 'api' }
//   { tipo: 'redireciona', status, destino }
//   { tipo: 'pagina', arquivo, status, seo, perfil }   → passa pelo seo.mjs
//   { tipo: 'arquivo', arquivo, perfil }
//   { tipo: 'texto', corpo, tipoConteudo, perfil }     (robots.txt)
//   { tipo: 'sitemap' }
//   { tipo: 'ambiente' }                               (/assets/js/ambiente.js, gerado)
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

/** L2 §3.1 (`ehDoSistema`, S:4513): o que só o host do app serve */
export function ehDoSistema(caminho) {
  return caminho === '/login' || caminho === '/login.html'
    || caminho.startsWith('/cadastro')
    || caminho.startsWith('/app/') || caminho.startsWith('/admin');
}

/**
 * As páginas dos links de e-mail (confirmar o e-mail, criar a senha): o site
 * E o app as servem. A API manda o link da equipe no APP_URL e o da conta de
 * paciente no SITE_URL (backend/src/modulos/identidade/links.ts), e o "voltar"
 * da página (/login.html ou /) é relativo: cada um fica no host dele. O
 * domínio de clínica as manda ao app.
 */
export function ehDaConta(caminho) {
  return caminho.startsWith('/verificar-email') || caminho.startsWith('/nova-senha');
}

/** Os endereços do ambiente, gerados (não é arquivo do disco) */
export const CAMINHO_DO_AMBIENTE = '/assets/js/ambiente.js';

// ---------- redirecionamentos de formato e de legado ----------

/** Cada página pública tem UM endereço (HTML_CANONICO, S:5186) */
export const HTML_CANONICO = new Map([
  ['/index.html', '/'], ['/planos', '/planos.html'], ['/cadastro.html', '/cadastro'], ['/loja.html', '/loja'],
  ['/fale-com-a-mari.html', '/fale-com-a-mari'], ['/fale-com-mari', '/fale-com-a-mari'],
  ['/cursos.html', '/cursos'],
  // as páginas que o `main` ganhou e as novas: o arquivo cru leva ao endereço que as monta
  ['/apresentacao.html', '/fale-com-a-mari'], ['/clinicas.html', '/clinicas'], ['/clinica-mapa.html', '/clinicas'],
  ['/vagas.html', '/vagas'], ['/verificar-email.html', '/verificar-email'], ['/nova-senha.html', '/nova-senha'],
  ['/descadastro.html', '/descadastro'],
  ['/site-para-fisioterapeutas.html', '/site-para-fisioterapeutas'], ['/blog.html', '/blog'],
  ...SLUGS_DOS_POSTS.map(s => [`/${s}.html`, `/blog/${s}`]),
]);

/** O endereço antigo do WordPress, na raiz: /{post} → /blog/{post} (S:5013) */
const POSTS_NA_RAIZ = new Set(SLUGS_DOS_POSTS.map(s => `/${s}`));

/** A barra no fim do WordPress (S:4725): só nas rotas de conteúdo */
const ROTAS_DE_CONTEUDO = new Set(['/site-para-fisioterapeutas', '/blog', '/loja', '/fale-com-a-mari', '/cursos', '/vagas',
  '/clinicas', ...SLUGS_DOS_POSTS.map(s => `/blog/${s}`)]);
// o perfil, a cidade e a clínica também (o Express antigo casava a rota com a barra e o perfil levava 301)
const PREFIXOS_DE_CONTEUDO = ['/loja/', '/curso/', '/inscricao/', '/vaga/', '/candidatura/', '/clinicas/', '/fale-com/',
  '/fisioterapeuta', '/clinica/'];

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
// `seo` diz ao seo.mjs de onde vem o <head> de cada página:
//   { fixo: '<nome>' }                o texto é do próprio `front` (seo.mjs, FIXOS)
//   { fixo, pf }                      idem, com um window.__PF (o código da URL)
//   { post: '<slug>' }                o artigo do blog (blog.mjs)
//   { endpoint, slug?, cidade? }      GET /api/public/seo/<endpoint>[/<slug>][?cidade=]
//   { endpoint: 'apresentador', padrao: true }  a /fale-com-a-mari: o slug vem de seo/geral (mari.slug)
//   { endpoint, slug, legado: true }  /fisio.html?id= e /clinica.html?id=: 301 para o endereço certo
//   { endpoint: 'clinica', slug, dominio: true }  a raiz do domínio próprio
//   null                              a página sai como está (as dos links de e-mail, o HTML cru)
// `perfil` é o perfil de cabeçalhos (cabecalhos.mjs), ou uma função da consulta.
// `exemplo` é um endereço que cai na rota (os testes usam).

const CODIGO_NA_URL = /^[A-Za-z0-9_-]{1,100}$/;
const codigoDaUrl = c => (CODIGO_NA_URL.test(c) ? c : null);

export const PAGINAS = [
  { nome: 'inicio', re: /^\/$/, arquivo: 'index.html', seo: () => ({ fixo: 'inicio' }), exemplo: '/' },
  { nome: 'planos', re: /^\/planos\.html$/, arquivo: 'planos.html', seo: () => ({ fixo: 'planos' }), exemplo: '/planos.html' },
  { nome: 'cursos', re: /^\/cursos$/, arquivo: 'cursos.html', seo: () => ({ fixo: 'cursos' }), exemplo: '/cursos' },
  { nome: 'vagas', re: /^\/vagas$/, arquivo: 'vagas.html', seo: () => ({ fixo: 'vagas' }), exemplo: '/vagas' },
  // /loja?pedido=PED-…: a página do pedido, com o código na URL (desenho 4, P6: noindex e no-referrer)
  { nome: 'loja', re: /^\/loja$/, arquivo: 'loja.html', seo: () => ({ fixo: 'loja' }),
    perfil: (m, c) => (new URLSearchParams(c).has('pedido') ? PERFIS.comCodigo : PERFIS.publica), exemplo: '/loja' },
  { nome: 'curso', re: /^\/curso\/([^/]+)$/, arquivo: 'curso.html', seo: m => ({ endpoint: 'curso', slug: m[1] }), exemplo: '/curso/pilates-clinico' },
  { nome: 'vaga', re: /^\/vaga\/([^/]+)$/, arquivo: 'vaga.html', seo: m => ({ endpoint: 'vaga', slug: m[1] }), exemplo: '/vaga/fisio-pelotas' },
  { nome: 'produto', re: /^\/loja\/([^/]+)$/, arquivo: 'produto.html', seo: m => ({ endpoint: 'produto', slug: m[1] }), exemplo: '/loja/faixa-elastica' },
  { nome: 'inscricao', re: /^\/inscricao\/([^/]+)$/, arquivo: 'inscricao.html', seo: m => ({ fixo: 'inscricao', pf: { codigo: codigoDaUrl(m[1]) } }), perfil: PERFIS.comCodigo, exemplo: '/inscricao/CUR-ABC123' },
  { nome: 'candidatura', re: /^\/candidatura\/([^/]+)$/, arquivo: 'candidatura.html', seo: m => ({ fixo: 'candidatura', pf: { codigo: codigoDaUrl(m[1]) } }), perfil: PERFIS.comCodigo, exemplo: '/candidatura/VAG-ABC123' },
  // a apresentação ao vivo (o `main`): a /fale-com-a-mari é a do MARI_SLUG da API
  { nome: 'mari', re: /^\/fale-com-a-mari$/, arquivo: 'apresentacao.html', seo: () => ({ endpoint: 'apresentador', padrao: true }), exemplo: '/fale-com-a-mari' },
  { nome: 'apresentador', re: /^\/fale-com\/([^/]+)$/, arquivo: 'apresentacao.html', seo: m => ({ endpoint: 'apresentador', slug: m[1] }), exemplo: '/fale-com/thiago' },
  // o painel de quem apresenta: link privado com a chave na URL
  { nome: 'meus-resultados', re: /^\/meus-resultados\/([^/]+)$/, arquivo: 'meus-resultados.html', seo: m => ({ fixo: 'meus-resultados', pf: { chave: codigoDaUrl(m[1]) } }), perfil: PERFIS.comCodigo, exemplo: '/meus-resultados/abc123' },
  // o diretório de clínicas (o `main`)
  { nome: 'clinicas', re: /^\/clinicas$/, arquivo: 'clinicas.html', seo: () => ({ endpoint: 'clinicas' }), exemplo: '/clinicas' },
  { nome: 'clinica-mapa', re: /^\/clinicas\/([^/]+)$/, arquivo: 'clinica-mapa.html', seo: m => ({ endpoint: 'clinica-mapa', slug: m[1] }), exemplo: '/clinicas/fisio-centro-pelotas' },
  { nome: 'site-para-fisioterapeutas', re: /^\/site-para-fisioterapeutas$/, arquivo: 'site-para-fisioterapeutas.html', seo: () => ({ fixo: 'site-para-fisioterapeutas' }), exemplo: '/site-para-fisioterapeutas' },
  { nome: 'blog', re: /^\/blog$/, arquivo: 'blog.html', seo: () => ({ fixo: 'blog' }), exemplo: '/blog' },
  ...SLUGS_DOS_POSTS.map(s => ({
    nome: `post:${s}`, re: new RegExp(`^/blog/${s}$`), arquivo: `${s}.html`, seo: () => ({ post: s }), exemplo: `/blog/${s}`,
  })),
  { nome: 'cidade', re: /^\/fisioterapeutas-em-([^/]+)$/, arquivo: 'cidade.html', seo: m => ({ endpoint: 'cidade', slug: m[1] }), exemplo: '/fisioterapeutas-em-pelotas-rs' },
  { nome: 'perfil', re: /^\/fisioterapeuta-([^/]+)\/([^/]+)$/, arquivo: 'fisio.html', seo: m => ({ endpoint: 'perfil', slug: m[2], cidade: m[1] }), exemplo: '/fisioterapeuta-pelotas-rs/mariane-lapinski' },
  { nome: 'perfil-antigo', re: /^\/fisioterapeuta\/([^/]+)$/, arquivo: 'fisio.html', seo: m => ({ endpoint: 'perfil', slug: m[1] }), exemplo: '/fisioterapeuta/mariane-lapinski' },
  { nome: 'clinica', re: /^\/clinica\/([^/]+)$/, arquivo: 'clinica.html', seo: m => ({ endpoint: 'clinica', slug: m[1] }), exemplo: '/clinica/clinica-movimento' },
  // as dos links de e-mail: a página lê o token e o manda por POST (nada de
  // injeção: o GET de um leitor de e-mail não gasta o link)
  { nome: 'verificar-email', re: /^\/verificar-email$/, arquivo: 'verificar-email.html', seo: () => null, perfil: PERFIS.comToken, exemplo: '/verificar-email?t=abc' },
  { nome: 'nova-senha', re: /^\/nova-senha$/, arquivo: 'nova-senha.html', seo: () => null, perfil: PERFIS.comToken, exemplo: '/nova-senha?t=abc' },
  { nome: 'descadastro', re: /^\/descadastro$/, arquivo: 'descadastro.html', seo: () => null, perfil: PERFIS.comToken, exemplo: '/descadastro?c=1&e=2&h=3' },
  // legado (S:5130, S:5137): com ?id=<uuid>, 301 para o endereço canônico (ou
  // 404, se a ficha não é pública: L2-17); sem id, o HTML sai cru, fora do índice
  { nome: 'fisio-legado', re: /^\/fisio\.html$/, arquivo: 'fisio.html', seo: (m, c) => (idDaConsulta(c) ? { endpoint: 'perfil', slug: idDaConsulta(c), legado: true } : null), perfil: PERFIS.htmlCru, exemplo: '/fisio.html?id=00000000-0000-4000-8000-000000000000' },
  { nome: 'clinica-legado', re: /^\/clinica\.html$/, arquivo: 'clinica.html', seo: (m, c) => (idDaConsulta(c) ? { endpoint: 'clinica', slug: idDaConsulta(c), legado: true } : null), perfil: PERFIS.htmlCru, exemplo: '/clinica.html?id=00000000-0000-4000-8000-000000000000' },
];

function acharPagina(caminho, consulta) {
  for (const p of PAGINAS) {
    const m = p.re.exec(caminho);
    if (m) {
      const perfil = typeof p.perfil === 'function' ? p.perfil(m, consulta) : p.perfil;
      return { pagina: p, seo: p.seo(m, consulta) ?? null, perfil: perfil ?? PERFIS.publica };
    }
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
  if (caminho === CAMINHO_DO_AMBIENTE) return { tipo: 'ambiente' };

  const semBarra = semBarraNoFim(caminho);
  if (semBarra) return redireciona(301, comConsulta(semBarra, consulta));
  const canonico = HTML_CANONICO.get(caminho);
  if (canonico) return redireciona(301, comConsulta(canonico, consulta));
  if (POSTS_NA_RAIZ.has(caminho)) return redireciona(301, comConsulta(`/blog${caminho}`, consulta));

  const achada = acharPagina(caminho, consulta);
  if (achada) {
    const { pagina, seo, perfil } = achada;
    if (!existe(pagina.arquivo)) return naoEncontrado(arquivo404);
    return { tipo: 'pagina', arquivo: pagina.arquivo, status: 200, seo, perfil, rota: pagina.nome };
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
      if (caminho === CAMINHO_DO_AMBIENTE) return { tipo: 'ambiente' };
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

    // 5. o app: abre no login; o que não é do sistema (nem link de e-mail) vai ao site
    case 'app':
      if (caminho === '/') return redireciona(302, '/login.html');
      if (caminho === '/robots.txt') return robots('app', config);
      if (!ehDoSistema(caminho) && !ehDaConta(caminho) && !caminho.startsWith('/assets/')) return redireciona(301, config.siteUrl + urlBruta);
      return conteudo(url, ctx, 'app', 'index.html');

    // 6. o domínio próprio de uma clínica
    default: {
      const c = ctx.clinica;
      if (c?.estado === 'indisponivel') return { tipo: 'indisponivel' };
      if (c?.estado !== 'clinica') return naoEncontrado(null);
      if (ehDoSistema(caminho) || ehDaConta(caminho)) return redireciona(301, config.appUrl + urlBruta);
      if (caminho === '/') {
        if (!ctx.existe('clinica.html')) return naoEncontrado(null);
        return { tipo: 'pagina', arquivo: 'clinica.html', status: 200, seo: { endpoint: 'clinica', slug: c.clinica?.slug ?? null, dominio: true }, perfil: PERFIS.publica, rota: 'clinica-do-dominio' };
      }
      return conteudo(url, ctx, 'clinica', 'clinica.html');
    }
  }
}
