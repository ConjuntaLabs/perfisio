// A varredura de escape das telas (desenho §8.2, R5 e L2-2). Não é teste:
// o escape.test.mjs a usa, e ela roda sozinha para listar o que falta:
//
//   node servidor/testes/varredura.mjs [arquivo...]
//
// Lê o JavaScript das telas publicadas (os <script> sem src das páginas e os
// .js de assets/) com um analisador léxico pequeno (strings, comentários,
// regex e template literals com ${…} aninhado), e acusa, com arquivo e linha:
//
//   1. num template de HTML (o texto tem uma tag ou uma entidade, ou o
//      template vai direto para innerHTML/insertAdjacentHTML), um ${…} que lê
//      um campo de texto conhecido (`x.nome`, `p.obs`, …) sem passar por
//      esc(), urlSegura() ou corSegura();
//   2. um campo de URL dentro de href/src/action/poster sem urlSegura();
//   3. um campo de cor (`cor`) sem corSegura(), em qualquer template de HTML;
//   4. a concatenação `'<td>' + p.nome + '</td>'` com string de HTML.
//
// Exceção: um comentário `esc: <motivo>` na mesma linha (`// esc: …` no fim
// da linha, ou `/* esc: … */` dentro do ${…}).
//
// É um piso, não uma prova: a variável solta (`${nome}`) e o campo fora da
// lista passam. A lista cobre os campos de texto livre que a API devolve.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Campos de texto livre (vêm de formulário, inclusive anônimo) */
export const CAMPOS_DE_TEXTO = new Set([
  'nome', 'clinica_nome', 'fisio_nome', 'paciente_nome', 'primeiro_nome', 'pacote_nome', 'gestor_nome', 'usuario_nome',
  'apresentador_nome', 'responsavel_nome', 'claim_nome', 'claim_email', 'claim_telefone', 'claim_cargo', 'claim_obs',
  'titulo', 'descricao', 'resumo', 'obs', 'observacoes', 'comentario', 'mensagem', 'texto', 'legenda', 'bio', 'esp',
  'especialidade', 'cidade', 'bairro', 'endereco', 'rua', 'email', 'empresa', 'categoria', 'marca', 'interesse', 'origem',
  'queixa', 'resp_tecnico', 'convenio', 'tipo', 'local', 'frase', 'chamada', 'lead', 'papel', 'cargo', 'motivo',
  'requisitos', 'beneficios', 'jornada', 'horario', 'crefito', 'assunto', 'diagnostico', 'conduta', 'profissao',
  'responsavel', 'contato', 'instrucoes', 'especificacoes', 'onde', 'subjetivo', 'objetivo', 'avaliacao', 'plano',
  'evolucao', 'hipotese', 'historico', 'medicamentos', 'ajustes', 'erro', 'faixa_preco', 'salario_texto', 'telefone',
  'whatsapp', 'cnpj', 'cpf', 'cep', 'uf', 'enviado_por',
]);

/** Campos de URL: em href/src pedem urlSegura() */
export const CAMPOS_DE_URL = new Set([
  'url', 'foto_url', 'foto', 'logo_url', 'logo', 'imagem_url', 'imagem', 'perfil_url', 'link_externo', 'link_online',
  'link', 'site', 'url_curta', 'url_publica', 'checkout', 'capa', 'video', 'poster',
]);

/** Campos de cor: em style pedem corSegura() */
export const CAMPOS_DE_COR = new Set(['cor', 'cor_fundo', 'cor_texto']);

const PROTETORES = /\b(?:esc|urlSegura|corSegura|encodeURIComponent)\s*\(/;
const SO_URL = /\b(?:urlSegura|encodeURIComponent)\s*\(/;
const SO_COR = /\bcorSegura\s*\(/;
const EXCECAO = /(?:\/\/|\/\*)\s*esc:/;

const PALAVRAS_ANTES_DE_REGEX = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

/**
 * O analisador léxico. Devolve os tokens do código (com `linha`) e todos os
 * template literals, inclusive os aninhados:
 *   { tipo: 'template', partes: [texto...], exprs: [{ fonte, linha, tokens, antes }], linha, prefixo }
 */
export function analisar(fonte, linhaInicial = 1) {
  const templates = [];
  let i = 0;
  let linha = linhaInicial;

  const avancar = (n = 1) => {
    for (let k = 0; k < n; k++) { if (fonte[i] === '\n') linha++; i++; }
  };

  function lerString(aspas) {
    const ini = i, l = linha;
    avancar();
    while (i < fonte.length && fonte[i] !== aspas) {
      if (fonte[i] === '\\') avancar();
      else if (fonte[i] === '\n') break; // string quebrada: para na linha
      avancar();
    }
    avancar();
    return { tipo: 'str', valor: fonte.slice(ini + 1, i - 1), linha: l };
  }

  function lerRegex() {
    const l = linha;
    const ini = i;
    avancar();
    let classe = false;
    while (i < fonte.length && fonte[i] !== '\n') {
      const c = fonte[i];
      if (c === '\\') { avancar(2); continue; }
      if (c === '[') classe = true;
      else if (c === ']') classe = false;
      else if (c === '/' && !classe) break;
      avancar();
    }
    avancar();
    while (/[a-z]/i.test(fonte[i] ?? '')) avancar();
    return { tipo: 'regex', valor: fonte.slice(ini, i), linha: l };
  }

  function lerTemplate(prefixo) {
    const t = { tipo: 'template', partes: [], exprs: [], linha, prefixo };
    avancar(); // `
    let parte = '';
    while (i < fonte.length) {
      const c = fonte[i];
      if (c === '\\') { parte += fonte.slice(i, i + 2); avancar(2); continue; }
      if (c === '`') { avancar(); break; }
      if (c === '$' && fonte[i + 1] === '{') {
        t.partes.push(parte);
        const antes = parte;
        parte = '';
        avancar(2);
        const l = linha, ini = i;
        const tokens = lerCodigo('}');
        t.exprs.push({ fonte: fonte.slice(ini, i - 1), linha: l, tokens, antes });
        continue;
      }
      parte += c;
      avancar();
    }
    t.partes.push(parte);
    templates.push(t);
    return t;
  }

  /** Lê código até o `fim` (o `}` que fecha um ${…}) ou o fim da fonte */
  function lerCodigo(fim) {
    const tokens = [];
    let profundidade = 0;
    let anterior = null; // o último token significativo
    while (i < fonte.length) {
      const c = fonte[i];
      if (c === '\n' || c === ' ' || c === '\t' || c === '\r') { avancar(); continue; }
      if (c === '/' && fonte[i + 1] === '/') {
        const l = linha, ini = i;
        while (i < fonte.length && fonte[i] !== '\n') avancar();
        tokens.push({ tipo: 'comentario', valor: fonte.slice(ini, i), linha: l });
        continue;
      }
      if (c === '/' && fonte[i + 1] === '*') {
        const l = linha, ini = i;
        avancar(2);
        while (i < fonte.length && !(fonte[i] === '*' && fonte[i + 1] === '/')) avancar();
        avancar(2);
        tokens.push({ tipo: 'comentario', valor: fonte.slice(ini, i), linha: l });
        continue;
      }
      if (c === '"' || c === "'") { anterior = lerString(c); tokens.push(anterior); continue; }
      if (c === '`') {
        const prefixo = fonte.slice(Math.max(0, i - 60), i);
        const t = lerTemplate(prefixo);
        anterior = { tipo: 'template', ref: t, linha: t.linha };
        tokens.push(anterior);
        continue;
      }
      if (c === '/') {
        const ehRegex = !anterior
          || (anterior.tipo === 'pont' && !/^[)\]}]$/.test(anterior.valor))
          || (anterior.tipo === 'nome' && PALAVRAS_ANTES_DE_REGEX.has(anterior.valor));
        if (ehRegex) { anterior = lerRegex(); tokens.push(anterior); continue; }
      }
      if (/[A-Za-z_$]/.test(c)) {
        const ini = i, l = linha;
        while (i < fonte.length && /[\w$]/.test(fonte[i])) avancar();
        anterior = { tipo: 'nome', valor: fonte.slice(ini, i), linha: l };
        tokens.push(anterior);
        continue;
      }
      if (/[0-9]/.test(c)) {
        const ini = i, l = linha;
        while (i < fonte.length && /[\w.]/.test(fonte[i])) avancar();
        anterior = { tipo: 'num', valor: fonte.slice(ini, i), linha: l };
        tokens.push(anterior);
        continue;
      }
      if (c === '{') profundidade++;
      if (c === '}') {
        if (fim === '}' && profundidade === 0) { avancar(); return tokens; }
        profundidade--;
      }
      anterior = { tipo: 'pont', valor: c, linha };
      tokens.push(anterior);
      avancar();
    }
    return tokens;
  }

  const tokens = lerCodigo(null);
  return { tokens, templates };
}

/** Os campos lidos por um trecho de tokens (`x.campo`, `x?.campo`), sem olhar dentro de strings e templates */
function camposLidos(tokens) {
  const campos = [];
  const p = (k, v) => tokens[k] && tokens[k].tipo === 'pont' && (v === undefined || tokens[k].valor === v);
  for (let k = 1; k < tokens.length; k++) {
    const t = tokens[k];
    if (!(t.tipo === 'nome' && p(k - 1, '.'))) continue;
    // .campo( é chamada de método; .campo.length é número
    if (p(k + 1, '(')) continue;
    if (p(k + 1, '.') && tokens[k + 2]?.valor === 'length') continue;
    // o campo só decide (=== != < > ? && !x typeof [x]): o que sai é outra coisa
    if (p(k + 1, '=') && p(k + 2, '=')) continue;
    if (p(k + 1, '!') && p(k + 2, '=')) continue;
    if (p(k + 1, '<') || p(k + 1, '>')) continue;
    if (p(k + 1, '?') && !p(k + 2, '.') && !p(k + 2, '?')) continue;
    if (p(k + 1, '&') && p(k + 2, '&')) continue;
    // o começo da cadeia a.b?.c: o primeiro nome
    let ini = k - 2;
    if (p(ini, '?')) ini -= 1;
    while (ini >= 2 && tokens[ini]?.tipo === 'nome' && p(ini - 1, '.') && tokens[ini - 2]?.tipo === 'nome') ini -= 2;
    while (ini >= 3 && p(ini - 1, '.') && p(ini - 2, '?') && tokens[ini - 3]?.tipo === 'nome') ini -= 3;
    const antes = tokens[ini - 1];
    if (antes && ((antes.tipo === 'pont' && antes.valor === '!') || antes.valor === 'typeof')) continue;
    if (antes && antes.tipo === 'pont' && antes.valor === '[' && p(k + 1, ']')) continue;
    campos.push(t.valor);
  }
  return campos;
}

/** O código do trecho, sem o conteúdo de strings e templates (para achar os protetores) */
const codigoDe = tokens => tokens.map(t => (t.tipo === 'str' || t.tipo === 'template' || t.tipo === 'regex' ? '""' : t.valor)).join(' ');

const ehHtml = (t) => {
  const texto = t.partes.join('');
  return /<[a-zA-Z!/]/.test(texto) || /&[a-zA-Z#0-9]+;/.test(texto)
    || /(?:innerHTML|outerHTML)\s*\+?=\s*$/.test(t.prefixo) || /insertAdjacentHTML\([^,]*,\s*$/.test(t.prefixo);
};

const ATRIBUTO_DE_URL = /\b(?:href|src|action|poster|formaction|srcset|data-href)\s*=\s*["']?[^"'<>]*$/i;

/** As linhas do código com exceção `esc:` */
function linhasComExcecao(texto, linhaInicial) {
  const s = new Set();
  texto.split('\n').forEach((l, k) => { if (EXCECAO.test(l)) s.add(linhaInicial + k); });
  return s;
}

/**
 * Varre um trecho de JavaScript. Devolve [{ linha, regra, trecho }].
 */
export function varrerJs(fonte, linhaInicial = 1) {
  const { tokens, templates } = analisar(fonte, linhaInicial);
  const excecoes = linhasComExcecao(fonte, linhaInicial);
  const achados = [];
  const acusar = (linha, regra, trecho) => {
    if (!excecoes.has(linha)) achados.push({ linha, regra, trecho: trecho.replace(/\s+/g, ' ').trim().slice(0, 120) });
  };

  for (const t of templates) {
    if (!ehHtml(t)) continue;
    for (const e of t.exprs) {
      const codigo = codigoDe(e.tokens);
      const campos = camposLidos(e.tokens);
      if (!campos.length) continue;
      const fimDaExpr = e.linha + (e.fonte.match(/\n/g) || []).length;
      const comExcecao = [...Array(fimDaExpr - e.linha + 1).keys()].some(k => excecoes.has(e.linha + k)) || EXCECAO.test(e.fonte);
      if (comExcecao) continue;
      const emAtributoDeUrl = ATRIBUTO_DE_URL.test(e.antes);
      const cor = campos.find(c => CAMPOS_DE_COR.has(c));
      if (cor && !SO_COR.test(codigo)) { acusar(e.linha, `cor sem corSegura (.${cor})`, `\${${e.fonte}}`); continue; }
      const url = campos.find(c => CAMPOS_DE_URL.has(c));
      if (url && emAtributoDeUrl && !SO_URL.test(codigo)) { acusar(e.linha, `URL sem urlSegura (.${url})`, `\${${e.fonte}}`); continue; }
      const texto = campos.find(c => CAMPOS_DE_TEXTO.has(c) || CAMPOS_DE_URL.has(c));
      if (texto && !PROTETORES.test(codigo)) acusar(e.linha, `texto sem esc (.${texto})`, `\${${e.fonte}}`);
    }
  }

  // a concatenação com string de HTML: '<b>' + p.nome + '</b>'
  const significativos = tokens.filter(t => t.tipo !== 'comentario');
  const ehStringHtml = t => t && t.tipo === 'str' && /<[a-zA-Z/]|[a-z]=["']?$/.test(t.valor);
  for (let k = 0; k < significativos.length; k++) {
    const t = significativos[k];
    if (!(t.tipo === 'pont' && t.valor === '+')) continue;
    const esq = significativos[k - 1], dir = significativos[k + 1];
    // o operando do outro lado: até o próximo + , ; ) ] } no mesmo nível
    const operando = (inicio, passo) => {
      const ops = [];
      let nivel = 0;
      for (let j = inicio; j >= 0 && j < significativos.length; j += passo) {
        const x = significativos[j];
        if (x.tipo === 'pont') {
          const abre = passo > 0 ? '([{' : ')]}', fecha = passo > 0 ? ')]}' : '([{';
          if (abre.includes(x.valor)) nivel++;
          else if (fecha.includes(x.valor)) { if (nivel === 0) break; nivel--; } else if (nivel === 0 && '+,;?:'.includes(x.valor)) break;
        }
        ops.push(x);
      }
      return passo > 0 ? ops : ops.reverse();
    };
    const verificar = (ops) => {
      const campos = camposLidos(ops);
      const texto = campos.find(c => CAMPOS_DE_TEXTO.has(c) || CAMPOS_DE_URL.has(c) || CAMPOS_DE_COR.has(c));
      if (texto && !PROTETORES.test(codigoDe(ops))) acusar(ops[0].linha, `concatenação sem esc (.${texto})`, ops.map(o => (o.tipo === 'str' ? `'${o.valor}'` : o.valor)).join(''));
    };
    if (ehStringHtml(esq)) verificar(operando(k + 1, 1));
    else if (ehStringHtml(dir)) verificar(operando(k - 1, -1));
  }
  // um mesmo ponto pode ser visto pela esquerda e pela direita
  const vistos = new Set();
  return achados.filter(a => { const c = `${a.linha}|${a.regra}`; if (vistos.has(c)) return false; vistos.add(c); return true; });
}

/** Os <script> sem src de uma página, com a linha onde cada um começa */
export function scriptsDaPagina(html) {
  const blocos = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const atributos = m[1];
    if (/\bsrc\s*=/.test(atributos)) continue;
    if (/type\s*=\s*["']?(?:application\/(?:ld\+)?json|text\/template)/i.test(atributos)) continue;
    const ini = m.index + m[0].indexOf('>') + 1;
    blocos.push({ fonte: m[2], linha: html.slice(0, ini).split('\n').length });
  }
  return blocos;
}

/** Varre um arquivo publicado (.html ou .js): [{ arquivo, linha, regra, trecho }] */
export function varrerArquivo(raiz, rel) {
  const texto = fs.readFileSync(path.join(raiz, rel), 'utf8');
  const blocos = rel.endsWith('.js') ? [{ fonte: texto, linha: 1 }] : scriptsDaPagina(texto);
  return blocos.flatMap(b => varrerJs(b.fonte, b.linha)).map(a => ({ arquivo: rel, ...a }));
}

// node servidor/testes/varredura.mjs [arquivo...]: lista o que falta
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { listarPublicados } = await import('../publicacao.mjs');
  const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const pedidos = process.argv.slice(2);
  const arquivos = pedidos.length ? pedidos : [...listarPublicados(raiz)].filter(r => /\.(html|js)$/.test(r)).sort();
  let total = 0;
  for (const rel of arquivos) {
    for (const a of varrerArquivo(raiz, rel)) {
      total++;
      console.log(`${a.arquivo}:${a.linha}  ${a.regra}  ${a.trecho}`);
    }
  }
  console.log(`\n${total} ponto(s) sem escape`);
  process.exitCode = total ? 1 : 0;
}
