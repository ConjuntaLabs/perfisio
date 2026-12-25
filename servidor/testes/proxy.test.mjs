// O repasse de /api/* (desenho §1.2 e §4.7.2, item 1), contra uma API falsa

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';

import { criarProxy, tempoDoPedido } from '../proxy.mjs';
import { CLINICA_ATIVA, HOSTS, configDe, pedir, portaLivre, subir, verificadorFalso } from './apoio.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');

/** A API falsa: guarda o último pedido (headers e hash do corpo) e responde o que `responder` mandar */
async function subirApiFalsa() {
  const estado = { ultimo: null, responder: null };
  const servidor = http.createServer((req, res) => {
    const pedacos = [];
    req.on('data', p => pedacos.push(p));
    req.on('end', () => {
      const corpo = Buffer.concat(pedacos);
      estado.ultimo = { metodo: req.method, url: req.url, headers: req.headers, corpo, hash: sha(corpo), rawHeaders: req.rawHeaders };
      if (estado.responder) return estado.responder(req, res, estado.ultimo);
      const saida = JSON.stringify({ ok: true, hash: sha(corpo), bytes: corpo.length });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(saida) });
      res.end(saida);
    });
  });
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  return {
    estado,
    url: `http://127.0.0.1:${servidor.address().port}`,
    async fechar() { servidor.closeAllConnections(); await new Promise(r => servidor.close(r)); },
  };
}

describe('o proxy de /api/*', () => {
  const h = HOSTS.producao;
  let api;
  let front;
  let verificador;

  before(async () => {
    api = await subirApiFalsa();
    verificador = verificadorFalso({ [h.clinica]: CLINICA_ATIVA });
    const config = configDe('producao', { API_URL_INTERNA: api.url, CONFIAR_PROXY: '1' });
    front = await subir({ config, verificador });
  });
  after(async () => { await front.fechar(); await api.fechar(); });
  beforeEach(() => { api.estado.ultimo = null; api.estado.responder = null; });

  test('o webhook da Stripe chega byte a byte (o hash bate), com a assinatura', async () => {
    // JSON com espaços, quebra de linha, acento e um byte que não é UTF-8 válido: nada pode mudar
    const corpo = Buffer.concat([Buffer.from('{\n  "id": "evt_1",  "type":"checkout.session.completed", "nome":"João"\r\n}  '), Buffer.from([0xff, 0x00, 0xfe])]);
    const r = await pedir(front.porta, {
      host: h.app, caminho: '/api/stripe/webhook', metodo: 'POST', corpo,
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=1,v1=abc', 'Content-Length': corpo.length },
    });
    assert.equal(r.status, 200);
    assert.equal(api.estado.ultimo.hash, sha(corpo));
    assert.ok(api.estado.ultimo.corpo.equals(corpo));
    assert.equal(api.estado.ultimo.headers['stripe-signature'], 't=1,v1=abc');
    assert.equal(api.estado.ultimo.headers['content-type'], 'application/json');
    assert.equal(api.estado.ultimo.url, '/api/stripe/webhook');
  });

  test('o webhook chunked (sem Content-Length), em qualquer host, chega com os mesmos bytes e o Stripe-Signature idêntico', async () => {
    const assinatura = 't=1733664000,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd,v1=0000,v0=6ffbb59b2300aae63f272406069a9788598b792a944a07aba816edb039989a39';
    const corpo = Buffer.concat([Buffer.from('{"id":"evt_2","data":{"object":{"amount_total":4990,"nome":"Conceição ☃"}}}\n'), Buffer.from([0xc3, 0x28, 0x0d, 0x0a])]);
    for (const host of [h.app, h.site]) {
      api.estado.ultimo = null;
      const resposta = await new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1', port: front.porta, method: 'POST', path: '/api/stripe/webhook', agent: false,
          headers: { Host: host, 'Content-Type': 'application/json; charset=utf-8', 'Stripe-Signature': assinatura, 'Transfer-Encoding': 'chunked' },
        }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
        req.on('error', reject);
        // em pedaços pequenos, com pausa: o proxy não pode juntar nem reordenar
        req.write(corpo.subarray(0, 7));
        setTimeout(() => { req.write(corpo.subarray(7, 40)); req.end(corpo.subarray(40)); }, 20);
      });
      assert.equal(resposta, 200, host);
      assert.ok(api.estado.ultimo.corpo.equals(corpo), host);
      assert.equal(api.estado.ultimo.hash, sha(corpo), host);
      const bruto = api.estado.ultimo.rawHeaders;
      assert.equal(bruto[bruto.findIndex(x => x.toLowerCase() === 'stripe-signature') + 1], assinatura, host);
      assert.equal(api.estado.ultimo.headers['content-type'], 'application/json; charset=utf-8', host);
      assert.equal(api.estado.ultimo.url, '/api/stripe/webhook', host);
    }
  });

  test('um corpo grande (5 MB, binário) e um corpo chunked chegam inteiros', async () => {
    const grande = randomBytes(5 * 1024 * 1024);
    const r = await pedir(front.porta, { host: h.app, caminho: '/api/anexos', metodo: 'POST', corpo: grande, headers: { 'Content-Length': grande.length } });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.corpo).hash, sha(grande));

    // chunked: sem Content-Length
    const partes = [randomBytes(1000), randomBytes(70_000), Buffer.from('fim')];
    const resposta = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: front.porta, method: 'PUT', path: '/api/x', agent: false, headers: { Host: h.app } }, (res) => {
        const p = []; res.on('data', c => p.push(c)); res.on('end', () => resolve({ status: res.statusCode, corpo: Buffer.concat(p) }));
      });
      req.on('error', reject);
      for (const parte of partes) req.write(parte);
      req.end();
    });
    assert.equal(resposta.status, 200);
    assert.equal(JSON.parse(resposta.corpo).hash, sha(Buffer.concat(partes)));
    assert.equal(api.estado.ultimo.headers['transfer-encoding'], 'chunked');
  });

  test('a resposta volta byte a byte, com o status e os headers da API, sem Set-Cookie nem hop-by-hop', async () => {
    const binario = randomBytes(300_000);
    api.estado.responder = (req, res) => {
      res.writeHead(201, 'Criado', {
        'Content-Type': 'application/octet-stream',
        'Content-Length': binario.length,
        'Set-Cookie': 'sessao=1; HttpOnly',
        'X-Request-Id': 'da-api-123456',
        'Cache-Control': 'public, max-age=86400',
        'Keep-Alive': 'timeout=5',
        'X-Lista-Cortada': '1',
      });
      res.end(binario);
    };
    const r = await pedir(front.porta, { host: h.site, caminho: '/api/public/qrcode/x.svg?y=1' });
    assert.equal(r.status, 201);
    assert.ok(r.corpo.equals(binario));
    assert.equal(r.headers['content-type'], 'application/octet-stream');
    assert.equal(r.headers['cache-control'], 'public, max-age=86400');
    assert.equal(r.headers['x-lista-cortada'], '1');
    assert.equal(r.headers['set-cookie'], undefined);
    assert.equal(r.headers['keep-alive'], undefined);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(api.estado.ultimo.url, '/api/public/qrcode/x.svg?y=1');
  });

  test('headers: os da aplicação seguem; hop-by-hop saem; X-Forwarded-* e X-Request-Id entram', async () => {
    await pedir(front.porta, {
      host: h.site, caminho: '/api/despesas?mes=2026-12',
      headers: {
        Authorization: 'Bearer abc',
        'X-Clinica': '0b8f7a3e-0000-4000-8000-000000000001',
        'Idempotency-Key': 'k1',
        Connection: 'keep-alive, X-Segredo-Do-Salto',
        'X-Segredo-Do-Salto': 'nao-passa',
        'Keep-Alive': 'timeout=5',
        'Proxy-Authorization': 'Basic x',
        TE: 'trailers',
        Upgrade: 'websocket',
        'X-Forwarded-For': '203.0.113.9',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'mentira.com',
        'X-Request-Id': 'pedido-do-cliente-1',
      },
    });
    const hd = api.estado.ultimo.headers;
    assert.equal(hd.authorization, 'Bearer abc');
    assert.equal(hd['x-clinica'], '0b8f7a3e-0000-4000-8000-000000000001');
    assert.equal(hd['idempotency-key'], 'k1');
    for (const fora of ['x-segredo-do-salto', 'keep-alive', 'proxy-authorization', 'te', 'upgrade']) assert.equal(hd[fora], undefined, fora);
    // somado: o que veio, mais quem conectou ao front
    assert.equal(hd['x-forwarded-for'], '203.0.113.9, 127.0.0.1');
    // CONFIAR_PROXY=1: o proto do Traefik vale; o host é sempre o que o front usou para rotear
    assert.equal(hd['x-forwarded-proto'], 'https');
    assert.equal(hd['x-forwarded-host'], h.site);
    assert.equal(hd['x-request-id'], 'pedido-do-cliente-1');
    assert.equal(api.estado.ultimo.url, '/api/despesas?mes=2026-12');
  });

  test('sem X-Forwarded-For, entra o endereço de quem conectou; X-Request-Id fora do formato vira um novo', async () => {
    await pedir(front.porta, { host: h.site, caminho: '/api/x', headers: { 'X-Request-Id': 'curto' } });
    assert.equal(api.estado.ultimo.headers['x-forwarded-for'], '127.0.0.1');
    assert.match(api.estado.ultimo.headers['x-request-id'], /^[0-9a-f-]{36}$/);
  });

  test('o domínio de clínica chega à API pelo proxy, com o host dele, sem consultar a clínica', async () => {
    const antes = verificador.consultas.length;
    for (const host of [h.clinica, 'qualquer-dominio.com.br', h.apex, h.curto]) {
      const r = await pedir(front.porta, { host, caminho: '/api/public/clinica-do-host' });
      assert.equal(r.status, 200, host);
      assert.equal(api.estado.ultimo.headers['x-forwarded-host'], host);
      assert.equal(api.estado.ultimo.headers.host, host);
    }
    assert.equal(verificador.consultas.length, antes, 'o /api não depende da consulta do host');
  });

  test('os erros da API passam como vieram', async () => {
    api.estado.responder = (req, res) => {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ erro: 'Nome inválido', codigo: 'NOME_INVALIDO', campo: 'nome' }));
    };
    const r = await pedir(front.porta, { host: h.site, caminho: '/api/public/leads', metodo: 'POST', corpo: '{}' });
    assert.equal(r.status, 422);
    assert.deepEqual(JSON.parse(r.corpo), { erro: 'Nome inválido', codigo: 'NOME_INVALIDO', campo: 'nome' });
  });

  test('Content-Length muito acima do limite: 413 na hora, sem ler o corpo nem chegar à API', async () => {
    // socket cru: só os headers, declarando 40 MB; a resposta não espera o corpo
    const s = net.connect(front.porta, '127.0.0.1');
    await once(s, 'connect');
    s.write(`POST /api/anexos HTTP/1.1\r\nHost: ${h.app}\r\nContent-Type: application/json\r\nContent-Length: ${40 * 1024 * 1024}\r\n\r\n`);
    let resposta = '';
    s.on('data', (p) => { resposta += p; });
    await new Promise((resolve, reject) => {
      s.on('close', resolve);
      setTimeout(() => reject(new Error(`sem resposta: ${resposta}`)), 3000).unref();
    });
    assert.match(resposta, /^HTTP\/1\.1 413 /);
    assert.match(resposta, /"codigo":"ARQUIVO_GRANDE_DEMAIS"/);
    assert.equal(api.estado.ultimo, null);
  });

  test('X-Robots-Tag: noindex no JSON, não nas imagens', async () => {
    assert.equal((await pedir(front.porta, { host: h.site, caminho: '/api/public/profissionais' })).headers['x-robots-tag'], 'noindex');
    assert.equal((await pedir(front.porta, { host: h.site, caminho: '/api/public/fisio-foto/1' })).headers['x-robots-tag'], undefined);
  });
});

describe('o proxy com a API fora ou lenta', () => {
  const h = HOSTS.producao;

  test('API fora: 502 em JSON no formato da API ({ erro, codigo, requestId })', async () => {
    const config = configDe('producao', { API_URL_INTERNA: `http://127.0.0.1:${await portaLivre()}` });
    const front = await subir({ config, verificador: verificadorFalso() });
    try {
      for (const [metodo, caminho, corpo] of [['GET', '/api/saude/vivo'], ['POST', '/api/stripe/webhook', '{"a":1}']]) {
        const r = await pedir(front.porta, { host: h.app, caminho, metodo, corpo, headers: { 'X-Request-Id': 'rastreio-12345' } });
        assert.equal(r.status, 502);
        assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
        const json = JSON.parse(r.corpo);
        assert.equal(json.codigo, 'API_INDISPONIVEL');
        assert.equal(typeof json.erro, 'string');
        assert.equal(json.requestId, 'rastreio-12345');
        assert.equal(r.headers['x-request-id'], 'rastreio-12345');
      }
    } finally { await front.fechar(); }
  });

  test('API fora no meio de um upload grande: o 502 chega ao cliente (sem RST)', async () => {
    const config = configDe('producao', { API_URL_INTERNA: `http://127.0.0.1:${await portaLivre()}` });
    const front = await subir({ config, verificador: verificadorFalso() });
    try {
      for (let i = 0; i < 20; i++) {
        for (const comTamanho of [true, false]) {
          const r = await mandarEmPedacos(front.porta, { pedacos: 64, comTamanho }); // 1 MB
          assert.equal(r.status, 502);
          assert.equal(JSON.parse(r.corpo).codigo, 'API_INDISPONIVEL');
        }
      }
    } finally { await front.fechar(); }
  });

  test('API que não responde: 504 depois do tempo-limite', async () => {
    // aceita a conexão, lê o pedido e nunca responde
    let fechadas = 0;
    const muda = net.createServer((s) => { s.resume(); s.on('close', () => { fechadas++; }); });
    muda.listen(0, '127.0.0.1');
    await once(muda, 'listening');
    const config = configDe('producao', { API_URL_INTERNA: `http://127.0.0.1:${muda.address().port}` });
    const front = await subir({ config, verificador: verificadorFalso(), proxy: criarProxy({ config, tempo: () => 150 }) });
    try {
      const inicio = Date.now();
      const r = await pedir(front.porta, { host: h.app, caminho: '/api/lenta' });
      assert.equal(r.status, 504);
      assert.equal(JSON.parse(r.corpo).codigo, 'API_SEM_RESPOSTA');
      assert.ok(Date.now() - inicio < 3000);
      // o front larga a conexão com a API (não fica um socket pendurado por pedido)
      for (let i = 0; i < 50 && fechadas === 0; i++) await new Promise(r => setTimeout(r, 10));
      assert.equal(fechadas, 1);
    } finally {
      await front.fechar();
      await new Promise(r => muda.close(r));
    }
  });

  test('o tempo-limite: 30 s; 60 s nos uploads', () => {
    assert.equal(tempoDoPedido('GET', '/api/anexos'), 30_000);
    assert.equal(tempoDoPedido('POST', '/api/anexos'), 60_000);
    assert.equal(tempoDoPedido('POST', '/api/fisios/1/foto'), 60_000);
    assert.equal(tempoDoPedido('PUT', '/api/clinica/logo'), 60_000);
    assert.equal(tempoDoPedido('POST', '/api/galeria'), 60_000);
    assert.equal(tempoDoPedido('POST', '/api/social/1/imagem'), 60_000);
    assert.equal(tempoDoPedido('POST', '/api/despesas'), 30_000);
  });
});

/** Manda `pedacos` de 16 KB (com ou sem Content-Length) e devolve a resposta, ou o erro do cliente */
function mandarEmPedacos(porta, { pedacos, comTamanho }) {
  return new Promise((resolve, reject) => {
    const headers = { Host: HOSTS.producao.app, ...(comTamanho ? { 'Content-Length': pedacos * 16 * 1024 } : {}) };
    const req = http.request({ host: '127.0.0.1', port: porta, method: 'POST', path: '/api/anexos', agent: false, headers }, (res) => {
      const p = []; res.on('data', c => p.push(c)); res.on('end', () => resolve({ status: res.statusCode, corpo: Buffer.concat(p) }));
    });
    req.on('error', reject);
    const escrever = (n) => { if (n === 0) return req.end(); req.write(randomBytes(16 * 1024)); setImmediate(() => escrever(n - 1)); };
    escrever(pedacos);
    setTimeout(() => reject(new Error('sem resposta')), 3000).unref();
  });
}

describe('o limite do corpo (com um limite pequeno)', () => {
  let api;
  let front;
  before(async () => {
    api = await subirApiFalsa();
    const config = configDe('producao', { API_URL_INTERNA: api.url });
    front = await subir({ config, verificador: verificadorFalso(), proxy: criarProxy({ config, limite: 64 * 1024 }) });
  });
  after(async () => { await front.fechar(); await api.fechar(); });
  beforeEach(() => { api.estado.ultimo = null; });

  test('corpo chunked que passa do limite: 413 (sempre, sem RST) e a API não recebe o corpo inteiro', async () => {
    for (let i = 0; i < 20; i++) {
      const r = await mandarEmPedacos(front.porta, { pedacos: 8, comTamanho: false }); // 128 KB
      assert.equal(r.status, 413);
      assert.equal(JSON.parse(r.corpo).codigo, 'ARQUIVO_GRANDE_DEMAIS');
      assert.ok(!api.estado.ultimo || api.estado.ultimo.corpo.length < 128 * 1024);
    }
  });

  test('Content-Length pouco acima do limite: 413 depois de ler o corpo, sem chegar à API', async () => {
    for (let i = 0; i < 20; i++) {
      const r = await mandarEmPedacos(front.porta, { pedacos: 6, comTamanho: true }); // 96 KB
      assert.equal(r.status, 413);
      assert.equal(api.estado.ultimo, null);
    }
  });

  test('abaixo do limite passa', async () => {
    const r = await mandarEmPedacos(front.porta, { pedacos: 3, comTamanho: false });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.corpo).bytes, 48 * 1024);
  });
});
