# servidor — o serviço `front` do PerFisio

O servidor Node (24, sem dependência: só o `node:`) que fica na frente de tudo
(desenho `docs/desenho.md` §1 e §4.7.2):

- roteia pelo **host**: site, app (sistema), link curto, apex e domínio próprio de clínica;
- serve **só** os arquivos da lista de publicação (`publicacao.mjs`): as páginas da raiz,
  `app/*.html`, `admin/index.html` e `assets/**`. Nunca `server/`, `servidor/`, `backend/`,
  `docs/`, `node_modules/`, `package*.json`, `Dockerfile*`, `*.md` nem arquivo oculto;
- repassa `/api/*` para a API (`proxy.mjs`), em qualquer host, com o corpo byte a byte;
- põe os cabeçalhos de segurança (CSP, HSTS, nosniff, X-Frame-Options, Referrer-Policy) e de cache.

O `<head>` das páginas de SEO é da P7: a costura está em `seo.mjs` (`montarPagina`), e
hoje a página sai como está no disco.

## Rodar no desenvolvimento

A API sobe na 3200 (`backend/README.md`). O front, na **3300** (a 3000 e a 3010 são de
outros projetos):

```sh
node servidor/iniciar.mjs
# ou, com a API em outro lugar:
API_URL_INTERNA=http://localhost:3200 PORT=3300 node servidor/iniciar.mjs
```

E abra:

| O quê | Endereço |
|---|---|
| Site (diretório, perfis, loja, cursos, vagas, blog) | http://www.perfisio.localhost:3300 |
| Sistema (login, `/app`, `/admin`) | http://app.perfisio.localhost:3300 |
| Link curto do perfil | http://curto.perfisio.localhost:3300/{slug} |
| Domínio de clínica de teste | http://{x}.clinica.localhost:3300 |

O Chrome, o Firefox e o `curl` resolvem `*.localhost` para a própria máquina. O Safari
não: ponha os hosts no `/etc/hosts`.

O domínio de clínica só abre quando a API confirma o host em
`GET /api/public/seo/host?host=` (rota 29 da P7). Até a P7, todo host que não é site,
app nem curto dá 404 seco. O `/api/*` passa em qualquer host desde já.

Com a API fora, as páginas abrem normalmente e o `/api/*` responde
`502 {"erro": "...", "codigo": "API_INDISPONIVEL", "requestId": "..."}`.

## Variáveis (desenho §7.2)

| Variável | Desenvolvimento (padrão) | Homologação | Produção |
|---|---|---|---|
| `AMBIENTE` | `desenvolvimento` | `homologacao` | `producao` |
| `PORT` | `3300` | `3000` | `3000` |
| `API_URL_INTERNA` (ou `API_INTERNA_URL`) | `http://localhost:3200` | `http://<api interna>:3200` | `http://<api interna>:3200` |
| `SITE_URL` | `http://www.perfisio.localhost:3300` | `https://www-hml.perfisio.com.br` | `https://www.perfisio.com.br` |
| `APP_URL` | `http://app.perfisio.localhost:3300` | `https://app-hml.perfisio.com.br` | `https://app.perfisio.com.br` |
| `CURTO_URL` | `http://curto.perfisio.localhost:3300` | `https://curto-hml.perfisio.com.br` | `https://perfis.io` (vale também `www.perfis.io`) |
| `APEX_HOST` | vazio | vazio | `perfisio.com.br` (só faz o 301 para o site) |
| `ARQUIVOS_PUBLICO_URL` | `http://localhost:8334/perfisio-publico` | `https://midia-hml.perfisio.com.br/perfisio-publico` | `https://midia.perfisio.com.br/perfisio-publico` |
| `ARQUIVOS_ENDPOINT` | `http://localhost:8334` | `https://arquivos-hml.perfisio.com.br` | `https://arquivos.perfisio.com.br` |
| `CONFIAR_PROXY` | `0` | `1` | `1` (`2` com a Cloudflare) |
| `SEO_CACHE_SEGUNDOS` | `0` | `60` | `60` |

- Fora do desenvolvimento, toda URL é obrigatória e `https` (menos a da API interna), e
  `AMBIENTE` também (com `NODE_ENV=production`, que a imagem já põe). Faltou ou veio errado:
  o processo não sobe e diz o que corrigir.
- `SITE_URL`, `APP_URL` e `CURTO_URL` têm os mesmos valores da API.
- `ARQUIVOS_*` só entram na CSP (`img-src`, `media-src`, `connect-src`).
- `CONFIAR_PROXY`: com `1` ou mais, o `X-Forwarded-Proto` do Traefik vale. O
  `X-Forwarded-For` é sempre somado (o endereço de quem conectou vai no fim); quantos
  saltos a API aceita é o `CONFIAR_PROXY` dela.
- Na homologação, toda resposta leva `X-Robots-Tag: noindex, nofollow` e o `robots.txt`
  fecha tudo.

## Testes

```sh
node --test servidor/testes/
```

Rotas por host nos três ambientes, cada redirecionamento, a lista de publicação contra o
repositório inteiro (com maiúscula, `%2e`, `..`, `%2f`, `\`, `%00`), tipos e cabeçalhos,
a CSP contra o que as telas carregam, o proxy contra uma API falsa, o cache de hosts de
clínica, os links das telas e a subida de verdade (`iniciar.mjs` e `saude.mjs`).

## Imagem

```sh
docker build -f Dockerfile.front -t perfisio-front .
```

Leva `servidor/*.mjs` e as páginas, roda como `node`, e o `HEALTHCHECK`
(`servidor/saude.mjs`) pede o `/robots.txt` do host do app ao próprio front, sem tocar
a API. O `Dockerfile` da raiz continua montando o Express antigo até a virada.

## Arquivos

| Arquivo | O quê |
|---|---|
| `iniciar.mjs` | sobe o servidor (CMD da imagem); SIGTERM para em até 10 s |
| `servidor.mjs` | o HTTP: arquivo (ETag, Range), página, texto, 3xx, 404, 405, 503 |
| `rotas.mjs` | a tabela de rotas, pura: `decidir(pedido, contexto)` |
| `hosts.mjs` | a classe de cada host |
| `publicacao.mjs` | a lista de publicação e os tipos de conteúdo |
| `cabecalhos.mjs` | CSP, segurança, cache e os perfis de cada página |
| `proxy.mjs` | o repasse de `/api/*` |
| `clinicas.mjs` | o host é de clínica? (a API responde; cache LRU de 1.000 hosts por 60 s) |
| `seo.mjs` | a costura da P7 (`<head>`) e o sitemap |
| `blog.mjs` | os artigos do blog |
| `config.mjs` | as variáveis |
| `saude.mjs` | o HEALTHCHECK |
