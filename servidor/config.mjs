// ============================================================
// As variáveis do `front` (desenho §7.2), lidas e conferidas uma vez, na
// subida. Faltou ou veio errado: o processo não sobe, com a lista do que
// corrigir (melhor que subir em produção com o host de desenvolvimento).
//
// No desenvolvimento, toda variável tem o padrão da pilha local (front na
// 3300, API na 3200, SeaweedFS na 8334). Na homologação e na produção, as
// URLs são obrigatórias e precisam ser https (menos a da API interna).
// ============================================================

export const AMBIENTES = ['desenvolvimento', 'homologacao', 'producao'];

const HOST_VALIDO = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})*$/;

function padroesDoDesenvolvimento(porta) {
  return {
    SITE_URL: `http://www.perfisio.localhost:${porta}`,
    APP_URL: `http://app.perfisio.localhost:${porta}`,
    CURTO_URL: `http://curto.perfisio.localhost:${porta}`,
    API_URL_INTERNA: 'http://localhost:3200',
    ARQUIVOS_PUBLICO_URL: 'http://localhost:8334/perfisio-publico',
    ARQUIVOS_ENDPOINT: 'http://localhost:8334',
  };
}

function inteiro(bruto, padrao, min, max, nome, erros) {
  if (bruto === undefined || bruto === '') return padrao;
  const n = Number(bruto);
  if (!Number.isInteger(n) || n < min || n > max) {
    erros.push(`${nome} precisa ser um inteiro de ${min} a ${max} (veio "${bruto}")`);
    return padrao;
  }
  return n;
}

/**
 * Lê a configuração do ambiente. Lança um Error com todas as falhas juntas.
 * `API_INTERNA_URL` vale como sinônimo de `API_URL_INTERNA` (o nome do desenho).
 */
export function lerConfig(env = process.env) {
  const erros = [];

  let ambiente = env.AMBIENTE || (env.NODE_ENV === 'production' ? '' : 'desenvolvimento');
  if (!ambiente) {
    erros.push('AMBIENTE é obrigatório com NODE_ENV=production (homologacao ou producao)');
    ambiente = 'producao';
  } else if (!AMBIENTES.includes(ambiente)) {
    erros.push(`AMBIENTE precisa ser um de ${AMBIENTES.join(', ')} (veio "${ambiente}")`);
    ambiente = 'producao';
  }
  const dev = ambiente === 'desenvolvimento';

  const porta = inteiro(env.PORT, dev ? 3300 : 3000, 1, 65535, 'PORT', erros);
  const padrao = dev ? padroesDoDesenvolvimento(porta) : {};

  const url = (nome, { https = !dev, valor } = {}) => {
    const bruto = (valor ?? env[nome] ?? '').trim() || padrao[nome];
    if (!bruto) { erros.push(`${nome} é obrigatória`); return null; }
    let u;
    try { u = new URL(bruto); } catch { erros.push(`${nome} não é uma URL ("${bruto}")`); return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { erros.push(`${nome} precisa ser http ou https`); return null; }
    if (https && u.protocol !== 'https:') { erros.push(`${nome} precisa ser https em ${ambiente}`); return null; }
    if (u.username || u.password || u.search || u.hash) { erros.push(`${nome} não pode ter usuário, senha, consulta nem âncora`); return null; }
    return u;
  };
  const semCaminho = (nome, u) => {
    if (u && u.pathname !== '/') { erros.push(`${nome} não pode ter caminho ("${u.pathname}")`); return null; }
    return u;
  };

  const site = semCaminho('SITE_URL', url('SITE_URL'));
  const app = semCaminho('APP_URL', url('APP_URL'));
  const curto = semCaminho('CURTO_URL', url('CURTO_URL'));
  const api = semCaminho('API_URL_INTERNA',
    url('API_URL_INTERNA', { https: false, valor: env.API_URL_INTERNA || env.API_INTERNA_URL }));
  // estas duas só entram na CSP (img-src, media-src, connect-src)
  const arquivosPublico = url('ARQUIVOS_PUBLICO_URL');
  const arquivosEndpoint = url('ARQUIVOS_ENDPOINT');

  const apex = String(env.APEX_HOST || '').trim().toLowerCase().replace(/\.$/, '') || null;
  if (apex && !HOST_VALIDO.test(apex)) erros.push(`APEX_HOST não é um nome de host ("${apex}")`);

  const confiarProxy = inteiro(env.CONFIAR_PROXY, dev ? 0 : 1, 0, 3, 'CONFIAR_PROXY', erros);
  const seoCacheSegundos = inteiro(env.SEO_CACHE_SEGUNDOS, dev ? 0 : 60, 0, 86400, 'SEO_CACHE_SEGUNDOS', erros);

  const hosts = {
    site: site?.hostname ?? null,
    app: app?.hostname ?? null,
    curto: curto ? [curto.hostname, ...(curto.hostname.startsWith('www.') ? [] : [`www.${curto.hostname}`])] : [],
    apex,
  };
  const todos = [hosts.site, hosts.app, ...hosts.curto, hosts.apex].filter(Boolean);
  if (new Set(todos).size !== todos.length) erros.push(`SITE_URL, APP_URL, CURTO_URL e APEX_HOST precisam de hosts diferentes (${todos.join(', ')})`);

  if (erros.length) {
    const e = new Error(`Configuração do front inválida:\n- ${erros.join('\n- ')}`);
    e.erros = erros;
    throw e;
  }

  return Object.freeze({
    ambiente,
    porta,
    siteUrl: site.origin,
    appUrl: app.origin,
    curtoUrl: curto.origin,
    apiUrlInterna: api.origin,
    arquivosPublicoUrl: arquivosPublico.href.replace(/\/+$/, ''),
    arquivosEndpoint: arquivosEndpoint.href.replace(/\/+$/, ''),
    confiarProxy,
    seoCacheSegundos,
    hosts: Object.freeze({ ...hosts, curto: Object.freeze(hosts.curto) }),
  });
}
