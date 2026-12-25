// As páginas de SEO (desenho §4.7.2, "Injeção no <head>"): os dados da API de
// /api/public/seo/* (uma API falsa, com os formatos de
// backend/src/modulos/publico/seo.service.ts e clinicas-mapa), o <head>, o
// window.__PF, os redirecionamentos, o 404, o host curto, o domínio de
// clínica, o cache, a API fora e o sitemap.

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';

import { criarVerificadorDeClinicas } from '../clinicas.mjs';
import { comBaseNaRaiz, criarConsultaDeSeo, injetar, jsonNoScript, montarSitemap, semCamposPrivados, scriptDoAmbiente, urlsFixasDoSitemap } from '../seo.mjs';
import { SLUGS_DOS_POSTS } from '../blog.mjs';
import { HOSTS, RAIZ, configDe, pedir, portaLivre, subir } from './apoio.mjs';

const SITE = 'https://www.perfisio.com.br';
const UUID = '0b8f7a3e-0000-4000-8000-000000000001';
const UUID_SUMIDO = '0b8f7a3e-0000-4000-8000-0000000000ff';
const disco = rel => fs.readFileSync(path.join(RAIZ, rel));

/** O que a API falsa devolve (os formatos da P7) */
const PERFIL = {
  canonico: `${SITE}/fisioterapeuta-pelotas-rs/mariane`,
  titulo: 'Fisioterapeuta em Pelotas - RS — Mariane Lapinski | PerFisio',
  descricao: 'Mariane Lapinski, fisioterapeuta de Ortopedia em Pelotas - RS. Agende sua sessão online pelo PerFisio.',
  imagem: 'https://midia.perfisio.com.br/perfisio-publico/fisios/x.jpg',
  jsonld: { '@context': 'https://schema.org', '@type': 'Physician', name: 'Mariane Lapinski' },
  pf: null,
};
const CURSO = {
  canonico: `${SITE}/curso/pilates`,
  // o que um formulário pode trazer: tag, aspas, "$&" e "$'" (L2-18), </script> e U+2028
  titulo: `Pilates <script>alert("x")</script> & 'cia' $& $' $\` — Clínica | PerFisio`,
  descricao: 'Desc com "aspas" e <b>tag</b>',
  jsonld: { '@context': 'https://schema.org', '@type': 'Course', name: '</script><script>alert(1)</script>' },
  pf: {
    curso: {
      slug: 'pilates', titulo: 'Pilates </script><script>alert(1)</script>\u2028fim', inscritos: 3, vagas_restantes: 7,
      link_online: 'https://meet.example/segredo', codigo_hash: 'abc', encontros: [{ data: '2026-12-20', token_x: 'y' }],
    },
  },
};
const CLINICA = {
  canonico: `${SITE}/clinica/clinica-movimento`, titulo: 'Clínica Movimento — Fisioterapia | PerFisio', descricao: 'A clínica.',
  jsonld: { '@type': 'MedicalClinic' }, dominio: 'https://clinicamovimento.com.br',
};
const APRESENTADOR = {
  slug: 'mari', nome: 'Mari', artigo: 'a', papel: 'fisioterapeuta', fisioterapeuta: true, chamada: null, lead: null,
  frase: 'Oi', duracao: 30, whatsapp: '5553999999999', foto: null, youtube: null,
  // o que nunca pode chegar à página (a API não manda; o front confere)
  email: 'mari@perfisio.com.br', chave: 'segredo-do-painel', comissao: 0.1,
};
const FICHA = {
  id: UUID, place_id: 'ChIJ123', slug: 'fisio-centro', nome: 'Fisio Centro', tipo: 'clinica', categoria: 'Fisioterapeuta',
  endereco: 'Rua A, 1', rua: 'Rua A', bairro: 'Centro', cidade: 'Pelotas/RS', uf: 'RS', cep: '96000-000', telefone: '5332220000',
  site: 'https://fisiocentro.com.br', lat: -31.7, lng: -52.3, status: 'nova', clinica_id: null, criado_em: '2026-11-01T00:00:00.000Z',
  claim_email: 'dono@x.com', claim_codigo: 'CLI-X',
};

const RESPOSTAS = {
  '/api/public/seo/perfil/mariane?cidade=pelotas-rs': PERFIL,
  '/api/public/seo/perfil/mariane': { ...PERFIL, redirecionar: '/fisioterapeuta-pelotas-rs/mariane' },
  '/api/public/seo/perfil/mariane?cidade=porto-alegre-rs': { ...PERFIL, redirecionar: '/fisioterapeuta-pelotas-rs/mariane' },
  [`/api/public/seo/perfil/${UUID}`]: { ...PERFIL, redirecionar: '/fisioterapeuta-pelotas-rs/mariane' },
  '/api/public/seo/curto/mariane': {
    canonico: PERFIL.canonico, titulo: 'Mariane Lapinski — agende sua sessão | PerFisio', descricao: 'Agende online.',
    imagem: PERFIL.imagem, pf: { slug: 'mariane', curto: true, extra: 'não vai' },
  },
  '/api/public/seo/curto/mari-antiga': { redirecionar: '/mariane', canonico: PERFIL.canonico, titulo: 't', descricao: 'd' },
  '/api/public/seo/clinica/clinica-movimento': CLINICA,
  [`/api/public/seo/clinica/${UUID}`]: { ...CLINICA, redirecionar: '/clinica/clinica-movimento' },
  '/api/public/seo/cidade/pelotas-rs': {
    canonico: `${SITE}/fisioterapeutas-em-pelotas-rs`, titulo: 'Fisioterapeutas em Pelotas/RS — agende online | PerFisio',
    descricao: '3 fisioterapeuta(s) em Pelotas/RS.', jsonld: { '@type': 'CollectionPage' },
  },
  '/api/public/seo/curso/pilates': CURSO,
  '/api/public/seo/vaga/fisio-pelotas': {
    canonico: `${SITE}/vaga/fisio-pelotas`, titulo: 'Fisio — Pelotas - RS | Vagas PerFisio', descricao: 'Vaga.',
    jsonld: { '@type': 'JobPosting', directApply: true }, pf: { vaga: { slug: 'fisio-pelotas', titulo: 'Fisio', clinica_slug: 'clinica-movimento', email: 'rh@x.com' } },
  },
  '/api/public/seo/produto/faixa': {
    canonico: `${SITE}/loja/faixa`, titulo: 'Faixa — Loja do PerFisio', descricao: 'Faixa elástica.', jsonld: { '@type': 'Product' },
    pf: { loja: { desconto: 5 }, produto: { slug: 'faixa', nome: 'Faixa', preco: '49.9' }, relacionados: [{ slug: 'bola', stripe_price_id: 'price_x' }] },
  },
  '/api/public/seo/geral': { desconto_loja: 7, mari: { ...APRESENTADOR } },
  '/api/public/seo/apresentador/mari': {
    canonico: `${SITE}/fale-com-a-mari`, titulo: 'Converse com a Mari — uma fisioterapeuta mostra o PerFisio', descricao: '30 minutos.',
    jsonld: { '@type': 'WebPage' }, pf: { apresentador: APRESENTADOR, midia: { foto: null, youtube: null } },
  },
  '/api/public/seo/apresentador/thiago': {
    canonico: `${SITE}/fale-com/thiago`, titulo: 'Converse com o Thiago', descricao: 'd',
    pf: {
      apresentador: { ...APRESENTADOR, slug: 'thiago', nome: 'Thiago', artigo: 'o', foto: 'https://midia.perfisio.com.br/perfisio-publico/a/t.jpg', youtube: 'abcdefghijk' },
      midia: { foto: 'https://midia.perfisio.com.br/perfisio-publico/a/t.jpg', youtube: 'abcdefghijk' },
    },
  },
  '/api/public/seo/clinicas': {
    canonico: `${SITE}/clinicas`, titulo: 'Clínicas de fisioterapia do Brasil — encontre a sua e assuma a ficha | PerFisio',
    descricao: 'Levantamos as clínicas.', jsonld: { '@type': 'CollectionPage' }, indexar: false,
  },
  '/api/public/seo/clinica-mapa/fisio-centro': {
    canonico: `${SITE}/clinicas/fisio-centro`, titulo: 'Fisio Centro — Pelotas - RS | PerFisio', descricao: 'É a sua clínica?',
    indexar: false, pf: { clinica: FICHA },
  },
  '/api/public/seo/sitemap': {
    urls: [
      { caminho: '/curso/pilates', prioridade: '0.7', atualizado_em: '2026-12-01' },
      { caminho: '/clinica/a&b', prioridade: '0.7' },
      { caminho: '/cursos', prioridade: '0.1' }, // repetida: vale a fixa
      { caminho: '//evil.example/x', prioridade: '1.0' },
      { caminho: 'sem-barra', prioridade: '1.0' },
    ],
  },
  '/api/public/seo/host?host=clinicamovimento.com.br': { tipo: 'clinica', clinica: { id: UUID, slug: 'clinica-movimento', nome: 'Clínica Movimento' } },
};

/** A API falsa: responde RESPOSTAS (ou o que `estado.trocar` mandar), conta e guarda os headers */
async function subirApiDeSeo() {
  const estado = { pedidos: [], fora: false };
  const servidor = http.createServer((req, res) => {
    estado.pedidos.push({ url: req.url, headers: req.headers });
    if (estado.fora) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end('{"erro":"fora"}'); }
    const corpo = RESPOSTAS[req.url];
    if (corpo === undefined) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ erro: 'Não encontrado.', codigo: 'NAO_ENCONTRADO' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(corpo));
  });
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  return {
    estado,
    url: `http://127.0.0.1:${servidor.address().port}`,
    contagem: caminho => estado.pedidos.filter(p => p.url === caminho).length,
    async fechar() { servidor.closeAllConnections(); await new Promise(r => servidor.close(r)); },
  };
}

/** O que a página leva no window.__PF (null se nada) */
function pfDe(html) {
  const m = /<script>window\.__PF = (.*?);<\/script>/s.exec(html);
  return m ? JSON.parse(m[1]) : null;
}
const tituloDe = html => /<title>([\s\S]*?)<\/title>/.exec(html)?.[1];
const metaDe = (html, nome) => new RegExp(`<meta (?:name|property)="${nome}" content="([^"]*)">`).exec(html)?.[1];
const canonicoDe = html => /<link rel="canonical" href="([^"]*)">/.exec(html)?.[1];
const jsonldDe = html => { const m = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html); return m ? JSON.parse(m[1]) : null; };

/** Toda chave de um objeto, em qualquer profundidade */
const chaves = (v, saida = new Set()) => {
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { saida.add(k); chaves(x, saida); }
  return saida;
};
const PRIVADAS = /^(?:senha|token|chave|email_verificado|link_online|codigo_hash|.*_cifrado|claim_.*|stripe_.*|cpf|id|clinica_id|criado_em|comissao|email|token_x)$/;

// ---------------------------------------------------------------- as funções puras

describe('a injeção no <head>', () => {
  const html = '<!DOCTYPE html>\n<html><head>\n  <meta charset="UTF-8">\n  <title>Velho</title>\n  <meta name="description" content="velha">\n</head>\n<body><p>$& </head> <title>no corpo</title></p></body></html>';

  test('"$&", "$\'" e "$`" no título não duplicam o HTML (função de substituição: L2-18); tudo escapado', () => {
    const saida = injetar(html, { titulo: `A $& B $' C $\` <x> "y" 'z' &`, descricao: 'd "e" <f>', canonico: 'https://a.b/c?d=1&e="2"' });
    assert.equal(saida.match(/<title>/g).length, 2); // o do head e o texto do corpo, que não muda
    assert.equal(tituloDe(saida), 'A $&amp; B $&#39; C $` &lt;x&gt; &quot;y&quot; &#39;z&#39; &amp;');
    assert.ok(saida.endsWith('<body><p>$& </head> <title>no corpo</title></p></body></html>'), 'o corpo sai como estava');
    assert.equal(metaDe(saida, 'description'), 'd &quot;e&quot; &lt;f&gt;');
    assert.equal(saida.match(/name="description"/g).length, 1, 'a description antiga sai');
    assert.equal(canonicoDe(saida), 'https://a.b/c?d=1&amp;e=&quot;2&quot;');
  });

  test('o JSON no <script> não fecha a tag nem quebra a linha (< > & U+2028 U+2029)', () => {
    const saida = injetar(html, { titulo: 't', descricao: 'd', jsonld: { n: '</script><b>&' }, pf: { s: 'a\u2028b\u2029c</script>' } });
    assert.ok(!/<\/script><b>/.test(saida));
    assert.ok(!saida.includes('\u2028') && !saida.includes('\u2029'));
    assert.deepEqual(pfDe(saida), { s: 'a\u2028b\u2029c</script>' });
    assert.deepEqual(jsonldDe(saida), { n: '</script><b>&' });
    assert.equal(jsonNoScript({ a: '<>&\u2028\u2029' }), '{"a":"\\u003c\\u003e\\u0026\\u2028\\u2029"}');
  });

  test('a peneira tira os campos privados em qualquer profundidade', () => {
    assert.deepEqual(semCamposPrivados({ a: 1, senha_hash: 'x', b: [{ token: 'y', c: 2, link_online: 'z' }], d: { claim_email: 'e', stripe_customer: 's', ok: true } }),
      { a: 1, b: [{ c: 2 }], d: { ok: true } });
  });

  test('a casca do 404 ganha <base href="/"> uma vez', () => {
    const r = comBaseNaRaiz('<html><head lang="x">\n<title>x</title></head></html>');
    assert.equal(r, '<html><head lang="x">\n  <base href="/">\n<title>x</title></head></html>');
    assert.equal(comBaseNaRaiz(r), r);
  });
});

describe('a consulta à API de SEO', () => {
  test('o cache guarda o 200 e o 404 por SEO_CACHE_SEGUNDOS, até 1.000 endereços; API fora não entra', async () => {
    let agora = 0;
    const pedidos = [];
    const respostas = { '/a': [200, { titulo: 'a' }], '/b': [404, {}], '/c': [503, {}] };
    const buscar = async (url) => {
      const caminho = new URL(url).pathname;
      pedidos.push(caminho);
      if (caminho === '/rede') throw new Error('ECONNREFUSED');
      const [status, corpo] = respostas[caminho] ?? [200, { titulo: caminho }];
      return new Response(JSON.stringify(corpo), { status });
    };
    const c = criarConsultaDeSeo({ apiUrl: 'http://api', ttlMs: 60_000, maximo: 1000, buscar, agora: () => agora });
    assert.deepEqual(await c.consultar('/a'), { estado: 'ok', corpo: { titulo: 'a' } });
    assert.deepEqual(await c.consultar('/b'), { estado: 'nao-encontrado' });
    assert.deepEqual(await c.consultar('/c'), { estado: 'indisponivel' });
    assert.deepEqual(await c.consultar('/rede'), { estado: 'indisponivel' });
    await c.consultar('/a'); await c.consultar('/b'); await c.consultar('/c');
    assert.deepEqual(pedidos, ['/a', '/b', '/c', '/rede', '/c']);
    agora = 61_000;
    await c.consultar('/a');
    assert.equal(pedidos.at(-1), '/a', 'venceu: pergunta de novo');
    for (let i = 0; i < 5000; i++) await c.consultar(`/x${i}`);
    assert.ok(c.tamanho() <= 1000);
  });

  test('SEO_CACHE_SEGUNDOS=0 (desenvolvimento): sem cache', async () => {
    let n = 0;
    const c = criarConsultaDeSeo({ apiUrl: 'http://api', ttlMs: 0, buscar: async () => { n++; return new Response('{"titulo":"t"}'); } });
    await c.consultar('/a'); await c.consultar('/a');
    assert.equal(n, 2);
  });
});

// ---------------------------------------------------------------- pela rede, em produção

describe('as páginas de SEO pela rede (produção, API falsa)', () => {
  const h = HOSTS.producao;
  let api;
  let front;
  let config;

  before(async () => {
    api = await subirApiDeSeo();
    config = configDe('producao', { API_URL_INTERNA: api.url, CONFIAR_PROXY: '1' });
    const { criarSeo } = await import('../seo.mjs');
    front = await subir({ config, seo: criarSeo({ config }), verificador: criarVerificadorDeClinicas({ apiUrl: api.url }) });
  });
  after(async () => { await front.fechar(); await api.fechar(); });
  beforeEach(() => { api.estado.fora = false; });

  const abrir = (host, caminho, headers) => pedir(front.porta, { host, caminho, headers });

  test('o perfil: 200, <title>, description, canonical, og:*, twitter, JSON-LD, sem window.__PF; com cidade na pergunta', async () => {
    const r = await abrir(h.site, '/fisioterapeuta-pelotas-rs/mariane', { 'X-Request-Id': 'pedido-de-teste-1', 'X-Forwarded-For': '203.0.113.9' });
    assert.equal(r.status, 200);
    const html = r.corpo.toString();
    assert.equal(tituloDe(html), PERFIL.titulo);
    assert.equal(metaDe(html, 'description'), PERFIL.descricao);
    assert.equal(canonicoDe(html), PERFIL.canonico);
    assert.equal(metaDe(html, 'og:url'), PERFIL.canonico);
    assert.equal(metaDe(html, 'og:type'), 'profile');
    assert.equal(metaDe(html, 'og:image'), PERFIL.imagem);
    assert.equal(metaDe(html, 'twitter:card'), 'summary_large_image');
    assert.deepEqual(jsonldDe(html), PERFIL.jsonld);
    assert.equal(pfDe(html), null);
    assert.equal(r.headers['x-robots-tag'], undefined);
    assert.equal(r.headers['cache-control'], 'no-cache');
    assert.equal(r.headers['content-type'], 'text/html; charset=utf-8');
    // do </head> em diante, o arquivo do disco
    assert.ok(html.endsWith(disco('fisio.html').toString().slice(disco('fisio.html').toString().indexOf('</head>'))));
    // a pergunta levou o host, quem pediu e o id do pedido
    const p = api.estado.pedidos.find(x => x.url === '/api/public/seo/perfil/mariane?cidade=pelotas-rs');
    assert.equal(p.headers['x-forwarded-host'], h.site);
    assert.equal(p.headers['x-forwarded-for'], '203.0.113.9, 127.0.0.1');
    assert.equal(p.headers['x-request-id'], 'pedido-de-teste-1');
  });

  test('o perfil fora do endereço canônico: 301 mantendo a consulta (o antigo, a cidade errada)', async () => {
    for (const caminho of ['/fisioterapeuta/mariane?utm=x', '/fisioterapeuta-porto-alegre-rs/mariane?utm=x']) {
      const r = await abrir(h.site, caminho);
      assert.equal(r.status, 301, caminho);
      assert.equal(r.headers.location, '/fisioterapeuta-pelotas-rs/mariane?utm=x', caminho);
    }
  });

  test('legado: /fisio.html?id= e /clinica.html?id= levam 301 ao endereço (sem a consulta); ficha não pública dá 404 (L2-17)', async () => {
    const f = await abrir(h.site, `/fisio.html?id=${UUID}`);
    assert.deepEqual([f.status, f.headers.location], [301, '/fisioterapeuta-pelotas-rs/mariane']);
    const c = await abrir(h.site, `/clinica.html?id=${UUID}`);
    assert.deepEqual([c.status, c.headers.location], [301, '/clinica/clinica-movimento']);
    const sumido = await abrir(h.site, `/fisio.html?id=${UUID_SUMIDO}`);
    assert.equal(sumido.status, 404);
    assert.ok(!sumido.corpo.toString().includes('window.__PF'));
    // sem id: o HTML cru, fora do índice
    const cru = await abrir(h.site, '/fisio.html');
    assert.equal(cru.status, 200);
    assert.ok(cru.corpo.equals(disco('fisio.html')));
    assert.equal(cru.headers['x-robots-tag'], 'noindex');
  });

  test('o que a API não acha dá 404 com a casca da raiz (<base href="/">, noindex)', async () => {
    for (const caminho of ['/fisioterapeuta-pelotas-rs/escondida', '/curso/nao-existe', '/vaga/x', '/loja/x', '/clinica/x',
      '/fisioterapeutas-em-lugar-nenhum', '/clinicas/x', '/fale-com/ninguem']) {
      const r = await abrir(h.site, caminho);
      assert.equal(r.status, 404, caminho);
      assert.ok(r.corpo.equals(Buffer.from(comBaseNaRaiz(disco('index.html').toString()))), caminho);
      assert.equal(r.headers['x-robots-tag'], 'noindex', caminho);
    }
  });

  test('o curso: tudo escapado (título, descrição, JSON-LD, window.__PF) e nada privado no window.__PF (L2-3)', async () => {
    const r = await abrir(h.site, '/curso/pilates');
    assert.equal(r.status, 200);
    const html = r.corpo.toString();
    assert.equal(tituloDe(html), 'Pilates &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;cia&#39; $&amp; $&#39; $` — Clínica | PerFisio');
    assert.equal(metaDe(html, 'description'), 'Desc com &quot;aspas&quot; e &lt;b&gt;tag&lt;/b&gt;');
    assert.equal(metaDe(html, 'og:type'), 'article');
    // nenhuma tag nova além das nossas: o único <script> que fecha depois do JSON é o nosso
    assert.ok(!/<script>alert/.test(html) && !html.includes('\u2028'));
    assert.deepEqual(jsonldDe(html), CURSO.jsonld);
    const pf = pfDe(html);
    assert.equal(pf.curso.titulo, CURSO.pf.curso.titulo);
    assert.equal(pf.curso.vagas_restantes, 7);
    for (const k of ['link_online', 'codigo_hash']) assert.ok(!(k in pf.curso), k);
    assert.ok(!('token_x' in pf.curso.encontros[0]));
  });

  test('a vaga e o produto: window.__PF com o que a página lê, sem Stripe', async () => {
    const vaga = pfDe((await abrir(h.site, '/vaga/fisio-pelotas')).corpo.toString());
    assert.deepEqual(vaga, { vaga: { slug: 'fisio-pelotas', titulo: 'Fisio', clinica_slug: 'clinica-movimento', email: 'rh@x.com' } });
    const r = await abrir(h.site, '/loja/faixa');
    const pf = pfDe(r.corpo.toString());
    assert.deepEqual(Object.keys(pf).sort(), ['loja', 'produto', 'relacionados']);
    assert.deepEqual(pf.relacionados, [{ slug: 'bola' }]);
    assert.equal(metaDe(r.corpo.toString(), 'og:type'), 'product');
  });

  test('as páginas de texto fixo: o <head> é do front (sem a API), canônico no SITE_URL', async () => {
    const antes = api.estado.pedidos.length;
    const casos = [
      ['/', 'PerFisio — encontre fisioterapeutas perto de você e agende online', `${SITE}/`],
      ['/planos.html', 'Planos e preços — R$ 40 por profissional/mês | PerFisio', `${SITE}/planos.html`],
      ['/cursos', 'Conhecimento em movimento — cursos e workshops de fisioterapia | PerFisio', `${SITE}/cursos`],
      ['/vagas', 'Vagas para fisioterapeutas — emprego, plantão e freela | PerFisio', `${SITE}/vagas`],
      ['/site-para-fisioterapeutas', 'Site para fisioterapeutas — crie seu perfil profissional | PerFisio', `${SITE}/site-para-fisioterapeutas`],
      ['/blog', 'Blog — fisioterapia, presença online e pacientes | PerFisio', `${SITE}/blog`],
    ];
    for (const [caminho, titulo, canonico] of casos) {
      const r = await abrir(h.site, caminho);
      assert.equal(r.status, 200, caminho);
      const html = r.corpo.toString();
      assert.equal(tituloDe(html), titulo, caminho);
      assert.equal(canonicoDe(html), canonico, caminho);
      assert.equal(pfDe(html), null, caminho);
    }
    assert.equal(api.estado.pedidos.length, antes, 'nenhuma pergunta à API');
    const post = (await abrir(h.site, `/blog/${SLUGS_DOS_POSTS[0]}`)).corpo.toString();
    assert.equal(canonicoDe(post), `${SITE}/blog/${SLUGS_DOS_POSTS[0]}`);
    assert.match(metaDe(post, 'og:image'), /^https:\/\/www\.perfisio\.com\.br\/assets\/img\/blog\//);
    assert.equal(jsonldDe(post)['@type'], 'BlogPosting');
  });

  test('a loja leva o desconto de seo/geral; /loja?pedido= fica fora do índice e sem Referer', async () => {
    const loja = await abrir(h.site, '/loja');
    assert.match(metaDe(loja.corpo.toString(), 'description'), /têm 7% de desconto/);
    assert.equal(loja.headers['x-robots-tag'], undefined);
    const pedido = await abrir(h.site, '/loja?pedido=PED-ABCDEFGHJKMNPQRSTVWXYZ0123');
    assert.equal(pedido.status, 200);
    assert.equal(pedido.headers['x-robots-tag'], 'noindex');
    assert.equal(pedido.headers['referrer-policy'], 'no-referrer');
  });

  test('as páginas com código ou chave: window.__PF com o código, noindex e no-referrer; código fora do formato não entra', async () => {
    for (const [caminho, pf] of [['/inscricao/CUR-ABCDEFGHJKMNPQRSTVWXYZ0123', { codigo: 'CUR-ABCDEFGHJKMNPQRSTVWXYZ0123' }],
      ['/candidatura/VAG-X1', { codigo: 'VAG-X1' }], ['/meus-resultados/chave_do-painel', { chave: 'chave_do-painel' }]]) {
      const r = await abrir(h.site, caminho);
      assert.equal(r.status, 200, caminho);
      assert.deepEqual(pfDe(r.corpo.toString()), pf, caminho);
      assert.equal(r.headers['x-robots-tag'], 'noindex', caminho);
      assert.equal(r.headers['referrer-policy'], 'no-referrer', caminho);
      assert.equal(canonicoDe(r.corpo.toString()), `${SITE}${caminho}`, caminho);
    }
    const ruim = await abrir(h.site, '/inscricao/%22%3E%3Cscript%3Ealert(1)%3C%2Fscript');
    assert.equal(ruim.status, 404); // %2F: o segmento não pode ter barra
    const ruim2 = await abrir(h.site, '/inscricao/%22%3E%3Cscript%3Ealert(1)');
    assert.equal(ruim2.status, 200);
    const html = ruim2.corpo.toString();
    assert.equal(pfDe(html), null);
    assert.ok(!html.includes('"><script>alert(1)'));
    assert.equal(canonicoDe(html), `${SITE}/inscricao/%22%3E%3Cscript%3Ealert(1)`);
  });

  test('a apresentação: /fale-com-a-mari é a do mari.slug de seo/geral; o window.__PF só com o que a página lê, e a mídia', async () => {
    const r = await abrir(h.site, '/fale-com-a-mari');
    assert.equal(r.status, 200);
    const html = r.corpo.toString();
    assert.equal(canonicoDe(html), `${SITE}/fale-com-a-mari`);
    assert.ok(html.endsWith(disco('apresentacao.html').toString().slice(disco('apresentacao.html').toString().indexOf('</head>'))));
    const pf = pfDe(html);
    assert.deepEqual(Object.keys(pf.apresentador).sort(), ['artigo', 'chamada', 'duracao', 'fisioterapeuta', 'frase', 'lead', 'nome', 'papel', 'slug', 'whatsapp']);
    assert.deepEqual(pf.midia, { foto: null, video: null, poster: null, youtube: 'eIho2S0ZahI', youtubeExemplo: true });

    const t = pfDe((await abrir(h.site, '/fale-com/thiago')).corpo.toString());
    assert.equal(t.apresentador.nome, 'Thiago');
    assert.deepEqual(t.midia, { foto: 'https://midia.perfisio.com.br/perfisio-publico/a/t.jpg', video: null, poster: null, youtube: 'abcdefghijk', youtubeExemplo: false });
    assert.ok(!('email' in t.apresentador) && !('chave' in t.apresentador));
  });

  test('o diretório de clínicas: indexar falso dá noindex, follow; a ficha só com os campos da página', async () => {
    const quadro = await abrir(h.site, '/clinicas');
    assert.equal(quadro.status, 200);
    assert.equal(quadro.headers['x-robots-tag'], 'noindex, follow');
    assert.equal(canonicoDe(quadro.corpo.toString()), `${SITE}/clinicas`);
    const ficha = await abrir(h.site, '/clinicas/fisio-centro');
    assert.equal(ficha.headers['x-robots-tag'], 'noindex, follow');
    const pf = pfDe(ficha.corpo.toString());
    assert.deepEqual(Object.keys(pf.clinica).sort(), ['bairro', 'categoria', 'cep', 'cidade', 'endereco', 'lat', 'lng', 'nome', 'place_id', 'rua',
      'site', 'slug', 'status', 'telefone', 'tipo', 'uf']);
  });

  test('nenhum window.__PF leva campo privado, em página nenhuma', async () => {
    const caminhos = ['/curso/pilates', '/vaga/fisio-pelotas', '/loja/faixa', '/fale-com-a-mari', '/fale-com/thiago', '/clinicas/fisio-centro', '/inscricao/CUR-X'];
    for (const caminho of caminhos) {
      const pf = pfDe((await abrir(h.site, caminho)).corpo.toString());
      const vazadas = [...chaves(pf)].filter(k => PRIVADAS.test(k) && !(caminho.startsWith('/vaga/') && k === 'email'));
      assert.deepEqual(vazadas, [], caminho);
    }
    const curto = pfDe((await abrir(h.curto, '/mariane')).corpo.toString());
    assert.deepEqual(curto, { slug: 'mariane', curto: true });
  });

  test('as páginas dos links de e-mail saem cruas (sem perguntar à API), no-store, no-referrer, noindex, no site e no app', async () => {
    const antes = api.estado.pedidos.length;
    for (const [host, caminho, arquivo] of [[h.site, '/verificar-email?t=abc', 'verificar-email.html'], [h.app, '/verificar-email?t=abc', 'verificar-email.html'],
      [h.site, '/nova-senha?t=abc', 'nova-senha.html'], [h.app, '/nova-senha?t=abc', 'nova-senha.html'], [h.site, '/descadastro?c=1&e=2&h=3', 'descadastro.html']]) {
      const r = await abrir(host, caminho);
      assert.equal(r.status, 200, `${host}${caminho}`);
      assert.ok(r.corpo.equals(disco(arquivo)), `${host}${caminho}`);
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.headers['referrer-policy'], 'no-referrer');
      assert.equal(r.headers['x-robots-tag'], 'noindex');
    }
    assert.equal(api.estado.pedidos.length, antes);
  });

  test('o host curto: o perfil curto com SEO; o username antigo leva 301 ao atual; o que não existe vai ao site (302)', async () => {
    for (const host of [h.curto, h.curtoWww]) {
      const r = await abrir(host, '/mariane');
      assert.equal(r.status, 200, host);
      const html = r.corpo.toString();
      assert.equal(canonicoDe(html), PERFIL.canonico, 'o canônico é o perfil completo no site');
      assert.equal(tituloDe(html), 'Mariane Lapinski — agende sua sessão | PerFisio');
      const antigo = await abrir(host, '/mari-antiga?origem=qr');
      assert.deepEqual([antigo.status, antigo.headers.location], [301, '/mariane?origem=qr']);
      const ninguem = await abrir(host, '/ninguem');
      assert.deepEqual([ninguem.status, ninguem.headers.location], [302, `${SITE}/`]);
    }
  });

  test('o domínio de clínica: a raiz com o SEO da clínica e o canônico no domínio; as páginas do site com o canônico do site', async () => {
    const raiz = await abrir(h.clinica, '/');
    assert.equal(raiz.status, 200);
    const html = raiz.corpo.toString();
    assert.equal(tituloDe(html), CLINICA.titulo);
    assert.equal(canonicoDe(html), 'https://clinicamovimento.com.br/');
    assert.ok(html.endsWith(disco('clinica.html').toString().slice(disco('clinica.html').toString().indexOf('</head>'))));
    const perfil = await abrir(h.clinica, '/fisioterapeuta-pelotas-rs/mariane');
    assert.equal(canonicoDe(perfil.corpo.toString()), PERFIL.canonico);
    const blog = await abrir(h.clinica, '/blog');
    assert.equal(canonicoDe(blog.corpo.toString()), `${SITE}/blog`);
    const faltou = await abrir(h.clinica, '/nao-existe/x');
    assert.equal(faltou.status, 404);
    assert.ok(faltou.corpo.equals(Buffer.from(comBaseNaRaiz(disco('clinica.html').toString()))));
    const naoEh = await abrir('golpe.example.com', '/');
    assert.equal(naoEh.status, 404);
  });

  test('o cache: a mesma página não pergunta de novo (nem o 404)', async () => {
    await abrir(h.site, '/fisioterapeutas-em-pelotas-rs');
    await abrir(h.site, '/fisioterapeutas-em-pelotas-rs');
    await abrir(h.site, '/curso/sumido');
    await abrir(h.site, '/curso/sumido');
    assert.equal(api.contagem('/api/public/seo/cidade/pelotas-rs'), 1);
    assert.equal(api.contagem('/api/public/seo/curso/sumido'), 1);
  });

  test('o sitemap: as fixas, o blog e as da API, no SITE_URL, com escape, sem repetir e sem o que não é caminho', async () => {
    const r = await abrir(h.site, '/sitemap.xml');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/xml; charset=utf-8');
    const xml = r.corpo.toString();
    for (const u of urlsFixasDoSitemap()) assert.ok(xml.includes(`<loc>${SITE}${u.caminho}</loc>`), u.caminho);
    assert.ok(xml.includes(`<loc>${SITE}/curso/pilates</loc><lastmod>2026-12-01</lastmod><priority>0.7</priority>`));
    assert.ok(xml.includes(`<loc>${SITE}/clinica/a&amp;b</loc>`));
    assert.equal(xml.split(`<loc>${SITE}/cursos</loc>`).length, 2);
    assert.ok(!xml.includes('evil') && !xml.includes('sem-barra'));
  });

  test('o /assets/js/ambiente.js tem os endereços de produção', async () => {
    for (const host of [h.site, h.app, h.curto]) {
      const r = await abrir(host, '/assets/js/ambiente.js');
      assert.equal(r.status, 200);
      assert.equal(r.headers['content-type'], 'text/javascript; charset=utf-8');
      const janela = {};
      new Function('window', r.corpo.toString())(janela);
      assert.deepEqual({ ...janela.PF_AMBIENTE }, { ambiente: 'producao', site: SITE, app: 'https://app.perfisio.com.br', curto: 'https://perfis.io' });
    }
    assert.equal(scriptDoAmbiente(configDe('desenvolvimento')).includes('"curto":"http://curto.perfisio.localhost:3300"'), true);
  });

  test('API fora (503): as páginas saem cruas, com 200, e o sitemap sai com as fixas', async () => {
    api.estado.fora = true;
    for (const [caminho, arquivo] of [['/curso/outro', 'curso.html'], ['/fisioterapeuta-pelotas-rs/outra', 'fisio.html'], ['/clinicas/outra', 'clinica-mapa.html'],
      ['/fale-com/outro', 'apresentacao.html']]) {
      const r = await abrir(h.site, caminho);
      assert.equal(r.status, 200, caminho);
      assert.ok(r.corpo.equals(disco(arquivo)), caminho);
    }
    const curto = await abrir(h.curto, '/outra');
    assert.ok(curto.corpo.equals(disco('perfil-curto.html')));
    const xml = (await abrir(h.site, '/sitemap.xml')).corpo.toString();
    assert.ok(xml.includes(`<loc>${SITE}/blog</loc>`));
  });
});

describe('a API de SEO fora do ar (a porta não responde)', () => {
  test('a página sai crua e o front não cai', async () => {
    const config = configDe('producao', { API_URL_INTERNA: `http://127.0.0.1:${await portaLivre()}` });
    const { criarSeo } = await import('../seo.mjs');
    const front = await subir({ config, seo: criarSeo({ config }) });
    try {
      const r = await pedir(front.porta, { host: HOSTS.producao.site, caminho: '/curso/x' });
      assert.equal(r.status, 200);
      assert.ok(r.corpo.equals(disco('curso.html')));
      const sitemap = await pedir(front.porta, { host: HOSTS.producao.site, caminho: '/sitemap.xml' });
      assert.equal(sitemap.status, 200);
    } finally {
      await front.fechar();
    }
  });
});

describe('homologação: nada vai para busca, nem o diretório', () => {
  test('X-Robots-Tag noindex, nofollow nas páginas de SEO (mesmo com indexar), e o ambiente.js de homologação', async () => {
    const api = await subirApiDeSeo();
    const config = configDe('homologacao', { API_URL_INTERNA: api.url });
    const { criarSeo } = await import('../seo.mjs');
    const front = await subir({ config, seo: criarSeo({ config }) });
    try {
      for (const caminho of ['/', '/curso/pilates', '/clinicas', '/fale-com-a-mari', '/inscricao/CUR-X']) {
        const r = await pedir(front.porta, { host: HOSTS.homologacao.site, caminho });
        assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow', caminho);
      }
      const amb = (await pedir(front.porta, { host: HOSTS.homologacao.app, caminho: '/assets/js/ambiente.js' })).corpo.toString();
      assert.match(amb, /"curto":"https:\/\/curto-hml\.perfisio\.com\.br"/);
    } finally {
      await front.fechar();
      await api.fechar();
    }
  });
});

test('o sitemap puro: escape de XML e o SITE_URL da configuração', () => {
  const xml = montarSitemap({ config: configDe('producao'), urlsDaApi: [{ caminho: '/x?a=1&b=<2>', prioridade: '0.5' }] });
  assert.ok(xml.includes(`<loc>${SITE}/x?a=1&amp;b=&lt;2&gt;</loc>`));
});
