// ============================================================
// O HEALTHCHECK do Dockerfile.front: `node servidor/saude.mjs`.
//
// Pede o /robots.txt do host do app ao próprio `front`, pelo 127.0.0.1.
// Não toca a API: com a API fora, o `front` continua saudável (e responde
// 502 no /api), e o Swarm não o reinicia em laço. Sai com 0 se veio 200.
// ============================================================

import http from 'node:http';
import { lerConfig } from './config.mjs';

let config;
try { config = lerConfig(process.env); } catch (e) { console.error(e.message); process.exit(1); }

const pedido = http.get({
  host: '127.0.0.1',
  port: config.porta,
  path: '/robots.txt',
  headers: { Host: new URL(config.appUrl).host },
  timeout: 3000,
}, (r) => {
  r.resume();
  process.exit(r.statusCode === 200 ? 0 : 1);
});
pedido.on('timeout', () => pedido.destroy(new Error('tempo esgotado')));
pedido.on('error', (e) => { console.error(`[saude] ${e.message}`); process.exit(1); });
