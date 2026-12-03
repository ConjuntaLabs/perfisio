// ============================================================
// A costura da P7: onde o <head> das páginas públicas vai ser montado.
//
// Hoje, `montarPagina` devolve o HTML do arquivo como está, e o script de
// cada página busca o próprio dado pelo /api (as telas já fazem isso quando
// não há window.__PF). A tabela de rotas (rotas.mjs, PAGINAS) já diz, em
// `decisao.seo`, o que a P7 vai buscar para cada página:
//
//   { endpoint: 'geral' }                         GET /api/public/seo/geral
//   { endpoint: 'curso'|'vaga'|'produto'|'cidade'|'clinica'|'perfil'|'curto', slug }
//                                                 GET /api/public/seo/<endpoint>/<slug>
//   { endpoint: 'perfil'|'clinica', slug: <uuid>, legado: true }
//                                                 /fisio.html?id= e /clinica.html?id=: 301 se achar
//   { endpoint: 'clinica', slug, dominio: true }  a raiz do domínio próprio
//   { fixo: 'planos'|'blog'|... } e { post }      título fixo e o blog (blog.mjs)
//   { pf: { codigo } }                            só o window.__PF (inscrição, candidatura)
//   { verificarEmail: <token> }                   POST /api/auth/verificar-email → window.__PF.estado
//
// O que a P7 faz aqui (desenho §4.7.2, "Injeção no <head>"):
//   1. buscar o endpoint (cache de SEO_CACHE_SEGUNDOS; só 200 e 404 entram);
//   2. `redirecionar` → { tipo: 'redireciona', status: 301, destino }, mantendo a consulta;
//      404 → a página sai com 404 (no host curto, 302 para o site);
//   3. trocar o <title> e pôr antes de </head> description, canonical, og:*,
//      twitter:card, o JSON-LD e <script>window.__PF = …</script>, com o
//      escape de & < > " ' no texto e de < > & U+2028 U+2029 no JSON, sempre
//      com FUNÇÃO de substituição no String.replace (L2-18);
//   4. API fora: a página sai crua, como hoje.
// O resto do `front` não muda: a resposta desta função é o que vai ao navegador.
// ============================================================

import { POSTS } from './blog.mjs';

/**
 * @param {object} p
 * @param {{ arquivo: string, status: number, seo: object|null, rota?: string }} p.decisao
 * @param {string} p.host       o host do pedido (normalizado)
 * @param {string} p.classe     a classe do host
 * @param {{ caminho: string, consulta: string }} p.url
 * @param {object} p.config
 * @param {(rel: string) => Promise<Buffer>} p.ler   lê um arquivo publicado
 * @returns {Promise<{ tipo: 'html', status: number, corpo: Buffer }
 *                 | { tipo: 'redireciona', status: number, destino: string }>}
 */
export async function montarPagina({ decisao, ler }) {
  return { tipo: 'html', status: decisao.status, corpo: await ler(decisao.arquivo) };
}

/** As URLs fixas do sitemap (L2 §3.3); a P7 soma as de GET /api/public/seo/sitemap */
export function urlsFixasDoSitemap() {
  return [
    { caminho: '/', prioridade: '1.0' },
    { caminho: '/planos.html', prioridade: '0.8' },
    { caminho: '/site-para-fisioterapeutas', prioridade: '0.9' },
    { caminho: '/fale-com-a-mari', prioridade: '0.8' },
    { caminho: '/cursos', prioridade: '0.8' },
    { caminho: '/vagas', prioridade: '0.8' },
    { caminho: '/loja', prioridade: '0.8' },
    { caminho: '/blog', prioridade: '0.6' },
    ...POSTS.map(p => ({ caminho: `/blog/${p.slug}`, prioridade: '0.6' })),
  ];
}

const escXml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

/**
 * O sitemap.xml, sempre com o SITE_URL (nunca o Host do pedido).
 * P7: `urlsDaApi` = o `urls` de GET /api/public/seo/sitemap (cursos, vagas,
 * produtos, cidades, perfis e clínicas).
 */
export function montarSitemap({ config, urlsDaApi = [] }) {
  const urls = [...urlsFixasDoSitemap(), ...urlsDaApi];
  const linhas = urls.map(u =>
    `  <url><loc>${escXml(config.siteUrl + u.caminho)}</loc>${u.atualizado_em ? `<lastmod>${escXml(u.atualizado_em)}</lastmod>` : ''}<priority>${escXml(u.prioridade)}</priority></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${linhas.join('\n')}\n</urlset>\n`;
}
