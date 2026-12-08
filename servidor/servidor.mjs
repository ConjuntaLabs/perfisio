// ============================================================
// O servidor HTTP do `front` (desenho §1.1, §1.2, §4.7.2).
//
// Um pedido passa por:
//   analisarUrl (400 no escape malformado; 404 em //, ., .., %2f, %5c, %00)
//   → host (400 sem Host válido) → classe do host (hosts.mjs)
//   → /api/*: proxy.mjs, em qualquer host
//   → domínio de clínica: a API confirma o host (clinicas.mjs, com cache)
//   → decidir (rotas.mjs) → arquivo da lista | página (seo.mjs) | texto | 3xx | 404
//
// A página de SEO busca os dados em /api/public/seo/* (seo.mjs, com cache);
// o 404 é a casca da raiz (index.html, ou clinica.html no domínio de
// clínica) com <base href="/">, e o /assets/js/ambiente.js é gerado.
//
// Sem dependência: só o `node:`. Quem sobe o processo é o iniciar.mjs.
// ============================================================

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { cabecalhosDeSeguranca, cacheDoArquivo, montarCsp, PERFIS } from './cabecalhos.mjs';
import { criarVerificadorDeClinicas } from './clinicas.mjs';
import { classificarHost, normalizarHost } from './hosts.mjs';
import { criarProxy, forwardedFor, idDoPedido } from './proxy.mjs';
import { listarPublicados, tipoDe } from './publicacao.mjs';
import { analisarUrl, decidir, ehDaApi } from './rotas.mjs';
import { comBaseNaRaiz, criarSeo, scriptDoAmbiente } from './seo.mjs';

export const RAIZ_DO_REPOSITORIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TEXTO = 'text/plain; charset=utf-8';
const HTML = 'text/html; charset=utf-8';

/**
 * A lista de publicação lida do disco. No desenvolvimento, relida a cada
 * segundo (arquivo novo aparece sem reiniciar); fora dele, uma vez.
 */
function criarIndice(raiz, recarregar) {
  let lista = listarPublicados(raiz);
  let quando = Date.now();
  return () => {
    if (recarregar && Date.now() - quando > 1000) { lista = listarPublicados(raiz); quando = Date.now(); }
    return lista;
  };
}

/** If-None-Match (e, sem ele, If-Modified-Since quando há data): o navegador já tem esta versão */
function naoMudou(req, etag, modificado = null) {
  const inm = req.headers['if-none-match'];
  if (inm) return inm.split(',').map(s => s.trim()).some(t => t === '*' || t.replace(/^W\//, '') === etag.replace(/^W\//, ''));
  if (!modificado) return false;
  const ims = Date.parse(req.headers['if-modified-since'] ?? '');
  return Number.isFinite(ims) && Math.floor(modificado.getTime() / 1000) <= Math.floor(ims / 1000);
}

/**
 * @param {object} p
 * @param {object} p.config                  lerConfig()
 * @param {string} [p.raiz]                  a raiz do repositório (as páginas)
 * @param {object} [p.verificador]           { consultar(host, extras) } (clinicas.mjs)
 * @param {Function} [p.proxy]               (req, res, pedido) => void (proxy.mjs)
 * @param {object} [p.seo]                   { montarPagina, sitemap } (seo.mjs)
 * @param {{ error: Function }} [p.log]
 */
export function criarServidor({
  config,
  raiz = RAIZ_DO_REPOSITORIO,
  verificador = criarVerificadorDeClinicas({ apiUrl: config.apiUrlInterna }),
  proxy = criarProxy({ config }),
  seo = criarSeo({ config }),
  log = console,
} = {}) {
  const csp = montarCsp(config);
  const indice = criarIndice(raiz, config.ambiente === 'desenvolvimento');
  const existe = rel => indice().has(rel);
  const ler = async (rel) => {
    if (!existe(rel)) throw Object.assign(new Error(`fora da lista de publicação: ${rel}`), { code: 'ENOENT' });
    return fs.promises.readFile(path.join(raiz, rel));
  };
  const seguranca = perfil => cabecalhosDeSeguranca(config, csp, perfil ?? {});

  function enviar(req, res, status, cabecalhos, corpo) {
    const buf = corpo == null ? null : Buffer.isBuffer(corpo) ? corpo : Buffer.from(String(corpo));
    if (buf) cabecalhos['Content-Length'] = buf.length;
    res.writeHead(status, cabecalhos);
    res.end(req.method === 'HEAD' || !buf ? undefined : buf);
  }

  function textoSimples(req, res, status, texto, perfil = PERFIS.erro, extras = {}) {
    enviar(req, res, status, { ...seguranca(perfil), 'Content-Type': TEXTO, 'Cache-Control': perfil.cache ?? 'no-cache', ...extras }, texto);
  }

  function jsonDeErro(req, res, status, codigo, erro, requestId) {
    enviar(req, res, status, {
      ...seguranca(PERFIS.erro), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Request-Id': requestId,
    }, JSON.stringify({ erro, codigo, requestId }));
  }

  /** HTML com ETag pelo conteúdo (a página que a P7 monta muda sem o arquivo mudar) */
  function enviarHtml(req, res, status, perfil, corpo) {
    const etag = `"${createHash('sha1').update(corpo).digest('base64url')}"`;
    const cabecalhos = { ...seguranca(perfil), 'Content-Type': HTML, 'Cache-Control': perfil.cache ?? 'no-cache', ETag: etag };
    if (status === 200 && perfil.cache !== 'no-store' && naoMudou(req, etag)) {
      res.writeHead(304, cabecalhos);
      return res.end();
    }
    enviar(req, res, status, cabecalhos, corpo);
  }

  async function servirArquivo(req, res, rel, perfil) {
    let st;
    try { st = await fs.promises.stat(path.join(raiz, rel)); } catch { st = null; }
    if (!st?.isFile()) return textoSimples(req, res, 404, 'Não encontrado');
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const cabecalhos = {
      ...seguranca(perfil),
      'Content-Type': tipoDe(rel),
      'Cache-Control': perfil?.cache ?? cacheDoArquivo(rel),
      ETag: etag,
      'Last-Modified': st.mtime.toUTCString(),
      'Accept-Ranges': 'bytes',
    };
    if (naoMudou(req, etag, st.mtime)) {
      res.writeHead(304, cabecalhos);
      return res.end();
    }

    // Range: sem ele o Safari não toca vídeo
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    let inicio = 0, fim = st.size - 1, status = 200;
    if (range && (range[1] || range[2]) && st.size > 0) {
      if (range[1]) { inicio = Number(range[1]); fim = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1; }
      else { inicio = Math.max(0, st.size - Number(range[2])); }
      if (!(inicio <= fim) || inicio >= st.size) {
        res.writeHead(416, { ...cabecalhos, 'Content-Range': `bytes */${st.size}`, 'Content-Length': 0 });
        return res.end();
      }
      status = 206;
      cabecalhos['Content-Range'] = `bytes ${inicio}-${fim}/${st.size}`;
    }
    cabecalhos['Content-Length'] = st.size === 0 ? 0 : fim - inicio + 1;
    res.writeHead(status, cabecalhos);
    if (req.method === 'HEAD' || st.size === 0) return res.end();
    const leitura = fs.createReadStream(path.join(raiz, rel), { start: inicio, end: fim });
    leitura.on('error', () => res.destroy());
    leitura.pipe(res);
  }

  async function naoEncontrado(req, res, rel, perfil = PERFIS.erro) {
    if (!rel || !existe(rel)) return textoSimples(req, res, 404, 'Não encontrado', perfil);
    return enviarHtml(req, res, 404, perfil, Buffer.from(comBaseNaRaiz((await ler(rel)).toString('utf8'))));
  }
  const casca404 = classe => (classe === 'clinica' ? 'clinica.html' : 'index.html');

  async function atender(req, res) {
    const requestId = idDoPedido(req);
    const url = analisarUrl(req.url);
    const daApi = typeof req.url === 'string' && ehDaApi(req.url.split('?')[0]);

    if (!url.ok) {
      if (daApi) {
        return url.status === 400
          ? jsonDeErro(req, res, 400, 'REQUISICAO_INVALIDA', 'Endereço inválido.', requestId)
          : jsonDeErro(req, res, 404, 'NAO_ENCONTRADO', 'Não encontrado.', requestId);
      }
      return textoSimples(req, res, url.status, url.status === 400 ? 'Endereço inválido' : 'Não encontrado');
    }

    const host = normalizarHost(req.headers.host);
    if (!host) return textoSimples(req, res, 400, 'Host inválido');
    const classe = classificarHost(host, config);

    if (daApi) return proxy(req, res, { urlBruta: req.url, caminho: url.caminho, host, requestId });

    let clinica = null;
    if (classe === 'clinica' && (req.method === 'GET' || req.method === 'HEAD')) {
      clinica = await verificador.consultar(host, { xff: forwardedFor(req), requestId });
    }

    const d = decidir({ metodo: req.method, classe, url }, { config, existe, clinica });
    switch (d.tipo) {
      case 'redireciona':
        // destino montado de URL da configuração + caminho do pedido (ASCII visível, conferido em analisarUrl)
        res.writeHead(d.status, { ...seguranca(PERFIS.texto), Location: d.destino, 'Content-Length': 0 });
        return res.end();

      case 'arquivo':
        return servirArquivo(req, res, d.arquivo, d.perfil);

      case 'pagina': {
        const r = await seo.montarPagina({
          decisao: d, host, classe, url, ler, existe, extras: { xff: forwardedFor(req), requestId },
        });
        if (r.tipo === 'redireciona') {
          res.writeHead(r.status, { ...seguranca(d.perfil), Location: r.destino, 'Content-Length': 0 });
          return res.end();
        }
        if (r.tipo === 'nao-encontrado') return naoEncontrado(req, res, casca404(classe));
        return enviarHtml(req, res, r.status, r.robots ? { ...d.perfil, robots: r.robots } : d.perfil, r.corpo);
      }

      case 'texto':
        return enviar(req, res, 200, { ...seguranca(d.perfil), 'Content-Type': d.tipoConteudo, 'Cache-Control': d.perfil.cache }, d.corpo);

      case 'sitemap':
        return enviar(req, res, 200, {
          ...seguranca(PERFIS.texto), 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-cache',
        }, await seo.sitemap({ xff: forwardedFor(req), requestId, host }));

      case 'ambiente':
        return enviar(req, res, 200, {
          ...seguranca(PERFIS.texto), 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache',
        }, scriptDoAmbiente(config));

      case 'indisponivel':
        return textoSimples(req, res, 503, 'Serviço indisponível. Tente de novo em instantes.',
          { cache: 'no-store', robots: 'noindex' }, { 'Retry-After': '30' });

      case 'metodo-nao-permitido':
        return textoSimples(req, res, 405, 'Método não permitido', PERFIS.erro, { Allow: 'GET, HEAD' });

      default:
        return naoEncontrado(req, res, d.arquivo, d.perfil);
    }
  }

  const servidor = http.createServer((req, res) => {
    atender(req, res).catch((e) => {
      log.error?.(`[front] erro em ${req.method} ${String(req.url).split('?')[0]}: ${e?.stack ?? e}`);
      if (!res.headersSent) textoSimples(req, res, 500, 'Erro interno');
      else res.destroy();
    });
  });
  // Atrás do Traefik (90 s de conexão ociosa): o `front` não fecha antes
  // dele, senão o Traefik reusa uma conexão já fechada e devolve 502
  servidor.keepAliveTimeout = 95_000;
  servidor.headersTimeout = 100_000;
  return servidor;
}
