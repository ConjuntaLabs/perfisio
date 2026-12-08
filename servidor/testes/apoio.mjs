// Apoio dos testes do `front` (não é teste: o node --test só roda *.test.mjs)

import http from 'node:http';
import { once } from 'node:events';
import { lerConfig } from '../config.mjs';
import { criarServidor, RAIZ_DO_REPOSITORIO } from '../servidor.mjs';
import { criarSeo } from '../seo.mjs';

export const RAIZ = RAIZ_DO_REPOSITORIO;

/** O ambiente de cada um dos três, como no desenho §1.3 e §7.2 */
export const AMBIENTES = {
  desenvolvimento: { AMBIENTE: 'desenvolvimento', PORT: '3300' },
  homologacao: {
    AMBIENTE: 'homologacao',
    SITE_URL: 'https://www-hml.perfisio.com.br',
    APP_URL: 'https://app-hml.perfisio.com.br',
    CURTO_URL: 'https://curto-hml.perfisio.com.br',
    API_URL_INTERNA: 'http://api:3200',
    ARQUIVOS_PUBLICO_URL: 'https://midia-hml.perfisio.com.br/perfisio-publico',
    ARQUIVOS_ENDPOINT: 'https://arquivos-hml.perfisio.com.br',
  },
  producao: {
    AMBIENTE: 'producao',
    SITE_URL: 'https://www.perfisio.com.br',
    APP_URL: 'https://app.perfisio.com.br',
    CURTO_URL: 'https://perfis.io',
    APEX_HOST: 'perfisio.com.br',
    API_URL_INTERNA: 'http://api:3200',
    ARQUIVOS_PUBLICO_URL: 'https://midia.perfisio.com.br/perfisio-publico',
    ARQUIVOS_ENDPOINT: 'https://arquivos.perfisio.com.br',
  },
};

/** Os hosts de cada classe em cada ambiente (a porta vai junto no desenvolvimento) */
export const HOSTS = {
  desenvolvimento: {
    site: 'www.perfisio.localhost:3300', app: 'app.perfisio.localhost:3300', curto: 'curto.perfisio.localhost:3300',
    clinica: 'movimento.clinica.localhost:3300',
  },
  homologacao: {
    site: 'www-hml.perfisio.com.br', app: 'app-hml.perfisio.com.br', curto: 'curto-hml.perfisio.com.br',
    clinica: 'movimento-hml.perfisio.com.br',
  },
  producao: {
    site: 'www.perfisio.com.br', app: 'app.perfisio.com.br', curto: 'perfis.io', curtoWww: 'www.perfis.io',
    apex: 'perfisio.com.br', clinica: 'clinicamovimento.com.br',
  },
};

export function configDe(ambiente, extras = {}) {
  return lerConfig({ ...AMBIENTES[ambiente], ...extras });
}

/** Um verificador de clínica sem API: `mapa` host → { estado, clinica } */
export function verificadorFalso(mapa = {}) {
  const consultas = [];
  return {
    consultas,
    async consultar(host) {
      consultas.push(host);
      return mapa[host] ?? { estado: 'nao' };
    },
  };
}

export const CLINICA_ATIVA = { estado: 'clinica', clinica: { id: '0b8f7a3e-0000-4000-8000-000000000001', slug: 'clinica-movimento', nome: 'Clínica Movimento' } };

/**
 * Uma consulta de SEO sem API: `mapa` caminho → corpo (200), null (404); o
 * caminho fora do mapa é a API fora (a página sai crua). `consultas` guarda o
 * que foi perguntado.
 */
export function consultaDeSeoFalsa(mapa = {}) {
  const consultas = [];
  return {
    consultas,
    async consultar(caminho) {
      consultas.push(caminho);
      if (!(caminho in mapa)) return { estado: 'indisponivel' };
      return mapa[caminho] === null ? { estado: 'nao-encontrado' } : { estado: 'ok', corpo: mapa[caminho] };
    },
  };
}

/** Sobe o `front` numa porta livre (sem `seo`, com a API de SEO fora: as páginas saem cruas) */
export async function subir({ config, ...opcoes }) {
  if (!opcoes.seo) opcoes.seo = criarSeo({ config, consulta: consultaDeSeoFalsa(opcoes.mapaDeSeo) });
  delete opcoes.mapaDeSeo;
  const servidor = criarServidor({ config, log: { error() {} }, ...opcoes });
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const { port } = servidor.address();
  return {
    porta: port,
    async fechar() {
      servidor.closeAllConnections();
      await new Promise(r => servidor.close(r));
    },
  };
}

/**
 * Um pedido HTTP cru: o caminho vai como está (sem a normalização do fetch,
 * que comeria o `..` e o `%2e` dos testes de travessia).
 */
export function pedir(porta, { metodo = 'GET', caminho = '/', host, headers = {}, corpo, agente = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: porta, method: metodo, path: caminho, agent: agente,
      headers: { ...(host === undefined ? {} : { Host: host }), ...headers },
    }, (res) => {
      const pedacos = [];
      res.on('data', p => pedacos.push(p));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, corpo: Buffer.concat(pedacos) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (corpo !== undefined) req.end(corpo); else req.end();
  });
}

/** Roda `tarefa` em cada item, `vagas` de cada vez */
export async function emParalelo(itens, vagas, tarefa) {
  let proximo = 0;
  const trabalhador = async () => {
    while (proximo < itens.length) {
      const i = proximo++;
      await tarefa(itens[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(vagas, itens.length) }, trabalhador));
}

/** Uma porta onde ninguém escuta */
export async function portaLivre() {
  const s = http.createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise(r => s.close(r));
  return port;
}
