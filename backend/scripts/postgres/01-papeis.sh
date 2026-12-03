#!/bin/sh
# Cria o banco e os dois papéis da aplicação quando o volume do Postgres de
# desenvolvimento nasce (docker-entrypoint-initdb.d). O SQL é o papeis.sql,
# o mesmo dos testes (test/apoio/postgres.ts) e do Dokploy (README.md):
#
#   pf_dono  é dono do banco e do schema; só as migrations usam.
#   pf_app   é o papel da API: não é dono de nada, não é superusuário e não
#            tem BYPASSRLS. Recebe GRANT explícito em cada migration.
#
# Se a API conectasse como dona das tabelas, a RLS (a fronteira entre
# clínicas) não valeria para ela, e os testes de isolamento passariam sem
# provar nada.
#
# As senhas vão como variáveis do psql (-v), nunca dentro do texto do SQL:
# uma aspa na senha não quebra nem injeta nada.
set -eu

PAPEIS_SQL="${PAPEIS_SQL:-/etc/perfisio/papeis.sql}"

psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres \
  -v dono_senha="${PF_DONO_SENHA}" -v app_senha="${PF_APP_SENHA}" \
  -f "$PAPEIS_SQL"
