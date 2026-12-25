// Toda página ou arquivo que as telas apontam chega a um arquivo da lista
// (nenhum link dá 404 calado depois da troca do express.static pela lista)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { classificarHost, normalizarHost } from '../hosts.mjs';
import { listarPublicados } from '../publicacao.mjs';
import { analisarUrl, decidir, ehDaApi, ehDoSistema, PAGINAS } from '../rotas.mjs';
import { CLINICA_ATIVA, HOSTS, RAIZ, configDe } from './apoio.mjs';

const config = configDe('producao');
const H = HOSTS.producao;
const PUBLICADOS = listarPublicados(RAIZ);
const existe = rel => PUBLICADOS.has(rel);

/**
 * As referências que a leitura estática não resolve sozinha, com o motivo.
 * Cada uma foi conferida à mão no arquivo.
 */
const EXCECOES = [
  // api.js:46-47: `if (!location.pathname.includes('/admin')) location.href = location.pathname.includes('/app/')
  // ? '../login.html' : 'login.html'`: o 'login.html' só vale fora de /app/ e de /admin
  { arquivo: 'assets/js/api.js', ref: 'login.html', em: /^\/(app|admin)\// },
  // icones-animados.js:8: exemplo de uso num comentário
  { arquivo: 'assets/js/icones-animados.js', ref: '…#casa', em: /./ },
];

/** O endereço em que cada página publicada é aberta (host, caminho) */
function enderecosDe(rel) {
  if (rel === 'perfil-curto.html') return [[H.curto, '/mariane-lapinski']];
  const daTabela = PAGINAS.filter(p => p.arquivo === rel && p.nome !== 'fisio-legado' && p.nome !== 'clinica-legado')
    .map(p => p.exemplo.split('?')[0]);
  const caminhos = daTabela.length ? daTabela : [rel === 'cadastro.html' ? '/cadastro' : `/${rel}`];
  const saida = caminhos.map(c => [ehDoSistema(c) ? H.app : H.site, c]);
  if (rel === 'clinica.html') saida.push([H.clinica, '/']);
  return saida;
}

/** Os scripts locais que a página carrega */
function scriptsDe(html, base) {
  const saida = [];
  for (const m of html.matchAll(/<script[^>]*\bsrc=["']([^"']+)["']/g)) {
    const u = new URL(m[1], base);
    if (u.origin === base.origin) saida.push(u.pathname.slice(1));
  }
  return saida.filter(existe);
}

/** As referências a endereço dentro de um texto (HTML ou JS) */
function referencias(texto) {
  const achadas = new Set();
  const padroes = [
    /\b(?:href|src|action|poster)\s*=\s*"([^"]*)"/g,
    /\b(?:href|src|action|poster)\s*=\s*'([^']*)'/g,
    /location\.(?:href|replace|assign)\s*(?:=|\()\s*(['"`])((?:(?!\1).)*)\1/g,
    /\bhref\s*:\s*(['"`])((?:(?!\1).)*)\1/g,
    /(['"`])([^'"`\s]*\.html(?:[?#][^'"`\s]*)?)\1/g,
  ];
  for (const re of padroes) {
    for (const m of texto.matchAll(re)) achadas.add(m[m.length - 1]);
  }
  return [...achadas];
}

/** A referência vira um endereço testável, ou null (de fora, âncora, montada por variável) */
function normalizar(ref) {
  const r = ref.trim();
  if (!r || r.startsWith('#') || /^\/?\$\{/.test(r) || r.startsWith("' +") || r.startsWith('+')) return null;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(r)) return null; // https:, mailto:, tel:, data:, javascript:, blob:
  if (r.includes("' +") || r.includes('" +')) return null;
  // `/vaga/${esc(c.slug)}` → `/vaga/x`
  return r.replace(/\$\{[^}]*\}/g, 'x');
}

/** Segue a decisão (até 5 redirecionamentos) e diz onde parou */
function seguir(host, caminhoComConsulta) {
  let h = host;
  let alvo = caminhoComConsulta;
  for (let i = 0; i < 6; i++) {
    const url = analisarUrl(alvo);
    if (!url.ok) return { final: `inválido (${url.status})` };
    if (ehDaApi(url.caminhoBruto)) return { ok: true };
    const classe = classificarHost(normalizarHost(h), config);
    const d = decidir({ metodo: 'GET', classe, url }, { config, existe, clinica: CLINICA_ATIVA });
    if (d.tipo === 'redireciona') {
      const u = new URL(d.destino, `https://${h}`);
      h = u.host;
      alvo = u.pathname + u.search;
      continue;
    }
    if (['arquivo', 'pagina', 'texto', 'sitemap', 'ambiente'].includes(d.tipo)) return { ok: true };
    return { final: `${d.tipo} em ${h}${alvo}` };
  }
  return { final: 'redirecionamento demais' };
}

test('todo link, script, estilo e imagem local das telas chega a um arquivo da lista', () => {
  const quebrados = [];
  let conferidos = 0;
  const paginas = [...PUBLICADOS].filter(r => r.endsWith('.html'));
  assert.ok(paginas.length > 40);
  for (const rel of paginas) {
    const html = fs.readFileSync(path.join(RAIZ, rel), 'utf8');
    for (const [host, caminho] of enderecosDe(rel)) {
      const base = new URL(caminho, `https://${host}`);
      const fontes = [[rel, html], ...scriptsDe(html, base).map(js => [js, fs.readFileSync(path.join(RAIZ, js), 'utf8')])];
      for (const [arquivo, texto] of fontes) {
        for (const ref of referencias(texto)) {
          const limpa = normalizar(ref);
          if (limpa === null) continue;
          if (EXCECOES.some(e => e.arquivo === arquivo && e.ref === ref && e.em.test(caminho))) continue;
          const u = new URL(limpa, base);
          if (u.origin !== base.origin) continue;
          conferidos++;
          const r = seguir(u.host, u.pathname + u.search);
          if (!r.ok) quebrados.push(`${arquivo} (aberta em ${host}${caminho}): "${ref}" → ${r.final}`);
        }
      }
    }
  }
  assert.ok(conferidos > 500, `só ${conferidos} referências conferidas: a leitura das telas falhou?`);
  assert.deepEqual([...new Set(quebrados)], []);
});

test('toda página da raiz e do app tem um endereço que a serve', () => {
  for (const rel of [...PUBLICADOS].filter(r => r.endsWith('.html'))) {
    for (const [host, caminho] of enderecosDe(rel)) {
      assert.ok(seguir(host, caminho).ok, `${rel} em ${host}${caminho}`);
    }
  }
});
