#!/bin/sh
# ============================================================
# A subida do container da API (CMD da imagem).
#
#   1. Migra antes de a API escutar, com o dono do schema
#      (DATABASE_URL_MIGRACOES, o pf_dono). Falhou: sai com 1 e a porta
#      nunca abre; o health check nunca fica verde e o Swarm (start-first,
#      rollback) mantém o container antigo no ar, com o banco como estava
#      (as migrations pendentes rodam numa transação só).
#   2. Sobe a API sem a credencial do dono no ambiente (o dono passa por
#      cima da RLS): o `env -u` tira a variável do processo da API, e nem o
#      /proc/<pid>/environ dela a mostra. O `docker exec` (a migration à
#      mão) continua tendo, pela configuração do container.
#   3. `exec`: o Node vira o processo do container e recebe o SIGTERM do
#      deploy (enableShutdownHooks, configurar-app.ts).
#
# Duas instâncias ao mesmo tempo (o container novo ao lado do antigo) não
# aplicam a mesma migration duas vezes: o migrador do Kysely trava
# (pg_advisory_lock) e o segundo não acha nada pendente.
#
#   MIGRAR_NA_SUBIDA=1 (padrão)  migra e sobe
#   MIGRAR_NA_SUBIDA=0           só sobe (a API recusa subir com migration pendente)
#
# Roda da pasta do backend (na imagem, /app), onde estão dist/ e migrations/.
# ============================================================
set -eu
cd "$(dirname "$0")/.."

if [ "${MIGRAR_NA_SUBIDA:-1}" = "1" ]; then
  if [ -z "${DATABASE_URL_MIGRACOES:-}" ]; then
    echo "Falta DATABASE_URL_MIGRACOES (o pf_dono) para migrar na subida; ou suba com MIGRAR_NA_SUBIDA=0." >&2
    exit 1
  fi
  if ! node dist/scripts/migrar.js; then
    echo "As migrations falharam: nada foi aplicado e a API não sobe." >&2
    exit 1
  fi
fi

# A API conecta com o pf_app (DATABASE_URL) e não herda a senha do dono
exec env -u DATABASE_URL_MIGRACOES node dist/src/main.js
