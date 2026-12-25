// O escape das telas (desenho §8.2, R5 e L2-2): os helpers de assets/js/api.js
// e a varredura das páginas publicadas (varredura.mjs). Para ver o que falta:
//   node servidor/testes/varredura.mjs [arquivo...]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { listarPublicados } from '../publicacao.mjs';
import { analisar, varrerArquivo, varrerJs } from './varredura.mjs';
import { RAIZ } from './apoio.mjs';

/** O window.PF de assets/js/api.js, num contexto isolado */
function carregarPF(ambiente) {
  const armazenado = new Map();
  const contexto = {
    window: { PF_AMBIENTE: ambiente },
    localStorage: {
      getItem: k => (armazenado.has(k) ? armazenado.get(k) : null),
      setItem: (k, v) => armazenado.set(k, String(v)),
      removeItem: k => armazenado.delete(k),
    },
    location: { search: '', pathname: '/', href: '' },
    URLSearchParams,
  };
  vm.runInNewContext(fs.readFileSync(path.join(RAIZ, 'assets/js/api.js'), 'utf8'), contexto);
  return contexto.window.PF;
}

test('PF.esc escapa & < > " \' e trata null e número', () => {
  const PF = carregarPF();
  assert.equal(PF.esc(`<img src=x onerror="a('b')">&`), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  assert.equal(PF.esc(null), '');
  assert.equal(PF.esc(undefined), '');
  assert.equal(PF.esc(0), '0');
});

test('PF.urlSegura só deixa http(s) e caminho relativo, e não sai do atributo', () => {
  const PF = carregarPF();
  for (const boa of ['https://a.com/x?y=1&z=2', 'http://a.com', '/clinica/x', 'x.html', '?q=1', '#topo', '//cdn.a.com/x.png']) {
    assert.equal(PF.urlSegura(boa), boa, boa);
  }
  for (const ruim of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'java\nscript:x', 'data:text/html,<b>',
    'vbscript:x', 'mailto:a@b.c', 'file:///etc/passwd', '\\\\evil', '/\\evil', '', null, undefined]) {
    assert.equal(PF.urlSegura(ruim), '#', String(ruim));
  }
  assert.equal(PF.urlSegura('https://a.com/"onmouseover="x\'<>'), 'https://a.com/%22onmouseover=%22x%27%3C%3E');
  assert.equal(PF.urlSegura('javascript:x', ''), '');
});

test('PF.urlSegura recusa o esquema escrito com entidade (o href decodifica antes de ler) e mantém o & da consulta', () => {
  const PF = carregarPF();
  for (const ruim of ['&#106;avascript:alert(1)', '&#x6A;avascript:alert(1)', 'javascript&colon;alert(1)', 'java&Tab;script:alert(1)',
    '&#47;&#47;evil.com', 'https&colon;//evil.com']) {
    assert.equal(PF.urlSegura(ruim), '#', ruim);
  }
  assert.equal(PF.urlSegura('https://x.com/?a=1&b=2'), 'https://x.com/?a=1&b=2');
  assert.equal(PF.urlSegura('?a=1&b=2'), '?a=1&b=2');
  assert.equal(PF.urlSegura('/loja?pedido=PED-1&x=2#fim'), '/loja?pedido=PED-1&x=2#fim');
});

test('PF.corSegura só aceita #RRGGBB', () => {
  const PF = carregarPF();
  assert.equal(PF.corSegura('#0daB89'), '#0daB89');
  assert.equal(PF.corSegura('red;background:url(//x)'), '#0DA189');
  assert.equal(PF.corSegura('#fff'), '#0DA189');
  assert.equal(PF.corSegura(null, '#000000'), '#000000');
});

test('PF.linkCurto usa o CURTO_URL do ambiente (e o de produção sem ele)', () => {
  assert.equal(carregarPF({ curto: 'https://curto-hml.perfisio.com.br' }).linkCurto('mari'), 'https://curto-hml.perfisio.com.br/mari');
  assert.equal(carregarPF().linkCurto('mari lapinski', true), 'perfis.io/mari%20lapinski');
  assert.equal(carregarPF().urls().site, 'https://www.perfisio.com.br');
});

test('o analisador léxico não se perde em regex com aspas, comentário e template aninhado', () => {
  const fonte = [
    "const esc = s => String(s).replace(/[&<>\"']/g, c => M[c]); // aspas no regex",
    "/* `isto não é template` */",
    'const x = a / b / c;',
    'el.innerHTML = `<ul>${lista.map(p => `<li>${p.nome}</li>`).join("")}</ul>`;',
  ].join('\n');
  const { templates } = analisar(fonte);
  assert.equal(templates.length, 2);
  const achados = varrerJs(fonte);
  assert.deepEqual(achados.map(a => [a.linha, a.regra]), [[4, 'texto sem esc (.nome)']]);
});

test('a varredura acusa o que falta e aceita o que está protegido', () => {
  const casos = [
    ['h.innerHTML = `<b>${p.nome}</b>`;', 1],
    ['h.innerHTML = `<b>${esc(p.nome)}</b>`;', 0],
    ['h.innerHTML = `<b>${PF.esc(p.nome || "—")}</b>`;', 0],
    ['h.innerHTML = `${p.obs}`;', 1], // sem tag, mas vai para o innerHTML
    ['alert(`Excluir ${p.nome}?`);', 0], // não é HTML
    ['h.innerHTML = `<a href="${esc(p.site)}">x</a>`;', 1], // URL em href pede urlSegura
    ['h.innerHTML = `<a href="${PF.urlSegura(p.site)}">x</a>`;', 0],
    ['h.innerHTML = `<i style="color:${esc(p.cor)}"></i>`;', 1], // cor pede corSegura
    ['h.innerHTML = `<i style="color:${PF.corSegura(p.cor)}"></i>`;', 0],
    ['h.innerHTML = `<b>${p.tipo === "mensal" ? "/mês" : ""}</b>`;', 0], // o campo só decide
    ['h.innerHTML = `<b>${ICONES[p.tipo] || "x"}</b>`;', 0], // chave de mapa
    ['h.innerHTML = `<b>${p.nome.length}</b>`;', 0],
    ['h.innerHTML = `<b>${p.nome /* esc: já vem escapado */}</b>`;', 0],
    ['h.innerHTML = `<b>${p.nome}</b>`; // esc: texto de teste', 0],
    ["h.innerHTML = '<td>' + p.nome + '</td>';", 1],
    ["h.innerHTML = '<td>' + esc(p.nome) + '</td>';", 0],
    ["const t = 'Olá ' + p.nome;", 0],
  ];
  for (const [fonte, esperado] of casos) assert.equal(varrerJs(fonte).length, esperado, fonte);
});

test('nenhuma página publicada interpola texto da API sem esc/urlSegura/corSegura (§8.2)', () => {
  const arquivos = [...listarPublicados(RAIZ)].filter(r => /\.(html|js)$/.test(r)).sort();
  assert.ok(arquivos.includes('admin/index.html') && arquivos.includes('app/agenda.html'));
  const achados = arquivos.flatMap(rel => varrerArquivo(RAIZ, rel));
  assert.deepEqual(achados.map(a => `${a.arquivo}:${a.linha} ${a.regra} ${a.trecho}`), []);
});
