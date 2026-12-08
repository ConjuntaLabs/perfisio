# syntax=docker/dockerfile:1
#
# Imagem da API do PerFisio (Dokploy, homologação e produção: README.md,
# "Deploy"). Toda a configuração vem do ambiente; a imagem não tem segredo
# nenhum.
#
#   docker build --build-arg COMMIT=$(git rev-parse HEAD) --build-arg VERSAO=0.1.0+1 -t perfisio-api .
#   docker run --env-file .env -p 3200:3200 perfisio-api
#
# A subida (scripts/iniciar.sh) migra com o DATABASE_URL_MIGRACOES antes de
# a API escutar e tira essa credencial do processo da API; com
# MIGRAR_NA_SUBIDA=0, só sobe (e a API recusa subir com migration pendente).
# A migration à mão roda na mesma imagem, por `docker exec`:
#
#   node dist/scripts/migrar.js
#
# O HEALTHCHECK bate em /api/saude/vivo, que não toca o banco: com o banco
# fora, o /api/saude dá 503, e o Swarm reiniciaria a API em laço.

# A base fixada pela versão e pelo digest (o índice das arquiteturas): o build
# de hoje e o de daqui a um mês saem do mesmo Node e do mesmo Alpine
ARG NODE_IMAGEM=node:24.22.1-alpine3.24@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53

FROM ${NODE_IMAGEM} AS base
WORKDIR /app

FROM base AS dependencias
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencias AS build
COPY . .
RUN npm run build && npm prune --omit=dev

FROM base AS producao
# O pipeline passa o commit e a versão (o Dokploy, construindo da branch, não
# sabe o commit: o contexto /backend não tem .git). O /api/saude mostra os dois.
ARG COMMIT=desconhecido
ARG VERSAO=dev
LABEL org.opencontainers.image.title="perfisio-api" \
      org.opencontainers.image.description="API do PerFisio (NestJS + PostgreSQL)" \
      org.opencontainers.image.source="https://github.com/ConjuntaLabs/perfisio" \
      org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.version="${VERSAO}"
ENV NODE_ENV=production \
    PORTA=3200 \
    COMMIT=${COMMIT} \
    VERSAO=${VERSAO} \
    NODE_OPTIONS=--enable-source-maps
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/migrations ./migrations
# O diretório de clínicas (/clinicas), que o comando importar-clinicas-mapa lê
# (node dist/src/comandos/importar-clinicas-mapa.js, por docker exec)
COPY --from=build /app/dados ./dados
# A subida e os scripts de operação do banco (papéis, privilégios), para o
# operador copiar ao container do Postgres sem precisar do repositório
COPY --from=build /app/scripts/iniciar.sh ./scripts/iniciar.sh
COPY --from=build /app/scripts/postgres/papeis.sql ./scripts/postgres/papeis.sql
COPY --from=build /app/scripts/banco/privilegios.sql ./scripts/banco/privilegios.sql
USER node
EXPOSE 3200
HEALTHCHECK --interval=10s --timeout=3s --start-period=120s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORTA:-3200}/api/saude/vivo" || exit 1
CMD ["sh", "scripts/iniciar.sh"]
