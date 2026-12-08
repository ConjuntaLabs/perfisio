// ============================================================
// O <head> das páginas públicas (desenho §4.7.2, "Injeção no <head>").
//
// Para cada página que a tabela de rotas marca com `seo` (rotas.mjs,
// PAGINAS), o `front`:
//   1. acha os dados: o texto fixo dele (FIXOS, o blog) ou GET
//      /api/public/seo/<endpoint>[/<slug>] na API (cache de
//      SEO_CACHE_SEGUNDOS, até 1.000 endereços; só 200 e 404 entram);
//   2. com `redirecionar`, responde 301 para ele (mantendo a consulta; o
//      legado /fisio.html?id= e /clinica.html?id= vai sem ela); com 404, a
//      página de 404 (no host curto, 302 para o site);
//   3. troca o <title> e põe antes de </head> description, canonical, og:*,
//      twitter:card, o JSON-LD e <script>window.__PF = …</script>. Todo texto
//      passa pelo escape de & < > " ' e todo JSON escapa < > & U+2028 U+2029;
//      a troca é sempre com FUNÇÃO de substituição (um "$&" no título não
//      duplica o HTML: L2-18);
//   4. o window.__PF só leva o que a página usa: o que a API manda passa por
//      uma peneira de campos privados (senha, token, hash, cifrado, link da
//      aula, dados do claim, Stripe) e, nas páginas do diretório e da
//      apresentação, por uma lista fechada de campos;
//   5. API fora (rede, 5xx, 429, tempo): a página sai crua, como no disco, e
//      o script dela busca o dado pelo /api.
//
// A API devolve (backend/src/modulos/publico/seo.service.ts e
// clinicas-mapa/clinicas-mapa.service.ts):
//   { redirecionar?, canonico, titulo, descricao, imagem?, jsonld?, pf?,
//     dominio? (clínica), indexar? (diretório) }
// ============================================================

import { POSTS } from './blog.mjs';

/** O vídeo de exemplo da apresentação, enquanto a pessoa não tem o dela (o `main`, VIDEO_EXEMPLO) */
export const VIDEO_DE_EXEMPLO = 'eIho2S0ZahI';

// ---------- o escape ----------

const ENTIDADES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Texto para HTML (conteúdo e atributo) */
export const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ENTIDADES[c]);
/** JSON que vai dentro de <script>: nada fecha a tag nem quebra a linha do JavaScript */
export const jsonNoScript = v => JSON.stringify(v ?? null).replace(/[<>&\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// ---------- o que nunca vai para o window.__PF ----------

/** Campos privados, em qualquer profundidade (a API não os manda; o `front` confere de novo) */
const CAMPO_PRIVADO = /^(?:senha.*|.*_hash|.*_cifrado|token.*|.*_token|chave|.*_chave|link_online|claim_.*|cpf|stripe_.*|.*secret.*|.*segredo.*)$/i;

export function semCamposPrivados(v, profundidade = 0) {
  if (profundidade > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(x => semCamposPrivados(x, profundidade + 1));
  const saida = {};
  for (const [k, x] of Object.entries(v)) {
    if (!CAMPO_PRIVADO.test(k)) saida[k] = semCamposPrivados(x, profundidade + 1);
  }
  return saida;
}

const so = (v, campos) => (v && typeof v === 'object' ? Object.fromEntries(campos.filter(c => c in v).map(c => [c, v[c]])) : null);

/** O que clinica-mapa.html lê de window.__PF.clinica */
export const CAMPOS_DA_FICHA = ['slug', 'nome', 'tipo', 'categoria', 'endereco', 'rua', 'bairro', 'cidade', 'uf', 'cep',
  'telefone', 'site', 'lat', 'lng', 'status', 'place_id'];
/** O que apresentacao.html lê de window.__PF.apresentador (o `main`: servirApresentacao) */
export const CAMPOS_DO_APRESENTADOR = ['slug', 'nome', 'artigo', 'papel', 'fisioterapeuta', 'chamada', 'lead', 'frase',
  'duracao', 'whatsapp'];

// ---------- os textos do próprio front (o `main`, servirSeo) ----------

const colecao = (nome, url) => ({ '@context': 'https://schema.org', '@type': 'CollectionPage', inLanguage: 'pt-BR', name: nome, url });

/** As páginas de título fixo. `ctx`: { url(caminho), caminho, geral } */
export const FIXOS = {
  inicio: ({ url }) => ({
    titulo: 'PerFisio — encontre fisioterapeutas perto de você e agende online',
    descricao: 'Diretório de fisioterapeutas com CREFITO verificado: veja especialidade, preço, distância e agende online. Para clínicas, um CRM completo por R$ 40 por profissional/mês.',
    canonico: url('/'),
    jsonld: { '@context': 'https://schema.org', '@type': 'WebSite', name: 'PerFisio', url: url('/'), inLanguage: 'pt-BR' },
  }),
  planos: ({ url }) => ({
    titulo: 'Planos e preços — R$ 40 por profissional/mês | PerFisio',
    descricao: 'Comece grátis até 10 consultas por mês. Depois, R$ 40 por fisioterapeuta: agenda, prontuário eletrônico, CRM, financeiro e perfil no diretório. Sem fidelidade.',
    canonico: url('/planos.html'),
  }),
  cursos: ({ url }) => ({
    titulo: 'Conhecimento em movimento — cursos e workshops de fisioterapia | PerFisio',
    descricao: 'Cursos, workshops e turmas práticas criados por clínicas e fisioterapeutas do PerFisio. Veja as datas, as vagas e garanta a sua online.',
    canonico: url('/cursos'),
    jsonld: colecao('Conhecimento em movimento', url('/cursos')),
  }),
  vagas: ({ url }) => ({
    titulo: 'Vagas para fisioterapeutas — emprego, plantão e freela | PerFisio',
    descricao: 'Vagas de fisioterapia publicadas por clínicas, hospitais e home cares: CLT, PJ, plantão, freela e estágio. Candidate-se em um minuto, sem currículo em PDF.',
    canonico: url('/vagas'),
    jsonld: colecao('Vagas para fisioterapeutas', url('/vagas')),
  }),
  loja: ({ url, geral }) => {
    const desconto = Number(geral?.desconto_loja);
    return {
      titulo: 'Loja do PerFisio — equipamento e material para fisioterapia',
      descricao: 'Eletroterapia, pilates, terapia manual, avaliação e consumíveis para a sua clínica. '
        + (Number.isFinite(desconto) && desconto > 0
          ? `Fisioterapeutas que usam o PerFisio têm ${desconto}% de desconto em todo o pedido.`
          : 'Fisioterapeutas que usam o PerFisio têm desconto em todo o pedido.'),
      canonico: url('/loja'),
      jsonld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'Loja do PerFisio', url: url('/loja'), inLanguage: 'pt-BR' },
    };
  },
  'site-para-fisioterapeutas': ({ url }) => ({
    titulo: 'Site para fisioterapeutas — crie seu perfil profissional | PerFisio',
    descricao: 'Crie seu perfil de fisioterapeuta em poucos minutos: currículo, especialidades, álbum de fotos, avaliações, agenda online e link curto para divulgar. De graça.',
    canonico: url('/site-para-fisioterapeutas'),
  }),
  blog: ({ url }) => ({
    titulo: 'Blog — fisioterapia, presença online e pacientes | PerFisio',
    descricao: 'Por que criamos o PerFisio, o que aprendemos trabalhando com fisioterapeutas e como ser encontrado por quem precisa de você.',
    canonico: url('/blog'),
    jsonld: {
      '@context': 'https://schema.org', '@type': 'Blog', name: 'Blog do PerFisio', url: url('/blog'), inLanguage: 'pt-BR',
      blogPost: POSTS.map(p => ({ '@type': 'BlogPosting', headline: p.titulo, datePublished: p.data, url: url(`/blog/${p.slug}`) })),
    },
  }),
  // as páginas de uma pessoa (fora do índice pelo X-Robots-Tag): o título e o canônico do próprio endereço
  inscricao: ({ url, caminho }) => ({
    titulo: 'Sua inscrição — PerFisio',
    descricao: 'Acompanhe sua inscrição, veja as datas e confirme presença em cada encontro.',
    canonico: url(caminho),
  }),
  candidatura: ({ url, caminho }) => ({
    titulo: 'Sua candidatura — PerFisio',
    descricao: 'Acompanhe a situação da sua candidatura.',
    canonico: url(caminho),
  }),
  'meus-resultados': ({ url, caminho }) => ({
    titulo: 'Seus resultados — PerFisio',
    descricao: 'Conversas marcadas, clínicas indicadas e comissões.',
    canonico: url(caminho),
  }),
};

/** O artigo do blog (o `main`, S:5820) */
function dadosDoPost(slug, url) {
  const p = POSTS.find(x => x.slug === slug);
  if (!p) return null;
  return {
    titulo: `${p.titulo} | PerFisio`,
    descricao: p.descricao,
    canonico: url(`/blog/${p.slug}`),
    tipo: 'article',
    imagem: url(p.capa),
    jsonld: {
      '@context': 'https://schema.org', '@type': 'BlogPosting',
      headline: p.titulo, description: p.descricao, image: url(p.capa),
      datePublished: p.data, dateModified: p.data, inLanguage: 'pt-BR',
      mainEntityOfPage: url(`/blog/${p.slug}`),
      publisher: { '@type': 'Organization', name: 'PerFisio', url: url('/') },
    },
  };
}

/** O og:type de cada página da API (o `main`) */
const TIPO_DO_ENDPOINT = {
  perfil: 'profile', curto: 'profile', 'clinica-mapa': 'profile', apresentador: 'profile',
  curso: 'article', vaga: 'article', produto: 'product',
};

// ---------- a montagem do <head> ----------

/**
 * O HTML com o <head> trocado. `dados`: { titulo, descricao, canonico, tipo?,
 * imagem?, jsonld?, pf? }. Só insere: o resto do arquivo sai como está.
 */
export function injetar(html, dados) {
  const texto = String(html);
  const tags = [
    `<meta name="description" content="${escHtml(dados.descricao)}">`,
    dados.canonico ? `<link rel="canonical" href="${escHtml(dados.canonico)}">` : '',
    `<meta property="og:type" content="${escHtml(dados.tipo || 'website')}">`,
    '<meta property="og:site_name" content="PerFisio">',
    '<meta property="og:locale" content="pt_BR">',
    `<meta property="og:title" content="${escHtml(dados.titulo)}">`,
    `<meta property="og:description" content="${escHtml(dados.descricao)}">`,
    dados.canonico ? `<meta property="og:url" content="${escHtml(dados.canonico)}">` : '',
    dados.imagem ? `<meta property="og:image" content="${escHtml(dados.imagem)}">` : '',
    '<meta name="twitter:card" content="summary_large_image">',
    dados.jsonld ? `<script type="application/ld+json">${jsonNoScript(dados.jsonld)}</script>` : '',
    dados.pf ? `<script>window.__PF = ${jsonNoScript(dados.pf)};</script>` : '',
  ].filter(Boolean).map(t => `  ${t}\n`).join('');

  // só o <head>: a página pode ter "</head>" ou "<title>" num texto do corpo
  const fimDoHead = texto.search(/<\/head\s*>/i);
  if (fimDoHead < 0) return texto;
  let head = texto.slice(0, fimDoHead);
  const resto = texto.slice(fimDoHead);
  // o que a página já trouxesse destas tags sai (uma de cada, a nossa)
  head = head.replace(/[ \t]*<(?:meta\s+name=["'](?:description|twitter:[^"']*)["']|meta\s+property=["']og:[^"']*["']|link\s+rel=["']canonical["'])[^>]*>[ \t]*\r?\n?/gi, () => '');
  const titulo = `<title>${escHtml(dados.titulo)}</title>`;
  head = /<title[\s>][\s\S]*?<\/title\s*>/i.test(head)
    ? head.replace(/<title[\s>][\s\S]*?<\/title\s*>/i, () => titulo)
    : `${head}  ${titulo}\n`;
  return `${head}${tags}${resto}`;
}

/** A casca do 404 é uma página da raiz com CSS relativo: o <base> devolve a raiz (/clinicas/x/ não vira /clinicas/assets/…) */
export function comBaseNaRaiz(html) {
  const texto = String(html);
  if (/<base\s/i.test(texto)) return texto;
  return texto.replace(/<head(\s[^>]*)?>/i, cabeca => `${cabeca}\n  <base href="/">`);
}

// ---------- a API ----------

/**
 * A consulta à API com cache. `buscar` é o fetch (trocável nos testes).
 * Resposta: { estado: 'ok', corpo } | { estado: 'nao-encontrado' } | { estado: 'indisponivel' }.
 */
export function criarConsultaDeSeo({
  apiUrl,
  ttlMs = 60_000,
  maximo = 1000,
  tempoMs = 3000,
  buscar = globalThis.fetch,
  agora = Date.now,
} = {}) {
  const cache = new Map();
  const emAndamento = new Map();

  const guardar = (chave, valor) => {
    if (ttlMs <= 0) return;
    cache.delete(chave);
    cache.set(chave, { valor, ate: agora() + ttlMs });
    while (cache.size > maximo) cache.delete(cache.keys().next().value);
  };

  async function perguntar(caminho, extras) {
    const headers = { Accept: 'application/json' };
    if (extras.host) headers['X-Forwarded-Host'] = extras.host;
    if (extras.xff) headers['X-Forwarded-For'] = extras.xff;
    if (extras.requestId) headers['X-Request-Id'] = extras.requestId;
    let r;
    try {
      r = await buscar(`${apiUrl}${caminho}`, { headers, signal: AbortSignal.timeout(tempoMs) });
    } catch {
      return { estado: 'indisponivel' };
    }
    if (r.status === 200) {
      const corpo = await r.json().catch(() => null);
      if (!corpo || typeof corpo !== 'object') return { estado: 'indisponivel' };
      const valor = { estado: 'ok', corpo };
      guardar(caminho, valor);
      return valor;
    }
    await r.body?.cancel?.().catch?.(() => {});
    // a página que não existe: 404 (e o 400 de um slug malformado, que também não existe)
    if (r.status === 404 || r.status === 400 || r.status === 422) {
      const valor = { estado: 'nao-encontrado' };
      guardar(caminho, valor);
      return valor;
    }
    return { estado: 'indisponivel' };
  }

  /** @param {string} caminho  /api/public/seo/... */
  async function consultar(caminho, extras = {}) {
    const guardado = cache.get(caminho);
    if (guardado && guardado.ate > agora()) return guardado.valor;
    let consulta = emAndamento.get(caminho);
    if (!consulta) {
      consulta = perguntar(caminho, extras).finally(() => emAndamento.delete(caminho));
      emAndamento.set(caminho, consulta);
    }
    return consulta;
  }

  return { consultar, tamanho: () => cache.size, limpar: () => cache.clear() };
}

const enc = encodeURIComponent;

/** O caminho da API para a página: /api/public/seo/<endpoint>[/<slug>][?cidade=] */
export function caminhoNaApi(seo) {
  let c = `/api/public/seo/${seo.endpoint}`;
  if (seo.slug != null) c += `/${enc(seo.slug)}`;
  if (seo.cidade) c += `?cidade=${enc(seo.cidade)}`;
  return c;
}

// ---------- a página ----------

/**
 * O montador de páginas do `front`.
 * @param {object} p
 * @param {object} p.config
 * @param {ReturnType<typeof criarConsultaDeSeo>} [p.consulta]
 */
export function criarSeo({ config, consulta } = {}) {
  const api = consulta ?? criarConsultaDeSeo({ apiUrl: config.apiUrlInterna, ttlMs: config.seoCacheSegundos * 1000 });
  const url = caminho => `${config.siteUrl}${caminho}`;

  /** A mídia da apresentação: a do cadastro, senão o arquivo em assets/ com o slug (o `main`, midiaDe) */
  function midiaDe(slug, daApi, existe) {
    const achar = (base, exts) => (/^[a-z0-9-]{1,80}$/.test(slug ?? '') ? exts.map(e => `${base}.${e}`).find(existe) ?? null : null);
    const youtube = typeof daApi?.youtube === 'string' && /^[\w-]{6,20}$/.test(daApi.youtube) ? daApi.youtube : null;
    return {
      foto: daApi?.foto || achar(`assets/img/${slug}`, ['jpg', 'jpeg', 'png', 'webp']),
      video: achar(`assets/video/${slug}`, ['mp4', 'webm']),
      poster: achar(`assets/img/${slug}-poster`, ['jpg', 'jpeg', 'png', 'webp']),
      youtube: youtube || VIDEO_DE_EXEMPLO,
      youtubeExemplo: !youtube,
    };
  }

  /** O window.__PF que vai para a página, pela rota */
  function pfDaPagina(endpoint, pf, existe) {
    if (!pf || typeof pf !== 'object') return null;
    if (endpoint === 'clinica-mapa') return { clinica: so(pf.clinica, CAMPOS_DA_FICHA) };
    if (endpoint === 'apresentador') {
      const ap = so(pf.apresentador, CAMPOS_DO_APRESENTADOR);
      return { apresentador: ap, midia: midiaDe(ap?.slug, pf.midia, existe) };
    }
    if (endpoint === 'curto') return { slug: pf.slug, curto: true };
    return semCamposPrivados(pf);
  }

  /**
   * @param {object} p
   * @param {{ arquivo, status, seo, perfil, rota }} p.decisao
   * @param {string} p.host
   * @param {string} p.classe
   * @param {{ caminho, caminhoBruto, consulta }} p.url
   * @param {(rel: string) => Promise<Buffer>} p.ler
   * @param {(rel: string) => boolean} [p.existe]
   * @param {{ xff?, requestId? }} [p.extras]
   * @returns {Promise<{ tipo: 'html', status, corpo, robots? }
   *   | { tipo: 'redireciona', status, destino } | { tipo: 'nao-encontrado' }>}
   */
  async function montarPagina({ decisao, host, classe, url: pedido, ler, existe = () => false, extras = {} }) {
    const { seo } = decisao;
    const cru = async () => ({ tipo: 'html', status: decisao.status, corpo: await ler(decisao.arquivo) });
    if (!seo) return cru();
    const comConsulta = destino => (pedido.consulta ? `${destino}?${pedido.consulta}` : destino);
    const pergunta = { ...extras, host };

    let dados;
    let robots;
    if (seo.fixo) {
      const geral = seo.fixo === 'loja' ? await api.consultar('/api/public/seo/geral', pergunta) : null;
      dados = FIXOS[seo.fixo]({ url, caminho: pedido.caminhoBruto, geral: geral?.estado === 'ok' ? geral.corpo : null });
      // o código da URL (só no formato de código: o resto a página lê do endereço)
      if (seo.pf && Object.values(seo.pf).every(v => v != null)) dados.pf = seo.pf;
    } else if (seo.post) {
      dados = dadosDoPost(seo.post, url);
      if (!dados) return cru();
    } else {
      let caminhoApi = caminhoNaApi(seo);
      if (seo.padrao) {
        // a /fale-com-a-mari: quem atende é o mari.slug de seo/geral
        const geral = await api.consultar('/api/public/seo/geral', pergunta);
        if (geral.estado !== 'ok') return cru();
        const slug = geral.corpo.mari?.slug;
        if (!slug) return { tipo: 'nao-encontrado' };
        caminhoApi = caminhoNaApi({ endpoint: 'apresentador', slug });
      }
      const r = await api.consultar(caminhoApi, pergunta);
      if (r.estado === 'indisponivel') return cru();
      if (r.estado === 'nao-encontrado') {
        if (classe === 'curto') return { tipo: 'redireciona', status: 302, destino: `${config.siteUrl}/` };
        return { tipo: 'nao-encontrado' };
      }
      const c = r.corpo;
      // o redirecionar é um caminho do site (no host curto, do próprio host curto);
      // a raiz do domínio da clínica não redireciona (o slug não está na URL)
      if (typeof c.redirecionar === 'string' && /^\/(?!\/)[\x21-\x7e]*$/.test(c.redirecionar) && !seo.dominio) {
        return { tipo: 'redireciona', status: 301, destino: seo.legado ? c.redirecionar : comConsulta(c.redirecionar) };
      }
      if (seo.legado) return { tipo: 'nao-encontrado' }; // achou sem redirecionar: não acontece; por via das dúvidas, nada de servir o HTML cru com id
      dados = {
        titulo: c.titulo, descricao: c.descricao, canonico: c.canonico, imagem: c.imagem, jsonld: c.jsonld,
        tipo: TIPO_DO_ENDPOINT[seo.endpoint] || 'website',
        pf: pfDaPagina(seo.endpoint, c.pf, existe),
      };
      // a raiz do domínio próprio: o canônico é o domínio, quando é este o domínio ativo
      if (seo.dominio && typeof c.dominio === 'string') {
        try {
          const d = new URL(c.dominio);
          if (d.hostname === host && (d.protocol === 'https:' || d.protocol === 'http:')) dados.canonico = `${d.origin}/`;
        } catch { /* fica o do site */ }
      }
      // o diretório fora do índice (CLINICAS_MAPA_INDEXAR da API)
      if (c.indexar === false) robots = 'noindex, follow';
    }
    if (typeof dados.titulo !== 'string' || !dados.titulo) return cru();

    const html = (await ler(decisao.arquivo)).toString('utf8');
    return { tipo: 'html', status: decisao.status, corpo: Buffer.from(injetar(html, dados)), ...(robots ? { robots } : {}) };
  }

  /** O sitemap: as fixas, o blog e as de GET /api/public/seo/sitemap (sem elas, com a API fora) */
  async function sitemap(extras = {}) {
    const r = await api.consultar('/api/public/seo/sitemap', extras);
    const daApi = r.estado === 'ok' && Array.isArray(r.corpo.urls)
      ? r.corpo.urls.filter(u => u && typeof u.caminho === 'string' && u.caminho.startsWith('/') && !u.caminho.startsWith('//'))
      : [];
    return montarSitemap({ config, urlsDaApi: daApi });
  }

  return { montarPagina, sitemap, consulta: api };
}

/** As URLs fixas do sitemap (L2 §3.3); a API soma as de dado */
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

/** O sitemap.xml, sempre com o SITE_URL (nunca o Host do pedido); um endereço aparece uma vez */
export function montarSitemap({ config, urlsDaApi = [] }) {
  const vistos = new Set();
  const urls = [...urlsFixasDoSitemap(), ...urlsDaApi].filter(u => (vistos.has(u.caminho) ? false : vistos.add(u.caminho)));
  const linhas = urls.map(u =>
    `  <url><loc>${escXml(config.siteUrl + u.caminho)}</loc>${u.atualizado_em ? `<lastmod>${escXml(u.atualizado_em)}</lastmod>` : ''}<priority>${escXml(u.prioridade ?? '0.5')}</priority></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${linhas.join('\n')}\n</urlset>\n`;
}

/** O /assets/js/ambiente.js: os endereços do ambiente para as telas (PF.urls, PF.linkCurto) */
export function scriptDoAmbiente(config) {
  const a = { ambiente: config.ambiente, site: config.siteUrl, app: config.appUrl, curto: config.curtoUrl };
  return `/* gerado pelo front (servidor/seo.mjs): os endereços deste ambiente */\nwindow.PF_AMBIENTE = Object.freeze(${jsonNoScript(a)});\n`;
}
