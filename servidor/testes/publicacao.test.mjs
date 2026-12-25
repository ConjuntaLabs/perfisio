// A lista de publicação (L2-1): só sai o que ela nomeia; nenhum truque de
// caminho (maiúscula, %2e, .., %2f, \, %00) alcança o resto do repositório

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { listarPublicados, publicado, PAGINAS_A_CRIAR, PAGINAS_DA_RAIZ } from '../publicacao.mjs';
import { ehDoSistema } from '../rotas.mjs';
import { comBaseNaRaiz } from '../seo.mjs';
import { CLINICA_ATIVA, HOSTS, RAIZ, configDe, emParalelo, pedir, subir, verificadorFalso } from './apoio.mjs';

const PUBLICADOS = listarPublicados(RAIZ);

/** Todos os arquivos do repositório; de .git e node_modules, uma amostra (não precisa ler 30 mil) */
function arquivosDoRepositorio() {
  const achados = [];
  const amostra = (rel, quantos = 3) => {
    const fila = [rel];
    let n = 0;
    while (fila.length && n < quantos) {
      const atual = fila.shift();
      let itens = [];
      try { itens = fs.readdirSync(path.join(RAIZ, atual), { withFileTypes: true }); } catch { continue; }
      for (const item of itens) {
        const r = `${atual}/${item.name}`;
        if (item.isFile() && n < quantos) { achados.push(r); n++; } else if (item.isDirectory()) fila.push(r);
      }
    }
  };
  const visitar = (rel) => {
    for (const item of fs.readdirSync(path.join(RAIZ, rel || '.'), { withFileTypes: true })) {
      const r = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (item.name === '.git' || item.name === 'node_modules') amostra(r);
        else visitar(r);
      } else if (item.isFile()) achados.push(r);
    }
  };
  visitar('');
  return achados;
}

const codificar = rel => `/${rel.split('/').map(encodeURIComponent).join('/')}`;

/** Os jeitos de pedir o mesmo arquivo tentando passar pela lista */
function truques(rel) {
  const caminho = codificar(rel);
  return [
    caminho,
    caminho.toUpperCase(),
    caminho.replace(/\./g, '%2e'),
    caminho.replace(/\./g, '%2E'),
    `/${rel.split('/').map(encodeURIComponent).join('%2f')}`,
    `/assets/..${caminho}`,
    `/assets/%2e%2e${caminho}`,
    `/assets/..%2f${caminho.slice(1)}`,
    `/app/%2e%2e%2f${caminho.slice(1)}`,
    `/assets\\..\\${caminho.slice(1).replace(/\//g, '\\')}`,
    `/assets/%5c..%5c${caminho.slice(1)}`,
    `/assets/%252e%252e${caminho}`,
    `${caminho}%00.html`,
    `/.${caminho}`,
    `/.${caminho}`.replace('/.', '/./'),
    `/${caminho}`,
    `${caminho}/`,
    `${caminho}.`,
  ];
}

describe('as regras da lista', () => {
  test('publicado(): o que entra', () => {
    for (const rel of ['index.html', 'login.html', 'cadastro.html', 'perfil-curto.html', 'porque-eu-criei-o-perfisio.html',
      'nova-senha.html', 'descadastro.html', 'app/dashboard.html', 'admin/index.html', 'assets/css/app.css',
      'assets/js/api.js', 'assets/img/blog/post01.jpg', 'assets/data/municipios-br.json', 'assets/video/mari.mp4',
      'assets/fontes/inter.woff2']) {
      assert.equal(publicado(rel), true, rel);
    }
  });

  test('publicado(): o que nunca entra', () => {
    for (const rel of ['server/server.js', 'servidor/servidor.mjs', 'servidor/README.md', 'backend/.env', 'backend/src/main.ts',
      'docs/desenho.md', 'node_modules/express/index.js', 'assets/node_modules/x.js', 'assets/server/x.js',
      'package.json', 'package-lock.json', 'assets/package.json', 'Dockerfile', 'Dockerfile.front', 'assets/Dockerfile',
      'README.md', 'assets/LEIA-ME.md', 'assets/js/api.js.map', '.env', '.dockerignore', '.git/config',
      'assets/.env', 'assets/.oculto/x.css', 'app/sub/x.html', 'app/x.js', 'admin/outra.html', 'pagina-nova.html',
      'assets/x.exe', 'assets/x.sh', 'assets/x', 'assets/js/../../server/server.js', 'assets//x.css', 'assets\\x.css',
      'Index.html', 'INDEX.HTML', 'App/dashboard.html', 'ASSETS/css/app.css', '', 'assets/x\0.css']) {
      assert.equal(publicado(rel), false, JSON.stringify(rel));
    }
  });

  test('listarPublicados() não segue link simbólico nem entra em pasta oculta ou fora da lista', () => {
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'front-publicacao-'));
    try {
      const criar = (rel, conteudo = 'x') => {
        fs.mkdirSync(path.dirname(path.join(raiz, rel)), { recursive: true });
        fs.writeFileSync(path.join(raiz, rel), conteudo);
      };
      for (const rel of ['index.html', 'nao-listada.html', 'server/server.js', 'assets/ok.css', 'assets/.env', 'assets/LEIA-ME.md',
        'assets/x.js.map', 'assets/.oculta/y.css', 'app/x.html', 'app/sub/y.html', 'admin/index.html', 'admin/outra.html',
        'backend/assets/z.css', 'package.json']) criar(rel);
      fs.symlinkSync(path.join(raiz, 'server'), path.join(raiz, 'assets', 'atalho'));
      fs.symlinkSync(path.join(raiz, 'server', 'server.js'), path.join(raiz, 'assets', 'atalho.js'));
      assert.deepEqual([...listarPublicados(raiz)].sort(), ['admin/index.html', 'app/x.html', 'assets/ok.css', 'index.html']);
    } finally {
      fs.rmSync(raiz, { recursive: true, force: true });
    }
  });
});

describe('a lista no repositório de hoje', () => {
  test('toda página da raiz existe (menos as que o desenho manda criar) e todo app/*.html entra', () => {
    for (const nome of PAGINAS_DA_RAIZ) {
      if (PAGINAS_A_CRIAR.includes(nome)) continue;
      assert.ok(PUBLICADOS.has(`${nome}.html`), `${nome}.html está na lista e não existe`);
    }
    for (const nome of fs.readdirSync(path.join(RAIZ, 'app')).filter(n => n.endsWith('.html'))) {
      assert.ok(PUBLICADOS.has(`app/${nome}`), `app/${nome}`);
    }
    // toda página .html da raiz do repositório está na lista (uma página nova fora dela daria 404)
    for (const nome of fs.readdirSync(RAIZ).filter(n => n.endsWith('.html'))) {
      assert.ok(PUBLICADOS.has(nome), `${nome} existe na raiz e não está em PAGINAS_DA_RAIZ`);
    }
  });

  test('nada da lista é de pasta proibida, oculto, .md, package*.json ou Dockerfile', () => {
    assert.ok(PUBLICADOS.size > 50);
    for (const rel of PUBLICADOS) {
      assert.doesNotMatch(rel, /(^|\/)(server|servidor|backend|docs|node_modules)\//, rel);
      assert.doesNotMatch(rel, /(^|\/)\./, rel);
      assert.doesNotMatch(rel, /\.md$|(^|\/)package[^/]*\.json$|(^|\/)Dockerfile/i, rel);
      assert.match(rel, /^(app\/[^/]+\.html|admin\/index\.html|assets\/.+|[a-z0-9-]+\.html)$/, rel);
    }
  });
});

describe('pela rede: o repositório inteiro contra a lista', () => {
  const config = configDe('producao');
  const h = HOSTS.producao;
  let front;
  let corpoDo404;
  let corpoDo404DaClinica;
  // milhares de pedidos: conexões reaproveitadas, 16 de cada vez
  const agente = new http.Agent({ keepAlive: true, maxSockets: 16 });

  before(async () => {
    front = await subir({ config, verificador: verificadorFalso({ [h.clinica]: CLINICA_ATIVA }) });
    // a casca do 404 é a página da raiz com <base href="/"> (o CSS relativo não quebra em /x/y)
    corpoDo404 = Buffer.from(comBaseNaRaiz(fs.readFileSync(path.join(RAIZ, 'index.html'), 'utf8')));
    corpoDo404DaClinica = Buffer.from(comBaseNaRaiz(fs.readFileSync(path.join(RAIZ, 'clinica.html'), 'utf8')));
  });
  after(async () => { agente.destroy(); await front.fechar(); });

  const corposDe404 = () => [corpoDo404, corpoDo404DaClinica, Buffer.from('Não encontrado'), Buffer.from('Endereço inválido')];

  test('os casos do desenho §4.7.2 dão 404', async () => {
    for (const caminho of ['/server/server.js', '/package.json', '/backend/.env', '/.git/config', '/node_modules/x', '/%2e%2e/',
      '/servidor/servidor.mjs', '/docs/desenho.md', '/README.md', '/Dockerfile', '/.dockerignore', '/package-lock.json']) {
      const r = await pedir(front.porta, { host: h.site, caminho });
      assert.equal(r.status, 404, caminho);
    }
  });

  test('todo arquivo fora da lista dá 404 (ou 400) no site e no domínio de clínica, com todos os truques', async () => {
    const fora = arquivosDoRepositorio().filter(rel => !PUBLICADOS.has(rel));
    assert.ok(fora.some(r => r.startsWith('server/')), 'o teste precisa ver o server/');
    assert.ok(fora.some(r => r.startsWith('backend/')), 'o teste precisa ver o backend/');
    assert.ok(fora.length > 100, `só ${fora.length} arquivos fora da lista: o passeio pelo repositório falhou?`);
    const casos = fora.flatMap(rel => truques(rel).flatMap(caminho => [h.site, h.clinica].map(host => [host, caminho])));
    await emParalelo(casos, 16, async ([host, caminho]) => {
      const r = await pedir(front.porta, { host, caminho, agente });
      assert.ok(r.status === 404 || r.status === 400, `${host}${caminho} → ${r.status}`);
      assert.ok(corposDe404().some(c => c.equals(r.corpo)), `${host}${caminho}: o corpo do 404 não é o esperado`);
    });
    const pedidos = casos.length;
    assert.ok(pedidos > 3000);
  });

  test('nos outros hosts, arquivo fora da lista nunca sai com 200', async () => {
    const fora = arquivosDoRepositorio().filter(rel => !PUBLICADOS.has(rel));
    const casos = fora.flatMap(rel => truques(rel).slice(0, 8).flatMap(caminho => [h.app, h.curto, h.apex].map(host => [host, caminho])));
    await emParalelo(casos, 16, async ([host, caminho]) => {
      const r = await pedir(front.porta, { host, caminho, agente });
      assert.ok([301, 302, 400, 404].includes(r.status), `${host}${caminho} → ${r.status}`);
    });
  });

  test('todo arquivo da lista sai com 200 e com os bytes do disco, no host dele', async () => {
    // o arquivo cru que leva a outro endereço (HTML_CANONICO) e o que esse endereço serve
    const atalhos = new Map([['index.html', '/'], ['cadastro.html', '/cadastro'], ['clinica-mapa.html', '/clinicas/fisio-centro']]);
    /** A página de SEO ganha o <head>; do </head> em diante, os bytes são os do disco */
    const mesmoArquivo = (corpo, rel) => {
      const disco = fs.readFileSync(path.join(RAIZ, rel));
      if (corpo.equals(disco)) return true;
      if (!rel.endsWith('.html')) return false;
      const corte = b => b.toString('utf8').slice(b.toString('utf8').search(/<\/head\s*>/i));
      return corte(corpo) === corte(disco);
    };
    for (const rel of PUBLICADOS) {
      const caminho = atalhos.get(rel) ?? `/${rel}`;
      const host = ehDoSistema(caminho) ? h.app : h.site;
      const r = await pedir(front.porta, { host, caminho });
      if (r.status === 301) {
        // HTML_CANONICO e /{post}.html: o endereço único da página
        const destino = new URL(r.headers.location, `https://${host}`);
        const r2 = await pedir(front.porta, { host: destino.host, caminho: destino.pathname + destino.search });
        assert.equal(r2.status, 200, `${rel} → ${r.headers.location}`);
        assert.ok(mesmoArquivo(r2.corpo, rel), rel);
        continue;
      }
      assert.equal(r.status, 200, `${host}${caminho}`);
      assert.ok(mesmoArquivo(r.corpo, rel), rel);
    }
  });
});
