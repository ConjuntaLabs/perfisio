import { Resolver } from 'node:dns/promises';
import type { Config } from '../../config/config.js';

// O domínio próprio da clínica (docs/levantamento/backend-parte-1.md, 4.10):
// a clínica aponta um CNAME para o host do sistema (DOMINIO_ALVO), a API
// confere o DNS e ativa. O certificado é emitido à mão no Dokploy.

const RE_DOMINIO = /^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/;
// Os domínios nossos e os que não são de ninguém: nenhuma clínica os pega
const SUFIXOS_DO_SISTEMA = ['.perfisio.com.br', '.perfis.io', '.localhost', '.traefik.me'];

function hostDe(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Os hosts do sistema (o app, o site e o apex dele, o link curto, o alvo do CNAME) */
export function hostsDoSistema(
  config: Pick<Config, 'APP_URL' | 'SITE_URL' | 'CURTO_URL' | 'DOMINIO_ALVO'>,
): Set<string> {
  const site = hostDe(config.SITE_URL);
  const curto = hostDe(config.CURTO_URL);
  return new Set(
    [
      hostDe(config.APP_URL),
      site,
      site.startsWith('www.') ? site.slice(4) : '',
      curto,
      curto ? `www.${curto}` : '',
      config.DOMINIO_ALVO,
      'localhost',
      'perfisio.com.br',
      'www.perfisio.com.br',
      'perfis.io',
      'www.perfis.io',
    ].filter(Boolean),
  );
}

/**
 * O domínio como a clínica digitou, limpo (normalizarDominio, S:565): sem
 * esquema, caminho, porta e ponto final, em minúsculas. Nulo = não serve: o
 * formato, um IP, um host do sistema ou um subdomínio nosso. Os sufixos de
 * teste (DOMINIOS_DE_TESTE, fora da produção) passam.
 */
export function normalizarDominio(
  bruto: string,
  sistema: ReadonlySet<string>,
  sufixosDeTeste: readonly string[],
): string | null {
  const limpo = bruto
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[/?#].*$/, '')
    .split(':')[0]
    ?.replace(/\.$/, '');
  if (!limpo || limpo.length > 253 || !RE_DOMINIO.test(limpo)) return null;
  // Um IP não é domínio
  if (/^[\d.]+$/.test(limpo)) return null;
  if (sistema.has(limpo)) return null;
  if (sufixosDeTeste.some((sufixo) => sufixo && limpo.endsWith(sufixo) && limpo.length > sufixo.length)) return limpo;
  if (SUFIXOS_DO_SISTEMA.some((sufixo) => limpo.endsWith(sufixo))) return null;
  return limpo;
}

/** O resultado da conferência do DNS (= antigo, dnsAponta S:589) */
export interface ConferenciaDoDns {
  ok: boolean;
  via: 'CNAME' | 'A' | null;
  valor: string | null;
  erro?: string;
}

/** As consultas ao DNS, trocadas por uma versão de teste nos testes */
export abstract class ResolvedorDeDns {
  abstract cname(host: string): Promise<string[]>;
  abstract ipv4(host: string): Promise<string[]>;
}

/** O DNS de verdade, com prazo curto (a tela espera a resposta) */
export class ResolvedorDoNode extends ResolvedorDeDns {
  private readonly resolver = new Resolver({ timeout: 3_000, tries: 2 });

  cname(host: string): Promise<string[]> {
    return this.resolver.resolveCname(host);
  }

  ipv4(host: string): Promise<string[]> {
    return this.resolver.resolve4(host);
  }
}

const soHost = (h: string) => h.toLowerCase().replace(/\.$/, '');

/** O domínio aponta para o sistema: CNAME para o alvo, ou um registro A em comum com o dele. */
export async function dnsAponta(dns: ResolvedorDeDns, dominio: string, alvo: string): Promise<ConferenciaDoDns> {
  try {
    const cnames = (await dns.cname(dominio)).map(soHost);
    if (cnames.includes(alvo)) return { ok: true, via: 'CNAME', valor: cnames.join(', ') };
    if (cnames.length > 0) return { ok: false, via: 'CNAME', valor: cnames.join(', ') };
  } catch {
    // sem CNAME: o registro A
  }
  try {
    const [ips, nossos] = await Promise.all([dns.ipv4(dominio), dns.ipv4(alvo)]);
    if (ips.some((ip) => nossos.includes(ip))) return { ok: true, via: 'A', valor: ips.join(', ') };
    return { ok: false, via: 'A', valor: ips.join(', ') };
  } catch {
    return { ok: false, via: null, valor: null, erro: 'O DNS ainda não responde para esse domínio' };
  }
}
