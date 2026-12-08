// As páginas publicadas contra o contrato novo (desenho §8.1, §8.3 e os
// repasses das partes 2 a 6): o script de cada página compila, ninguém pede
// senha de 6 caracteres, ninguém monta link de arquivo com token na URL,
// ninguém chama rota apagada nem lê campo que a API não manda mais, e cada
// página carrega os scripts que usa.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { listarPublicados } from '../publicacao.mjs';
import { scriptsDaPagina } from './varredura.mjs';
import { RAIZ } from './apoio.mjs';

const PUBLICADOS = [...listarPublicados(RAIZ)].sort();
const PAGINAS = PUBLICADOS.filter(r => r.endsWith('.html'));
const CODIGO = PUBLICADOS.filter(r => /\.(html|js)$/.test(r));
const ler = rel => fs.readFileSync(path.join(RAIZ, rel), 'utf8');

/** As linhas de um arquivo que casam com `re` (sem as que têm a exceção `marca`) */
function linhasCom(rel, re, marca) {
  return ler(rel).split('\n').flatMap((l, k) => (re.test(l) && !(marca && l.includes(marca)) ? [`${rel}:${k + 1}: ${l.trim().slice(0, 140)}`] : []));
}

test('o JavaScript de toda página publicada compila (os <script> sem src e os .js de assets/)', () => {
  const erros = [];
  for (const rel of CODIGO) {
    const blocos = rel.endsWith('.js') ? [{ fonte: ler(rel), linha: 1 }] : scriptsDaPagina(ler(rel));
    for (const b of blocos) {
      try { new vm.Script(b.fonte, { filename: rel, lineOffset: b.linha - 1 }); } catch (e) { erros.push(`${rel}:${b.linha}: ${e.message}`); }
    }
  }
  assert.deepEqual(erros, []);
});

test('nenhuma tela pede (nem anuncia) senha de 6 caracteres: o mínimo é 8 (§8.1, item 8)', () => {
  const re = /(?:senha|password)[^\n]*(?:length\s*<\s*6\b|\b6 caracteres|m[ií]n(?:\.|imo)\s*6\b)|minlength=["']?6\b|(?:m[ií]n(?:\.|imo)\s*6|\b6 caracteres)[^\n]*senha/i;
  assert.deepEqual(CODIGO.flatMap(rel => linhasCom(rel, re)), []);
});

test('nenhuma tela monta link com o token na URL (/arquivo?t=, ?t=<token>, ?c=<clínica>) (§8.1, itens 1 e 2; R10)', () => {
  const re = /\/arquivo\?t=|[?&]t=\$\{\s*(?:encodeURIComponent\()?PF\.token|[?&]t='\s*\+\s*(?:encodeURIComponent\()?PF\.token|\/imagem\?t=/;
  assert.deepEqual(CODIGO.flatMap(rel => linhasCom(rel, re)), []);
});

test('nenhuma tela chama rota apagada (desenho §4.8: R28, posts, conta/*) nem lê campo que não vem mais', () => {
  const apagadas = /\/api\/public\/perfis\b|\/api\/public\/galeria\/|\/api\/conta\/(?:agendamentos|cursos|candidaturas)\b|\/api\/(?:admin\/|public\/)?posts\b/;
  // acesso.senha: a API nunca devolve a senha (decisão 7); a tela mostra a que o gestor digitou
  const camposMortos = /\bacesso\.senha\b/;
  assert.deepEqual(CODIGO.flatMap(rel => [...linhasCom(rel, apagadas), ...linhasCom(rel, camposMortos)]), []);
});

test('nenhum script manda para o host de produção fixo: o link curto e o site vêm do ambiente (PF.linkCurto, PF.urls)', () => {
  const re = /['"`]https:\/\/(?:www\.)?perfis\.io\b|location\.href\s*=\s*['"`]https:\/\/(?:www|app)\.perfisio\.com\.br/;
  assert.deepEqual(CODIGO.flatMap(rel => linhasCom(rel, re, 'host: ')), []);
});

test('cada página carrega o que usa: api.js para PF., app.js para App., ambiente.js antes do api.js para os endereços', () => {
  const faltas = [];
  for (const rel of PAGINAS) {
    const html = ler(rel);
    const codigo = scriptsDaPagina(html).map(b => b.fonte).join('\n')
      + [...html.matchAll(/\son[a-z]+="([^"]*)"/g)].map(m => m[1]).join('\n');
    const srcs = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/g)].map(m => m[1].replace(/^(?:\.{0,2}\/)+/, '').split('?')[0]);
    const indice = nome => srcs.indexOf(`assets/js/${nome}`);
    if (/\bPF\.\w/.test(codigo) && indice('api.js') < 0) faltas.push(`${rel}: usa PF. sem assets/js/api.js`);
    if (/\bApp\.\w/.test(codigo) && indice('app.js') < 0) faltas.push(`${rel}: usa App. sem assets/js/app.js`);
    if (/\bPF\.(?:linkCurto|urls)\(/.test(codigo) && !(indice('ambiente.js') >= 0 && indice('ambiente.js') < indice('api.js'))) {
      faltas.push(`${rel}: usa PF.linkCurto/PF.urls sem assets/js/ambiente.js antes do api.js`);
    }
    if (/\bConta\.\w/.test(codigo) && indice('conta.js') < 0) faltas.push(`${rel}: usa Conta. sem assets/js/conta.js`);
  }
  assert.deepEqual(faltas, []);
});

test('toda chamada a App.captcha manda o token no campo `captcha` do corpo', () => {
  const faltas = [];
  for (const rel of CODIGO) {
    const texto = ler(rel);
    if (/App\.captcha\(/.test(texto) && !/\bcaptcha\s*[:,}]/.test(texto)) faltas.push(rel);
  }
  assert.deepEqual(faltas, []);
});
