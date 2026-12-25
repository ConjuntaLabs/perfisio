// O domínio próprio de clínica: a consulta à API e o cache LRU (L2-13)

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';

import { criarVerificadorDeClinicas } from '../clinicas.mjs';
import { configDe, pedir, portaLivre, subir } from './apoio.mjs';

/** Um fetch falso: `responder(host)` → { status, json } ou lança */
function buscaFalsa(responder) {
  const chamadas = [];
  const buscar = async (url, opcoes) => {
    const host = new URL(url).searchParams.get('host');
    chamadas.push({ url, host, headers: opcoes.headers });
    const r = await responder(host);
    return { status: r.status, json: async () => r.json, body: { cancel: async () => {} } };
  };
  return { buscar, chamadas };
}

const CLINICA = { tipo: 'clinica', clinica: { id: '0b8f7a3e-0000-4000-8000-000000000001', slug: 'movimento', nome: 'Movimento' } };

describe('o verificador de clínicas', () => {
  test('200 é clínica; 404 não é; a pergunta leva o host, o XFF e o X-Request-Id', async () => {
    const { buscar, chamadas } = buscaFalsa(host => (host === 'clinicamovimento.com.br' ? { status: 200, json: CLINICA } : { status: 404 }));
    const v = criarVerificadorDeClinicas({ apiUrl: 'http://api:3200', buscar });
    assert.deepEqual(await v.consultar('clinicamovimento.com.br', { xff: '203.0.113.9', requestId: 'pedido-123456' }),
      { estado: 'clinica', clinica: CLINICA.clinica });
    assert.deepEqual(await v.consultar('outro.com.br'), { estado: 'nao' });
    assert.equal(chamadas[0].url, 'http://api:3200/api/public/seo/host?host=clinicamovimento.com.br');
    assert.equal(chamadas[0].headers['X-Forwarded-For'], '203.0.113.9');
    assert.equal(chamadas[0].headers['X-Forwarded-Host'], 'clinicamovimento.com.br');
    assert.equal(chamadas[0].headers['X-Request-Id'], 'pedido-123456');
  });

  test('a resposta (inclusive a negativa) fica 60 s no cache', async () => {
    let agora = 1_000_000;
    const { buscar, chamadas } = buscaFalsa(host => (host === 'a.com' ? { status: 200, json: CLINICA } : { status: 404 }));
    const v = criarVerificadorDeClinicas({ apiUrl: 'http://api', buscar, agora: () => agora });
    await v.consultar('a.com'); await v.consultar('b.com');
    await v.consultar('a.com'); await v.consultar('b.com');
    assert.equal(chamadas.length, 2);
    agora += 59_000;
    await v.consultar('a.com'); await v.consultar('b.com');
    assert.equal(chamadas.length, 2);
    agora += 2_000;
    await v.consultar('a.com'); await v.consultar('b.com');
    assert.equal(chamadas.length, 4);
  });

  test('10.000 hosts diferentes não passam de 1.000 entradas no cache; sai o usado há mais tempo', async () => {
    const { buscar, chamadas } = buscaFalsa(() => ({ status: 404 }));
    const v = criarVerificadorDeClinicas({ apiUrl: 'http://api', buscar });
    await v.consultar('quente.com');
    for (let i = 0; i < 10_000; i++) {
      await v.consultar(`host-${i}.com`);
      if (i % 500 === 0) await v.consultar('quente.com'); // usado de novo: não sai
      assert.ok(v.tamanho() <= 1000);
    }
    assert.equal(v.tamanho(), 1000);
    const antes = chamadas.length;
    await v.consultar('quente.com');
    await v.consultar('host-9999.com');
    assert.equal(chamadas.length, antes, 'os recentes continuam no cache');
    await v.consultar('host-0.com');
    assert.equal(chamadas.length, antes + 1, 'o mais antigo saiu');
  });

  test('API fora, 5xx ou 429: "indisponivel", sem cache; com resposta anterior, vale a anterior (mesmo vencida)', async () => {
    let agora = 0;
    let modo = 'fora';
    const { buscar, chamadas } = buscaFalsa(() => {
      if (modo === 'fora') throw new Error('ECONNREFUSED');
      if (modo === '503') return { status: 503 };
      if (modo === '429') return { status: 429 };
      return { status: 200, json: CLINICA };
    });
    const v = criarVerificadorDeClinicas({ apiUrl: 'http://api', buscar, agora: () => agora });
    assert.deepEqual(await v.consultar('a.com'), { estado: 'indisponivel' });
    modo = '503';
    assert.deepEqual(await v.consultar('a.com'), { estado: 'indisponivel' });
    modo = '429';
    assert.deepEqual(await v.consultar('a.com'), { estado: 'indisponivel' });
    assert.equal(chamadas.length, 3, 'o erro não entra no cache');
    modo = 'ok';
    assert.equal((await v.consultar('a.com')).estado, 'clinica');
    agora += 120_000; // venceu
    modo = 'fora';
    assert.equal((await v.consultar('a.com')).estado, 'clinica', 'a última resposta vale enquanto a API está fora');
  });

  test('pedidos simultâneos ao mesmo host novo fazem uma consulta só', async () => {
    let liberar;
    const espera = new Promise(r => { liberar = r; });
    const { buscar, chamadas } = buscaFalsa(async () => { await espera; return { status: 200, json: CLINICA }; });
    const v = criarVerificadorDeClinicas({ apiUrl: 'http://api', buscar });
    const todas = Promise.all(Array.from({ length: 10 }, () => v.consultar('a.com')));
    liberar();
    const respostas = await todas;
    assert.equal(chamadas.length, 1);
    assert.ok(respostas.every(r => r.estado === 'clinica'));
  });

  test('200 sem o formato esperado não é clínica', async () => {
    const { buscar } = buscaFalsa(() => ({ status: 200, json: { tipo: 'outro' } }));
    const v = criarVerificadorDeClinicas({ apiUrl: 'http://api', buscar });
    assert.deepEqual(await v.consultar('a.com'), { estado: 'nao' });
  });
});

describe('pela rede, com a API de verdade (falsa)', () => {
  test('o domínio ativo abre a clinica.html; o desconhecido dá 404 seco; a API fora dá 503', async () => {
    const consultas = [];
    const api = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname !== '/api/public/seo/host') { res.writeHead(404); return res.end(); }
      const host = u.searchParams.get('host');
      consultas.push({ host, xff: req.headers['x-forwarded-for'] });
      if (host === 'movimento.clinica.localhost') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(CLINICA));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ erro: 'Não encontrado', codigo: 'NAO_ENCONTRADO' }));
    });
    api.listen(0, '127.0.0.1');
    await once(api, 'listening');
    const config = configDe('desenvolvimento', { API_URL_INTERNA: `http://127.0.0.1:${api.address().port}` });
    const front = await subir({ config, verificador: criarVerificadorDeClinicas({ apiUrl: config.apiUrlInterna }) });
    try {
      const ativa = await pedir(front.porta, { host: 'movimento.clinica.localhost:3300', caminho: '/' });
      assert.equal(ativa.status, 200);
      assert.match(ativa.corpo.toString(), /clinicaId/);
      const deNovo = await pedir(front.porta, { host: 'MOVIMENTO.clinica.localhost:3300', caminho: '/assets/css/app.css' });
      assert.equal(deNovo.status, 200);
      assert.equal(consultas.length, 1, 'a segunda veio do cache (o host é normalizado)');
      assert.equal(consultas[0].xff, '127.0.0.1');

      const desconhecido = await pedir(front.porta, { host: 'golpe.example.com', caminho: '/' });
      assert.equal(desconhecido.status, 404);
      assert.equal(desconhecido.corpo.toString(), 'Não encontrado');
    } finally {
      await front.fechar();
      api.closeAllConnections();
      await new Promise(r => api.close(r));
    }

    const fora = configDe('desenvolvimento', { API_URL_INTERNA: `http://127.0.0.1:${await portaLivre()}` });
    const front2 = await subir({ config: fora, verificador: criarVerificadorDeClinicas({ apiUrl: fora.apiUrlInterna }) });
    try {
      const r = await pedir(front2.porta, { host: 'movimento.clinica.localhost:3300', caminho: '/' });
      assert.equal(r.status, 503);
      assert.equal(r.headers['retry-after'], '30');
      assert.equal(r.headers['cache-control'], 'no-store');
    } finally {
      await front2.fechar();
    }
  });
});
