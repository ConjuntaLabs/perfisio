// As variáveis do `front` (desenho §7.2) e a subida de verdade (iniciar.mjs e saude.mjs)

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

import { lerConfig } from '../config.mjs';
import { AMBIENTES, RAIZ, portaLivre } from './apoio.mjs';

const erroDe = env => { try { lerConfig(env); return null; } catch (e) { return e.message; } };

describe('lerConfig', () => {
  test('desenvolvimento: tudo tem padrão (front na 3300, API na 3200)', () => {
    const c = lerConfig({});
    assert.equal(c.ambiente, 'desenvolvimento');
    assert.equal(c.porta, 3300);
    assert.equal(c.siteUrl, 'http://www.perfisio.localhost:3300');
    assert.equal(c.appUrl, 'http://app.perfisio.localhost:3300');
    assert.equal(c.curtoUrl, 'http://curto.perfisio.localhost:3300');
    assert.equal(c.apiUrlInterna, 'http://localhost:3200');
    assert.equal(c.confiarProxy, 0);
    assert.equal(c.seoCacheSegundos, 0);
  });

  test('homologação e produção: os valores do desenho, 3000, CONFIAR_PROXY 1 e SEO de 60 s', () => {
    const hml = lerConfig(AMBIENTES.homologacao);
    assert.equal(hml.porta, 3000);
    assert.equal(hml.confiarProxy, 1);
    assert.equal(hml.seoCacheSegundos, 60);
    assert.deepEqual(hml.hosts, { site: 'www-hml.perfisio.com.br', app: 'app-hml.perfisio.com.br', curto: ['curto-hml.perfisio.com.br', 'www.curto-hml.perfisio.com.br'], apex: null });
    const prod = lerConfig(AMBIENTES.producao);
    assert.deepEqual(prod.hosts, { site: 'www.perfisio.com.br', app: 'app.perfisio.com.br', curto: ['perfis.io', 'www.perfis.io'], apex: 'perfisio.com.br' });
  });

  test('API_INTERNA_URL vale como sinônimo de API_URL_INTERNA', () => {
    assert.equal(lerConfig({ API_INTERNA_URL: 'http://api:3200' }).apiUrlInterna, 'http://api:3200');
    assert.equal(lerConfig({ API_URL_INTERNA: 'http://a:1', API_INTERNA_URL: 'http://b:2' }).apiUrlInterna, 'http://a:1');
  });

  test('fora do desenvolvimento, as URLs são obrigatórias e https (menos a da API interna)', () => {
    const semSite = { ...AMBIENTES.producao };
    delete semSite.SITE_URL;
    assert.match(erroDe(semSite), /SITE_URL é obrigatória/);
    assert.match(erroDe({ ...AMBIENTES.producao, APP_URL: 'http://app.perfisio.com.br' }), /APP_URL precisa ser https/);
    assert.equal(erroDe({ ...AMBIENTES.producao, API_URL_INTERNA: 'http://api:3200' }), null);
    const semApi = { ...AMBIENTES.homologacao };
    delete semApi.API_URL_INTERNA;
    assert.match(erroDe(semApi), /API_URL_INTERNA é obrigatória/);
  });

  test('recusa o que levaria o front a rotear errado', () => {
    assert.match(erroDe({ NODE_ENV: 'production' }), /AMBIENTE é obrigatório/);
    assert.match(erroDe({ AMBIENTE: 'prod' }), /AMBIENTE precisa ser/);
    assert.match(erroDe({ ...AMBIENTES.producao, CURTO_URL: 'https://www.perfisio.com.br' }), /hosts diferentes/);
    assert.match(erroDe({ ...AMBIENTES.producao, SITE_URL: 'https://www.perfisio.com.br/site' }), /SITE_URL não pode ter caminho/);
    assert.match(erroDe({ ...AMBIENTES.producao, APEX_HOST: 'perfisio.com.br/x' }), /APEX_HOST/);
    assert.match(erroDe({ PORT: 'abc' }), /PORT/);
    assert.match(erroDe({ CONFIAR_PROXY: '9' }), /CONFIAR_PROXY/);
    assert.match(erroDe({ API_URL_INTERNA: 'ftp://api' }), /http ou https/);
  });
});

describe('a subida de verdade', () => {
  test('iniciar.mjs sobe, saude.mjs dá 0, e o SIGTERM para o processo na hora', async () => {
    const porta = await portaLivre();
    const env = { ...process.env, AMBIENTE: 'desenvolvimento', PORT: String(porta), API_URL_INTERNA: 'http://127.0.0.1:1' };
    delete env.NODE_ENV;
    const front = spawn(process.execPath, [path.join(RAIZ, 'servidor', 'iniciar.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      let saida = '';
      front.stdout.on('data', p => { saida += p; });
      for (let i = 0; i < 100 && !saida.includes('na porta'); i++) await new Promise(r => setTimeout(r, 30));
      assert.match(saida, new RegExp(`na porta ${porta}`));

      const saude = spawn(process.execPath, [path.join(RAIZ, 'servidor', 'saude.mjs')], { env, stdio: 'ignore' });
      const [codigo] = await once(saude, 'exit');
      assert.equal(codigo, 0);

      // a API fora não derruba o front: o /api dá 502
      const r = await new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: porta, path: '/api/saude/vivo', headers: { Host: `app.perfisio.localhost:${porta}` } }, (res) => {
          res.resume(); res.on('end', () => resolve(res.statusCode));
        }).on('error', reject);
      });
      assert.equal(r, 502);

      const inicio = Date.now();
      front.kill('SIGTERM');
      const [sair] = await once(front, 'exit');
      assert.equal(sair, 0);
      assert.ok(Date.now() - inicio < 3000);
    } finally {
      if (front.exitCode === null) front.kill('SIGKILL');
    }
  });

  test('configuração errada: sai com 1 e diz o que falta', async () => {
    const env = { ...process.env, NODE_ENV: 'production' };
    delete env.AMBIENTE;
    const front = spawn(process.execPath, [path.join(RAIZ, 'servidor', 'iniciar.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let erro = '';
    front.stderr.on('data', p => { erro += p; });
    const [codigo] = await once(front, 'exit');
    assert.equal(codigo, 1);
    assert.match(erro, /AMBIENTE é obrigatório/);
  });
});
