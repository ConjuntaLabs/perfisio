// Os cabeçalhos: tipo de conteúdo, segurança (CSP compatível com as telas), cache e robôs

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { montarCsp, cacheDoArquivo } from '../cabecalhos.mjs';
import { listarPublicados, TIPOS } from '../publicacao.mjs';
import { ehDoSistema } from '../rotas.mjs';
import { CLINICA_ATIVA, HOSTS, RAIZ, configDe, pedir, subir, verificadorFalso } from './apoio.mjs';

const PUBLICADOS = listarPublicados(RAIZ);

function diretivas(csp) {
  return Object.fromEntries(csp.split(';').map(s => s.trim()).filter(Boolean).map(s => {
    const [nome, ...valores] = s.split(/\s+/);
    return [nome, valores];
  }));
}

/** A origem casa com alguma fonte da diretiva (inclusive o curinga *.dominio) */
function permite(fontes, origem) {
  const u = new URL(origem);
  return fontes.some(f => {
    if (f === origem) return true;
    const m = /^https:\/\/\*\.(.+)$/.exec(f);
    return m && u.protocol === 'https:' && u.hostname.endsWith(`.${m[1]}`);
  });
}

const SEGURANCA = ['content-security-policy', 'x-content-type-options', 'x-frame-options', 'strict-transport-security', 'referrer-policy', 'permissions-policy'];

describe('a CSP', () => {
  for (const ambiente of ['desenvolvimento', 'homologacao', 'producao']) {
    test(`${ambiente}: as diretivas do desenho e as origens dos baldes`, () => {
      const config = configDe(ambiente);
      const d = diretivas(montarCsp(config));
      assert.deepEqual(d['default-src'], ["'self'"]);
      assert.deepEqual(d['object-src'], ["'none'"]);
      assert.deepEqual(d['frame-ancestors'], ["'none'"]);
      assert.deepEqual(d['base-uri'], ["'self'"]);
      assert.deepEqual(d['form-action'], ["'self'", 'https://checkout.stripe.com']);
      assert.ok(!montarCsp(config).includes('unsafe-eval'));
      for (const nome of ['img-src', 'media-src', 'connect-src']) {
        assert.ok(d[nome].includes(new URL(config.arquivosPublicoUrl).origin), `${nome} sem o balde público`);
        assert.ok(d[nome].includes(new URL(config.arquivosEndpoint).origin), `${nome} sem o balde privado`);
      }
      assert.equal('upgrade-insecure-requests' in d, ambiente !== 'desenvolvimento');
    });
  }

  test('toda origem de fora que as telas carregam está liberada na diretiva certa', () => {
    const d = diretivas(montarCsp(configDe('producao')));
    const textos = [...PUBLICADOS].filter(r => /\.(html|js|css)$/.test(r)).map(r => [r, fs.readFileSync(path.join(RAIZ, r), 'utf8')]);
    // o que cada tela carrega, pelo jeito como carrega
    const padroes = [
      ['script-src', /<script[^>]*\bsrc=["'](https:\/\/[^"'/]+)/g],
      ['script-src', /(?<!this)\.src\s*=\s*['"`](https:\/\/[^'"`/]+)/g],
      ['script-src', /const CDN = ['"](https:\/\/[^'"/]+)/g],
      ['style-src', /<link[^>]*\bhref=["'](https:\/\/[^"'/]+)[^>]*>/g],
      ['style-src', /\.href\s*=\s*['"`](https:\/\/[^'"`/]+)[^'"`]*\.css/g],
      ['img-src', /<img[^>]*\bsrc=["'](https:\/\/[^"'/]+)/g],
      ['img-src', /this\.src=['"](https:\/\/[^'"/]+)/g],
      ['frame-src', /<iframe[^>]*\bsrc=["'](https:\/\/[^"'/]+)/g],
      ['connect-src', /fetch\(\s*['"`](https:\/\/[^'"`/$]+)/g],
      ['font-src', /url\(\s*['"]?(https:\/\/[^'")/]+)/g],
    ];
    const achadas = [];
    for (const [rel, texto] of textos) {
      for (const [diretiva, re] of padroes) {
        for (const m of texto.matchAll(re)) achadas.push([rel, diretiva, m[1]]);
      }
    }
    assert.ok(achadas.length >= 8, `achou só ${achadas.length} cargas de fora: o teste não está lendo as telas`);
    for (const [rel, diretiva, origem] of achadas) {
      // <link> que não é stylesheet (icon, canonical, preconnect) não conta
      if (diretiva === 'style-src' && origem !== 'https://fonts.googleapis.com' && origem !== 'https://api.mapbox.com') continue;
      assert.ok(permite(d[diretiva], origem), `${rel}: ${origem} fora do ${diretiva}`);
    }
    // e as que vêm de dentro de bibliotecas (sem aparecer no HTML)
    assert.ok(permite(d['font-src'], 'https://fonts.gstatic.com'));
    assert.ok(permite(d['frame-src'], 'https://accounts.google.com'));
    assert.ok(permite(d['frame-src'], 'https://challenges.cloudflare.com'));
    assert.ok(permite(d['script-src'], 'https://challenges.cloudflare.com'));
    assert.ok(permite(d['connect-src'], 'https://events.mapbox.com'));
    assert.ok(permite(d['img-src'], 'https://lh3.googleusercontent.com'));
    assert.ok(d['worker-src'].includes('blob:'));
    assert.ok(d['script-src'].includes("'unsafe-inline'"), 'as telas têm script inline e onclick');
    assert.ok(d['style-src'].includes("'unsafe-inline'"), 'as telas têm style=""');
  });
});

describe('pela rede', () => {
  const config = configDe('producao');
  const h = HOSTS.producao;
  let front;
  before(async () => { front = await subir({ config, verificador: verificadorFalso({ [h.clinica]: CLINICA_ATIVA }) }); });
  after(async () => { await front.fechar(); });

  test('o Content-Type de cada extensão publicada', async () => {
    const porExtensao = new Map();
    for (const rel of PUBLICADOS) {
      const ext = path.extname(rel).toLowerCase();
      if (!porExtensao.has(ext)) porExtensao.set(ext, rel);
    }
    assert.ok(porExtensao.size >= 6);
    for (const [ext, rel] of porExtensao) {
      const caminho = `/${rel}`;
      const r = await pedir(front.porta, { host: ehDoSistema(caminho) ? h.app : h.site, caminho: rel === 'index.html' ? '/' : caminho });
      assert.equal(r.headers['content-type'], TIPOS[ext], rel);
    }
    const robots = await pedir(front.porta, { host: h.site, caminho: '/robots.txt' });
    assert.equal(robots.headers['content-type'], 'text/plain; charset=utf-8');
    const sitemap = await pedir(front.porta, { host: h.site, caminho: '/sitemap.xml' });
    assert.equal(sitemap.headers['content-type'], 'application/xml; charset=utf-8');
  });

  test('os de segurança em toda resposta do front: página, arquivo, 3xx, 404, 405, 400, robots', async () => {
    const casos = [
      [h.site, '/'], [h.site, '/cursos'], [h.site, '/assets/css/app.css'], [h.site, '/assets/img/mockup-perfisio.png'],
      [h.app, '/app/dashboard.html'], [h.app, '/'], [h.site, '/login.html'], [h.site, '/nao-existe'], [h.site, '/server/server.js'],
      [h.site, '/%E0%A4%A'], [h.curto, '/'], [h.curto, '/mariane'], [h.apex, '/'], [h.clinica, '/'], ['outro.com.br', '/'],
      [h.site, '/robots.txt'], [h.site, '/sitemap.xml'],
    ];
    const csp = montarCsp(config);
    for (const [host, caminho] of casos) {
      const r = await pedir(front.porta, { host, caminho });
      for (const nome of SEGURANCA) assert.ok(r.headers[nome], `${host}${caminho} sem ${nome} (${r.status})`);
      assert.equal(r.headers['content-security-policy'], csp);
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.equal(r.headers['x-frame-options'], 'DENY');
      assert.equal(r.headers['strict-transport-security'], 'max-age=31536000');
    }
    const post = await pedir(front.porta, { host: h.site, caminho: '/', metodo: 'POST' });
    for (const nome of SEGURANCA) assert.ok(post.headers[nome], `405 sem ${nome}`);
  });

  test('X-Robots-Tag e Referrer-Policy: fora do índice o sistema, o HTML cru e as páginas com código ou token', async () => {
    const casos = [
      // host, caminho, robots, referrer
      [h.site, '/', undefined, 'strict-origin-when-cross-origin'],
      [h.site, '/cursos', undefined, 'strict-origin-when-cross-origin'],
      [h.site, '/blog', undefined, 'strict-origin-when-cross-origin'],
      [h.site, '/fisioterapeuta/mariane', undefined, 'strict-origin-when-cross-origin'],
      [h.curto, '/mariane', undefined, 'strict-origin-when-cross-origin'],
      [h.clinica, '/', undefined, 'strict-origin-when-cross-origin'],
      [h.app, '/app/dashboard.html', 'noindex', 'strict-origin-when-cross-origin'],
      [h.app, '/admin/', 'noindex', 'strict-origin-when-cross-origin'],
      [h.app, '/login.html', 'noindex', 'strict-origin-when-cross-origin'],
      [h.app, '/cadastro', 'noindex', 'strict-origin-when-cross-origin'],
      [h.site, '/fisio.html', 'noindex', 'strict-origin-when-cross-origin'],
      [h.site, '/inscricao/PF-ABC', 'noindex', 'no-referrer'],
      [h.site, '/candidatura/PF-ABC', 'noindex', 'no-referrer'],
      [h.app, '/verificar-email?t=abc', 'noindex', 'no-referrer'],
      [h.site, '/nao-existe', 'noindex', 'strict-origin-when-cross-origin'],
    ];
    for (const [host, caminho, robots, referrer] of casos) {
      const r = await pedir(front.porta, { host, caminho });
      assert.equal(r.headers['x-robots-tag'], robots, `${host}${caminho}`);
      assert.equal(r.headers['referrer-policy'], referrer, `${host}${caminho}`);
    }
  });

  test('Cache-Control: HTML e código revalidam; imagem fica um dia; página com token não fica', async () => {
    const casos = [
      [h.site, '/', 'no-cache'], [h.site, '/cursos', 'no-cache'], [h.app, '/app/agenda.html', 'no-cache'],
      [h.site, '/assets/css/app.css', 'no-cache'], [h.site, '/assets/js/api.js', 'no-cache'],
      [h.site, '/assets/img/icones.svg', 'no-cache'], [h.site, '/assets/data/municipios-br.json', 'no-cache'],
      [h.site, '/assets/img/mockup-perfisio.png', 'public, max-age=86400'], [h.site, '/assets/img/blog/post01.jpg', 'public, max-age=86400'],
      [h.app, '/verificar-email?t=abc', 'no-store'],
    ];
    for (const [host, caminho, cache] of casos) {
      const r = await pedir(front.porta, { host, caminho });
      assert.equal(r.status, 200, `${host}${caminho}`);
      assert.equal(r.headers['cache-control'], cache, `${host}${caminho}`);
    }
    assert.equal(cacheDoArquivo('assets/video/mari.mp4'), 'public, max-age=86400');
    assert.equal(cacheDoArquivo('assets/fontes/x.woff2'), 'public, max-age=86400');
  });

  test('ETag e 304; Range e 206; 416 fora do arquivo', async () => {
    const caminho = '/assets/img/mockup-perfisio.png';
    const inteiro = await pedir(front.porta, { host: h.site, caminho });
    assert.ok(inteiro.headers.etag);
    const deNovo = await pedir(front.porta, { host: h.site, caminho, headers: { 'If-None-Match': inteiro.headers.etag } });
    assert.equal(deNovo.status, 304);
    assert.equal(deNovo.corpo.length, 0);
    const pedaco = await pedir(front.porta, { host: h.site, caminho, headers: { Range: 'bytes=10-19' } });
    assert.equal(pedaco.status, 206);
    assert.equal(pedaco.headers['content-range'], `bytes 10-19/${inteiro.corpo.length}`);
    assert.ok(pedaco.corpo.equals(inteiro.corpo.subarray(10, 20)));
    const fim = await pedir(front.porta, { host: h.site, caminho, headers: { Range: 'bytes=-5' } });
    assert.ok(fim.corpo.equals(inteiro.corpo.subarray(-5)));
    const fora = await pedir(front.porta, { host: h.site, caminho, headers: { Range: `bytes=${inteiro.corpo.length}-` } });
    assert.equal(fora.status, 416);
    // a página também tem ETag (pelo conteúdo)
    const pagina = await pedir(front.porta, { host: h.site, caminho: '/cursos' });
    const pagina304 = await pedir(front.porta, { host: h.site, caminho: '/cursos', headers: { 'If-None-Match': pagina.headers.etag } });
    assert.equal(pagina304.status, 304);
    // If-Modified-Since sozinho não dá 304 numa página (ela não tem data)
    const ims = await pedir(front.porta, { host: h.site, caminho: '/cursos', headers: { 'If-Modified-Since': new Date().toUTCString() } });
    assert.equal(ims.status, 200);
  });

  test('robots.txt do site e sitemap.xml com o SITE_URL, nunca o Host do pedido', async () => {
    const robots = await pedir(front.porta, { host: h.site, caminho: '/robots.txt' });
    assert.equal(robots.corpo.toString(), 'User-agent: *\nAllow: /\nAllow: /api/public/\nDisallow: /api/\n\nSitemap: https://www.perfisio.com.br/sitemap.xml\n');
    const sitemap = (await pedir(front.porta, { host: h.clinica, caminho: '/sitemap.xml' })).corpo.toString();
    assert.match(sitemap, /<loc>https:\/\/www\.perfisio\.com\.br\/<\/loc>/);
    assert.match(sitemap, /<loc>https:\/\/www\.perfisio\.com\.br\/blog\/porque-eu-criei-o-perfisio<\/loc>/);
    assert.doesNotMatch(sitemap, new RegExp(h.clinica.replace(/\./g, '\\.')));
  });
});

describe('homologação: nada vai para busca', () => {
  const config = configDe('homologacao');
  const h = HOSTS.homologacao;
  let front;
  before(async () => { front = await subir({ config, verificador: verificadorFalso() }); });
  after(async () => { await front.fechar(); });

  test('noindex, nofollow em toda resposta e robots.txt fechado em todo host', async () => {
    for (const [host, caminho] of [[h.site, '/'], [h.site, '/cursos'], [h.site, '/assets/css/app.css'], [h.app, '/login.html'], [h.curto, '/mariane']]) {
      const r = await pedir(front.porta, { host, caminho });
      assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow', `${host}${caminho}`);
    }
    for (const host of [h.site, h.app, h.curto]) {
      const r = await pedir(front.porta, { host, caminho: '/robots.txt' });
      assert.equal(r.corpo.toString(), 'User-agent: *\nDisallow: /\n', host);
    }
  });
});
