// ============================================================
// Os cabeçalhos das respostas do `front` (desenho §4.7.2, L2 §3.5).
//
// Toda resposta que o `front` monta (página, arquivo, redirecionamento, 404)
// leva os de segurança. As respostas da API repassadas pelo proxy levam os
// da própria API (helmet); o proxy só completa os que faltarem.
// ============================================================

import path from 'node:path';

// As origens de fora que as páginas carregam hoje (conferido nas telas):
const GOOGLE_LOGIN = 'https://accounts.google.com';          // gsi/client (login.html, cadastro.html, assets/js/conta.js)
const MAPBOX = 'https://api.mapbox.com';                      // mapbox-gl 3.6 (index, fisio, clinica) e o geocoding (app/equipe)
const MAPBOX_BLOCOS = 'https://*.tiles.mapbox.com';           // os blocos do mapa, quando o estilo os pede
const MAPBOX_EVENTOS = 'https://events.mapbox.com';           // a telemetria do mapbox-gl
const TURNSTILE = 'https://challenges.cloudflare.com';        // o captcha (desenho §8.1, item 4)
const CDNJS = 'https://cdnjs.cloudflare.com';                 // o GSAP (assets/js/logo.js)
const FONTES_CSS = 'https://fonts.googleapis.com';
const FONTES = 'https://fonts.gstatic.com';
const AVATAR_GOOGLE = 'https://*.googleusercontent.com';      // a foto da conta Google
const YOUTUBE_IMG = 'https://i.ytimg.com';                    // a capa do vídeo da Mari
const YOUTUBE = 'https://www.youtube-nocookie.com';           // o vídeo da Mari
const STRIPE_CHECKOUT = 'https://checkout.stripe.com';

const origem = u => { try { return new URL(u).origin; } catch { return null; } };
const unicos = lista => [...new Set(lista.filter(Boolean))];

/**
 * A CSP do desenho §4.7.2, com as origens dos baldes da configuração.
 * O 'unsafe-inline' fica porque as telas têm script inline e `onclick`; a
 * CSP não substitui o escape (§8.2): ela corta a exfiltração por
 * connect-src e form-action e o carregamento de script de origem estranha.
 */
export function montarCsp(config) {
  const baldes = unicos([origem(config.arquivosPublicoUrl), origem(config.arquivosEndpoint)]);
  const diretivas = [
    "default-src 'self'",
    `script-src ${["'self'", "'unsafe-inline'", GOOGLE_LOGIN, MAPBOX, TURNSTILE, CDNJS].join(' ')}`,
    `style-src ${["'self'", "'unsafe-inline'", FONTES_CSS, MAPBOX, GOOGLE_LOGIN].join(' ')}`,
    `font-src ${["'self'", FONTES].join(' ')}`,
    `img-src ${unicos(["'self'", 'data:', 'blob:', ...baldes, AVATAR_GOOGLE, YOUTUBE_IMG, MAPBOX]).join(' ')}`,
    `media-src ${unicos(["'self'", 'blob:', ...baldes]).join(' ')}`,
    `connect-src ${unicos(["'self'", ...baldes, MAPBOX, MAPBOX_BLOCOS, MAPBOX_EVENTOS, GOOGLE_LOGIN]).join(' ')}`,
    `frame-src ${[GOOGLE_LOGIN, TURNSTILE, YOUTUBE].join(' ')}`,
    // o mapbox-gl roda os workers a partir de blob:; o child-src é o
    // substituto do worker-src nos navegadores antigos
    "worker-src 'self' blob:",
    'child-src blob:',
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action 'self' ${STRIPE_CHECKOUT}`,
    "frame-ancestors 'none'",
  ];
  if (config.ambiente !== 'desenvolvimento') diretivas.push('upgrade-insecure-requests');
  return diretivas.join('; ');
}

const PERMISSOES = 'camera=(), microphone=(), payment=(), usb=(), geolocation=(self)';

/**
 * Os de segurança de toda resposta do `front`.
 *   perfil.referrer  'no-referrer' nas páginas com código ou token na URL
 *   perfil.robots    'noindex' no sistema, nas páginas com código e no HTML cru
 * Na homologação, nada vai para busca: noindex, nofollow em tudo.
 */
export function cabecalhosDeSeguranca(config, csp, perfil = {}) {
  const c = {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Strict-Transport-Security': 'max-age=31536000',
    'Referrer-Policy': perfil.referrer || 'strict-origin-when-cross-origin',
    'Permissions-Policy': PERMISSOES,
  };
  const robots = config.ambiente === 'homologacao' ? 'noindex, nofollow' : perfil.robots;
  if (robots) c['X-Robots-Tag'] = robots;
  return c;
}

/**
 * O Cache-Control de um arquivo publicado (L2 §3.5): HTML e código
 * revalidam sempre (o deploy das 14h chega às 14h); imagem, fonte e vídeo
 * ficam um dia.
 */
export function cacheDoArquivo(rel) {
  const ext = path.posix.extname(rel).toLowerCase();
  if (['.html', '.css', '.js', '.svg', '.json', '.webmanifest', '.txt'].includes(ext)) return 'no-cache';
  return 'public, max-age=86400';
}

// Os perfis de cabeçalho que a tabela de rotas usa
export const PERFIS = Object.freeze({
  /** página pública (a que a P7 monta com <head>) */
  publica: Object.freeze({ cache: 'no-cache' }),
  /** HTML servido cru pelo nome do arquivo (/fisio.html, /app/x.html, /login.html): fora do índice */
  htmlCru: Object.freeze({ cache: 'no-cache', robots: 'noindex' }),
  /** página com código na URL (/inscricao/:codigo, /candidatura/:codigo) */
  comCodigo: Object.freeze({ cache: 'no-cache', robots: 'noindex', referrer: 'no-referrer' }),
  /** página com token na URL (/verificar-email?t=, /nova-senha?t=, /descadastro?h=) */
  comToken: Object.freeze({ cache: 'no-store', robots: 'noindex', referrer: 'no-referrer' }),
  /** 404 e páginas de erro */
  erro: Object.freeze({ cache: 'no-cache', robots: 'noindex' }),
  /** texto gerado (robots.txt, sitemap.xml) */
  texto: Object.freeze({ cache: 'no-cache' }),
});
