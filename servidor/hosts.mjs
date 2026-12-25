// ============================================================
// A classe de cada host (desenho §1.3). Os hosts vêm das URLs da
// configuração, então a mesma regra vale nos três ambientes:
//
//   classe    desenvolvimento                 homologação                    produção
//   site      www.perfisio.localhost:3300     www-hml.perfisio.com.br        www.perfisio.com.br
//   app       app.perfisio.localhost:3300     app-hml.perfisio.com.br        app.perfisio.com.br
//   curto     curto.perfisio.localhost:3300   curto-hml.perfisio.com.br      perfis.io, www.perfis.io
//   apex      —                               —                              perfisio.com.br (só o 301)
//   clinica   qualquer outro host (o domínio próprio de uma clínica, conferido na API)
//
// A porta não conta: o host é comparado pelo nome.
// ============================================================

const NOME = /^(?=.{1,253}$)[a-z0-9_](?:[a-z0-9_-]{0,62})(?:\.[a-z0-9_](?:[a-z0-9_-]{0,62}))*$/;
const IPV6 = /^\[[0-9a-f:.]+\]$/;

/**
 * O nome do host do header Host, em minúsculas, sem a porta e sem o ponto
 * final; null quando o header falta ou não é um nome de host.
 */
export function normalizarHost(bruto) {
  let h = String(bruto ?? '').trim().toLowerCase();
  if (!h) return null;
  if (h.startsWith('[')) {
    const fim = h.indexOf(']');
    if (fim < 0) return null;
    const resto = h.slice(fim + 1);
    if (resto && !/^:\d{1,5}$/.test(resto)) return null;
    h = h.slice(0, fim + 1);
    return IPV6.test(h) ? h : null;
  }
  const doisPontos = h.indexOf(':');
  if (doisPontos >= 0) {
    if (!/^\d{1,5}$/.test(h.slice(doisPontos + 1))) return null;
    h = h.slice(0, doisPontos);
  }
  h = h.replace(/\.$/, '');
  return NOME.test(h) ? h : null;
}

/** 'site' | 'app' | 'curto' | 'apex' | 'clinica' */
export function classificarHost(host, config) {
  const { hosts } = config;
  if (host === hosts.site) return 'site';
  if (host === hosts.app) return 'app';
  if (hosts.curto.includes(host)) return 'curto';
  if (hosts.apex && host === hosts.apex) return 'apex';
  return 'clinica';
}
