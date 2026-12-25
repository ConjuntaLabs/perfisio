/**
 * O mínimo que uma configuração de produção precisa para subir, com valores
 * da forma dos de produção. Os testes de configuração partem daqui e mudam
 * só o que testam: se a regra de produção ganhar uma variável, ela entra
 * aqui, num lugar só.
 */
export const VARIAVEIS_DE_PRODUCAO = {
  NODE_ENV: 'production',
  AMBIENTE: 'producao',
  TURNSTILE_SECRET: 'x',
  ARQUIVOS_CHAVE_ID: 'x',
  ARQUIVOS_CHAVE_SEGREDO: 'x',
  ARQUIVOS_ENDPOINT: 'https://br-se1.magaluobjects.com',
  ARQUIVOS_PUBLICO_URL: 'https://midia.perfisio.com.br/perfisio-publico',
  // O Traefik e o serviço front na frente (a Cloudflare em DNS only)
  CONFIAR_PROXY: '2',
  APP_URL: 'https://app.perfisio.com.br',
  SITE_URL: 'https://www.perfisio.com.br',
  CURTO_URL: 'https://perfis.io',
  DOMINIO_ALVO: 'app.perfisio.com.br',
  ORIGENS: 'https://perfisio.com.br',
  SMTP_URL: 'smtp://usuario:senha@smtp.exemplo.com.br:587?requireTLS=true',
  // A Stripe (P5): valores de mentira, só com a forma dos de produção
  STRIPE_SECRET_KEY: 'sk_live_exemplo',
  STRIPE_WEBHOOK_SECRET: 'whsec_exemplo',
  VERSAO: '0.1.0+1',
  COMMIT: '0123456789abcdef0123456789abcdef01234567',
} as const;
