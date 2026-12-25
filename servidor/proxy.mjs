// ============================================================
// O repasse de /api/* para a API (desenho §1.2 e §4.7.2, item 1).
//
// - O corpo vai e volta como stream, byte a byte, sem parse: o webhook da
//   Stripe confere a assinatura sobre o corpo cru.
// - Os headers hop-by-hop saem nos dois sentidos (e os que o Connection
//   nomeia); o Set-Cookie da resposta é descartado (a sessão é Bearer).
// - X-Forwarded-For: o endereço de quem conectou é SOMADO ao que veio. Quem
//   decide em quantos saltos confiar é a API (CONFIAR_PROXY dela).
// - X-Forwarded-Host: o Host que o `front` usou para rotear (a API acha a
//   clínica do domínio próprio por ele). X-Forwarded-Proto: o que o Traefik
//   mandou, se o `front` confia nele (CONFIAR_PROXY ≥ 1), senão o da conexão.
// - O Host original segue (como o passHostHeader do Traefik).
// - X-Request-Id: o que veio, se tiver o formato que a API aceita; senão um
//   novo. Volta no 502/504.
// - Limite de 13 MB no corpo (413 ARQUIVO_GRANDE_DEMAIS). Tempo-limite de
//   30 s sem nenhum byte entre o `front` e a API (60 s nos uploads): 504
//   API_SEM_RESPOSTA. Enquanto o upload anda, o prazo renova.
// - API fora: 502 { erro, codigo: 'API_INDISPONIVEL', requestId } (§0.4).
// - Nada de cache no `front`: o Cache-Control é o que a API mandar.
// ============================================================

import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';

export const LIMITE_DO_CORPO = 13 * 1024 * 1024;
export const TEMPO_PADRAO_MS = 30_000;
export const TEMPO_DE_UPLOAD_MS = 60_000;

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

/** O mesmo formato que a API aceita (backend/src/infra/logs/logs.ts) */
const ID_ACEITAVEL = /^[A-Za-z0-9-]{8,64}$/;

export function idDoPedido(req) {
  const recebido = req.headers['x-request-id'];
  return typeof recebido === 'string' && ID_ACEITAVEL.test(recebido) ? recebido : randomUUID();
}

/** Os headers sem os hop-by-hop (e sem os que o próprio Connection nomeia) */
function semHopByHop(headers, tambem = []) {
  const nomeados = String(headers.connection ?? '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  const fora = new Set([...HOP_BY_HOP, ...nomeados, ...tambem]);
  const saida = {};
  for (const [nome, valor] of Object.entries(headers)) {
    if (!fora.has(nome.toLowerCase())) saida[nome] = valor;
  }
  return saida;
}

/** O endereço de quem conectou, sem o prefixo ::ffff: do IPv4 em socket IPv6 */
export function enderecoDoCliente(req) {
  const ip = req.socket?.remoteAddress ?? '';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/** O X-Forwarded-For que segue para a API: o que veio, mais quem conectou */
export function forwardedFor(req) {
  const veio = req.headers['x-forwarded-for'];
  const anterior = (Array.isArray(veio) ? veio.join(', ') : String(veio ?? '')).trim();
  const ip = enderecoDoCliente(req);
  return anterior ? `${anterior}, ${ip}` : ip;
}

function protocoloDe(req, confiarProxy) {
  if (confiarProxy >= 1) {
    const veio = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
    if (veio === 'https' || veio === 'http') return veio;
  }
  return req.socket?.encrypted ? 'https' : 'http';
}

/** Os uploads em base64 (anexos 12 MB; foto, logo, galeria e imagem 6 MB) têm 60 s */
export function tempoDoPedido(metodo, caminho) {
  if (metodo === 'GET' || metodo === 'HEAD') return TEMPO_PADRAO_MS;
  if (/^\/api\/anexos(?:\/|$)/i.test(caminho)) return TEMPO_DE_UPLOAD_MS;
  if (/(?:foto|logo|galeria|imagem)/i.test(caminho)) return TEMPO_DE_UPLOAD_MS;
  return TEMPO_PADRAO_MS;
}

const emMb = bytes => (bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.round(bytes / 1024)} KB`);

function responderErro(res, status, codigo, erro, requestId, extras = {}) {
  if (res.headersSent) { res.destroy(); return; }
  const corpo = JSON.stringify({ erro, codigo, requestId });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(corpo),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-Id': requestId,
    ...extras,
  });
  res.end(corpo);
}

/**
 * @param {object} p
 * @param {object} p.config        a configuração (apiUrlInterna, confiarProxy)
 * @param {number} [p.limite]      bytes do corpo
 * @param {(metodo: string, caminho: string) => number} [p.tempo]  ms para a API responder
 */
export function criarProxy({ config, limite = LIMITE_DO_CORPO, tempo = tempoDoPedido } = {}) {
  const alvo = new URL(config.apiUrlInterna);
  const modulo = alvo.protocol === 'https:' ? https : http;
  const agente = new modulo.Agent({ keepAlive: true, maxSockets: 256 });

  /**
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   * @param {{ urlBruta: string, caminho: string, host: string, requestId: string }} pedido
   */
  return function repassar(req, res, { urlBruta, caminho, host, requestId }) {
    let paraApi = null;
    let recusado = false;

    /**
     * Responde só depois de ler (e jogar fora) o resto do corpo: o Node fecha
     * a conexão quando a resposta termina antes do pedido, e o cliente ainda
     * escrevendo leva RST e perde a resposta (o 413, o 502 de um upload).
     * Corpo absurdo (o dobro do limite) corta a conexão.
     */
    const depoisDoCorpo = (responder) => {
      if (req.complete || req.destroyed) return responder();
      if (paraApi) req.unpipe(paraApi);
      let descartados = 0;
      req.on('data', (p) => { descartados += p.length; if (descartados > 2 * limite) req.socket?.destroy(); });
      req.once('end', responder);
      req.resume();
    };

    const recusarCorpo = (declarado = 0) => {
      if (recusado) return;
      recusado = true;
      if (paraApi) {
        req.unpipe(paraApi);
        paraApi.destroy(Object.assign(new Error('corpo grande demais'), { code: 'CORPO_GRANDE_DEMAIS' }));
      }
      const mensagem = `O corpo passou do limite de ${emMb(limite)}.`;
      // declarado acima do dobro do limite: 413 na hora, sem ler, e a conexão fecha
      if (declarado > 2 * limite) return responderErro(res, 413, 'ARQUIVO_GRANDE_DEMAIS', mensagem, requestId, { Connection: 'close' });
      depoisDoCorpo(() => { if (!res.headersSent) responderErro(res, 413, 'ARQUIVO_GRANDE_DEMAIS', mensagem, requestId); });
    };

    const declarado = Number(req.headers['content-length']);
    if (Number.isFinite(declarado) && declarado > limite) return recusarCorpo(declarado);

    const headers = semHopByHop(req.headers, ['expect', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-request-id']);
    headers['x-forwarded-for'] = forwardedFor(req);
    headers['x-forwarded-host'] = host;
    headers['x-forwarded-proto'] = protocoloDe(req, config.confiarProxy);
    headers['x-request-id'] = requestId;
    // corpo sem Content-Length (chunked na entrada) segue chunked, em qualquer método
    if (req.headers['transfer-encoding'] && !req.headers['content-length']) headers['transfer-encoding'] = 'chunked';

    let acabou = false;
    paraApi = modulo.request({
      protocol: alvo.protocol,
      hostname: alvo.hostname,
      port: alvo.port || (alvo.protocol === 'https:' ? 443 : 80),
      method: req.method,
      path: urlBruta,
      headers,
      agent: agente,
    });

    // `ms` sem nenhum byte entre o `front` e a API (esperando a resposta, ou
    // no meio dela) derruba o pedido. Enquanto o upload anda, o prazo renova.
    paraApi.setTimeout(tempo(req.method, caminho), () => {
      paraApi.destroy(Object.assign(new Error('tempo esgotado'), { code: 'TEMPO_ESGOTADO' }));
    });

    paraApi.on('response', (daApi) => {
      const saida = semHopByHop(daApi.headers, ['set-cookie']);
      if (!('x-content-type-options' in saida)) saida['x-content-type-options'] = 'nosniff';
      if (!('strict-transport-security' in saida)) saida['strict-transport-security'] = 'max-age=31536000';
      // o JSON da API não é página: o Google pode buscar as fotos, mas não indexa o resto (S:737)
      if (!('x-robots-tag' in saida) && !/foto|logo|galeria|imagem|capa|qrcode/i.test(caminho)) saida['x-robots-tag'] = 'noindex';
      res.writeHead(daApi.statusCode, daApi.statusMessage, saida);
      daApi.pipe(res);
      daApi.on('error', () => res.destroy());
      daApi.on('end', () => { acabou = true; });
    });

    paraApi.on('error', (e) => {
      if (acabou) return;
      if (e.code === 'CORPO_GRANDE_DEMAIS') return; // o 413 sai do recusarCorpo
      if (res.headersSent || res.destroyed) return res.destroy();
      recusado = true; // daqui em diante o corpo só é lido e jogado fora
      const [status, codigo, erro] = e.code === 'TEMPO_ESGOTADO'
        ? [504, 'API_SEM_RESPOSTA', 'O servidor demorou demais para responder. Tente de novo.']
        : [502, 'API_INDISPONIVEL', 'O servidor está indisponível no momento. Tente de novo em instantes.'];
      depoisDoCorpo(() => { if (!res.headersSent && !res.destroyed) responderErro(res, status, codigo, erro, requestId); });
    });

    // o corpo, em stream, contado
    let recebidos = 0;
    req.on('data', (pedaco) => {
      recebidos += pedaco.length;
      if (recebidos > limite) recusarCorpo();
    });
    req.pipe(paraApi);

    // quem pediu desistiu: a API para também
    res.on('close', () => {
      if (!res.writableFinished) paraApi.destroy();
    });
  };
}
