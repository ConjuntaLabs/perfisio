import { SLUGS_RESERVADOS } from '../equipe/slugs.js';

// O perfil que o candidato diz ter (L2-8, L2-12; docs/desenho.md, 4, P6, rota
// 33): só o link de um host nosso (o site ou o link curto) nos formatos do
// perfil vira username; o resto fica como link declarado pelo candidato. O
// antigo aceitava `/fisioterapeuta/{slug}` de qualquer domínio e ligava a
// candidatura ao perfil real de outra pessoa.

const USERNAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Os hosts nossos: o do SITE_URL e o do CURTO_URL (com e sem www.) */
export function hostsDosPerfis(siteUrl: string, curtoUrl: string): string[] {
  const hosts = new Set<string>();
  for (const url of [siteUrl, curtoUrl]) {
    try {
      const host = new URL(url).host.toLowerCase();
      hosts.add(host);
      hosts.add(host.startsWith('www.') ? host.slice(4) : `www.${host}`);
    } catch {
      // A configuração já validou as URLs
    }
  }
  return [...hosts];
}

/**
 * O username do link, nos formatos `/fisioterapeuta-{cidade}/{slug}`,
 * `/fisioterapeuta/{slug}` e `/{slug}`, de um dos hosts nossos; senão null.
 * Quem confere se o perfil existe e é público é o serviço.
 */
export function usernameDoLink(link: string, hosts: readonly string[]): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol) || !hosts.includes(url.host.toLowerCase())) return null;
  const partes = url.pathname.split('/').filter(Boolean);
  let slug: string | undefined;
  if (partes.length === 2 && /^fisioterapeuta(-[a-z0-9]+)*$/.test(partes[0] ?? '')) slug = partes[1];
  else if (partes.length === 1) slug = partes[0];
  if (!slug) return null;
  const minusculo = slug.toLowerCase();
  if (minusculo.length < 3 || minusculo.length > 40 || !USERNAME.test(minusculo)) return null;
  if (partes.length === 1 && SLUGS_RESERVADOS.has(minusculo)) return null;
  return minusculo;
}
