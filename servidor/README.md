# servidor — o serviço `front` do PerFisio

O servidor Node (24, sem dependência: só o `node:`) que fica na frente de tudo
(desenho `docs/desenho.md` §1 e §4.7.2):

- roteia pelo **host**: site, app (sistema), link curto, apex e domínio próprio de clínica;
- serve **só** os arquivos da lista de publicação (`publicacao.mjs`): as páginas da raiz,
  `app/*.html`, `admin/index.html` e `assets/**`. Nunca `server/`, `servidor/`, `backend/`,
  `docs/`, `node_modules/`, `package*.json`, `Dockerfile*`, `*.md` nem arquivo oculto;
- monta o `<head>` das páginas públicas (título, description, canonical, Open Graph, JSON-LD
  e `window.__PF`) com os dados de `GET /api/public/seo/*` (`seo.mjs`);
- repassa `/api/*` para a API (`proxy.mjs`), em qualquer host, com o corpo byte a byte (o
  webhook da Stripe chega com o `Stripe-Signature` e os bytes que a Stripe assinou);
- põe os cabeçalhos de segurança (CSP, HSTS, nosniff, X-Frame-Options, Referrer-Policy,
  X-Robots-Tag) e de cache.

## O que cada endereço recebe

Site (`www`), e o domínio de clínica para as mesmas páginas:

| Endereço | Arquivo | Como sai |
|---|---|---|
| `/` | `index.html` | `<head>` do front (texto fixo) |
| `/planos.html`, `/cursos`, `/vagas`, `/site-para-fisioterapeutas`, `/blog`, `/blog/{post}` | os de hoje | `<head>` do front (o blog vem de `blog.mjs`) |
| `/loja` | `loja.html` | `<head>` do front com o desconto de `seo/geral`; com `?pedido=`: noindex e no-referrer |
| `/curso/{slug}`, `/vaga/{slug}`, `/loja/{slug}` | `curso`, `vaga`, `produto.html` | `seo/curso`, `seo/vaga`, `seo/produto`; `window.__PF` = `{curso}`, `{vaga}`, `{loja, produto, relacionados}` |
| `/fisioterapeutas-em-{cidade}` | `cidade.html` | `seo/cidade` |
| `/fisioterapeuta-{cidade}/{slug}`, `/fisioterapeuta/{slug}` | `fisio.html` | `seo/perfil/{slug}?cidade={cidade}`; com `redirecionar`, 301 mantendo a consulta |
| `/clinica/{slug}` | `clinica.html` | `seo/clinica` |
| `/clinicas`, `/clinicas/{slug}` | `clinicas`, `clinica-mapa.html` | `seo/clinicas`, `seo/clinica-mapa`; `indexar: false` dá `X-Robots-Tag: noindex, follow`; `window.__PF.clinica` só com os campos da página |
| `/fale-com-a-mari`, `/fale-com/{slug}` | `apresentacao.html` | `seo/apresentador` (a da Mari é o `mari.slug` de `seo/geral`); `window.__PF` = `{apresentador, midia}`, com a mídia achada em `assets/img`, `assets/video` e o vídeo de exemplo |
| `/inscricao/{codigo}`, `/candidatura/{codigo}`, `/meus-resultados/{chave}` | os de hoje | `<head>` do front, `window.__PF.codigo` (ou `.chave`), noindex e no-referrer |
| `/verificar-email?t=`, `/nova-senha?t=` (site **e** app), `/descadastro?c=&e=&h=` | os de hoje e os novos | crus: a página manda o token por POST. `no-store`, noindex e no-referrer |
| `/fisio.html?id=`, `/clinica.html?id=` | — | 301 para o endereço do perfil ou da clínica; ficha que não é pública: 404 |
| `/sitemap.xml` | gerado | as fixas, o blog e `seo/sitemap`, sempre com o `SITE_URL` |
| `/robots.txt` | gerado | por host; fechado no app e na homologação |
| `/assets/js/ambiente.js` | gerado | `window.PF_AMBIENTE = {ambiente, site, app, curto}` (o `PF.urls()` e o `PF.linkCurto()` das telas) |
| o que não existe | `index.html` (`clinica.html` no domínio de clínica) | 404 com `<base href="/">` e noindex |

App (`app`): `/` → 302 `/login.html`; `/login`, `/cadastro`, `/verificar-email`, `/nova-senha`,
`/app/*`, `/admin*` e `/assets/*` ficam; o resto vai ao site (301).

Link curto (`perfis.io`, `www.perfis.io`): `/{username}` abre `perfil-curto.html` com
`seo/curto` (o canônico é o perfil completo no site); o username antigo leva 301 ao atual; o
que não existe, `/` e o que não é username vão ao site (302).

Domínio de clínica: o host só abre quando `seo/host?host=` o confirma (cache de 1.000 hosts por
60 s, com a negativa); a raiz é `clinica.html` com `seo/clinica` e o canônico no próprio
domínio; login, cadastro, painel e links de e-mail vão ao app (301); as outras páginas do site
respondem com o canônico do `SITE_URL`; host desconhecido dá 404 seco.

**API fora** (rede, 5xx, 429, mais de 3 s): a página sai como está no disco, e o script dela
busca o dado pelo `/api` (o `/api` responde `502 API_INDISPONIVEL`). O cache de SEO guarda só o
200 e o 404, por `SEO_CACHE_SEGUNDOS`, até 1.000 endereços.

**Escape:** todo texto injetado passa por `& < > " '`; o JSON do JSON-LD e do `window.__PF`
escapa `< > & U+2028 U+2029`; a troca é com função de substituição (um `$&` no título não
duplica o HTML). O `window.__PF` passa por uma peneira de campos privados (senha, token, hash,
cifrado, link da aula, dados do claim, Stripe).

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
| Site (diretório, perfis, loja, cursos, vagas, blog, clínicas) | http://www.perfisio.localhost:3300 |
| Sistema (login, `/app`, `/admin`) | http://app.perfisio.localhost:3300 |
| Link curto do perfil | http://curto.perfisio.localhost:3300/{slug} |
| Domínio de clínica de teste | http://{x}.clinica.localhost:3300 |

O Chrome, o Firefox e o `curl` resolvem `*.localhost` para a própria máquina. O Safari
não: ponha os hosts no `/etc/hosts`.

## Variáveis (desenho §7.2)

A virada vai direto para a produção: a coluna da homologação só vale se um dia houver uma.

| Variável | Produção | Desenvolvimento (padrão) | Homologação (opcional) |
|---|---|---|---|
| `AMBIENTE` | `producao` | `desenvolvimento` | `homologacao` |
| `PORT` | `3000` | `3300` | `3000` |
| `API_URL_INTERNA` (ou `API_INTERNA_URL`) | `http://<host interno da api>:3200` | `http://localhost:3200` | idem |
| `SITE_URL` | `https://www.perfisio.com.br` | `http://www.perfisio.localhost:3300` | `https://www-hml.perfisio.com.br` |
| `APP_URL` | `https://app.perfisio.com.br` | `http://app.perfisio.localhost:3300` | `https://app-hml.perfisio.com.br` |
| `CURTO_URL` | `https://perfis.io` (vale também `www.perfis.io`) | `http://curto.perfisio.localhost:3300` | `https://curto-hml.perfisio.com.br` |
| `APEX_HOST` | `perfisio.com.br` (só faz o 301 para o site) | vazio | vazio |
| `ARQUIVOS_PUBLICO_URL` | `https://midia.perfisio.com.br/perfisio-publico` | `http://localhost:8334/perfisio-publico` | `https://midia-hml.perfisio.com.br/perfisio-publico` |
| `ARQUIVOS_ENDPOINT` | `https://arquivos.perfisio.com.br` | `http://localhost:8334` | `https://arquivos-hml.perfisio.com.br` |
| `CONFIAR_PROXY` | `1` (`2` com a Cloudflare em proxy) | `0` | `1` |
| `SEO_CACHE_SEGUNDOS` | `60` | `0` | `60` |

- Fora do desenvolvimento, toda URL é obrigatória e `https` (menos a da API interna), e
  `AMBIENTE` também (com `NODE_ENV=production`, que a imagem já põe). Faltou ou veio errado:
  o processo não sobe e diz o que corrigir.
- `SITE_URL`, `APP_URL` e `CURTO_URL` têm os mesmos valores da API: o canônico vem da API
  (do `SITE_URL` dela) e o `ambiente.js` vem do front.
- `ARQUIVOS_*` só entram na CSP (`img-src`, `media-src`, `connect-src`).
- `CONFIAR_PROXY`: com `1` ou mais, o `X-Forwarded-Proto` do Traefik vale. O
  `X-Forwarded-For` é sempre somado (o endereço de quem conectou vai no fim); quantos
  saltos a API aceita é o `CONFIAR_PROXY` dela (`2`, ou `3` com a Cloudflare em proxy).
- O diretório de clínicas fica fora do índice enquanto a API tiver `CLINICAS_MAPA_INDEXAR=0`
  (o front lê o `indexar` de `seo/clinicas`): não há variável no front para isso.
- Na homologação, toda resposta leva `X-Robots-Tag: noindex, nofollow` e o `robots.txt`
  fecha tudo.

## A virada (o que falta fora do código)

1. **Dokploy, ambiente `production`:** o app `front` com a imagem do `Dockerfile.front`,
   porta 3000, as variáveis da coluna Produção, e os domínios `www.perfisio.com.br`,
   `app.perfisio.com.br`, `perfisio.com.br`, `perfis.io` e `www.perfis.io` (HTTPS pelo
   Traefik) apontando para ele. O app `api` sem domínio, na rede interna; o
   `API_URL_INTERNA` do front é o host interno dele.
2. **DNS:** `www`, `app` e o apex de `perfisio.com.br`, e `perfis.io` e `www.perfis.io`, para o
   IP do Dokploy (ou para a Cloudflare, se ela ficar em proxy). `midia` e `arquivos` para o
   SeaweedFS do ambiente.
3. **Cloudflare:** em modo DNS, `CONFIAR_PROXY=1` no front e `2` na API. Em proxy (laranja),
   `CONFIAR_PROXY=2` no front, `3` na API com `TRAEFIK_CONFIA_NA_CLOUDFLARE=1`, SSL "Full
   (strict)", e nenhuma regra de cache para HTML (o front manda `no-cache`; o `/sitemap.xml`
   também). O Turnstile (a chave do site e o segredo) é da mesma conta; a API manda a chave em
   `GET /api/public/config`, e a CSP já libera `challenges.cloudflare.com`.
4. **`perfis.io`:** o domínio na mesma conta de DNS, com `www.perfis.io` também apontado; o
   certificado sai pelo Traefik como os outros.
5. **Stripe:** o endpoint do webhook passa a `https://app.perfisio.com.br/api/stripe/webhook`
   (o front repassa o corpo cru), com o `STRIPE_WEBHOOK_SECRET` do endpoint novo na API.
6. **Domínios das clínicas:** cada um com o CNAME para `app.perfisio.com.br` e o certificado
   no Dokploy (manual, L1 §4.10); o front só os serve depois que a API os dá como ativos.
7. **O balde público** responde com `Access-Control-Allow-Origin: *` (as telas desenham as
   fotos no `<canvas>` com `crossOrigin`).
8. Depois de a produção estar de pé, o `server/server.js`, o `Dockerfile` da raiz e as
   dependências da raiz saem num commit próprio, e o `Dockerfile.front` passa a ser o
   `Dockerfile`.

## Testes

```sh
node --test servidor/testes/
```

- rotas por host nos três ambientes, cada redirecionamento, o `ambiente.js`;
- a lista de publicação contra o repositório inteiro (maiúscula, `%2e`, `..`, `%2f`, `\`, `%00`);
- tipos, cabeçalhos, a CSP contra o que as telas carregam, o noindex de cada ambiente;
- o proxy contra uma API falsa (o webhook byte a byte, com o `Stripe-Signature`, também em
  chunked e em qualquer host; o 413, o 502, o 504);
- o SEO contra uma API falsa com os formatos da P7: cada página, o canônico, os 301 e os 404,
  o host curto, o domínio de clínica, o escape de cada valor injetado, a peneira do
  `window.__PF`, o cache, a API fora, o sitemap e a homologação;
- o cache de hosts de clínica, os links das telas e a subida de verdade (`iniciar.mjs` e
  `saude.mjs`);
- as telas (desenho §8): `escape.test.mjs` (os helpers `PF.esc`, `PF.urlSegura`,
  `PF.corSegura` e a varredura de `${…}` sem escape: `node servidor/testes/varredura.mjs`
  lista o que falta) e `paginas.test.mjs` (o script de cada página compila; nada de senha de 6,
  de token na URL, de rota apagada nem de host de produção fixo; cada página carrega o que usa).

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
| `rotas.mjs` | a tabela de rotas, pura: `decidir(pedido, contexto)` e as páginas (`PAGINAS`) |
| `hosts.mjs` | a classe de cada host |
| `publicacao.mjs` | a lista de publicação e os tipos de conteúdo |
| `cabecalhos.mjs` | CSP, segurança, cache e os perfis de cada página |
| `proxy.mjs` | o repasse de `/api/*` |
| `clinicas.mjs` | o host é de clínica? (a API responde; cache LRU de 1.000 hosts por 60 s) |
| `seo.mjs` | o `<head>` e o `window.__PF` das páginas, a consulta à API com cache, o sitemap e o `ambiente.js` |
| `blog.mjs` | os artigos do blog |
| `config.mjs` | as variáveis |
| `saude.mjs` | o HEALTHCHECK |
