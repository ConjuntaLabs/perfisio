// ============================================================
// Sobe o `front`: `node servidor/iniciar.mjs` (o CMD do Dockerfile.front).
//
// Configuração errada: sai com 1 e a lista do que corrigir. SIGTERM (o
// Dokploy parando o container) e SIGINT (Ctrl+C): para de aceitar conexão,
// espera os pedidos em andamento até 10 s e sai. O Node é o PID 1 do
// container, que não tem tratador padrão de sinal: sem este, o `docker stop`
// esperaria os 10 s e mataria.
// ============================================================

import { lerConfig } from './config.mjs';
import { criarServidor } from './servidor.mjs';

let config;
try {
  config = lerConfig(process.env);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const servidor = criarServidor({ config });

servidor.listen(config.porta, () => {
  console.log(`[front] PerFisio (${config.ambiente}) na porta ${config.porta}: site ${config.siteUrl}, app ${config.appUrl}, curto ${config.curtoUrl}, API ${config.apiUrlInterna}`);
});

let parando = false;
function parar(sinal) {
  if (parando) return;
  parando = true;
  console.log(`[front] ${sinal}: parando`);
  servidor.close(() => process.exit(0));
  servidor.closeIdleConnections();
  setTimeout(() => process.exit(0), 10_000).unref();
}
process.on('SIGTERM', () => parar('SIGTERM'));
process.on('SIGINT', () => parar('SIGINT'));
