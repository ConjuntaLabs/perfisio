# Desenho do backend novo do PerFisio

**O que é:** o contrato que cada agente de implementação segue para trocar o `server/server.js` (Express) pela API em NestJS + Kysely + PostgreSQL 17 com RLS que está nascendo em `backend/`, e pelo serviço `front` que passa a servir as páginas.

**Fontes:**
- `docs/levantamento/backend-parte-1.md` (aqui **L1**) e `backend-parte-2.md` (**L2**): o que o servidor antigo faz, rota por rota. Quando este documento diz "como o antigo (L1 §3.4)", o formato de entrada e saída é o que está lá, e a linha `S:n` é `server/server.js:n`.
- A fundação em `backend/` (migration `0001_fundacao.sql`, `src/infra/*`): contexto da requisição, RLS de fronteira, auditoria, idempotência, arquivos S3, e-mail SMTP, captcha, limitador e rotinas.
- A referência é a API do Domínio Médico (`dominiomedico/backend`): guard único, decoradores de acesso, funções `app.*` no banco, políticas por escopo, FKs compostas `(clinica_id, id)`.

**Decisões já tomadas** (não se discutem aqui): mesmo contrato `/api/...`; o CRUD genérico vira 10 controllers explícitos nas mesmas URLs; sessão por token opaco Bearer guardado em hash; papéis `gestor`, `recepcao` e `fisio` por vínculo; RLS em toda tabela; arquivos no S3; webhook da Stripe assinado e idempotente; códigos públicos de 128 bits ou mais; prontuário nunca apagado de verdade; serviço `front` separado; banco novo vazio.

**Siglas de acesso:** **G** gestor, **R** recepção, **F** fisio (papéis do vínculo com a clínica ativa); **C** conta de paciente (ou aluno, ou candidato); **SA** superadmin (escopo `plataforma`); **I** sessão de impersonação (o superadmin agindo como gestor de uma clínica); **A** anônimo.

---

## 0. Convenções do contrato

Valem para todas as partes. Cada uma é testada uma vez, na P1, e não se repete nas outras.

### 0.1 Requisição

- **Caminho:** prefixo global `api` (já na fundação). O roteamento ignora maiúsculas, como no Express, mas a autorização é por decorador declarado em cada rota: `/API/despesas` cai no mesmo handler e no mesmo guard que `/api/despesas` (fecha o R0).
- **Credencial:** `Authorization: Bearer <token>`. Não existe mais token na URL (`?t=`) nem clínica na URL (`?c=`).
- **Clínica ativa:** header `X-Clinica: <uuid>`, opcional. Sem ele, vale a clínica padrão da conta (seção 3.1). Entra na lista `HEADERS_PERMITIDOS` do CORS (`src/configurar-app.ts`).
- **Corpo:** JSON. Campo desconhecido é **ignorado** e não dá erro: o front manda campos a mais (por exemplo, `preco: null` em `app/equipe.html:877` e o `_c` da agenda). Por isso o `ValidationPipe` da fundação troca `forbidNonWhitelisted: true` por `false`, mantendo `whitelist: true`.
- **Texto vazio:** `""` num campo opcional vira `null`, como no CRUD antigo (S:3759).
- **Limite do corpo:** 1 MB em geral. As rotas que recebem arquivo em base64 têm limite próprio, aplicado antes do parser geral: anexos 12 MB; foto, logo, galeria e imagem de post social 6 MB.
- **Ids:** uuid, convertido para minúsculas na entrada (`ID_DA_ROTA` e `minusculo` de `src/infra/ids`). Um id que não é uuid recebe 400.

### 0.2 Regras de campo (os DTOs usam estes nomes)

| Regra | Aceita | Guarda | Devolve |
|---|---|---|---|
| `nome` | texto com trim, de 2 a 120 caracteres, sem `<`, `>` e sem caractere de controle | como veio | igual |
| `email` | trim e minúsculas, formato de e-mail, até 254 caracteres | `citext` | minúsculas |
| `telefone` | dígitos, espaço e `()+-.`, com 10 a 13 dígitos | como veio, mais a coluna gerada `telefone_digitos` | como veio |
| `texto_curto` | até 200 caracteres, sem caractere de controle | igual | igual |
| `texto` | até 2.000 caracteres | igual | igual |
| `texto_longo` | até 20.000 caracteres | igual | igual |
| `data` | `AAAA-MM-DD` válida | `date` | `AAAA-MM-DD` |
| `hora` | `HH:MM`, de 00:00 a 23:59 | `time` | `HH:MM` |
| `mes` | `AAAA-MM` | texto com CHECK | igual |
| `duracao` | `"30 min"`, `"50 min"`, `"1h"`, `"N min"` (5 a 480) ou `"Nh"` (1 a 8) | `duracao_min integer` | `"1h"` para 60; `"N min"` para os outros valores |
| `cor` | `#RRGGBB` | igual | igual |
| `url` | só `http://` ou `https://`, até 500 caracteres | igual | igual |
| `url_https` | só `https://` | igual | igual |
| `dinheiro` | número ou texto numérico, de 0 a 9.999.999,99, com até 2 casas | `numeric(12,2)` | texto, como o antigo (ver 0.3) |
| `percentual` | de 0 a 100, com até 2 casas | `numeric(5,2)` | texto |
| `enum` | lista fechada, escrita em cada DTO | `text` com CHECK | igual |

Campo de nome (`nome`, `cidade`, `crefito`, `bairro`) recusa `<` e `>`: é a primeira barreira contra o XSS armazenado que chega por formulário público (R5). Campo de texto livre (`obs`, SOAP, `comentario`, `mensagem`) guarda o que veio. Quem o protege é o escape na tela (seção 8).

### 0.3 Saída

- **Formato:** JSON com os mesmos nomes de campo do antigo. As diferenças estão escritas rota por rota. Campo novo só entra **acrescentado**, nunca no lugar de um que existe.
- **Dinheiro e `numeric`:** saem como **texto**, porque o `pg` do antigo devolvia texto (`"160"`, `"140.5"`). Um serializador único (`numeroComoAntes`) tira os zeros do fim: `"160.00"` vira `"160"`. Nos lugares onde o antigo convertia para número (`lat`, `lng`, `distancia`, a `media` das avaliações e as somas em JavaScript), sai número. A linha `S:n` citada em cada rota diz qual é o caso.
- **Datas:** `date` sai como `AAAA-MM-DD`. `timestamptz` sai em ISO 8601 UTC com milissegundos, como o `JSON.stringify(Date)` do antigo.
- **Listas:** saem como array cheio, sem paginação, como hoje. Cada rota de lista tem teto de 5.000 linhas, com índice que a cubra. Passou do teto, a lista é cortada e a resposta leva o header `X-Lista-Cortada: 1`.
- **Status de sucesso:** 201 onde o antigo devolvia 201 (L2: pedidos, cursos, vagas, inscrição, candidatura, Mari e produtos). Nos outros casos, 200, ou 202 onde estiver escrito. O front só olha `res.ok`.

### 0.4 Erros

- **Corpo:** `{ "erro": "<frase em português>", "codigo": "<CODIGO>", "campo"?: "...", "detalhes"?: {...}, "requestId": "..." }`.
- **Campo da mensagem:** o front lê `data.erro` (`assets/js/api.js:57`, `assets/js/conta.js:20`, `curso.html:211` e outros). A fundação escreve `error`: a P1 troca `ErroDeNegocio` e `traduzirErro` para `erro`.
- **Códigos em minúsculas:** os códigos são `MAIUSCULAS_COM_SUBLINHADO`, menos dois que o front compara literalmente e ficam como estão:
  - `sem_vinculo` (403, em `assets/js/api.js:53`): o `X-Clinica` aponta uma clínica onde a conta não tem vínculo;
  - `sem_plano_cursos` (403): rota de cursos sem o add-on.

| Situação | Status | Código |
|---|---|---|
| JSON malformado, id que não é uuid | 400 | `REQUISICAO_INVALIDA` |
| Sem token, token desconhecido, sessão vencida ou revogada | 401 | `NAO_AUTENTICADO` / `SESSAO_ENCERRADA` |
| Papel sem permissão | 403 | `SEM_PERMISSAO` |
| Registro inexistente, de outra clínica ou fora do alcance do papel | 404 | `NAO_ENCONTRADO` (a mesma resposta para os três) |
| Unicidade (23505), conflito de agenda, estado que não permite a ação | 409 | específico |
| Arquivo grande demais | 413 | `ARQUIVO_GRANDE_DEMAIS` |
| Validação de DTO, CHECK do banco (23514), captcha | 422 | específico, com `campo` |
| Limite de tentativas | 429 | `LIMITE_DE_TENTATIVAS` |
| Integração desligada (Stripe ou Google sem chave, fora de produção) | 503 | `INTEGRACAO_DESLIGADA` |

O filtro de erros respeita o status de todo `HttpException` (fecha o furo L2-16). Violação de unicidade nunca vira 500.

### 0.5 Captcha e limites

- **Turnstile:** toda rota anônima que cria registro ou manda e-mail exige o campo `captcha` no corpo, conferido pelo `Captcha` da fundação. Sem ele, ou inválido: 422 `CAPTCHA_INVALIDO`, `campo: "captcha"`. Os casos estão marcados com **[captcha]** em cada parte.
- **Exceções ao captcha:** os logins (`auth/login`, `conta/login`), os logins pelo Google (o ID token do Google faz o papel do captcha), as rotas que levam token de e-mail (`verificar-email`, `redefinir-senha`) e o webhook da Stripe, que é assinado. Essas exceções ficam só com o limite de tentativas.
- **Chave do site:** o front recebe a chave pública do Turnstile em `GET /api/public/config`, no campo novo `turnstile`.
- **Limites:** todo limite usa o `Limitador` da fundação, com chave por IP e, quando há, por e-mail ou conta. As regras estão em cada parte. O `Limitador` é em memória e vale para uma instância; com duas ou mais, ele passa a ser compartilhado (já anotado em `src/infra/limites`).

### 0.6 Datas de negócio

"Hoje", "mês atual", "data passada" e "vencido" são calculados no fuso `America/Sao_Paulo`, com `hojeNoFuso()` e `Relogio`, e vão ao SQL como parâmetro. Nenhuma consulta usa `CURRENT_DATE` nem `now()::date` para decidir regra de negócio (R25). Os testes param o relógio às 22:30 de Brasília em pelo menos um caso por parte.

### 0.7 Transação, auditoria e idempotência

- **Transação:** toda requisição roda numa transação com o contexto levado ao Postgres. O `TransacaoInterceptor` da fundação passa a ser global na P1.
- **Auditoria:** cada escrita de dado de clínica grava `auditoria` na mesma transação, com `acao` (`<recurso>.<verbo>`), `recurso`, `recurso_id` e `detalhes`. Os detalhes levam ids e campos alterados, nunca texto clínico.
- **Leitura auditada:** a leitura de prontuário também é auditada (P3).
- **Idempotência:** o `Idempotency-Key` da fundação continua opcional. O front de hoje não o manda.

---

## 1. Visão geral

### 1.1 Serviços

**O que já existe:**
- **A fundação está pronta** em `backend/`, com a migration `0001_fundacao.sql` e 299 testes. O `AcessoGuard` nega por padrão: toda rota sem `@Publico`/`@DoPublico` responde 401.
- **O tipo `Papel`** (`src/infra/contexto/contexto.ts:8`) ainda é `'gestor' | 'fisio'`. A P1 o troca pelo enum fechado `'gestor' | 'recepcao' | 'fisio'`.
- **No Dokploy**, o projeto `perfisio` tem dois ambientes:
  - `homologacao`;
  - `production`, o ambiente padrão do Dokploy, que não se renomeia: é a produção.
- **Cada ambiente** já tem:
  - um Postgres `db`, cujo primeiro start cria `pf_dono`, `pf_app` e o banco `perfisio`;
  - um S3 `arquivos` (SeaweedFS);
  - só na homologação, um Mailpit `email`.

  Faltam os apps `api` e `front` nos dois ambientes.

| Serviço (Dokploy) | Ambientes | O que é | Porta | Acesso de fora |
|---|---|---|---|---|
| `api` | os dois (a criar) | NestJS (`backend/`), imagem `perfisio-api`. O `scripts/iniciar.sh` migra como `pf_dono` e sobe a API como `pf_app` | 3200 | **nenhum**: só pela rede interna do Dokploy, atrás do `front` |
| `front` | os dois (a criar) | Servidor Node sem dependência (`servidor/`, imagem `perfisio-front`). Faz o roteamento por host, serve a lista de arquivos publicados, repassa `/api/*` para a `api` e monta o `<head>` das páginas de SEO | 3000 | todos os hosts públicos (1.3) |
| `db` | os dois (existe) | PostgreSQL 17 com os papéis `pf_dono` e `pf_app` e o banco `perfisio`, criados no primeiro start (`scripts/postgres/papeis.sql`) | 5432 | nenhum |
| `arquivos` | os dois (existe) | SeaweedFS (S3), com o balde privado `perfisio` e o balde público `perfisio-publico`. O anônimo só tem `Read` no público | 8333 | `arquivos[-hml]` para as URLs assinadas do balde privado e `midia[-hml]` para o balde público |
| `email` | só `homologacao` (existe) | Mailpit: nenhum e-mail sai (o "email-hml" do pedido) | 8025 / 1025 | `mail-hml.perfisio.com.br`, com senha |

Na produção, o e-mail sai pelo AhaSend, por SMTP (`SMTP_URL`). A API não tem domínio público:
- o webhook da Stripe chega por `https://app.perfisio.com.br/api/stripe/webhook`, e o `front` repassa o corpo byte a byte;
- o monitor externo consulta `/api/saude` pelo mesmo caminho.

### 1.2 Fluxo de uma requisição

```
navegador ──HTTPS──> Traefik (Dokploy) ──> front:3000
                                          │
                 ┌────────────────────────┼──────────────────────────────┐
                 │ host + caminho          │                              │
                 ▼                         ▼                              ▼
     arquivo da lista de           /api/*  → proxy para           página de SEO:
     publicação (estático)         http://api:3200/api/*          GET /api/public/seo/... (cache de 60 s)
                                   (X-Forwarded-For somado,       + injeção de <title>, meta, canonical,
                                    X-Forwarded-Host, corpo cru)   JSON-LD e window.__PF no HTML
                                          │
                                          ▼
                              API: helmet → limite (Throttler) → AcessoGuard
                              (sessão por hash, papel, clínica) → ValidationPipe (DTO)
                              → TransacaoInterceptor (set_config: usuário, tipo de conta,
                              clínica, papel, ficha, escopo, IP, impersonação)
                              → serviço → Kysely como pf_app → RLS → auditoria → commit
                              → e-mail, S3 e Stripe depois do commit (depoisDoCommit)
```

A API fica atrás de dois saltos confiáveis, o Traefik e o `front`: `CONFIAR_PROXY=2` na homologação e na produção. Com a Cloudflare em proxy, `3`. A regra de `src/config/config.ts`, que hoje só aceita `2` com a Cloudflare, muda na P1 (seção 7).

### 1.3 Ambientes e hosts

| Papel do host | Desenvolvimento | Homologação | Produção |
|---|---|---|---|
| Site (diretório, perfis, loja, cursos, vagas, blog) | `www.perfisio.localhost:3300` | `www-hml.perfisio.com.br` | `www.perfisio.com.br` |
| Apex (301 para o site) | — | — | `perfisio.com.br` |
| Sistema (login, `/app`, `/admin`) | `app.perfisio.localhost:3300` | `app-hml.perfisio.com.br` | `app.perfisio.com.br` |
| Link curto do perfil | `curto.perfisio.localhost:3300` | `curto-hml.perfisio.com.br` | `perfis.io` e `www.perfis.io` |
| Domínio próprio de clínica (CNAME para o host do sistema) | `<x>.clinica.localhost:3300` | `<nome>-hml.perfisio.com.br` (domínios de teste) | o domínio da clínica |
| URL assinada do balde privado | `localhost:8334` | `arquivos-hml.perfisio.com.br` | `arquivos.perfisio.com.br` |
| Balde público (CDN) | `localhost:8334/perfisio-publico` | `midia-hml.perfisio.com.br/perfisio-publico` | `midia.perfisio.com.br/perfisio-publico` |
| Caixa de e-mail | `localhost:8026` (Mailpit do compose) | `mail-hml.perfisio.com.br` (o `email` do ambiente) | — (AhaSend) |
| API | `localhost:3200` (direto) | interna | interna |

- **Homologação:** os hosts usam o esquema de hífen `-hml` do Domínio Médico. O host curto de homologação é `curto-hml.perfisio.com.br`, porque `perfis.io` não tem subdomínio `-hml`.
- **Domínios de teste:** a API aceita como domínio de clínica os nomes que terminam em `DOMINIOS_DE_TESTE` (`-hml.perfisio.com.br`), só com `AMBIENTE=homologacao`.
- **`*.traefik.me`:** deixa de ser host do sistema.
- **TLS dos domínios de clínica:** o certificado continua manual no Dokploy (L1 §4.10).

### 1.4 Onde mora o código

| O quê | Onde |
|---|---|
| API | `backend/`. Um módulo Nest por área em `src/modulos/<area>/`, migrations em `backend/migrations/NNNN_nome.sql` |
| Serviço `front` | `servidor/` na raiz do repositório, com `node:` puro (sem dependência) e Node 24, mais `Dockerfile.front`. Testes em `servidor/testes/*.test.mjs` (`node --test`) |
| Páginas | onde estão hoje (`*.html`, `app/`, `admin/`, `assets/`). O `front` publica só o que está na lista de `servidor/publicacao.mjs` |
| `server/server.js` e `Dockerfile` da raiz | ficam até a virada. Depois saem num commit próprio, e `Dockerfile.front` passa a ser o `Dockerfile` |

---

## 2. Modelo de dados

### 2.1 Convenções do banco

- **Colunas fixas:** toda tabela tem `id uuid primary key default gen_random_uuid()`, `criado_em timestamptz not null default now()` e `atualizado_em timestamptz not null default now()`, com o gatilho `app.instalar_triggers('<tabela>')`. As trilhas só de inserção ficam sem `atualizado_em`.
- **Dado de clínica:** a tabela tem `clinica_id uuid not null references clinicas (id) on delete restrict` e `unique (clinica_id, id)`, para servir de alvo de FK composta.
- **FK para outra tabela de clínica:** é sempre composta, `foreign key (clinica_id, x_id) references x (clinica_id, id)`. Assim um id de outra clínica não entra nem por bug do serviço (R6, L2-12). Nas três ligações do prontuário, a FK é tripla, `(clinica_id, paciente_id, x_id) references x (clinica_id, paciente_id, id)`: o tratamento, a sessão e o anexo de uma evolução são do mesmo paciente (R13).
- **Nenhuma exclusão em cascata em dado de clínica.** A clínica não se apaga, só recebe `excluida_em`. Ficha de profissional, paciente e prontuário só recebem `excluido_em`. A `cascade` fica só em filho puro de linha que se apaga de verdade (itens de pedido, encontros de curso, presenças).
- **Status, papel, tipo e categoria:** `text` com `CHECK (x in (...))`. Os valores são os de L1/L2.
- **Dinheiro:** `numeric(12,2) check (>= 0)`. Na loja e nos cursos, `numeric(10,2)`.
- **E-mail:** `citext`, com unicidade sem diferença de maiúsculas (L1 §1.6). A extensão `citext` é criada na 0010.
- **Arquivo:** a linha guarda `chave`, `tipo`, `tamanho` e, na imagem, `largura` e `altura`. Uma CHECK prende a chave ao formato e ao id da linha (`chave = format('anexos/%s/%s/%s.%s', clinica_id, paciente_id, id, ext)`). Nada vai em `bytea`.
- **Código público** (reserva, inscrição, candidatura, pedido): fica como `codigo_hash text not null unique` (SHA-256 do código normalizado) mais `codigo_cifrado text not null` (AES-256-GCM com a `CHAVE_CIFRAGEM`, pela `Cifra` da fundação), como as salas do Domínio.
  - A busca é pelo hash. O painel decifra para mostrar.
  - **Formato:** prefixo, hífen e 26 caracteres em base32 de Crockford (130 bits): `PF-…` (reserva), `CUR-…`, `VAG-…`, `PED-…`.
  - **Entrada:** maiúsculas, sem espaço; `I`/`L` viram `1` e `O` vira `0`.
- **GRANT:** sempre explícito para o `pf_app`, tabela a tabela, e só o que a API usa. Tabela de prontuário não tem `DELETE`.
- **RLS:** ligada em **todas** as tabelas, sem exceção (as `clinicas` e as de identidade também). Os nomes das políticas são fixos e conferidos pelo teste `test/isolamento/rls.spec.ts`:

| Política | Expressão | Onde |
|---|---|---|
| `fronteira` | `using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id))` | toda tabela com `clinica_id` |
| `publico` | `for select using (app.no_publico() and <condição da linha pública>)` | só as tabelas que as rotas públicas leem |
| `propria` / `proprios` | a linha é da conta de quem chama | identidade, conta de paciente |
| `so_plataforma` | `using (app.na_plataforma()) with check (app.na_plataforma())` | tabelas sem dono de clínica (`stripe_eventos`, `arquivos_a_remover`) |
| `alcance_do_fisio` (**restritiva**) | `as restrictive using (app.papel_atual() is distinct from 'fisio' or <a linha é de paciente dele>)` | `pacientes`, `agendamentos`, `tratamentos`, `evolucoes`, `anexos` |
| `sem_recepcao` (**restritiva**) | `as restrictive using (app.papel_atual() is distinct from 'recepcao')` | `evolucoes`, `anexos`, `prontuario_historico` |
| `sem_impersonacao` (**restritiva**) | `as restrictive using (not app.impersonando())` | `evolucoes`, `anexos`, `prontuario_historico` |

- **Políticas permissivas e restritivas:** as permissivas somam (OR), e as restritivas cortam de todas (AND).
  - O papel `fisio` só alcança os pacientes dele mesmo que um serviço esqueça o filtro (segunda barreira do R0 e do R13).
  - Recepção e impersonação nunca leem conteúdo clínico.
  - Nada disso vale no escopo `plataforma` (rotinas e superadmin), porque `app.papel_atual()` é nulo ali.
- **Função `SECURITY DEFINER`:** é a única forma de uma leitura cruzar clínicas ou de acontecer antes de haver contexto (login, sessão, código público). Toda função assim:
  - tem `set search_path = public, pg_temp` e `revoke all ... from public`, com `grant execute ... to pf_app`;
  - confere dentro dela quem pode chamá-la;
  - devolve só as colunas necessárias.

  Lista em 2.2 e uso em 2.5.
- **Histórico do prontuário:** o gatilho `app.guardar_versao_do_prontuario()` grava a versão anterior da linha em `prontuario_historico` a cada `UPDATE` de `evolucoes`, `tratamentos` e `anexos`, inclusive a exclusão lógica.

### 2.2 Funções e contexto novos

**Contexto da requisição.** O `aplicarContexto` da fundação passa a levar mais quatro valores, criados na P1:

| GUC | Lida por | Valor |
|---|---|---|
| `app.tipo_conta` | `app.tipo_conta_atual()` | `staff` ou `conta` |
| `app.sessao_id` | `app.sessao_atual()` | id da linha de `sessoes` |
| `app.fisio_id` | `app.fisio_atual()` | ficha (`fisios.id`) do vínculo na clínica ativa, ou vazio |
| `app.impersonacao` | `app.impersonando()` | `'1'` numa sessão de impersonação |

`ContextoRequisicao` ganha `tipoConta`, `sessaoId`, `fisioId`, `impersonacao` e `superadmin`.

**Funções de leitura do contexto (P1):** `app.usuario_staff_atual()` e `app.conta_atual()` devolvem `app.usuario_atual()` só quando o tipo bate, como no Domínio (0003). Junto com elas:
- `app.na_plataforma()`, que é `coalesce(app.escopo_atual() = 'plataforma', false)`;
- `app.no_publico()`, que é `coalesce(app.escopo_atual() = 'publico', false)`.

A coluna `auditoria.usuario_id` passa a ter o default `app.usuario_staff_atual()`. A tabela ganha `conta_id uuid default app.conta_atual()`, `sessao_id uuid default app.sessao_atual()` e `impersonacao boolean not null default app.impersonando()`.

**Funções `SECURITY DEFINER`:**

| Função | Parte | Devolve | Quem pode chamar |
|---|---|---|---|
| `app.sessao_do_token(p_hash text)` | P1 | sessão, tipo, usuário ou conta, `expira_em`, `revogada_em`, clínica da impersonação, `superadmin`, bloqueio e exclusão da conta | qualquer um (o hash de 256 bits é a prova) |
| `app.tocar_sessao(p_sessao uuid)` | P1 | — (renova `ultimo_uso_em` e `expira_em = now() + 30 dias` se o último toque tem mais de 1 h; a impersonação não renova) | quem tem a sessão no contexto |
| `app.credenciais_staff(p_email citext)` / `app.credenciais_conta(p_email citext)` | P1 | id, `senha_hash`, `google_sub`, verificação, bloqueio, exclusão, `superadmin` (só a staff) | qualquer um. Só o serviço de login a usa, com limite de tentativas |
| `app.token_de_email(p_hash text)` | P1 | finalidade, dono (usuário ou conta), validade, uso | qualquer um (hash de 256 bits) |
| `app.acesso_a_clinica(p_usuario uuid, p_clinica uuid)` | P1 | `papel`, `fisio_id`, `clinica_id` resolvida (a padrão quando `p_clinica` é nulo), `ativa`, `excluida`, `ficha_excluida`, `plano_social`, `plano_cursos` (os dois planos a partir da P2) | o guard, antes da transação |
| `app.revogar_sessoes_de(p_usuario uuid, p_motivo text)` | P1 | número de sessões revogadas | plataforma; ou gestor da clínica ativa quando o alvo não tem mais vínculo nenhum |
| `app.paciente_do_fisio_atual(p_clinica uuid, p_paciente uuid)` | P3 | boolean: `pacientes.fisio_id = app.fisio_atual()` ou existe agendamento não excluído do paciente com `fisio_id = app.fisio_atual()` | as políticas `alcance_do_fisio` |
| `app.meus_vinculos()` | P2 | por vínculo do usuário staff atual: `clinica_id`, `clinica_nome`, `fisio_id`, `cor`, `ativo`, `papel` | o próprio usuário |
| `app.vinculos_das_fichas()` | P2 | por ficha da clínica ativa: `outras_clinicas`, `ficha_do_perfil`, `clinica_do_perfil`, `login_de_fora` | qualquer papel da clínica ativa (o `login_de_fora` só sai para G e R) |
| `app.transferir_perfil(p_de uuid, p_para uuid)` | P2 | — (move `slug`, campos públicos, slugs antigos, galeria, avaliações e `carrega_perfil` para a ficha herdeira) | G da clínica de `p_de`, quando as duas fichas são do mesmo usuário |
| `app.aceitar_convite(p_convite uuid)` | P2 | `clinica_id`, `clinica_nome`, `fisio_id` | o convidado (`usuario_id = app.usuario_staff_atual()`), com o convite pendente e no prazo |
| `app.convites_para_mim()` | P2 | convites pendentes do usuário atual, com nome e endereço da clínica e quem convidou | o próprio usuário |
| `app.ocupacao_da_pessoa(p_usuario uuid, p_ficha uuid, p_de date, p_ate date)` | P3 | `data`, `hora`, `duracao_min`, `clinica_id` e, só quando `p_usuario = app.usuario_staff_atual()`, `clinica_nome`, de agendamentos não cancelados nem excluídos de **todas** as fichas vivas da pessoa (ou só da ficha, quando não há usuário) | uma clínica com ficha dessa pessoa; a própria pessoa; o escopo público, quando a ficha é pública. O intervalo vai até 62 dias |
| `app.locais_da_pessoa(p_ficha uuid)` | P7 | as fichas vivas do mesmo usuário em clínica no ar: `fisio_id`, `valor_consulta`, `clinica_id`, nome, slug, endereço, telefone e horário da clínica (o `locais` do perfil público) | público, com `p_ficha` pública |
| `app.reserva_do_codigo(p_hash)` | P7 | clínica, reserva e sessões futuras agendadas (id, data, hora, tipo, nome e id da ficha) | público |
| `app.avaliacoes_do_perfil(p_ficha uuid)` | P7 | `id`, `nota`, `comentario`, `criado_em`, `primeiro_nome`, `paciente` (selo) | público |
| `app.inscricao_do_codigo(p_hash)` / `app.candidatura_do_codigo(p_hash)` / `app.pedido_do_codigo(p_hash)` | P6 | o que as telas `inscricao.html`, `candidatura.html` e `loja.html?pedido=` leem (L2 §2). O `link_online` só sai com a inscrição `confirmada` | público |
| `app.horarios_ocupados_da_mari(p_de date, p_ate date)` | P6 | `data`, `hora` | público |

Função `stable` comum (sem definer) da P2: `app.clinica_no_ar(p_clinica)`, que é `ativa and excluida_em is null`.

### 2.3 Tabelas

Cada bloco diz o essencial da tabela: as colunas (além de `id`, `criado_em` e `atualizado_em`), as restrições e os índices, a RLS, o GRANT ao `pf_app`, a exclusão e a auditoria. "Aud." lista as ações que gravam em `auditoria`.

#### P1 — Identidade e acesso (migrations 0010–0019)

**`clinicas`**: o tenant. A P1 cria o núcleo; a P2 e a P5 acrescentam colunas.
```
nome text not null check (char_length(btrim(nome)) between 2 and 120)
email citext                                -- contato da clínica (o do cadastro)
ativa boolean not null default true         -- false = desativada pelo superadmin
excluida_em timestamptz                     -- exclusão lógica (com ativa = false)
```
- **RLS:**
  - `da_clinica` (select, update): `id = app.clinica_atual() or app.na_plataforma()`;
  - `dos_meus_vinculos` (select): existe vínculo do usuário staff atual;
  - `insercao_da_plataforma` (insert): `app.na_plataforma()`;
  - `publico` (select): `app.no_publico() and ativa and excluida_em is null`, criada na P2.
- **GRANT:** `select, insert`; `update` com a lista de colunas que cada parte acrescenta.
- **Exclusão:** nunca física.

**`usuarios`**: as contas da equipe e o superadmin.
```
nome text not null (regra nome)
email citext not null unique
senha_hash text                             -- argon2id; nulo = só Google, ou conta criada por convite que ainda não criou senha
email_verificado_em timestamptz
google_sub text unique
superadmin boolean not null default false   -- flag da plataforma; só o comando de bootstrap liga
clinica_padrao_id uuid references clinicas (id) on delete set null   -- a "clínica de origem" do antigo
criado_por_clinica_id uuid references clinicas (id) on delete set null
senha_alterada_em timestamptz
ultimo_acesso_em timestamptz                -- nulo = nunca entrou
bloqueado_em timestamptz
excluido_em timestamptz
```
- **RLS:**
  - `propria` (select, update): `id = app.usuario_staff_atual()`;
  - `da_equipe` (select): o usuário tem vínculo com a clínica ativa;
  - `conta_criada_pela_clinica` (insert): `with check (criado_por_clinica_id = app.clinica_atual() and not superadmin)`;
  - `credencial_de_quem_nunca_entrou` (update): `using (criado_por_clinica_id = app.clinica_atual() and ultimo_acesso_em is null and not superadmin)`;
  - `plataforma` (tudo): `app.na_plataforma()`.
- **GRANT:** `select, insert`, e `update` em todas as colunas **menos** `superadmin`, `criado_por_clinica_id` e `id`.
- **Regra do banco:** uma conta que já entrou não tem senha nem e-mail trocados por outra pessoa da clínica. Só pelo próprio dono ou pelo superadmin (R4).
- **Aud.:** `usuario.criar`, `usuario.senha_definida`, `usuario.email_alterado`, `usuario.bloquear`.

**`membros_clinica`**: o vínculo da conta com a clínica e o papel nela.
```
clinica_id uuid not null references clinicas on delete restrict
usuario_id uuid not null references usuarios on delete restrict
papel text not null check (papel in ('gestor','recepcao','fisio'))
fisio_id uuid                               -- a ficha da pessoa nesta clínica; FK composta (clinica_id, fisio_id) → fisios
origem text not null check (origem in ('cadastro','criado_pela_clinica','convite','plataforma'))
criado_por uuid default app.usuario_staff_atual() references usuarios on delete set null
unique (clinica_id, usuario_id)
unique (clinica_id, fisio_id) where fisio_id is not null      -- um login por ficha (R15)
check (papel <> 'fisio' or fisio_id is not null)
index (usuario_id)
```
- **RLS:** `fronteira`; `proprios` (select): `usuario_id = app.usuario_staff_atual()`.
- **GRANT:** `select, insert, update (papel, fisio_id), delete`.
- **Gatilho `app.manter_um_gestor()`:** recusa apagar ou rebaixar o último gestor de uma clínica (409 `ULTIMO_GESTOR`).
- **Exclusão:** remover o acesso apaga a linha.
- **Aud.:** `membro.criar`, `membro.papel_alterado`, `membro.remover`.

**`fisios`**: a ficha do profissional numa clínica. A P1 cria o núcleo; a P2 acrescenta o perfil público.
```
clinica_id uuid not null ...
usuario_id uuid references usuarios on delete set null    -- as fichas da mesma pessoa em clínicas diferentes (substitui pessoa_id)
nome text not null (regra nome)
crefito text check (char_length(crefito) <= 30)
esp text check (char_length(esp) <= 120)
cor text not null default '#0DA189' check (cor ~ '^#[0-9A-Fa-f]{6}$')
comissao numeric(5,2) not null default 40 check (comissao between 0 and 100)
ativo boolean not null default true
carrega_perfil boolean not null default true   -- a ficha que carrega o perfil público da pessoa (antes: "a mais antiga")
excluido_em timestamptz
unique (clinica_id, id)
unique (usuario_id, clinica_id) where usuario_id is not null and excluido_em is null
unique (usuario_id) where carrega_perfil and usuario_id is not null and excluido_em is null
index (clinica_id) where excluido_em is null
```
- **RLS:** `fronteira`; `publico` na P2.
- **GRANT:** `select, insert, update`. Sem `delete`: a ficha nunca se apaga (R17).
- **Aud.:** `ficha.criar`, `ficha.alterar` (com os campos alterados), `ficha.excluir`, `ficha.restaurar`.

**`contas`**: contas de paciente, aluno e candidato (D9 do Domínio: separadas da equipe).
```
nome text not null (regra nome)
email citext not null unique
senha_hash text                             -- nulo = só Google
telefone text (regra telefone)
google_sub text unique
foto_url text check (foto_url is null or foto_url ~ '^https://')   -- avatar do Google
email_verificado_em timestamptz
senha_alterada_em timestamptz
ultimo_acesso_em timestamptz
bloqueado_em timestamptz
```
- **RLS:** `propria` (select, insert, update): `id = app.conta_atual()`. O cadastro gera o id no serviço e põe a conta no contexto antes do `insert`. Também `plataforma`.
- **GRANT:** `select, insert, update`.

**`sessoes`**: as sessões de login, staff e conta (decisão 3).
```
token_hash text not null unique             -- SHA-256 do token opaco (pfs_… staff, pfc_… conta; 256 bits em base64url)
tipo text not null check (tipo in ('staff','conta'))
usuario_id uuid references usuarios on delete cascade
conta_id uuid references contas on delete cascade
ultimo_uso_em timestamptz not null default now()
expira_em timestamptz not null              -- deslizante: ultimo_uso_em + 30 dias; impersonação: criada + 60 min, fixa
revogada_em timestamptz
motivo_revogacao text check (motivo_revogacao in ('saiu','senha_trocada','senha_redefinida','acesso_removido',
  'usuario_removido','clinica_desativada','clinica_excluida','superadmin_revogou','impersonacao_encerrada','conta_bloqueada'))
impersonacao_clinica_id uuid references clinicas on delete cascade
impersonacao_motivo text check (char_length(impersonacao_motivo) <= 300)
ip inet
agente text check (char_length(agente) <= 300)
check ((tipo = 'staff') = (usuario_id is not null))
check ((tipo = 'conta') = (conta_id is not null))
check (impersonacao_clinica_id is null or tipo = 'staff')
index (usuario_id) where revogada_em is null
index (conta_id) where revogada_em is null
index (expira_em)
```
- **RLS:** `propria` (select, insert, update): `usuario_id = app.usuario_staff_atual() or conta_id = app.conta_atual()`; `plataforma`. A busca pelo token passa só por `app.sessao_do_token`.
- **GRANT:** `select, insert, update (ultimo_uso_em, expira_em, revogada_em, motivo_revogacao)`. Sem `delete`: quem apaga é a rotina, como `pf_app` no escopo `plataforma`, com um `grant delete` próprio.
- **Aud.:** `sessao.entrar`, `sessao.entrar_falhou` (sem clínica), `sessao.sair`, `sessao.revogar`, `impersonacao.iniciar`, `impersonacao.encerrar`.

**`tokens_uso_unico`**: os links de e-mail.
```
finalidade text not null check (finalidade in ('confirmar_email','redefinir_senha','criar_senha'))
usuario_id uuid references usuarios on delete cascade
conta_id uuid references contas on delete cascade
hash text not null unique                   -- SHA-256 do token de 256 bits (R22: nunca em claro)
expira_em timestamptz not null              -- confirmar 48 h; redefinir 1 h; criar_senha 7 dias
usado_em timestamptz
check ((usuario_id is null) <> (conta_id is null))
index (usuario_id, finalidade) where usado_em is null
index (conta_id, finalidade) where usado_em is null
```
- **RLS:** `propria` (de quem é o token, no contexto); `plataforma`.
- **GRANT:** `select, insert, update (usado_em)`.
- **Emissão:** um token novo da mesma finalidade invalida os anteriores (`usado_em = now()`).

**Modelos de e-mail** (0011), em `modelos_email`: `confirmar_email`, `confirmar_email_conta`, `redefinir_senha`, `redefinir_senha_conta`, `criar_senha` (conta criada pela clínica ou pelo superadmin) e `senha_alterada` (aviso ao dono da conta).

#### P2 — Clínica e equipe (migrations 0020–0029)

**`clinicas`**, colunas acrescentadas:
```
cnpj text check (cnpj is null or cnpj ~ '^[0-9]{14}$')       -- o DTO aceita com máscara e guarda os dígitos
telefone text (regra telefone)
endereco text check (char_length(endereco) <= 300)
horario text check (char_length(horario) <= 300)
resp_tecnico text check (char_length(resp_tecnico) <= 120)
perfil jsonb not null default '{}' check (jsonb_typeof(perfil) = 'object')
  -- só as chaves titulo (≤120), bio (≤2000), especialidades (≤500), faixa_preco (≤60), visivel (bool),
  -- agenda_online (bool). O serviço descarta o resto; o gatilho app.conferir_perfil_da_clinica recusa outra chave
slug citext unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 70)
logo_chave text unique, logo_tipo text      -- balde público, chave clinicas/<clinica>/logo-<uuid>.<ext>
plano_social boolean not null default false -- mantidos pela Stripe (P5) e pelo superadmin
plano_cursos boolean not null default false
dominio citext unique check (dominio ~ '^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$')
dominio_status text not null default 'nenhum' check (dominio_status in ('nenhum','pendente','ativo'))
dominio_verificado_em timestamptz
```
- **`update`:** o GRANT passa a incluir as colunas de cadastro, perfil, logo e domínio.
- **Planos:** `plano_social` e `plano_cursos` só mudam pela plataforma, por uma política de update própria (`planos_da_plataforma`) e pela regra do serviço.
- **Leitura pública:** as rotas públicas leem só as colunas públicas. O DTO de saída escolhe as colunas; a RLS escolhe as linhas.

**`fisios`**, colunas acrescentadas (o perfil público):
```
slug citext unique check (formato de username: 3–40, [a-z0-9-], sem hífen nas pontas nem repetido; S:1572–1597)
publico boolean not null default false
especialidades text check (<= 500)          -- CSV, como hoje
domiciliar boolean not null default false
bairro text check (<= 120)
cidade text check (cidade ~ '^.+/[A-Z]{2}$') -- "Cidade/UF", conferida contra municipios
lat numeric(9,6), lng numeric(9,6)
bio text check (<= 2000)
whatsapp text (regra telefone)
tratamentos text check (<= 1000)            -- CSV
regioes text check (<= 300)
instagram text check (instagram ~ '^[A-Za-z0-9._]{1,30}$')   -- sem @ nem URL
valor_consulta numeric(12,2) check (>= 0)
foto_chave text unique, foto_tipo text      -- balde público, perfil/<ficha>/foto-<uuid>.<ext>
check (not publico or carrega_perfil)       -- ficha que não carrega o perfil não fica pública (S:3779)
```
- **`preco`:** a coluna antiga não existe. A API aceita `preco` na entrada e ignora; na saída, devolve `preco` calculado de `valor_consulta`, como o `precoExibido` antigo (S:4215).
- **RLS `publico`:** `app.no_publico() and publico and ativo and excluido_em is null and app.clinica_no_ar(clinica_id)`.

**`municipios`**: a referência do IBGE, que hoje é `assets/data/municipios-br.json`. A migration 0021 carrega os 5.570 municípios.
```
uf char(2) not null, nome text not null, slug text not null unique   -- slug "nome-uf", como cidadesPublicas (S:4617)
unique (uf, nome)
```
- **RLS:** `leitura` (select using `true`).
- **GRANT:** `select`.

**`fisio_slugs_antigos`**: os usernames antigos, que redirecionam para o atual.
```
slug citext primary key
clinica_id uuid not null, fisio_id uuid not null   -- FK composta → fisios
```
- **RLS:** `fronteira`; `publico` (select): a ficha é pública.
- **GRANT:** `select, insert, update (clinica_id, fisio_id), delete`. O `delete` só vale quando a pessoa retoma o próprio slug (S:1599–1623).

**`fisio_fotos`**: a galeria.
```
clinica_id, fisio_id (FK composta)
nome text check (<= 120)
chave text not null unique                  -- balde público, perfil/<ficha>/galeria-<id>.<ext>
tipo text not null check (tipo in ('image/jpeg','image/png','image/webp'))
tamanho integer not null check (tamanho between 1 and 4194304)
largura integer, altura integer
```
- **Gatilho `app.limite_da_galeria()`:** antes do insert, trava a ficha (`select … for update`) e recusa a 13ª foto (409 `GALERIA_CHEIA`, R15).
- **RLS:** `fronteira`; `publico` (a ficha é pública).
- **GRANT:** `select, insert, update (clinica_id, fisio_id), delete`. Apagar a linha põe a chave em `arquivos_a_remover`.

**`convites_clinica`**: o convite de outra clínica a um profissional que já tem conta.
```
clinica_id ...
email citext not null                       -- como foi digitado
usuario_id uuid references usuarios on delete cascade   -- nulo enquanto ninguém com esse e-mail verificado existe (R18)
convidado_por uuid references usuarios on delete set null
status text not null default 'pendente' check (status in ('pendente','aceito','recusado','cancelado','vencido'))
respondido_em timestamptz
expira_em timestamptz not null              -- criado_em + 30 dias
unique (clinica_id, lower(email)) where status = 'pendente'
index (usuario_id) where status = 'pendente'
```
- **RLS:** `fronteira`; `para_mim` (select): `usuario_id = app.usuario_staff_atual()`. O aceite passa só por `app.aceitar_convite`.
- **GRANT:** `select, insert, update (status, respondido_em, usuario_id)`.
- **Modelo de e-mail:** `convite_clinica`.

**`arquivos_a_remover`**: a fila dos objetos do S3 que saíram de uso (foto trocada, logo apagado, galeria) e que a remoção depois do commit não tirou.
```
balde text not null check (balde in ('privado','publico'))
chave text not null
motivo text not null
tentativas integer not null default 0
removido_em timestamptz
unique (balde, chave)
```
- **RLS:** a política de inserção `enfileirar` (`with check (true)`): o serviço de qualquer clínica põe na fila. Fora isso, `so_plataforma`.
- **GRANT:** `select, insert, update, delete`. A chave do balde privado de anexos nunca entra aqui (o prontuário fica).

#### P3 — Clínico (migrations 0030–0039)

Nenhuma tabela da P3 tem `DELETE` no GRANT. "Excluir" é `excluido_em = now()` mais `excluido_por = app.usuario_staff_atual()`, e a linha some das listas. Nenhuma FK do prontuário tem `cascade` (R9).

**`pacientes`**
```
clinica_id ...
nome text not null (regra nome)
nascimento date
cpf text check (cpf is null or cpf ~ '^[0-9]{11}$')       -- o DTO aceita com máscara e guarda os dígitos
telefone text (regra telefone), telefone_digitos text generated always as (regexp_replace(telefone,'\D','','g')) stored
email citext
endereco text check (<= 300)
sexo text check (sexo is null or sexo in ('Feminino','Masculino','Outro'))
convenio text not null default 'Particular' check (<= 120)    -- nome livre, como hoje (nenhum cálculo usa)
queixa text check (<= 2000), obs text check (<= 2000)
fisio_id uuid                               -- FK composta → fisios
status text not null default 'avaliacao' check (status in ('avaliacao','tratamento','alta','inativo'))
pacote_id uuid                              -- FK composta → pacotes, acrescentada na P4 (on delete set null (pacote_id))
sessoes_total integer not null default 0 check (sessoes_total >= 0)
sessoes_feitas integer not null default 0 check (sessoes_feitas >= 0)
conta_id uuid references contas on delete set null   -- só ligada pela regra da P7
criado_por uuid default app.usuario_staff_atual()
excluido_em timestamptz, excluido_por uuid
unique (clinica_id, id)
unique (clinica_id, cpf) where cpf is not null and excluido_em is null
index (clinica_id, nome) where excluido_em is null
index (clinica_id, fisio_id)
index (conta_id) where conta_id is not null
index (clinica_id, telefone_digitos)
```
- **`avaliacao` (jsonb antigo):** não existe. A avaliação mora no tratamento desde `migrarTratamentos` (L1 §1.4), e a saída devolve `avaliacao: {}` para o shape não mudar.
- **`pacote_nome`:** na saída é o nome do pacote de `pacote_id`. Na entrada, o nome é resolvido para o id do pacote da clínica com esse nome; um nome desconhecido dá 422 (R16).
- **RLS:** `fronteira`; `alcance_do_fisio` (restritiva), com `app.paciente_do_fisio_atual(clinica_id, id)`.
- **GRANT:** `select, insert, update`.
- **Aud.:** `paciente.criar`, `paciente.alterar`, `paciente.excluir`.

**`agendamentos`**: as sessões da agenda, servidas em `/api/sessoes`. Na tabela, `sessoes` é o login (P1).
```
clinica_id ...
paciente_id uuid                            -- nulo = bloqueio de horário ou turma; FK composta → pacientes
fisio_id uuid not null                      -- FK composta → fisios
tratamento_id uuid                          -- FK tripla (clinica_id, paciente_id, tratamento_id) → tratamentos
titulo text check (<= 120)
tipo text not null default 'Sessão de tratamento' check (tipo in
  ('Sessão de tratamento','Avaliação inicial','Reavaliação','Pilates (turma)','Domiciliar'))
data date not null
hora time not null
duracao_min integer not null default 50 check (duracao_min between 5 and 480)
obs text check (<= 500)
status text not null default 'agendada' check (status in ('agendada','realizada','falta','cancelada'))
origem text not null default 'painel' check (origem in ('painel','site'))
reserva_id uuid                             -- P7: FK composta → reservas
criado_por uuid default app.usuario_staff_atual()
excluido_em timestamptz, excluido_por uuid
unique (clinica_id, id)
unique (clinica_id, paciente_id, id)        -- alvo da FK tripla da evolução
check (tratamento_id is null or paciente_id is not null)
index (clinica_id, data, hora) where excluido_em is null
index (clinica_id, fisio_id, data) where excluido_em is null
index (clinica_id, paciente_id, data)
index (clinica_id, tratamento_id) where tratamento_id is not null
```
- **`fisio_id`:** passa a ser obrigatório. O antigo deixava nulo, mas todo agendamento do painel tem profissional, e o bloqueio de horário também.
- **RLS:** `fronteira`; `alcance_do_fisio` (restritiva): `fisio_id = app.fisio_atual()`.
- **GRANT:** `select, insert, update`.
- **Aud.:** `agendamento.criar`, `agendamento.alterar`, `agendamento.status`, `agendamento.excluir`.

**`tratamentos`**: as "ocorrências".
```
clinica_id ..., paciente_id uuid not null (FK composta → pacientes)
titulo text not null check (2–120)
regiao text check (regiao in ('cervical','ombro','cotovelo','punho','coluna','lombar','quadril','joelho',
  'tornozelo','neuro','respiratorio','outro'))
descricao text check (<= 2000)
fisio_id uuid (FK composta)
status text not null default 'ativo' check (status in ('ativo','concluido'))
inicio date not null                        -- o serviço preenche com o hoje de São Paulo
alta date check (alta is null or alta >= inicio)
avaliacao jsonb not null default '{}' check (jsonb_typeof(avaliacao) = 'object')
  -- chaves diag_clinico, diag_fisio, queixa, hma, hmp, exame, sinais_vitais, observacoes, conduta (texto ≤ 10.000 cada)
criado_por, excluido_em, excluido_por
unique (clinica_id, id), unique (clinica_id, paciente_id, id)
index (clinica_id, paciente_id) where excluido_em is null
```
- **Gatilhos:**
  - `app.paciente_imutavel()` recusa trocar `paciente_id` (R13);
  - `app.guardar_versao_do_prontuario()` grava a versão anterior a cada update.
- **RLS:** `fronteira`; `alcance_do_fisio` (restritiva). A `avaliacao` é omitida pelo serviço para R e I.
- **GRANT:** `select, insert, update`.
- **Aud.:** `tratamento.criar`, `tratamento.alterar`, `tratamento.excluir`.

**`evolucoes`**: o SOAP.
```
clinica_id ..., paciente_id uuid not null
tratamento_id uuid                          -- FK tripla → tratamentos
agendamento_id uuid                         -- FK tripla (clinica_id, paciente_id, agendamento_id) → agendamentos; no JSON: sessao_id
fisio_id uuid (FK composta)
data date not null
s text, o text, a text, p text              -- cada um ≤ 10.000
eva integer check (eva between 0 and 10)
criado_por uuid not null default app.usuario_staff_atual()
excluido_em, excluido_por, motivo_exclusao text check (<= 300)
index (clinica_id, paciente_id, data desc) where excluido_em is null
```
- **Gatilhos:** os mesmos dois do `tratamentos`.
- **RLS:** `fronteira`; `alcance_do_fisio`, `sem_recepcao` e `sem_impersonacao` (as três restritivas).
- **GRANT:** `select, insert, update`.
- **Aud.:** `evolucao.criar`, `evolucao.alterar`, `evolucao.excluir`.

**`anexos`**
```
clinica_id ..., paciente_id uuid not null
tratamento_id uuid                          -- FK tripla → tratamentos (R6: hoje não é validado)
nome text not null check (1–200)
tipo text not null check (tipo in ('image/jpeg','image/png','image/webp','image/heic','application/pdf'))  -- no JSON: mime
tamanho integer not null check (tamanho between 1 and 8388608)
chave text not null unique                  -- balde privado: anexos/<clinica>/<paciente>/<id>.<ext>
criado_por uuid not null default app.usuario_staff_atual()
excluido_em, excluido_por
index (clinica_id, paciente_id) where excluido_em is null
```
- **Exclusão:** o objeto **fica** no balde depois da exclusão lógica, porque é guarda do prontuário.
- **Gatilhos:** os mesmos dois.
- **RLS:** `fronteira`; `alcance_do_fisio`, `sem_recepcao` e `sem_impersonacao` (restritivas).
- **GRANT:** `select, insert, update (tratamento_id, nome, excluido_em, excluido_por)`.
- **Cota:** o total da clínica até `COTA_ANEXOS_MB` (padrão 5.120 MB, conferido com a soma de `tamanho` na transação, 409 `COTA_DE_ANEXOS`). O padrão de 5 GB é proposta e precisa de confirmação.
- **Aud.:** `anexo.criar`, `anexo.abrir` (a URL assinada saiu), `anexo.excluir`.

**`prontuario_historico`**: a versão anterior, só de inserção.
```
clinica_id ..., recurso text not null check (recurso in ('evolucao','tratamento','anexo'))
recurso_id uuid not null, paciente_id uuid not null
acao text not null check (acao in ('alteracao','exclusao'))
versao jsonb not null                       -- a linha antiga inteira
alterado_por uuid default app.usuario_staff_atual(), alterado_em timestamptz not null default now()
index (clinica_id, recurso, recurso_id, alterado_em desc)
```
- **RLS:** `fronteira`; `sem_recepcao` e `sem_impersonacao` (restritivas).
- **GRANT:** `select, insert`. Sem `atualizado_em`.
- **Leitura de prontuário:** fica em `auditoria` com a ação `prontuario.ler`, `recurso = 'paciente'` e `detalhes = {itens: 'evolucoes'|'anexos'|'tratamentos'}`, uma linha por requisição de lista.

#### P4 — Comercial e financeiro (migrations 0040–0049)

**`leads`**
```
clinica_id ..., nome (regra nome), telefone (regra telefone)
origem text check (<= 60), interesse text check (<= 200), obs text check (<= 1000)
valor numeric(12,2) not null default 0 check (valor >= 0)
fisio_id uuid (FK composta, on delete set null (fisio_id))
col text not null default 'novo' check (col in ('novo','contato','avaliacao','proposta','convertido'))
paciente_id uuid                            -- FK composta → pacientes; preenchido na conversão
convertido_em timestamptz
unique (clinica_id, paciente_id) where paciente_id is not null    -- converter duas vezes não duplica (R15)
index (clinica_id, criado_em desc)
```
- **RLS:** `fronteira`.
- **GRANT:** `select, insert, update, delete`.
- **Aud.:** `lead.criar`, `lead.alterar`, `lead.converter`, `lead.excluir`.

**`pacotes`**
```
clinica_id ..., nome text not null check (2–120), descricao text check (<= 300)
valor numeric(12,2) not null default 0, sessoes integer not null default 1 check (sessoes >= 1)
tipo text not null default 'pacote' check (tipo in ('pacote','avulsa','mensal'))
unique (clinica_id, lower(nome))            -- o nome identifica o pacote do paciente (R16)
```
- **Mudança na `pacientes`:** ganha a FK composta `pacote_id`.
- **RLS:** `fronteira`; `publico` na P7 (pacotes da ficha pública).
- **GRANT:** `select, insert, update, delete`.
- **Semeadura:** o gancho `clinica-criada` cria os 5 pacotes de exemplo (S:530–536). A 0040 semeia as clínicas que já existirem sem pacote.

**`fisio_pacotes`**
```
clinica_id, fisio_id, pacote_id (FKs compostas, on delete cascade só para pacote_id), ativo boolean not null
primary key (fisio_id, pacote_id)
```
- **RLS:** `fronteira`; `publico` na P7.
- **GRANT:** `select, insert, update, delete`.

**`pagamentos`**
```
clinica_id ..., paciente_id uuid (FK composta → pacientes)
descricao text check (<= 200)
forma text check (forma in ('Pix','Cartão de crédito','Cartão de débito','Dinheiro','Boleto','Repasse convênio'))
vencimento date, valor numeric(12,2) not null default 0 check (valor >= 0)
status text not null default 'aberto' check (status in ('aberto','pago','agendado'))
pacote_id uuid                              -- opcional: venda de pacote atômica (P4)
criado_por uuid default app.usuario_staff_atual()
index (clinica_id, vencimento)
```
- **RLS:** `fronteira`.
- **GRANT:** `select, insert, update, delete`.
- **Aud.:** `pagamento.*`.

**`convenios`**
```
clinica_id ..., nome (2–120), valor_sessao numeric(12,2) not null default 0, ativo boolean not null default true
unique (clinica_id, lower(nome))
```
- **RLS:** `fronteira`.
- **GRANT:** `select, insert, update, delete`.

**`despesas`**
```
clinica_id ..., descricao text not null check (2–200)
categoria text not null default 'operacional' check (categoria in ('comissao','aluguel','material','equipamento',
  'salario','imposto','marketing','operacional','outro'))
fisio_id uuid (FK composta), competencia text check (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
valor numeric(12,2) not null default 0, vencimento date
status text not null default 'aberto' check (status in ('aberto','pago')), obs text check (<= 1000)
origem text not null default 'manual' check (origem in ('manual','comissao_gerada'))
unique (clinica_id, fisio_id, competencia) where origem = 'comissao_gerada'    -- R15/R16
```
- **RLS:** `fronteira`.
- **GRANT:** `select, insert, update, delete`.

**`campanhas`**
```
clinica_id ..., assunto text not null check (2–200), corpo text not null check (<= 20000)
filtro text not null default 'todos' check (filtro in ('todos','avaliacao','tratamento','alta','inativo'))
total integer not null default 0, enviados integer not null default 0, falhas integer not null default 0
status text not null default 'enviando' check (status in ('simulada','enviando','enviada'))
criado_por uuid default app.usuario_staff_atual()
```
- **`simulada`:** fica no CHECK por compatibilidade e nunca é gravada, porque há SMTP em todo ambiente.
- **RLS:** `fronteira`.
- **GRANT:** `select, insert, update (enviados, falhas, status)`.

**`campanha_envios`**: a fila da campanha, mandada pela rotina (R27).
```
clinica_id, campanha_id (FK composta), paciente_id (FK composta), email citext not null
status text not null default 'pendente' check (status in ('pendente','enviado','falhou','descadastrado'))
tentativas integer not null default 0, enviado_em timestamptz, erro text check (<= 300)
unique (campanha_id, email)
index (status, criado_em) where status = 'pendente'
```
- **RLS:** `fronteira`.
- **GRANT:** `select, insert, update`.

**`descadastros`**: o pedido de descadastro de e-mail de campanha (R18).
```
clinica_id ..., email citext not null, primary key (clinica_id, email)
```
- **Inserção:** a rota pública confere o HMAC do link, põe a clínica no contexto e grava sob `fronteira`.
- **GRANT:** `select, insert`.

**`posts_sociais`**
```
clinica_id ..., titulo text check (<= 120), legenda text not null check (1–2200)
plataforma text not null default 'instagram' check (plataforma in ('instagram','facebook','linkedin','tiktok'))
data_prevista date
imagem_chave text unique, imagem_tipo text  -- balde PRIVADO: social/<clinica>/<id>.<ext> (conteúdo não publicado)
cor text not null default '#0DA189' (regra cor)
status text not null default 'pendente' check (status in ('pendente','aprovado','ajustes'))
comentario text check (<= 1000)
```
- **RLS:** `fronteira`. O superadmin passa pelo escopo `plataforma`.
- **GRANT:** `select, insert, update, delete`.

**`notificacoes`**: o sino.
```
clinica_id ..., fisio_id uuid (FK composta; nulo = aviso da clínica)
tipo text not null default 'info' check (tipo in ('info','agenda','cancelamento','lead','avaliacao','pedido','inscricao','candidatura'))
titulo text not null check (char_length(titulo) <= 140), texto text check (<= 400)
link text check (link is null or (link ~ '^/' and char_length(link) <= 160))   -- só caminho relativo
lida boolean not null default false
index (clinica_id, criado_em desc)
index (clinica_id, fisio_id, lida)
```
- **Quem grava:** qualquer serviço, pelo `NotificacoesService.notificar()`, na transação de quem dispara. A falha da notificação desfaz a ação, como deve ser (antes, o erro era engolido).
- **RLS:** `fronteira`.
- **GRANT:** `select, insert, update (lida), delete` (a rotina apaga as antigas).

#### P5 — Stripe e admin (migrations 0050–0059)

**`clinicas`**, colunas acrescentadas:
```
stripe_customer_id text unique
stripe_subscription_id text unique
assinatura_status text not null default 'gratuito' check (assinatura_status in ('gratuito','active','trialing','past_due','cancelado'))
licencas integer not null default 0 check (licencas >= 0)
assinatura_fim timestamptz
cancelamento_pendente_em timestamptz        -- a clínica foi excluída e o cancelamento na Stripe ainda não confirmou (R24)
```
- **Quem escreve:** essas colunas só mudam pelo escopo `plataforma` (webhook, rotina, superadmin), pela política `assinatura_da_plataforma`. A clínica só lê.

**`stripe_eventos`**: a idempotência do webhook (decisão 7).
```
id text primary key                         -- evt_…
tipo text not null, criado_na_stripe timestamptz not null
recebido_em timestamptz not null default now(), processado_em timestamptz
resultado text check (resultado in ('processado','ignorado','divergente'))
detalhes jsonb not null default '{}'        -- ids envolvidos e o motivo de 'divergente'; nunca o payload
```
- **RLS:** `so_plataforma`.
- **GRANT:** `select, insert, update (processado_em, resultado, detalhes)`.

#### P6 — Loja, cursos, vagas e Mari (migrations 0060–0069)

**`produtos`**: o catálogo global da plataforma.
```
slug citext not null unique, nome (2–160), categoria text not null default 'Geral', marca, resumo (<= 300), descricao (<= 5000)
especificacoes jsonb not null default '[]' check (jsonb_typeof(especificacoes) = 'array')
preco numeric(10,2) not null default 0 check (>= 0), preco_de numeric(10,2) check (>= 0)
estoque integer not null default 0 check (>= 0)
icone text not null default 'caixa', cor (regra cor), destaque, ativo, teste boolean
```
- **RLS:** `vitrine` (select): `ativo`, em qualquer escopo; `plataforma` (tudo).
- **GRANT:** `select, insert, update, delete`. A linha do pedido guarda o nome e o preço, e `pedido_itens.produto_id` vira nulo.
- **Produtos de teste:** não entram por migration. O comando `npm run seed:loja` (só fora da produção) cria os 34 de teste (S:2488–2653).
- **Imagem:** produto e curso não têm imagem hoje (ícone e cor). Quando ganharem, vão para o balde público nos prefixos `loja/` e `cursos/`, já reservados em `PREFIXOS_PUBLICOS`. Nenhuma rota de imagem entra neste desenho.

**`pedidos`**
```
codigo_hash text not null unique, codigo_cifrado text not null       -- PED-<26 base32>
clinica_id uuid references clinicas on delete restrict   -- nulo = visitante
usuario_id uuid references usuarios on delete set null
nome (regra nome), email citext not null, telefone (regra), cep text check (cep ~ '^[0-9]{8}$'), endereco (8–300), cidade (2–120), obs (<= 500)
profissional boolean not null default false, desconto_pct numeric(5,2)
subtotal, desconto, frete, total numeric(10,2) not null default 0 check (>= 0)
status text not null default 'novo' check (status in ('novo','pago','enviado','entregue','cancelado'))
pagamento text                              -- o texto que o admin vê ('stripe:cs_…', 'pix', 'boleto aguardando')
stripe_sessao_id text unique, valor_centavos integer not null   -- o que a Stripe deve cobrar (conferido no webhook)
pago_em timestamptz
index (clinica_id, criado_em desc)
```
- **RLS:**
  - `fronteira`;
  - `insercao_publica` (insert): `with check (app.no_publico() and clinica_id is null and usuario_id is null and status = 'novo')`. O pedido de quem está logado grava sob `fronteira`, na clínica de quem compra;
  - `plataforma`.

  O serviço gera o id e não usa `RETURNING` no escopo público.
- **GRANT:** `select, insert, update (status, pagamento, stripe_sessao_id, pago_em)`.

**`pedido_itens`**
```
pedido_id uuid not null references pedidos on delete cascade, clinica_id uuid  -- a mesma do pedido (para a RLS)
produto_id uuid references produtos on delete set null, nome text not null, qtd integer check (qtd between 1 and 99)
preco numeric(10,2) not null check (>= 0)   -- já com o desconto
```
- **RLS:** as mesmas três políticas de `pedidos`, por `clinica_id`.
- **GRANT:** `select, insert`.

**`cursos`**
```
clinica_id ..., fisio_id uuid (FK composta → fisios: o instrutor é da clínica, L2-12)
slug citext not null unique, titulo (4–140), resumo (<= 300), descricao (<= 10000), publico (<= 300), carga_horaria (<= 60)
modalidade text not null default 'presencial' check (modalidade in ('online','presencial'))
local (<= 200), cidade (<= 120)
preco numeric(10,2) not null default 0 check (>= 0), vagas integer not null default 0 check (vagas >= 0)  -- 0 = sem limite
cor (regra cor), icone text check (icone in (<lista de assets/img/icones.svg usada pelos cursos>))
publicado boolean not null default false, inscricoes_abertas boolean not null default true
index (clinica_id, criado_em desc)
```
- **RLS:** `fronteira`; `publico`: `publicado and app.clinica_no_ar(clinica_id) and (select plano_cursos from clinicas ...)`.

**`curso_links`**: o link da aula online, separado para nunca sair por uma leitura pública (L2-3).
```
clinica_id, curso_id (FK composta, on delete cascade) primary key, link_online text not null (regra url_https)
```
- **RLS:** só `fronteira`, sem `publico`. O aluno recebe o link por `app.inscricao_do_codigo`, e só com a inscrição `confirmada`.

**`curso_encontros`**
```
clinica_id, curso_id (FK composta, cascade), titulo (<= 120), data date not null, inicio time, fim time, ordem integer not null
unique (curso_id, id)                       -- alvo da FK de presencas
check (fim is null or inicio is null or fim > inicio)
index (curso_id, data, ordem)
```
- **Teto:** 60 encontros por curso.
- **RLS:** `fronteira`; `publico` (o curso é público).

**`inscricoes`**
```
clinica_id, curso_id (FK composta), conta_id uuid references contas on delete set null
codigo_hash, codigo_cifrado                 -- CUR-<26 base32>
nome (regra), email citext not null, telefone (regra), crefito (<= 30), obs (<= 500)
valor numeric(10,2) not null default 0
status text not null default 'pendente' check (status in ('pendente','confirmada','cancelada'))
pagamento text, stripe_sessao_id text unique, valor_centavos integer
segura_vaga_ate timestamptz                 -- pendente paga: a vaga fica presa até aqui (1 h; com boleto, até o vencimento + 1 dia)
confirmada_em timestamptz, cancelada_em timestamptz
cancelada_motivo text check (cancelada_motivo in ('clinica','pagamento_nao_concluido','pagamento_expirado','aluno'))
unique (curso_id, id)
unique (curso_id, email) where status <> 'cancelada'
index (clinica_id, curso_id, status)
index (segura_vaga_ate) where status = 'pendente'
```
- **RLS:** `fronteira`. Na inserção pública, o serviço põe a clínica do curso no contexto e grava sob `fronteira`.

**`presencas`**
```
clinica_id, curso_id
encontro_id, inscricao_id
  -- FKs (curso_id, encontro_id) → curso_encontros (curso_id, id) e (curso_id, inscricao_id) → inscricoes (curso_id, id), cascade
confirmada boolean, presente boolean
unique (encontro_id, inscricao_id)
```
- **RLS:** `fronteira`.

**`vagas`**
```
clinica_id ..., slug citext not null unique, titulo (4–140)
tipo text check (tipo in <TIPOS_VAGA de S:3304>), modalidade check (<MODALIDADES_VAGA>), salario_periodo check (<PERIODOS_VAGA>)
resumo (<= 300), descricao (<= 10000), requisitos (<= 5000), beneficios (<= 5000), especialidade (<= 120)
local, cidade, bairro, jornada (<= 120 cada)
salario_min, salario_max numeric(10,2) check (salario_max is null or salario_min is null or salario_max >= salario_min)
salario_combinar boolean not null default false, posicoes integer not null default 1 check (>= 1)
empresa (<= 120), contato_email citext, contato_whatsapp (regra telefone), link_externo (regra url_https)
expira_em date, publicado boolean not null default false, aberta boolean not null default true
index (clinica_id, criado_em desc)
```
- **RLS:** `fronteira`; `publico`: `publicado and app.clinica_no_ar(clinica_id) and (expira_em is null or expira_em >= <hoje de SP>)`.
- **Data de expiração na política:** a política usa `(now() at time zone 'America/Sao_Paulo')::date`. É a única regra de data feita no banco, e só filtra linhas públicas.

**`candidaturas`**
```
clinica_id, vaga_id (FK composta), conta_id uuid references contas on delete set null
codigo_hash, codigo_cifrado                 -- VAG-<26 base32>
nome (regra), email citext not null, telefone (regra), crefito (<= 30), cidade (<= 120)
perfil_url text (regra url: http/https)     -- o link dito pelo candidato (L2-8)
perfil_slug citext                          -- só quando perfil_url é de um host nosso e aponta um perfil público (no JSON: fisio_slug)
mensagem (<= 2000)
status text not null default 'nova' check (status in ('nova','triagem','entrevista','aprovada','recusada'))
visto_em timestamptz
unique (vaga_id, email)
index (vaga_id, criado_em desc)
```
- **`fisio_id`:** a coluna antiga sai. A ficha do candidato é de outra clínica, e uma FK para ela atravessaria a fronteira (L2-12).
- **RLS:** `fronteira`.

**`demos`**: a agenda da Mari (global).
```
codigo text not null unique                 -- referência curta (8 caracteres, aleatório criptográfico); não abre nada
nome (regra), email citext not null, whatsapp (regra telefone), crefito, cidade, interesse (<= 200), obs (<= 500)
data date not null, hora time not null, origem text check (<= 60)
status text not null default 'marcada' check (status in ('marcada','confirmada','feita','faltou','cancelada'))
unique (data, hora) where status <> 'cancelada'
```
- **RLS:**
  - `insercao_publica` (insert): `with check (app.no_publico() and status = 'marcada')`;
  - `plataforma` (tudo).

  Os horários ocupados saem só por `app.horarios_ocupados_da_mari`.

**Modelos de e-mail** (0064): `pedido_recebido`, `inscricao_recebida`, `inscricao_confirmada`, `candidatura_recebida`, `codigo_reenviado` (o 409 de e-mail repetido), `mari_nova_conversa` (para a equipe) e `mari_confirmacao`.

#### P7 — Público, SEO e o serviço front (migrations 0070–0079)

**`reservas`**: o agendamento online, com o código que dá acesso sem login.
```
clinica_id ..., conta_id uuid not null references contas on delete restrict, paciente_id uuid not null (FK composta)
fisio_id uuid not null (FK composta)
codigo_hash, codigo_cifrado                 -- PF-<26 base32> (R11)
```
- **Mudança na `agendamentos`:** ganha a FK composta `reserva_id` e a coluna `lembrete_enviado_em timestamptz`, usada pela rotina `lembretes-de-sessao`.
- **RLS:** `fronteira`; `da_conta` (select): `conta_id = app.conta_atual()`.
- **GRANT:** `select, insert`.

**`avaliacoes`**: a avaliação de um perfil público, feita por uma conta.
```
fisio_id uuid not null references fisios (id) on delete restrict   -- a ficha que carrega o perfil (transferida com ele)
conta_id uuid not null references contas on delete cascade
nota integer not null check (nota between 1 and 5), comentario text check (<= 600)
unique (fisio_id, conta_id)
index (fisio_id, criado_em desc)
```
- **Sem `clinica_id`:** a avaliação é da pessoa, não da clínica.
- **RLS:** `da_conta` (select, insert, update, delete): `conta_id = app.conta_atual()`. A lista pública sai por `app.avaliacoes_do_perfil`. A `plataforma` também lê.
- **Exigência:** a conta precisa ter o e-mail verificado (R12, R23).

**Políticas `publico` acrescentadas na 0070:** `pacotes` e `fisio_pacotes` (os pacotes da ficha pública).

**Modelos de e-mail** (0071): `reserva_confirmada` (o código e o link da página do perfil) e `lembrete_de_sessao`.

### 2.4 Quantas tabelas

- **Fundação (já existem):** `auditoria`, `registros_acesso`, `idempotencia`, `modelos_email`. São 4.
- **P1:** `clinicas`, `usuarios`, `membros_clinica`, `fisios`, `contas`, `sessoes`, `tokens_uso_unico`. São 7.
- **P2:** `municipios`, `fisio_slugs_antigos`, `fisio_fotos`, `convites_clinica`, `arquivos_a_remover`. São 5.
- **P3:** `pacientes`, `agendamentos`, `tratamentos`, `evolucoes`, `anexos`, `prontuario_historico`. São 6.
- **P4:** `leads`, `pacotes`, `fisio_pacotes`, `pagamentos`, `convenios`, `despesas`, `campanhas`, `campanha_envios`, `descadastros`, `posts_sociais`, `notificacoes`. São 11.
- **P5:** `stripe_eventos`. É 1.
- **P6:** `produtos`, `pedidos`, `pedido_itens`, `cursos`, `curso_links`, `curso_encontros`, `inscricoes`, `presencas`, `vagas`, `candidaturas`, `demos`. São 11.
- **P7:** `reservas`, `avaliacoes`. São 2.

**Total: 47 tabelas**, 43 de negócio e 4 da fundação.

### 2.5 Do antigo para o novo

| Antiga (L1 §1) | Nova | O que muda |
|---|---|---|
| `clinicas` | `clinicas` (P1, P2, P5) | `logo bytea` vira `logo_chave` (S3). `perfil` só com as chaves conhecidas. Ganha CHECKs |
| `usuarios` | `usuarios` + `membros_clinica` (P1) | **Dividida.** `clinica_id`, `perfil` e `fisio_id` vão para o vínculo, com o papel num enum fechado. `clinica_id` vira `clinica_padrao_id`. `token_verificacao` e `token_expira` vão para `tokens_uso_unico` (em hash). `email_verificado`/`verificado_em` viram `email_verificado_em`. `google_id` vira `google_sub`. `superadmin` fica |
| `fisios` | `fisios` (P1, P2) | `pessoa_id` sai (as fichas da mesma pessoa se ligam por `usuario_id`). `preco` sai (calculado). `foto bytea` vira `foto_chave`. A ficha do perfil fica explícita (`carrega_perfil`). Exclusão lógica pela clínica também (R17) |
| `pacientes` | `pacientes` (P3) | `pacote_nome` vira `pacote_id` (o nome sai na resposta). `avaliacao` sai (devolve `{}`). Exclusão lógica. CPF em dígitos e único por clínica |
| `leads` | `leads` (P4) | `paciente_id` e `convertido_em` (conversão idempotente) |
| `sessoes` | `agendamentos` (P3) + `reservas` (P7) | **Renomeada:** `sessoes` passa a ser o login. `hora` vira `time`. `duracao` vira `duracao_min`. `reserva` vira a tabela `reservas` (código em hash). `fisio_id` obrigatório. Exclusão lógica |
| `tratamentos` | `tratamentos` (P3) | FK tripla, histórico, exclusão lógica |
| `evolucoes` | `evolucoes` (P3) | `sessao_id` vira `agendamento_id` (FK tripla; sai como `sessao_id`). `criado_por`, histórico, exclusão lógica, `eva` de 0 a 10 |
| `anexos` | `anexos` (P3) | `dados bytea` vira `chave` (balde privado). `mime` vira `tipo` (sai como `mime`), conferido pelo conteúdo. Exclusão lógica. Cota |
| — | `prontuario_historico` (P3) | **Nova** |
| `pacotes` | `pacotes` (P4) | nome único por clínica |
| `fisio_pacotes` | `fisio_pacotes` (P4) | ganha `clinica_id` (RLS) |
| `pagamentos` | `pagamentos` (P4) | `pacote_id` opcional (venda atômica) |
| `convenios` | `convenios` (P4) | nome único |
| `despesas` | `despesas` (P4) | `origem` e índice único da comissão gerada |
| `campanhas` | `campanhas` + `campanha_envios` + `descadastros` (P4) | envio em fila e descadastro |
| `notificacoes` | `notificacoes` (P4) | tipos novos (pedido, inscrição, candidatura). `link` só relativo |
| `posts_sociais` | `posts_sociais` (P4) | `imagem bytea` vira `imagem_chave` (balde **privado**) |
| `fisio_fotos` | `fisio_fotos` (P2) | `dados bytea` vira `chave` (balde público). Limite de 12 no banco |
| `fisio_slugs_antigos` | `fisio_slugs_antigos` (P2) | **Mantida** para os redirecionamentos. Ganha `clinica_id` |
| `convites_clinica` | `convites_clinica` (P2) | `pessoa_id` vira `usuario_id` (nulo até existir a conta: R18). Prazo de 30 dias |
| `contas` | `contas` (P1) | e-mail verificado. `google_id` vira `google_sub` |
| `avaliacoes` | `avaliacoes` (P7) | sem mudança de forma. Não se apaga em cascata com a ficha: vai com o perfil |
| `posts` | — | **Apagada:** nenhuma tela usa (R28). O blog é estático no `front` |
| `produtos` | `produtos` (P6) | CHECKs. Produtos de teste por comando, não no boot |
| `pedidos` | `pedidos` (P6) | `codigo` vira hash + cifrado. `valor_centavos` e `stripe_sessao_id` |
| `pedido_itens` | `pedido_itens` (P6) | `clinica_id` para a RLS |
| `cursos` | `cursos` + `curso_links` (P6) | **Dividida:** o `link_online` vai para uma tabela sem política pública |
| `curso_encontros` | `curso_encontros` (P6) | `clinica_id`. `inicio`/`fim` viram `time` |
| `inscricoes` | `inscricoes` (P6) | código em hash. A vaga presa vence (`segura_vaga_ate`). Motivo de cancelamento |
| `presencas` | `presencas` (P6) | `curso_id` e FKs que prendem encontro e inscrição ao mesmo curso |
| `vagas` | `vagas` (P6) | enums no banco. `link_externo` só https |
| `candidaturas` | `candidaturas` (P6) | código em hash. `fisio_id` vira `perfil_slug` |
| `demos` | `demos` (P6) | sem mudança de forma. `hora` vira `time` |
| — | `membros_clinica`, `sessoes`, `tokens_uso_unico` (P1); `municipios`, `arquivos_a_remover` (P2); `stripe_eventos` (P5); `curso_links` (P6); `reservas` (P7) | **Novas** |

As tabelas `exercicios` e `prescricoes` aparecem no `README.md` e não existem (L1, "Números"): não entram.

### 2.6 Leituras e escritas que cruzam clínicas

Toda a lista de L1 §1.5 e de L2 §6.12, com o caminho que cada uma toma:

| Caso | Antes | Como fica permitido |
|---|---|---|
| Vínculos da pessoa (`/api/me`, troca de clínica) | fichas com o mesmo `pessoa_id` (S:782, S:791) | `membros_clinica` política `proprios`; nome e cor das fichas por `app.meus_vinculos()` |
| Profissional abrindo a clínica B com `X-Clinica` | ficha viva em B (S:802–807); sempre `fisio` ali | o guard chama `app.acesso_a_clinica(usuário, B)` e usa o **papel do vínculo** em B (pode ser gestor numa e fisio na outra). Sem vínculo, 403 `sem_vinculo` |
| Conflito de agenda com as outras clínicas (`choqueNaAgenda`) | lê `sessoes` das outras clínicas (S:818) | `app.ocupacao_da_pessoa()`: só data, hora e duração, nunca o paciente |
| `/api/sessoes/ocupadas` | idem (S:3808) | idem. `clinica_nome` só quando quem pergunta é a própria pessoa |
| Agenda pública (todas as clínicas da pessoa) | S:4316 | `app.ocupacao_da_pessoa()` no escopo `publico`, com a ficha pública e janela de até 62 dias |
| Convite: o convidado lê o convite de outra clínica | S:1822, S:1841 | `convites_clinica` política `para_mim` + `app.convites_para_mim()` (nome e endereço da clínica) |
| Aceitar convite: criar ficha e vínculo na clínica que convidou | transação comum (S:1834) | `app.aceitar_convite()`: confere o dono, o prazo e o status com `for update`, copia os campos da ficha do perfil, cria a ficha (`carrega_perfil = false`) e o vínculo `fisio` (origem `convite`) |
| Colunas da Equipe (outras clínicas, onde está o perfil, login de fora) | `vinculoFisioSQL` (S:840–846) | `app.vinculos_das_fichas()` |
| Excluir a ficha que carrega o perfil e passá-lo à herdeira | S:1691–1711 | `app.transferir_perfil()`. A ficha antiga fica com `excluido_em` |
| Conta de paciente: as sessões em todas as clínicas | `/api/conta/agendamentos` (S:1144) | **Rota apagada** (nenhuma tela; R28) |
| Selo "paciente" nas avaliações | S:1086 | `app.avaliacoes_do_perfil()` calcula o selo dentro da função |
| Login, cadastro, verificação de e-mail | sem tenant | `app.credenciais_*`, `app.token_de_email`; o cadastro da clínica roda no escopo `plataforma` (cria um tenant) |
| Sessão do Bearer | JWT sem banco | `app.sessao_do_token()` |
| Webhook da Stripe | sem tenant | escopo `plataforma` |
| Superadmin | tudo | escopo `plataforma`, só em `/api/admin/*` |
| Diretório público e páginas de SEO | só linhas públicas, filtro à mão | escopo `publico` com as políticas `publico` de cada tabela |
| Escrita pública numa clínica (lead, agendamento, inscrição, candidatura, notificação, avaliação, descadastro) | `WHERE` à mão | o serviço acha a clínica de destino por leitura pública e chama `BancoService.atualizarContexto({ clinicaId, escopo: undefined })` antes de gravar: a escrita passa pela `fronteira` daquela clínica e de nenhuma outra |
| Código público (reserva, inscrição, candidatura, pedido) | `upper(codigo) = upper($1)` | as funções `app.*_do_codigo(hash)`. A escrita (remarcar, presença) segue a linha de cima |
| `cursos.fisio_id` de outra clínica (L2-12) | aceito | FK composta: 422 |
| Chamada com `inscricao_id` de outro curso (L2-12) | aceito | FKs de `presencas` presas a `curso_id`: 404 |
| `paciente_id`, `fisio_id`, `tratamento_id` e `sessao_id` de outra clínica no CRUD (R6) | aceito | FKs compostas e triplas, mais a RLS |
| `PATCH /api/sessoes/:id/status` mexendo em paciente de outra clínica (R6) | aceito | `update pacientes … where clinica_id = <a da sessão>` e RLS |
| Contagens de `DELETE /api/cursos/:id` e `/api/vagas/:id` sem filtro (L2-12) | sem filtro | RLS `fronteira` mais o filtro explícito |
| `perfil_url` de qualquer domínio liga a candidatura a um perfil | regex em qualquer host (S:3490) | só hosts nossos viram `perfil_slug`. O resto fica como link declarado pelo candidato |

---

## 3. Acesso

### 3.1 O guard e os decoradores

O `AcessoGuard` da fundação continua sendo o único guard global, depois do `ThrottlerGuard`, e continua fechado por padrão. A P1 acrescenta os decoradores e o caminho da sessão.

| Decorador | Quem passa | Contexto que preenche |
|---|---|---|
| `@Publico()` | qualquer um | nenhum (as rotas de login fazem o próprio) |
| `@DoPublico()` | qualquer um | `escopo = 'publico'` |
| `@SessaoOpcional('staff' \| 'conta')` | qualquer um. Com um Bearer válido do tipo, a sessão entra no contexto; um token inválido vale como visitante (S:2682) | o da sessão, se houver |
| `@DaConta()` | sessão `conta` viva, de conta não bloqueada | `usuarioId = conta`, `tipoConta = 'conta'`, `sessaoId` |
| `@DaConta({ verificada: true })` | idem, com o e-mail verificado (senão 403 `EMAIL_NAO_VERIFICADO`) | idem |
| `@DoUsuario()` | sessão `staff` viva | `usuarioId`, `tipoConta = 'staff'`, `sessaoId`; com o `X-Clinica` (ou a clínica padrão) válido, também a clínica, como no `@DaClinica` |
| `@DaClinica(...papeis)` | sessão `staff` com vínculo na clínica ativa, clínica ativa e não excluída, papel na lista (vazia = qualquer um) e, para o `fisio`, ficha não excluída | `clinicaId`, `papel`, `fisioId`, `impersonacao` |
| `@DaPlataforma()` | sessão `staff` de usuário com `superadmin = true` **lido a cada requisição**, fora de impersonação | `escopo = 'plataforma'`, `superadmin = true` |
| `@SemImpersonacao()` | junto com `@DaClinica`/`@DoUsuario`: recusa a sessão de impersonação com 403 `NAO_NA_IMPERSONACAO` | — |

**A ordem do guard:**
1. **Decorador:** a rota sem decorador de acesso dá 401. Um teste lista as rotas do Nest e quebra se alguma não tem decorador.
2. **Credencial:** o Bearer é lido do header. Sem ele, 401 `NAO_AUTENTICADO`.
3. **Sessão:** `app.sessao_do_token(sha256(token))`. A sessão tem de existir, não ter `revogada_em`, ter `expira_em > now()` e ser do tipo da rota. Conta ou usuário bloqueado ou excluído dá 401 `SESSAO_ENCERRADA`. Depois, `app.tocar_sessao()` estica o prazo (no máximo uma escrita por hora; a impersonação não estica).
4. **Impersonação:** a sessão com `impersonacao_clinica_id` só vale nas rotas `@DaClinica` e `@DoUsuario`.
   - A clínica é sempre a da impersonação: um `X-Clinica` diferente dá 403 `sem_vinculo`.
   - O papel é `gestor` e `fisioId` fica nulo.
   - Nas rotas `@DaPlataforma` e `@SemImpersonacao`, 403.
5. **Clínica:** o `X-Clinica`, ou, sem ele, a padrão (`usuarios.clinica_padrao_id`, se o vínculo existe e a clínica está ativa; senão, o vínculo ativo mais antigo).
   - O guard chama `app.acesso_a_clinica()`. Sem vínculo, 403 `sem_vinculo`.
   - Clínica excluída dá 401 `SESSAO_ENCERRADA` (como o antigo, S:912). Clínica desativada dá 403 `CLINICA_DESATIVADA` (fecha o R7).
   - Fisio com ficha excluída dá 401 (como S:915).
6. **Papel:** o papel fora da lista dá 403 `SEM_PERMISSAO`.
7. **Contexto:** vai para a CLS e daí para o Postgres pela transação.

**Clínica padrão:** o cadastro e o `POST /api/usuarios` gravam `clinica_padrao_id`. Quando o vínculo daquela clínica some, o guard passa a usar o vínculo ativo mais antigo e regrava a coluna.

**Impersonação:** `POST /api/admin/clinicas/:id/impersonar` (P5) cria uma linha em `sessoes` com:
- o próprio superadmin em `usuario_id`;
- a clínica em `impersonacao_clinica_id`;
- o `motivo` (opcional; o front não o manda);
- o prazo de 60 minutos, fixo.

A auditoria grava `impersonacao.iniciar`, e toda ação dentro dela sai com `impersonacao = true` e o id do superadmin. O papel `gestor` dessa sessão não lê prontuário (as políticas `sem_impersonacao`), não muda acesso nem senha de ninguém e não mexe na assinatura (`@SemImpersonacao`). Sair (`POST /api/auth/sair` com o token dela) a encerra; a rotina fecha na trilha a que venceu.

**Quando a sessão cai** (decisão 3):

| Evento | O que acontece |
|---|---|
| Troca da própria senha | todas as sessões da conta são revogadas, menos a atual (`senha_trocada`) |
| Senha redefinida pelo link do e-mail, ou pelo superadmin | todas (`senha_redefinida`) |
| Acesso removido (`DELETE /api/fisios/:id/acesso`, `DELETE /api/fisios/:id`) | o vínculo é apagado e o guard já recusa a clínica. Se a conta ficou sem vínculo nenhum, todas as sessões dela são revogadas (`acesso_removido`) |
| Usuário removido ou bloqueado pelo superadmin | todas (`usuario_removido`) |
| Clínica desativada (`PATCH` com `ativa:false`) ou excluída (`DELETE`) | o guard já recusa a clínica. Caem as sessões de quem só tinha vínculo com ela (`clinica_desativada` / `clinica_excluida`) e as impersonações abertas nela |
| Superadmin perde a flag | o guard lê a flag a cada requisição, e as rotas `@DaPlataforma` param na hora |
| Conta de paciente: troca ou redefinição de senha | como na equipe |

### 3.2 Matriz papel × ação

**L** lê, **E** cria e altera, **X** exclui (lógica onde a tabela não tem `DELETE`). Um traço quer dizer 403, ou 404 quando a linha está fora do alcance. "Próprio" é o paciente do fisio: `pacientes.fisio_id` é a ficha dele, ou o paciente já teve sessão com ele.

| Módulo / ação | G | R | F | C | SA | I | A |
|---|---|---|---|---|---|---|---|
| **Identidade:** `/api/me`, verificação, sair | L E | L E | L E | — | L E | L | — |
| Trocar a própria senha | E | E | E | E (a da conta) | E | — | — |
| Cadastro, login, Google, esqueci a senha | — | — | — | — | — | — | E |
| **Clínica:** ler dados | L | L | L | — | (admin) | L | — |
| Clínica: dados, logo, domínio | E X | — | — | — | (admin) | E X | — |
| **Usuários:** listar | L | L | — | — | (admin) | L | — |
| Usuários: criar (`POST /api/usuarios`) | E (papel recepcao ou fisio; outro gestor só G) | — | — | — | (admin) | — | — |
| **Equipe:** fichas, ler | L | L | L (a `comissao` dos colegas sai nula: R13) | — | (admin) | L | — |
| Fichas: criar, editar, foto, galeria, pacotes do perfil | E X | — | — | — | (admin) | E X | — |
| Username (slug) | E (qualquer ficha) | — | E (só a própria) | — | (admin) | E | — |
| Acesso de uma ficha (criar ou remover login) | E X (nunca o próprio; nunca de outro gestor; senha só em conta que nunca entrou e que esta clínica criou) | — | — | — | (admin) | — | — |
| Convites: enviar, listar, cancelar | E L X | L | — | — | — | — | — |
| Convites para mim: ver, aceitar, recusar | E | E | E | — | — | — | — |
| **Pacientes** | L E X | L E | L E (próprios; `fisio_id` forçado; sem mexer em pacote) | — | — | L E X | — |
| **Agenda** (sessões): ler | L | L | L (só as dele) | — | — | L | — |
| Agenda: criar | E | E | E (no nome dele; paciente próprio ou nenhum) | — | — | E | — |
| Agenda: alterar, mudar status, excluir | E X | E X | — (como hoje) | — | — | E X | — |
| Agenda: ocupados em outras clínicas | L | L | L (só os dele) | — | — | L | — |
| **Prontuário:** tratamentos, ler | L | L (sem `avaliacao`) | L (próprios) | — | — | L (sem `avaliacao`) | — |
| Tratamentos: criar e editar | E | — | E (próprios) | — | — | — | — |
| Tratamentos: excluir | X | — | — | — | — | — | — |
| Evoluções e anexos: ler | L | — | L (próprios) | — | — | — | — |
| Evoluções e anexos: criar e editar | E | — | E (próprios) | — | — | — | — |
| Evoluções e anexos: excluir | X | — | X (próprios; evolução só a que ele escreveu) | — | — | — | — |
| **CRM:** leads, converter | L E X | L E X | — | — | — | L E X | E (formulários públicos) |
| **Pacotes** (catálogo) | L E X | L | L | — | — | L E X | L (os do perfil público) |
| Pagamentos, convênios | L E X | L E X | — | — | — | L E X | — |
| Despesas | L E X | L E X | — | — | — | L E X | — |
| Comissões: ver e gerar | L E | — | — | — | — | L E | — |
| **Campanhas** | L E | L E | — | — | — | L | — |
| **Social** (aprovar, pedir ajustes) | L E | L E | — | — | E (admin) | L E | — |
| **Notificações** | L E (todas da clínica) | L E (todas) | L E (só as dele) | — | — | L | — |
| **Assinatura:** ver | L | — | — | — | — | L | — |
| Assinatura: checkout, portal, licenças, add-ons, sincronizar | E | — | — | — | — | — | — |
| **Loja:** pedir, meus pedidos | L E | L E | L E | — | L E (admin: produtos e pedidos) | L | E (sem desconto) |
| **Cursos** (painel, com o plano) | L E X | L E X | — | E (inscrição; a conta é opcional) | — | L E X | E (inscrever, presença pelo código) |
| **Vagas** (painel) | L E X | L E X | — | — | — | L E X | E (candidatar) |
| **Mari** | — | — | — | — | L E | — | E (marcar) |
| **Avaliações** | — | — | — | L E X (as dela; e-mail verificado) | — | — | L (públicas) |
| **Agendamento online** | — | — | — | E (e-mail verificado) | — | — | E (pelo código da reserva) |
| **Admin:** clínicas, fichas, usuários, métricas, impersonar | — | — | — | — | L E X | — | — |

**O que muda para a recepção** em relação ao antigo, onde a recepção valia o gestor menos 7 rotas (L1 §2.4):
- não cria usuário nem mexe em acesso, convite ou ficha (R4);
- não muda os dados da clínica, o domínio nem a assinatura;
- não lê evolução, anexo nem a `avaliacao` do tratamento (dado de saúde);
- não gera comissão.

O front esconde os itens de menu correspondentes (seção 8).

### 3.3 Regras finas

- **Fisio:**
  - `GET /api/sessoes` e `/api/sessoes/ocupadas` forçam `fisio_id` = a ficha dele;
  - `POST /api/pacientes` força `fisio_id`;
  - `PUT /api/pacientes/:id` ignora `fisio_id`, `pacote_nome`, `sessoes_total` e `sessoes_feitas` (S:928–929);
  - `POST /api/sessoes` força `fisio_id`.

  O alcance dos pacientes vem do serviço **e** das políticas restritivas. Fora do alcance, 404.
- **Prontuário:**
  - `paciente_id` não muda depois de criado (gatilho, 422 `PACIENTE_IMUTAVEL`);
  - `tratamento_id`, `sessao_id` e o tratamento do anexo precisam ser do mesmo paciente (FK tripla, 422 `REFERENCIA_INVALIDA`);
  - a evolução só é editada ou excluída pelo autor (`criado_por`) ou pelo gestor.
- **Gestor:**
  - não remove o próprio acesso nem rebaixa a si mesmo;
  - o último gestor nunca sai (gatilho);
  - só um gestor dá papel `gestor` a outra conta.
- **Superadmin:**
  - entra só por senha: o login pelo Google numa conta `superadmin` dá 403 `USE_A_SENHA` (R14);
  - não tem vínculo com clínica: as rotas `@DaClinica` dão 403 `sem_vinculo`, a não ser na impersonação;
  - o primeiro superadmin vem do comando `npm run bootstrap:superadmin -- --email … --nome …`, que manda o link de criar senha. O `SUPERADMIN_PASSWORD` e o `seedSuperadmin` do boot deixam de existir.

---

## 4. Rotas por parte

Cada parte é um PR (ou mais de um) na ordem P1 → P7, com as migrations na faixa dela. As colunas das tabelas são:
- **Acesso:** o decorador (3.1);
- **Entrada:** o DTO, com os nomes de 0.2. `?` marca campo opcional;
- **Saída:** o corpo de sucesso. "= antigo" quer dizer o mesmo shape do levantamento citado, com as diferenças escritas;
- **Erros:** os status específicos da rota, além dos gerais de 0.4;
- **Efeitos:** o que grava, manda ou audita além do óbvio.

### P1 — Identidade e acesso (0010–0019)

**Migrations:**
- `0010_identidade_e_acesso.sql`: a extensão `citext`, as funções de 2.2 da P1, as tabelas de P1 em 2.3, a mudança na `auditoria` e as políticas;
- `0011_modelos_de_email_da_identidade.sql`.

**Mudanças na fundação:**
- **`Papel`:** `'gestor' | 'recepcao' | 'fisio'`, com `PAPEIS` igual;
- **`ContextoRequisicao` e `aplicarContexto`:** os campos de 2.2;
- **Corpo do erro:** `erro` no lugar de `error` (`ErroDeNegocio`, `traduzirErro`, `FiltroDeErros` e os testes);
- **`ValidationPipe`:** `forbidNonWhitelisted: false`;
- **CORS:** `X-Clinica` nos headers permitidos;
- **`TransacaoInterceptor`:** global (`APP_INTERCEPTOR`);
- **`CONFIAR_PROXY`:** a regra de produção da seção 7;
- **Ganchos:** `src/infra/ganchos`, copiado do Domínio, com os eventos `clinica-criada` (`{clinicaId, fichaId, usuarioId}`) e `conta-staff-verificada` (`{usuarioId, email}`), disparados na transação de quem provoca;
- **Senha:** argon2id com os parâmetros do Domínio (`modulos/auth/senhas.ts`), mínimo de 8 caracteres, máximo de 128, e "só números" recusado;
- **Google:** a verificação do ID token no servidor (`VerificadorDoGoogle`). Assinatura pelo JWKS do Google com cache, `iss` em `accounts.google.com` ou `https://accounts.google.com`, `aud = GOOGLE_CLIENT_ID`, `exp` e `email_verified = true`. Sem a variável, 503;
- **Token opaco:** `pfs_` ou `pfc_` mais `tokenAleatorio(32)`. Guarda-se só o `hashDeToken`.

**Limites da P1:**

| Rota | Limite |
|---|---|
| login (staff e conta) | 30 por IP a cada 15 min; 10 por e-mail a cada 15 min |
| Google (staff e conta) | 30 por IP a cada 15 min |
| cadastro (staff e conta) | 5 por IP por hora |
| esqueci a senha | 10 por IP por hora; 3 por e-mail por hora (a resposta é a mesma) |
| reenviar verificação | 1 por minuto e 5 por hora, por conta |
| verificar e-mail, redefinir senha | 30 por IP por hora |

| # | Rota | Acesso | Entrada | Saída | Erros | Efeitos |
|---|---|---|---|---|---|---|
| 1 | `POST /api/auth/register` | `@Publico` **[captcha]** | `clinica` (nome), `nome` (nome), `email`, `senha`, `captcha` | `{token, usuario:{id, clinica_id, nome, email, perfil:'gestor', fisio_id, clinica_nome, superadmin:false, email_verificado:false}, verificacao:{enviado:true, para}}` (= antigo L1 §3.2, mais `fisio_id` e `superadmin`) | 409 `EMAIL_EM_USO`; 422; 429 | Numa transação no escopo `plataforma`, cria clínica, usuário (`clinica_padrao_id`), ficha (nome, cor `#0DA189`, `usuario_id`) e vínculo `gestor` (origem `cadastro`, com a ficha). O gancho `clinica-criada` faz os slugs (P2) e os pacotes (P4). Cria a sessão, o token `confirmar_email` (48 h) e o e-mail depois do commit. Aud. `clinica.criar`, `sessao.entrar`. Nada roda depois do commit que possa devolver 500 com a conta criada (R15) |
| 2 | `POST /api/auth/google` | `@Publico` | `credential`, `clinica?` | `{novo, token, usuario:{…igual ao login}}` | 401 `GOOGLE_INVALIDO`; 403 `USE_A_SENHA` (superadmin), `CLINICA_DESATIVADA`, `SEM_CLINICA`; 503 | Procura por `google_sub` e depois por e-mail. **Conta achada pelo e-mail sem verificação** (pré-sequestro, R23): apaga `senha_hash`, revoga as sessões, grava `google_sub` e `email_verificado_em`. Conta nova: o mesmo do cadastro, já verificada (`clinica` ou "Clínica de {nome}"). Fisio com ficha excluída: 403 (R23/S:1338) |
| 3 | `POST /api/auth/login` | `@Publico` | `email`, `senha` | `{token, usuario:{id, clinica_id, nome, email, perfil, fisio_id, clinica_nome, superadmin, email_verificado}}` (= antigo) | 401 `CREDENCIAIS_INVALIDAS` (a mesma para e-mail inexistente, com o mesmo tempo); 403 `CLINICA_DESATIVADA`, `FICHA_EXCLUIDA`, `SEM_CLINICA` (sem vínculo ativo e sem ser superadmin); 429 | `clinica_id`, `perfil` e `fisio_id` são os da clínica padrão. Grava `ultimo_acesso_em`. Aud. `sessao.entrar`; a falha, numa transação própria (`sessao.entrar_falhou`) |
| 4 | `GET /api/auth/verificacao` | `@DoUsuario` | — | `{email, email_verificado, verificado_em, smtp:true}` | — | — |
| 5 | `POST /api/auth/reenviar-verificacao` | `@DoUsuario` | — | `{ok, enviado, para}` ou `{ok, jaVerificado:true}` | 429 | Novo token (os anteriores morrem). O link é `{APP_URL}/verificar-email?t=…`, sempre da configuração e nunca do `Host` (R21) |
| 6 | `POST /api/auth/verificar-email` | `@Publico` | `token` | `{estado:'ok'\|'expirado'\|'invalido', tipo:'staff'\|'conta'}` | — (sempre 200) | Marca `email_verificado_em` e gasta o token. Na conta staff, dispara `conta-staff-verificada` (a P2 liga os convites que esperavam esse e-mail). Quem chama é o `front`, ao servir `/verificar-email?t=` (P7) |
| 7 | `POST /api/auth/esqueci-senha` | `@Publico` **[captcha]** | `email`, `captcha` | 202 `{ok:true}`, sempre | 422; 429 | Se a conta existe e não está bloqueada: token `redefinir_senha` (1 h) e e-mail com `{APP_URL}/nova-senha?t=…`. Aud. sem o e-mail |
| 8 | `POST /api/auth/redefinir-senha` | `@Publico` | `token`, `senha` | `{ok:true, tipo:'staff'\|'conta'}` | 410 `LINK_EXPIRADO`; 422 `SENHA_FRACA` | Serve para `redefinir_senha` e para `criar_senha`, de staff e de conta. Revoga todas as sessões. `criar_senha` também marca o e-mail como verificado. E-mail `senha_alterada` |
| 9 | `PUT /api/auth/senha` | `@DoUsuario` `@SemImpersonacao` | `senha_atual?` (obrigatória quando há senha), `nova_senha` | `{ok:true}` | 401 `SENHA_ATUAL_INCORRETA`; 422; 429 (5 a cada 15 min) | Revoga as outras sessões. E-mail `senha_alterada`. **Nova** (R22) |
| 10 | `POST /api/auth/sair` | `@DoUsuario` (vale com sessão de impersonação) | `todas?` (boolean) | `{ok:true}` | — | Revoga a sessão atual, ou todas as da conta (`saiu`). Na impersonação, `impersonacao.encerrar`. **Nova** |
| 11 | `GET /api/me` | `@DoUsuario` | header `X-Clinica?` | `{id, clinica_id, nome, email, perfil, fisio_id, superadmin, email_verificado, clinica_nome, clinica_origem, vinculos:[{fisio_id, clinica_id, clinica_nome, cor, ativo}]}` (= antigo L1 §3.2), mais `impersonando` (boolean) | 403 `sem_vinculo` | `perfil` e `fisio_id` são os do **vínculo na clínica ativa**: pode ser `gestor` numa e `fisio` noutra. Superadmin fora de impersonação: `perfil:'superadmin'`, `clinica_id:null`, `vinculos:[]` |
| 12 | `POST /api/conta/registrar` | `@Publico` **[captcha]** | `nome`, `email`, `telefone?`, `senha`, `captcha` | `{token, conta:{id, nome, email, telefone, email_verificado:false}}` (= antigo, mais `email_verificado`) | 409 `EMAIL_EM_USO`; 422; 429 | Sessão `conta`, token `confirmar_email` e e-mail `confirmar_email_conta`, com o link `{SITE_URL}/verificar-email?t=…` |
| 13 | `POST /api/conta/login` | `@Publico` | `email`, `senha` | `{token, conta}` | 400 `CONTA_SO_GOOGLE` (= antigo); 401; 429 | — |
| 14 | `GET /api/conta/me` | `@DaConta` | — | `{conta:{id, nome, email, telefone, email_verificado}}` | — | — |
| 15 | `POST /api/conta/google` | `@Publico` | `credential` | `{token, conta}` | 401; 503 | Como o item 2, sem clínica: conta achada pelo e-mail sem verificação perde a senha e as sessões. Grava `foto_url` |
| 16 | `POST /api/conta/reenviar-verificacao` | `@DaConta` | — | `{ok, enviado, para}` ou `{ok, jaVerificado:true}` | 429 | **Nova** |
| 17 | `POST /api/conta/esqueci-senha` | `@Publico` **[captcha]** | `email`, `captcha` | 202 `{ok:true}` | 429 | O link é `{SITE_URL}/nova-senha?t=…`. **Nova** |
| 18 | `PUT /api/conta/senha` | `@DaConta` | `senha_atual?`, `nova_senha` | `{ok:true}` | 401; 422 | **Nova** |
| 19 | `POST /api/conta/sair` | `@DaConta` | `todas?` | `{ok:true}` | — | **Nova** |

**Testes da P1** (vitest + testcontainers, como `pf_app`):
- **e2e:**
  - cadastro, login, `/api/me`, Google (com JWKS falso) e conta, com os shapes **exatos** do antigo (um snapshot por rota);
  - erros com `erro` e `codigo`;
  - campo desconhecido no corpo ignorado;
  - número e data no formato de 0.3.
- **Acesso:**
  - toda rota sem decorador quebra o teste de inventário;
  - `/API/me` em maiúsculas recebe a mesma regra (R0);
  - um token forjado ou de outro tipo dá 401;
  - a sessão revogada dá 401 na requisição seguinte (R1);
  - superadmin rebaixado no banco perde `@DaPlataforma` na hora (R14);
  - a impersonação vence em 60 min e não abre `@DaPlataforma`.
- **Sessão:**
  - deslizante (relógio parado: 29 dias de uso contínuo mantêm, 31 dias parada derrubam);
  - troca e redefinição de senha revogam;
  - o link de e-mail usa `APP_URL` mesmo com `Host` malicioso (R21);
  - o token de e-mail fica só em hash (R22).
- **Pré-sequestro (R23):** um cadastro com senha sem verificar, seguido do Google do dono do e-mail, deixa a senha antiga sem valor.
- **RLS:** `pf_app` sem contexto não lê `usuarios`, `sessoes` nem `contas`; um usuário não lê a sessão de outro.
- **Configuração:** em produção, recusa `CONFIAR_PROXY` diferente de 2 ou 3.

### P2 — Clínica e equipe (0020–0029)

**Migrations:**
- `0020_clinica_e_equipe.sql`: as colunas de `clinicas` e `fisios`, `fisio_slugs_antigos`, `fisio_fotos`, `arquivos_a_remover`, `app.clinica_no_ar`, `app.meus_vinculos`, `app.vinculos_das_fichas`, `app.transferir_perfil` e as políticas `publico` de `clinicas`, `fisios`, `fisio_fotos` e `fisio_slugs_antigos`;
- `0021_municipios.sql`: os dados;
- `0022_convites.sql`: `convites_clinica`, `app.aceitar_convite`, `app.convites_para_mim` e o modelo `convite_clinica`.

**Ganchos da P2:**
- `clinica-criada`: gera o slug da clínica e o da ficha, na mesma transação (`slugificar` S:471–474, único com sufixo `-2`, `-3`… S:478–489, contando os slugs antigos). Um teste repete o cadastro em paralelo;
- `conta-staff-verificada`: liga ao usuário os convites pendentes desse e-mail.

**Arquivos:**
- **Entrada:** `{dados: base64, mime, nome?}`, como hoje.
- **Conferência:** o tipo sai do conteúdo (`tipo-de-imagem-publica.ts`: JPEG, PNG e WebP; o GIF fica de fora, como hoje), com até 4 MB e `largura`/`altura` lidas. O `mime` declarado é ignorado.
- **Chave:** cada envio gera uma chave nova no balde público. A anterior entra em `arquivos_a_remover` e sai depois do commit.
- **Leitura pública:** as rotas `GET /api/public/*-foto|logo` respondem **302** para `ARQUIVOS_PUBLICO_URL/<chave>`, com `Cache-Control: public, max-age=60`. Assim `<img src>`, `og:image` e o `background-image` de hoje continuam funcionando.
- **CORS do balde:** o balde público responde com `Access-Control-Allow-Origin: *` (configuração do SeaweedFS ou da Magalu), porque `app/equipe.html` desenha a foto num `<canvas>` (seção 8).

| # | Rota | Acesso | Entrada | Saída | Erros | Efeitos |
|---|---|---|---|---|---|---|
| 1 | `GET /api/clinica` | `@DaClinica()` | — | = antigo L1 §3.3 (`tem_logo` = `logo_chave` não nulo), mais `logo_url` | — | — |
| 2 | `PUT /api/clinica` | `@DaClinica('gestor')` | `nome?`, `cnpj?`, `telefone?`, `email?`, `endereco?`, `horario?`, `resp_tecnico?`, `perfil?` (objeto com as 6 chaves) | = GET | 422 | Campo ausente ou `null` não muda nada; `""` limpa (R20). `perfil` junta as chaves mandadas às que já existem. Aud. `clinica.alterar` |
| 3 | `POST /api/clinica/logo` | `@DaClinica('gestor')` | `dados`, `mime` | `{ok:true}` | 413; 422 `TIPO_DE_ARQUIVO_INVALIDO` | `clinicas/<id>/logo-<uuid>.<ext>` |
| 4 | `DELETE /api/clinica/logo` | `@DaClinica('gestor')` | — | `{ok:true}` | — | Põe a chave na fila de remoção |
| 5 | `GET /api/public/clinica-logo/:id` | `@DoPublico` | `:id` slug ou uuid | 302 | 404 | A clínica precisa estar no ar |
| 6 | `GET /api/usuarios` | `@DaClinica('gestor','recepcao')` | — | `[{id, nome, email, perfil, fisio_id, fisio_nome, ultimo_acesso, criado_em}]` (= antigo) | — | Lista os vínculos da clínica com origem diferente de `convite`. Os profissionais de fora aparecem como `login_de_fora` na ficha, como hoje |
| 7 | `POST /api/usuarios` | `@DaClinica('gestor')` `@SemImpersonacao` | `nome`, `email`, `senha?`, `perfil` (`gestor`\|`recepcao`\|`fisio`), `fisio_id?` | `{id, nome, email, perfil, fisio_id, fisio_criado?}` (= antigo) | 409 `EMAIL_EM_USO`, `FICHA_JA_TEM_LOGIN`; 422 (outro `perfil`: R4) | E-mail novo: cria o usuário (`criado_por_clinica_id`, `clinica_padrao_id`). Com `senha` (≥ 8), essa é a senha; sem ela, e-mail `criar_senha` (7 dias). **E-mail que já tem conta:** 409 `EMAIL_EM_USO`, com a orientação de usar o convite. Perfil `fisio` sem ficha: cria a ficha (cor sorteada, S:1425–1434). Nunca devolve senha (R22) |
| 8 | `GET /api/fisios` | `@DaClinica()` | filtros de igualdade (as colunas de `TABLES.fisios`, S:3704) | = antigo L1 §3.4: as colunas sem bytea, `tem_foto`, `outras_clinicas`, `ficha_do_perfil`, `clinica_do_perfil`, `login_de_fora` (este só para G e R) e `preco` calculado. Mais `foto_url`. Para o F, `comissao` sai nula nas fichas dos colegas (R13) | — | Fichas excluídas não aparecem |
| 9 | `POST /api/fisios` | `@DaClinica('gestor')` | as colunas de `TABLES.fisios`, mais `email?` e `senha?` | ficha + `acesso:{criado, usuario_id, email, senha:null, perfil:'fisio', convite_enviado}` | 409; 422 (`cidade` fora do IBGE) | Com `email` de e-mail novo: cria o usuário e o vínculo `fisio`, com `senha` se veio (`acesso.senha` continua `null`); sem `senha`, e-mail `criar_senha`. E-mail de conta que já existe: não cria acesso, e `acesso.criado` sai `false` com a orientação do convite (R4) |
| 10 | `PUT /api/fisios/:id` | `@DaClinica('gestor')` | as colunas de `TABLES.fisios` | ficha | 404; 422 | `publico = true` só na ficha que carrega o perfil (S:3779): nas outras, vira `false`. `cidade` em "Cidade/UF" pela tabela `municipios` (S:1481–1501) |
| 11 | `DELETE /api/fisios/:id` | `@DaClinica('gestor')` `@SemImpersonacao` | — | `{ok:true, continua_em}` (= antigo) | 409 `PROPRIA_FICHA`, `ULTIMO_GESTOR` | **Exclusão lógica** (R17): `excluido_em`, `ativo = false`, `publico = false`. Apaga o vínculo desta clínica. Se a ficha carregava o perfil e a pessoa tem outra ficha viva, chama `app.transferir_perfil` (a herdeira é a mais antiga). Acerta a `clinica_padrao_id` e, se a conta ficou sem vínculo, revoga as sessões. As sessões, evoluções e despesas continuam apontando a ficha |
| 12 | `POST /api/fisios/:id/acesso` | `@DaClinica('gestor')` `@SemImpersonacao` | `email`, `senha?` | `{criado, usuario_id, email, senha:null, perfil}` | 400 `ATENDE_EM_OUTRA_CLINICA` (como hoje); 403 `CONTA_PROTEGIDA`; 404; 409 | A ficha sem login ganha usuário e vínculo `fisio` (como o item 9). A ficha com login só muda e-mail ou senha se a conta foi criada por esta clínica, **nunca entrou** e não é gestor. Fora disso, 403 `CONTA_PROTEGIDA` (R4; o banco também recusa) |
| 13 | `DELETE /api/fisios/:id/acesso` | `@DaClinica('gestor')` `@SemImpersonacao` | — | `{ok:true, removido}` | 400 (o próprio acesso, gestor, atende em outra clínica: como S:1552–1566) | Apaga o vínculo. Se a conta ficou sem vínculo, revoga as sessões (R1) |
| 14 | `GET /api/fisios/slug-disponivel` | `@DaClinica()` | `?slug`, `?id` | `{disponivel, motivo, slug}` (= antigo) | — | Regras de S:1572–1597: lista de reservados, formato e slugs antigos de outra pessoa |
| 15 | `PUT /api/fisios/:id/slug` | `@DaClinica('gestor','fisio')`; F só a própria ficha | `slug` | `{slug, mudou, anterior?}` | 400; 404; 409 `SLUG_EM_USO` | Guarda o anterior em `fisio_slugs_antigos` e o apaga se a pessoa retoma um slug dela (S:1599–1623). Com trava na ficha |
| 16 | `POST /api/fisios/:id/foto` | `@DaClinica('gestor')` | `dados`, `mime` | `{ok:true}` | 404; 413; 422 | `perfil/<ficha>/foto-<uuid>.<ext>` |
| 17 | `DELETE /api/fisios/:id/foto` | `@DaClinica('gestor')` | — | `{ok:true}` | — | fila de remoção |
| 18 | `GET /api/fisios/:id/galeria` | `@DaClinica('gestor','recepcao')` | — | `[{id, nome, criado_em}]`, mais `url` | 404 | — |
| 19 | `POST /api/fisios/:id/galeria` | `@DaClinica('gestor')` | `dados`, `mime`, `nome?` | `{id, nome}` | 404; 409 `GALERIA_CHEIA`; 413; 422 | Limite de 12 no banco |
| 20 | `DELETE /api/fisio-galeria/:id` | `@DaClinica('gestor')` | — | `{ok:true}` | 404 | Apaga a linha e põe a chave na fila |
| 21 | `GET /api/public/fisio-foto/:id` | `@DoPublico` | uuid da ficha | 302 | 404 (ficha não pública ou sem foto, como hoje) | — |
| 22 | `GET /api/public/galeria-foto/:id` | `@DoPublico` | uuid da foto | 302 | 404 | — |
| 23 | `GET /api/fisios/convites` | `@DaClinica('gestor','recepcao')` | — | `[{id, email, status, criado_em, respondido_em, nome}]`: pendentes, mais os respondidos há até 15 dias. `nome` só sai quando o convite foi aceito (R18) | — | — |
| 24 | `POST /api/fisios/convites` | `@DaClinica('gestor')` | `email` | `{ok:true, id, nome:null, email_enviado:true}` | 409 `JA_NA_EQUIPE`, `CONVITE_PENDENTE`; 429 (20 por clínica por dia) | **A mesma resposta exista a conta ou não** (fecha a enumeração do R18): com conta verificada, `usuario_id` preenchido e e-mail "você foi convidado"; sem conta, `usuario_id` nulo e e-mail "crie sua conta no PerFisio para aceitar". O link é `{APP_URL}/login.html` |
| 25 | `DELETE /api/fisios/convites/:id` | `@DaClinica('gestor')` | — | `{ok:true}` | 404 | status `cancelado` |
| 26 | `GET /api/convites` | `@DoUsuario` | — | `[{id, criado_em, clinica_nome, clinica_endereco, convidado_por}]` (= antigo) | — | `app.convites_para_mim()` |
| 27 | `POST /api/convites/:id/:acao` | `@DoUsuario` `@SemImpersonacao` | `acao` em `aceitar` ou `recusar` | `{ok:true, clinica_id, clinica_nome, fisio_id}` (= antigo) | 404; 409 `CONVITE_VENCIDO` | `app.aceitar_convite()`: cria a ficha (copia nome, crefito, esp, cor, especialidades, cidade, bairro e domiciliar; `publico = false`; `carrega_perfil = false`) e o vínculo `fisio` |
| 28 | `GET /api/dominio` | `@DaClinica('gestor')` | — | `{nome, dominio, dominio_status, dominio_verificado_em, alvo, automatico:false}` (= antigo) | — | `alvo = DOMINIO_ALVO` |
| 29 | `PUT /api/dominio` | `@DaClinica('gestor')` `@SemImpersonacao` | `dominio` | `{ok, dominio, alvo, status:'pendente', registro:{automatico:false, motivo}}` | 409 `DOMINIO_EM_USO`; 422 | `normalizarDominio` (S:565) contra `HOSTS_DO_SISTEMA`. Na homologação, aceita também `*{DOMINIOS_DE_TESTE}`. Loga o aviso de cadastro manual no Dokploy |
| 30 | `DELETE /api/dominio` | `@DaClinica('gestor')` `@SemImpersonacao` | — | `{ok:true}` | — | volta a `nenhum` |
| 31 | `POST /api/dominio/verificar` | `@DaClinica('gestor')` | — | `{ok, via, valor, erro?, dominio, alvo, status}` (= antigo) | 400; 429 (10 por hora) | DNS (CNAME para `DOMINIO_ALVO` ou o mesmo A). Se aponta, `ativo` |

**Testes da P2:**
- **R4:**
  - a recepção nas rotas 7, 9, 12 e 13 recebe 403;
  - `perfil:'superadmin'` ou outro texto dá 422;
  - a rota 12 na ficha do gestor dá 403, e um `update` direto em `usuarios` com a senha do gestor, como `pf_app` na clínica, falha pela política.
- **Exclusão:** excluir a ficha mantém sessões e evoluções com o `fisio_id` (R17) e transfere o perfil, as avaliações e a galeria para a herdeira.
- **Revogação:** o acesso removido derruba a próxima requisição (R1).
- **Galeria:** 13 envios em paralelo terminam com 12 fotos (R15).
- **Convite:** a resposta não muda com o e-mail existindo ou não (R18).
- **Arquivo:** um "PNG" que é HTML dá 422; a rota 21 responde 302 para o balde.
- **Fisio:** recebe `comissao` nula dos colegas.
- **Vínculos:** `app.meus_vinculos` e `app.vinculos_das_fichas` não mostram nada de uma clínica sem ficha da pessoa.

### P3 — Clínico (0030–0039)

**Migrations:**
- `0030_pacientes_e_agenda.sql`: `pacientes`, `agendamentos`, `app.paciente_do_fisio_atual` e `app.ocupacao_da_pessoa`;
- `0031_prontuario.sql`: `tratamentos`, `evolucoes`, `anexos`, `prontuario_historico`, os gatilhos `app.paciente_imutavel` e `app.guardar_versao_do_prontuario` e as políticas restritivas.

**O que vale para as listas das 5 tabelas:**
- **Filtros:** `GET` aceita filtro de igualdade nas colunas que o CRUD antigo aceitava (`TABLES`, S:3704–3715), com o tipo conferido. Para `sessoes`, também `from` e `to` sobre `data`, num intervalo de até 400 dias.
- **Ordem:** a de `ORDER` (S:3718).
- **Linhas excluídas:** nunca aparecem.
- **Saída:** a linha inteira, com os nomes do antigo:
  - `sessoes` traz `duracao` em texto e `reserva` (o código da reserva, decifrado, só para G e R; nulo para o F);
  - `evolucoes` traz `sessao_id`;
  - `anexos` traz `mime`;
  - `pacientes` traz `pacote_nome`.

**Conflito de agenda** (S:818–830):
- **Quando:** no `POST` e no `PUT` de sessão que não esteja cancelada.
- **Contra quem:** as **outras** clínicas da pessoa da ficha (`fisios.usuario_id`), por `app.ocupacao_da_pessoa`. Dentro da mesma clínica, o encaixe duplo continua permitido.
- **Regra:** os intervalos `[hora, hora + duração)` se sobrepõem.
- **Resposta:** 409 `CHOQUE_DE_AGENDA`, com a frase do `avisoChoque` antigo em `erro` e `detalhes:{data, hora}`.

**Créditos do pacote** (R15, R16): `pacientes.sessoes_feitas` é ajustado no servidor, na mesma transação, com a sessão travada (`select … for update`), sempre que o status de uma sessão com paciente entra em `realizada` (+1) ou sai dela (−1, nunca abaixo de 0). Isso vale para os quatro caminhos:
- o `PATCH` de status;
- o `PUT` que troca o status;
- o `DELETE` de uma sessão realizada;
- o `PUT` que troca o paciente de uma sessão realizada (−1 num, +1 no outro).

O `update` em `pacientes` sempre filtra `clinica_id`.

| # | Rota | Acesso | Entrada | Saída | Erros | Efeitos |
|---|---|---|---|---|---|---|
| 1 | `GET /api/pacientes` | `@DaClinica()` (F: só os próprios) | filtros (`status`, `fisio_id`…) | `[paciente]` | — | — |
| 2 | `POST /api/pacientes` | `@DaClinica()` (F: `fisio_id` forçado) | `nome`, `nascimento?`, `cpf?`, `telefone?`, `email?`, `endereco?`, `sexo?`, `convenio?`, `queixa?`, `obs?`, `fisio_id?`, `status?`, `pacote_nome?`, `sessoes_total?`, `sessoes_feitas?` | paciente | 409 `CPF_EM_USO`; 422 (pacote desconhecido, ficha de outra clínica) | Aud. |
| 3 | `PUT /api/pacientes/:id` | `@DaClinica()` (F: os próprios, sem os 4 campos de pacote e responsável) | idem, todos opcionais | paciente | 404; 409; 422 | — |
| 4 | `DELETE /api/pacientes/:id` | `@DaClinica('gestor')` | — | `{ok:true}` | 404 | **Exclusão lógica.** Nada do histórico some (R9) |
| 5 | `GET /api/sessoes` | `@DaClinica()` (F: `fisio_id` forçado) | `from?`, `to?`, filtros (`paciente_id`, `tratamento_id`, `fisio_id`, `status`) | `[sessao]`: `id, paciente_id, tratamento_id, fisio_id, titulo, tipo, data, hora, duracao, obs, status, reserva, criado_em` | 422 (intervalo) | — |
| 6 | `POST /api/sessoes` | `@DaClinica()` (F: `fisio_id` forçado; paciente próprio ou nenhum) | `paciente_id?`, `tratamento_id?`, `fisio_id`, `titulo?`, `tipo?`, `data`, `hora`, `duracao?`, `obs?`, `status?` | sessão | 409 `CHOQUE_DE_AGENDA`; 422 | Recorrência continua no navegador, com um POST por data (L1 §4.4) |
| 7 | `PUT /api/sessoes/:id` | `@DaClinica('gestor','recepcao')` | idem, opcionais | sessão | 404; 409; 422 | Ajusta os créditos |
| 8 | `DELETE /api/sessoes/:id` | `@DaClinica('gestor','recepcao')` | — | `{ok:true}` | 404 | Exclusão lógica. Ajusta os créditos. A evolução que a cita continua citando |
| 9 | `GET /api/sessoes/ocupadas` | `@DaClinica()` (F: forçado) | `from`, `to` (até 62 dias), `fisio_id?` | `[{fisio_id, data, hora, duracao, clinica_nome?}]` (= antigo) | 400 sem período | `app.ocupacao_da_pessoa`, por pessoa da equipe |
| 10 | `PATCH /api/sessoes/:id/status` | `@DaClinica('gestor','recepcao')` | `status` | sessão + `creditos:{pacote, total, usadas, saldo}` (= antigo) | 404; 409 (reativar uma cancelada que agora conflita) | Transação com trava: dois cliques "realizada" contam uma vez (R15) |
| 11 | `GET /api/tratamentos` | `@DaClinica()` (F: próprios) | filtros (`paciente_id`, `status`, `fisio_id`) | `[tratamento]`. `avaliacao` sai `{}` para R e I | — | Aud. `prontuario.ler` quando filtrado por paciente |
| 12 | `POST /api/tratamentos` | `@DaClinica('gestor','fisio')` | `paciente_id`, `titulo`, `regiao?`, `descricao?`, `fisio_id?`, `status?`, `inicio?`, `alta?`, `avaliacao?` | tratamento | 404; 422 | `inicio` padrão = hoje em SP |
| 13 | `PUT /api/tratamentos/:id` | `@DaClinica('gestor','fisio')` | idem, sem `paciente_id` (enviado e diferente dá 422) | tratamento | 404; 422 | Histórico |
| 14 | `DELETE /api/tratamentos/:id` | `@DaClinica('gestor')` | — | `{ok:true}` | 404 | Lógica; histórico |
| 15 | `GET /api/evolucoes` | `@DaClinica('gestor','fisio')` | `paciente_id?`, `tratamento_id?`, `sessao_id?` | `[evolucao]` | — | Aud. `prontuario.ler` |
| 16 | `POST /api/evolucoes` | `@DaClinica('gestor','fisio')` | `paciente_id`, `tratamento_id?`, `sessao_id?`, `fisio_id?`, `data?`, `s?`, `o?`, `a?`, `p?`, `eva?` | evolução | 404; 422 `REFERENCIA_INVALIDA` (tratamento ou sessão de outro paciente: R13) | `fisio_id` padrão = a ficha de quem escreve |
| 17 | `PUT /api/evolucoes/:id` | `@DaClinica('gestor','fisio')` (F: autor) | idem, sem `paciente_id` | evolução | 404; 422 | Histórico |
| 18 | `DELETE /api/evolucoes/:id` | `@DaClinica('gestor','fisio')` (F: autor) | `motivo?` (query ou corpo) | `{ok:true}` | 404 | **Lógica** (decisão 9); histórico |
| 19 | `GET /api/anexos` | `@DaClinica('gestor','fisio')` | `paciente_id` (obrigatório) | `[{id, paciente_id, tratamento_id, nome, mime, tamanho, criado_em, url}]`: `url` **nova**, assinada, de 5 minutos, `inline` | 400 | Aud. `prontuario.ler` |
| 20 | `POST /api/anexos` | `@DaClinica('gestor','fisio')` | `paciente_id`, `tratamento_id?`, `nome`, `mime`, `dados` (base64; corpo até 12 MB) | `{id, nome, mime, tamanho, criado_em, url}` | 404; 409 `COTA_DE_ANEXOS`; 413; 422 | Tipo pelo conteúdo (`tipo-pelo-conteudo.ts`: JPEG, PNG, WebP, HEIC ou PDF), até 8 MB. `guardarComLinha` (o objeto sai se a linha falhar) |
| 21 | `GET /api/anexos/:id/arquivo` | `@DaClinica('gestor','fisio')` | — | **302** para a URL assinada (2 min) | 401 sem Bearer: `?t=` não vale mais (R10); 404 | Aud. `anexo.abrir`. Fica para links antigos; a tela nova usa o `url` da lista |
| 22 | `DELETE /api/anexos/:id` | `@DaClinica('gestor','fisio')` | — | `{ok:true}` | 404 | **Lógica.** O arquivo fica no balde |

**Testes da P3:**
- **Isolamento:**
  - para cada FK composta ou tripla, um teste de banco grava a referência cruzada como `pf_app` e confirma que falha (R6, R13);
  - o F não lê paciente alheio nem por serviço sem filtro (consulta crua com o contexto do F: zero linhas);
  - a R e a I recebem zero linhas de `evolucoes` e `anexos`;
  - `delete from evolucoes` como `pf_app` dá `permission denied` (R9).
- **Agenda:**
  - `PATCH` realizada em paralelo soma 1 (R15);
  - o `DELETE` de uma realizada devolve o crédito (R16);
  - choque só contra a outra clínica;
  - a resposta 409 traz `erro`.
- **Anexos:**
  - a URL assinada expira (relógio);
  - `?t=` sozinho dá 401;
  - um PDF falso dá 422;
  - 8 MB + 1 byte dá 413;
  - a cota dá 409;
  - a leitura grava `prontuario.ler`.
- **Histórico:** editar uma evolução grava a versão anterior; trocar `paciente_id` dá 422.

### P4 — Comercial e financeiro (0040–0049)

**Migrations:**
- `0040_crm_e_pacotes.sql`: `leads`, `pacotes`, `fisio_pacotes`, a FK `pacientes.pacote_id` e a semeadura de pacotes;
- `0041_financeiro.sql`: `pagamentos`, `convenios`, `despesas`;
- `0042_marketing_e_social.sql`: `campanhas`, `campanha_envios`, `descadastros`, `posts_sociais` e o modelo `campanha` (a moldura com o rodapé de descadastro);
- `0043_notificacoes.sql`.

**Contas a pagar e a receber:** o "contas" da lista da P4 é isto, e não tem tabela própria. As contas a receber são `pagamentos` e as contas a pagar são `despesas`. A conta de paciente é da P1.

**Relatórios:** continuam calculados no navegador, a partir das listas (L1 §4.6, item 21). Nenhuma rota nova. O teto de 5.000 linhas por lista (0.3) e os índices bastam para o tamanho de uma clínica.

**Notificações:** a P4 entrega o `NotificacoesService.notificar({clinicaId, fisioId?, tipo, titulo, texto?, link?})`, que corta os textos (140, 400 e 160) e grava na transação de quem chama. A P6 e a P7 o usam.

| # | Rota | Acesso | Entrada | Saída | Erros | Efeitos |
|---|---|---|---|---|---|---|
| 1 | `GET /api/leads` | `@DaClinica('gestor','recepcao')` | filtros (`col`, `fisio_id`, `origem`) | `[lead]`, com a linha inteira e `atualizado_em` | — | — |
| 2 | `POST /api/leads` | idem | `nome`, `telefone?`, `origem?`, `interesse?`, `obs?`, `valor?`, `fisio_id?`, `col?` | lead | 422 | Aud. |
| 3 | `PUT /api/leads/:id` | idem | idem, opcionais | lead | 404; 422 | `atualizado_em` pelo gatilho |
| 4 | `DELETE /api/leads/:id` | idem | — | `{ok:true}` | 404 | apaga |
| 5 | `POST /api/leads/:id/converter` | idem | — | `{paciente}` (= antigo) | 404 | Numa transação com trava: se já convertido, devolve o **mesmo** paciente (R15). Senão, cria o paciente (nome, telefone, `interesse` em `queixa`, `fisio_id`, status `avaliacao`), grava `paciente_id`, `convertido_em` e `col = 'convertido'` |
| 6 | `GET /api/pacotes` | `@DaClinica()` | — | `[pacote]` | — | — |
| 7 | `POST /api/pacotes` | `@DaClinica('gestor')` | `nome`, `descricao?`, `valor`, `sessoes`, `tipo?` | pacote | 409 `PACOTE_EM_USO` (nome repetido); 422 | — |
| 8 | `PUT /api/pacotes/:id` | `@DaClinica('gestor')` | idem | pacote | 404; 409 | Renomear não quebra o paciente (R16) |
| 9 | `DELETE /api/pacotes/:id` | `@DaClinica('gestor')` | — | `{ok:true}` | 404 | O paciente fica sem pacote (`set null`) |
| 10 | `GET /api/fisios/:id/pacotes` | `@DaClinica('gestor','recepcao')` | — | `[{id, nome, descricao, valor, sessoes, tipo, ativo}]` (= antigo; padrão `tipo <> 'avulsa'`, S:1646) | 404 | — |
| 11 | `PUT /api/fisios/:id/pacotes` | `@DaClinica('gestor')` | `ativos: [uuid]` | `{ok, ativos, total}` | 404; 422 (pacote de outra clínica) | upsert numa transação |
| 12 | `GET /api/pagamentos` | `@DaClinica('gestor','recepcao')` | filtros (`paciente_id`, `status`, `forma`) | `[pagamento]` | — | ordem `vencimento nulls last, criado_em desc` |
| 13 | `POST /api/pagamentos` | idem | `paciente_id?`, `descricao?`, `forma?`, `vencimento?`, `valor`, `status?`, **`pacote_id?`**, **`creditar?`** | pagamento | 404; 422 | **Opcional, novo:** com `pacote_id` e `creditar: true`, soma `pacote.sessoes` em `sessoes_total` e põe o pacote no paciente, na mesma transação. É a venda atômica que o R15 pede; o front de hoje continua com os dois passos (seção 8) |
| 14 | `PUT /api/pagamentos/:id` | idem | idem | pagamento | 404; 422 | — |
| 15 | `DELETE /api/pagamentos/:id` | idem | — | `{ok:true}` | 404 | apaga; aud. |
| 16–19 | `GET`, `POST`, `PUT /:id` e `DELETE /:id` `/api/convenios` | L: G e R; E e X: G e R | `nome`, `valor_sessao?`, `ativo?` | linha / lista | 409 `CONVENIO_EM_USO`; 422 | — |
| 20–23 | `GET`, `POST`, `PUT /:id` e `DELETE /:id` `/api/despesas` | `@DaClinica('gestor','recepcao')` | `descricao`, `categoria?`, `fisio_id?`, `competencia?` (`mes`), `valor`, `vencimento?`, `status?`, `obs?` | linha / lista | 404; 422 | A recorrência continua no navegador (L1 §4.6, item 20) |
| 24 | `GET /api/financeiro/comissoes` | `@DaClinica('gestor')` | `mes?` (`mes`; padrão = o mês de hoje em SP) | `{mes, linhas:[{id, nome, cor, comissao, sessoes, base, despesa_id, valor}], total}` (= antigo) | 422 | Regra de S:2020–2047 com `pacientes.pacote_id` no lugar do JOIN por nome. Não duplica linha (R16) |
| 25 | `POST /api/financeiro/comissoes/gerar` | `@DaClinica('gestor')` `@SemImpersonacao` | `mes`, `vencimento?` | `{ok, criadas}` | 422 | `insert … on conflict do nothing` no índice único da comissão gerada: duas chamadas juntas criam uma vez (R15) |
| 26 | `GET /api/marketing/status` | `@DaClinica('gestor','recepcao')` | — | `{smtp:true, from}` | — | — |
| 27 | `GET /api/campanhas` | idem | — | `[campanha]` | — | — |
| 28 | `POST /api/campanhas/enviar` | idem, mais `@SemImpersonacao` | `assunto`, `corpo`, `filtro` | campanha: `{…, total, enviados:0, falhas:0, status:'enviando'}` | 400 `SEM_DESTINATARIO` (= antigo); 429 (5 por clínica por dia) | Põe na fila de `campanha_envios` os pacientes com e-mail, fora os descadastrados. A rotina `campanhas` manda: `{{nome}}` (o primeiro nome) e `{{clinica}}` entram **escapados** no HTML; `\n` vira `<br>`; rodapé com o link de descadastro e o header `List-Unsubscribe` (R18). Termina com `status = 'enviada'` |
| 29 | `POST /api/public/descadastro` | `@Publico` | `c` (clínica), `e` (e-mail), `h` (HMAC) | `{ok:true}` | 400 (HMAC errado: a mesma resposta para tudo) | Grava em `descadastros` e marca os envios pendentes como `descadastrado`. **Nova.** Quem chama é a página `/descadastro` do `front` |
| 30 | `GET /api/social` | `@DaClinica('gestor','recepcao')` | — | `[{id, titulo, legenda, plataforma, data_prevista, cor, status, comentario, criado_em, tem_imagem}]` (= antigo), mais **`imagem_url`** (assinada, de 10 min) | — | — |
| 31 | `GET /api/social/:id/imagem` | idem | — | 302 para a URL assinada | 401 sem Bearer (`?t=` não vale mais: R10); 404 | fica para compatibilidade |
| 32 | `POST /api/social/:id/aprovar` | idem | — | `{ok:true}` | 404 | limpa `comentario` |
| 33 | `POST /api/social/:id/ajustes` | idem | `comentario` (`texto`) | `{ok:true}` | 404; 422 | — |
| 34 | `GET /api/admin/social` | `@DaPlataforma` | — | posts + `clinica_id`, `clinica_nome` (= antigo) + `imagem_url` | — | — |
| 35 | `POST /api/admin/social` | `@DaPlataforma` | `clinica_id`, `legenda`, `titulo?`, `plataforma?`, `data_prevista?`, `cor?`, `imagem?` (base64), `imagem_mime?` | `{id, titulo, status}` | 404; 409 `SEM_PLANO_SOCIAL`; 413; 422 | Imagem conferida pelo conteúdo, no balde privado `social/<clinica>/<id>.<ext>` (L1 R19: hoje o mime nem é validado). Aud. |
| 36 | `PUT /api/admin/social/:id` | `@DaPlataforma` | `titulo?`, `legenda?`, `plataforma?`, `data_prevista?`, `cor?`, `status?` (enum), `comentario?` | `{ok:true}` | 404; 422 | — |
| 37 | `DELETE /api/admin/social/:id` | `@DaPlataforma` | — | `{ok:true}` | 404 | Apaga a linha e põe a imagem na fila de remoção |
| 38 | `GET /api/notificacoes` | `@DaClinica()` (F: só as do `fisio_id` dele) | — | `{naoLidas, itens:[{id, tipo, titulo, texto, link, lida, criado_em}]}` (= antigo, as 30 últimas) | — | — |
| 39 | `POST /api/notificacoes/lidas` | `@DaClinica()` | — | `{ok:true}` | — | mesmo filtro |

**Testes da P4:**
- **Concorrência:** converter o mesmo lead duas vezes em paralelo cria um paciente (R15); gerar comissão duas vezes cria uma despesa por profissional e mês (R15).
- **Pacotes:** renomear o pacote mantém o `pacote_nome` do paciente (R16).
- **Campanha:**
  - o nome `<script>` sai escapado no HTML (R18);
  - o descadastrado não recebe;
  - o HMAC trocado dá 400;
  - a rotina manda em lotes e termina `enviada`.
- **Social:** a imagem da lista abre pela URL assinada e não por `?t=` (R10).
- **Acesso:** o F recebe 403 em leads, financeiro, marketing e social; a R recebe 403 em comissões.

### P5 — Stripe e admin (0050–0059)

**Migration:** `0050_assinatura_e_stripe.sql`, com as colunas da assinatura em `clinicas`, `stripe_eventos` e as políticas.

**Stripe:**
- **Cliente:** `StripeService` com `STRIPE_SECRET_KEY`.
- **Preços:** `precoStripe` (S:639–653), com os `lookup_key` de L1 §5.1 e cache em memória.
- **Webhook:**
  - corpo cru (`NestFactory.create(..., { rawBody: true })` e `req.rawBody`) e `stripe.webhooks.constructEvent` **sempre**: não há caminho sem assinatura (R3);
  - a configuração de produção recusa subir com só um de `STRIPE_SECRET_KEY` e `STRIPE_WEBHOOK_SECRET`; sem os dois, a Stripe fica desligada (503), decisão do usuário de 11/12/2026 no lugar da decisão 7 (seção 7);
  - fora de produção, sem a chave, as rotas de pagamento dão 503, como hoje.
- **Registro de tratadores:** `StripeService.aoEvento(tipo, tratador)`. A P5 registra a assinatura; a P6 registra a loja e os cursos.

**Processamento do webhook:**
1. Confere a assinatura. Inválida dá 400.
2. Abre a transação no escopo `plataforma` e faz `insert into stripe_eventos (id, …) on conflict do nothing`. Se já existe e está processado, responde 200 sem refazer (idempotência).
3. Chama o tratador do tipo e grava `processado_em` e `resultado`. Um tipo sem tratador fica como `ignorado`.
4. **Uma exceção desfaz tudo e responde 500**: a Stripe reenvia (R24). Uma divergência esperada não é exceção: o evento fica `divergente`, um aviso vai para o sino e para o log, e a resposta é 200.

**Tratadores da assinatura (P5):**
- `checkout.session.completed` com `subscription` e `customer.subscription.created`, `.updated` e `.deleted`: `sincronizarAssinatura` (S:656–672), lendo a clínica de `metadata.clinica_id` **e** conferindo que o `customer` é o `stripe_customer_id` dela. Se não bate, `divergente`.
- `invoice.payment_failed`: sincroniza (o status fica `past_due`) e avisa os gestores no sino.

**Tratadores da loja e dos cursos (P6):**
- `checkout.session.completed` com `payment_status = 'paid'`, ou `checkout.session.async_payment_succeeded` (Pix e boleto, decisão 7): confirma o pedido ou a inscrição só se `amount_total = valor_centavos`, `currency = 'brl'`, a sessão é a gravada (`stripe_sessao_id`) e o estado atual permite. Pedido `cancelado` não volta a `pago`; inscrição `cancelada` só volta se ainda houver vaga, e senão vira `divergente`, com reembolso manual avisado (L2-4).
- `checkout.session.completed` com `payment_status = 'unpaid'`, que é o boleto ou o Pix emitido: o pedido fica `novo` com `pagamento = 'aguardando boleto/pix'`; a inscrição tem a vaga segura até o vencimento + 1 dia.
- `checkout.session.async_payment_failed` e `checkout.session.expired`: a inscrição pendente vira `cancelada` (`pagamento_nao_concluido` ou `pagamento_expirado`) e libera a vaga; o pedido fica `novo` com `pagamento = 'não concluído'`.

**Métodos de pagamento:** loja e cursos abrem o Checkout com `mode:'payment'`, `payment_method_types` de `STRIPE_METODOS_AVULSOS` (`card,pix,boleto`) e `expires_at` de 1 hora. A assinatura usa cartão.

| # | Rota | Acesso | Entrada | Saída | Erros | Efeitos |
|---|---|---|---|---|---|---|
| 1 | `GET /api/public/planos` | `@Publico` | — | `{pagamento, limite_gratis:10, planos:[…]}` (= antigo L1 §3.14) | — | — |
| 2 | `GET /api/billing` | `@DaClinica('gestor')` | — | = antigo (`mensal` = licenças × R$ 40 + R$ 149 + R$ 99) | — | O limite grátis continua só informativo (L1 §4.7) |
| 3 | `POST /api/billing/checkout` | `@DaClinica('gestor')` `@SemImpersonacao` | `social?` | `{url}` | 400 `JA_ASSINA`; 503 | A quantidade é `max(fichas ativas, 1)`. `metadata.clinica_id` também na assinatura. O retorno é `{APP_URL}/app/assinatura.html?ok=1` ou `?cancelado=1` (da configuração) |
| 4 | `POST /api/billing/portal` | idem | — | `{url}` | 503 | retorno `{APP_URL}/app/assinatura.html` |
| 5 | `POST /api/billing/licencas` | idem | — | `{ok, licencas, mudou}` | 400 | `create_prorations`, depois sincroniza |
| 6 | `POST /api/billing/social` | idem | `ativo?` | `{ok, plano_social}` | 400 | — |
| 7 | `POST /api/billing/cursos` | idem | `ativo?` | `{ok, plano_cursos}` | 400 | — |
| 8 | `POST /api/billing/sincronizar` | `@DaClinica('gestor')` | — | `{ok, encontrada, status?}` | 503 | Só lê da Stripe o customer **desta** clínica |
| 9 | `POST /api/stripe/webhook` | `@Publico`, sem captcha, `@SemTransacao` (abre a própria) | corpo cru + `Stripe-Signature` | `{recebido:true}` | 400 (assinatura); 500 (falha: a Stripe reenvia) | acima |
| 10 | `GET /api/admin/clinicas` | `@DaPlataforma` | — | = antigo L2 §2.7 (com as contagens) | — | — |
| 11 | `GET /api/admin/metricas` | `@DaPlataforma` | — | = antigo | — | — |
| 12 | `POST /api/admin/clinicas` | `@DaPlataforma` | `nome`, `gestor_nome`, `email`, `senha` (≥ 8), `telefone?`, `endereco?`, `plano_social?` | `{id, nome, email}` | 409; 422 | O mesmo criador do cadastro (P1), com o vínculo de origem `plataforma`, mais o e-mail de verificação. Aud. |
| 13 | `GET /api/admin/clinicas/:id` | `@DaPlataforma` | — | = antigo (fichas, inclusive as excluídas, e usuários) | 404 | — |
| 14 | `PUT /api/admin/clinicas/:id` | `@DaPlataforma` | `nome?`, `cnpj?`, `email?`, `telefone?`, `endereco?`, `horario?`, `plano_social?`, `plano_cursos?` | `{ok:true}` | 404; 422 | Os add-ons ligados à mão valem até a próxima sincronização (= antigo). Aud. |
| 15 | `PATCH /api/admin/clinicas/:id` | `@DaPlataforma` | `ativa` | `{id, nome, ativa}` | 404; 422 | `ativa:false` revoga as sessões que só serviam a ela e as impersonações (R7). Aud. |
| 16 | `DELETE /api/admin/clinicas/:id` | `@DaPlataforma` | — | `{ok, nome, usuarios_bloqueados, assinante, assinatura_status}` (= antigo) | 404 | `excluida_em`, `ativa = false`, revogações. **Cancela a assinatura na Stripe** depois do commit; se falhar, `cancelamento_pendente_em`, e a rotina tenta de novo (R24) |
| 17 | `POST /api/admin/clinicas/:id/restaurar` | `@DaPlataforma` | — | `{ok, nome}` | 404 | Não recria assinatura |
| 18 | `POST /api/admin/clinicas/:id/impersonar` | `@DaPlataforma` | `motivo?` | `{token, usuario:{id (o do superadmin), clinica_id, nome, email, perfil:'gestor', fisio_id:null, clinica_nome, superadmin:false, email_verificado:true, impersonando:true}}` | 404; 409 `CLINICA_INATIVA` | Sessão de 60 min (3.1). Aud. `impersonacao.iniciar` com o motivo (R14) |
| 19 | `GET /api/admin/fisios` | `@DaPlataforma` | — | = antigo, com `url_publica` e `url_curta` a partir de `SITE_URL` e `CURTO_URL` | — | — |
| 20 | `POST /api/admin/fisios` | `@DaPlataforma` | `clinica_id`, `nome` e as `ADMIN_FISIO_COLS` (S:3965) | `{id, nome}` | 404; 422 | slugs na transação |
| 21 | `PUT /api/admin/fisios/:id` | `@DaPlataforma` | `ADMIN_FISIO_COLS` | `{ok:true}` | 404; 422 | regra de `publico` |
| 22 | `DELETE /api/admin/fisios/:id` | `@DaPlataforma` | — | `{ok, nome, logins_bloqueados}` | 404 | Lógica (= antigo). Apaga o vínculo daquela ficha e revoga as sessões de quem ficou sem vínculo |
| 23 | `POST /api/admin/fisios/:id/restaurar` | `@DaPlataforma` | — | `{ok, nome}` | 404 | `publico` continua `false`; o vínculo não volta sozinho |
| 24 | `PUT /api/admin/fisios/:id/slug` | `@DaPlataforma` | `slug` | `{slug, mudou, anterior}` | 400; 404; 409 | — |
| 25 | `POST /api/admin/usuarios` | `@DaPlataforma` | `clinica_id`, `nome`, `email`, `senha` (≥ 8), `perfil` (enum) | `{id, nome, email}` | 409 só para e-mail repetido; 422 (L2-15) | Perfil `fisio` cria a ficha |
| 26 | `PUT /api/admin/usuarios/:id/senha` | `@DaPlataforma` | `senha` (≥ 8) | `{ok:true}` | 403 (superadmin); 404 | Revoga as sessões do usuário. Aud. |

**Rotas apagadas:** `/api/admin/posts` (GET, POST, PUT, DELETE) e `/api/public/posts`, `/api/public/posts/:slug` (R28).

**Testes da P5:**
- **Webhook:**
  - sem assinatura dá 400;
  - o mesmo `evt_` duas vezes processa uma (R3);
  - um erro no tratador dá 500 e nada fica gravado (R24);
  - `customer` que não bate com a clínica dá `divergente`;
  - `async_payment_succeeded` confirma; `expired` libera a vaga.
- **Configuração:** em produção, com a chave e sem `STRIPE_WEBHOOK_SECRET`, a API não sobe; sem os dois, o webhook responde 503.
- **Clínica:** desativar derruba a próxima requisição de quem só tinha ela (R7); excluir chama o cancelamento da Stripe (falso) e a rotina repete quando falha.
- **Impersonação:** o token tem prazo, aparece na auditoria e recebe 403 em `/api/admin/*`, em `PUT /api/auth/senha` e em evoluções (R14).
- **Admin:** um usuário comum em `/api/admin/*` recebe 403; `perfil:'xyz'` dá 422.

### P6 — Loja, cursos, vagas e Mari (0060–0069)

**Migrations:**
- `0060_loja.sql`;
- `0061_cursos.sql`, com `curso_links`;
- `0062_vagas.sql`;
- `0063_mari.sql`;
- `0064_modelos_de_email.sql`.

Cada uma traz as funções `app.*_do_codigo` e as políticas `publico` dela.

**Códigos públicos** (decisão 8):
- **Geração:** `gerarCodigo(prefixo)`, com 130 bits de `crypto.randomBytes`. Guarda-se `codigo_hash` e `codigo_cifrado`. O código aparece **só** na resposta 201 de quem criou, no e-mail para o endereço informado e no painel de quem é dono (decifrado).
- **E-mail repetido** (inscrição, candidatura): 409 `JA_INSCRITO` / `JA_CANDIDATO` **sem o código**, com `erro` = "Este e-mail já está inscrito. Enviamos o código de acesso para ele." O código é reenviado para o e-mail (modelo `codigo_reenviado`, 3 por e-mail por dia). Fecha o L2-6.
- **Busca por código:** 60 por IP por hora, e 20 erros por IP por hora. Errar dá 404 e conta.
- **Página de código** (`/inscricao/:c`, `/candidatura/:c`, `/loja?pedido=`): o `front` responde com `Referrer-Policy: no-referrer` e `X-Robots-Tag: noindex`.

**Limites da P6:**

| Rota | Limite |
|---|---|
| inscrever, candidatar | 5 por IP por hora **[captcha]** |
| `loja/pedidos` | 10 por IP por hora **[captcha]** |
| `mari/agendar` | 3 por IP por hora **[captcha]** |
| presença | 30 por código por hora (presença tem captcha: é escrita anônima) |

| # | Rota | Acesso | Entrada | Saída | Erros | Efeitos |
|---|---|---|---|---|---|---|
| 1 | `GET /api/public/loja/produtos` | `@DoPublico` | `categoria?`, `q?` (até 80; `%` e `_` escapados: L2-19) | `{loja, categorias, produtos}` (= antigo L2 §2.1) | — | — |
| 2 | `GET /api/public/loja/produtos/:slug` | `@DoPublico` | — | `{loja, produto, relacionados}` | 404 | — |
| 3 | `GET /api/loja/resumo` | `@SessaoOpcional('staff')` | — | `{loja, profissional, desconto_pct, nome, email, clinica_nome}` (= antigo) | — | `profissional` = sessão staff com clínica ativa no ar (S:2682–2699) |
| 4 | `POST /api/loja/pedidos` | `@SessaoOpcional('staff')` **[captcha]** | `itens:[{id, qtd}]`, `nome?`, `email?`, `telefone`, `cep?`, `endereco`, `cidade`, `obs?`, `captcha` | 201 `{codigo, subtotal, desconto, frete, total, desconto_pct, profissional, checkout}` (= antigo) | 422; 429 | O preço vem do banco. O desconto é por unidade, arredondado, e `total` = Σ(preço com desconto × qtd) + frete: o que a Stripe cobra é igual ao `total` (L2 §4.1). `valor_centavos`. Checkout com `metadata.pedido_id`. A falha da Stripe deixa o pedido `novo` (= antigo). Notifica a clínica de quem compra. E-mail `pedido_recebido` com o código. **O estoque continua só informativo** (decisão de negócio pendente) |
| 5 | `GET /api/public/loja/pedido/:codigo` | `@Publico` | — | `{codigo, nome, cidade, status, profissional, desconto_pct, subtotal, desconto, frete, total, criado_em, itens}` (= antigo) | 404; 429 | `app.pedido_do_codigo` |
| 6 | `GET /api/loja/pedidos` | `@DaClinica()` | — | `[…]` (= antigo, até 60) | — | — |
| 7 | `GET /api/admin/produtos` | `@DaPlataforma` | — | `{loja, produtos}` | — | — |
| 8 | `POST /api/admin/produtos` | `@DaPlataforma` | `nome`, `categoria?`, `marca?`, `resumo?`, `descricao?`, `especificacoes?`, `preco`, `preco_de?`, `estoque?`, `icone?`, `cor?`, `destaque?`, `ativo?` | 201 produto | 422 (preço ou estoque negativo) | slug com sufixo aleatório se repetido, com retentativa no 23505 |
| 9 | `PUT /api/admin/produtos/:id` | `@DaPlataforma` | idem | produto | 404; 422 | — |
| 10 | `DELETE /api/admin/produtos/:id` | `@DaPlataforma` | — | `{removidos}` | — | — |
| 11 | `GET /api/admin/pedidos` | `@DaPlataforma` | — | = antigo (até 200), com `codigo` decifrado | — | — |
| 12 | `PUT /api/admin/pedidos/:id` | `@DaPlataforma` | `status` (enum) | `{codigo, clinica_id, status, total}` | 404; 422 | Notifica a clínica (fora `novo`) |
| 13 | `GET /api/cursos` | `@DaClinica('gestor','recepcao')` + plano | — | = antigo L2 §2.2, com `link_online` (de `curso_links`) | 403 `sem_plano_cursos` | — |
| 14 | `POST /api/cursos` | idem | `titulo` e os `CAMPOS_CURSO` (S:2956), mais `link_online?` (`url_https`), `encontros?:[{titulo?, data, inicio?, fim?}]` (até 60) | 201 `{id, slug}` | 403; 422 (`fisio_id` de outra clínica, preço negativo, cor fora do formato: L2-8, L2-12) | curso + encontros + link **numa transação** |
| 15 | `PUT /api/cursos/:id` | idem | idem | `{ok:true}` | 403; 404 (de verdade, não 500: L2-16); 422 | Substitui os encontros e mantém as presenças dos que continuam (S:3029–3062) |
| 16 | `DELETE /api/cursos/:id` | idem | — | `{removidos}` | 409 `CURSO_COM_INSCRITOS` | contagem sob a RLS |
| 17 | `GET /api/cursos/:id/inscricoes` | idem | — | = antigo, com `codigo` decifrado | 404 | — |
| 18 | `PUT /api/inscricoes/:id` | idem | `status` | `{codigo, status}` | 404; 409 `CURSO_LOTADO` (reativar sem vaga: L2-10) | Confirmar sem pagamento: `pagamento = 'confirmado pela clínica'`. Com trava no curso. E-mail `inscricao_confirmada` |
| 19 | `POST /api/encontros/:id/chamada` | idem | `presencas:[{inscricao_id, presente}]` | `{ok, marcados}` (só os válidos) | 404 | Inscrição de outro curso não entra (FK: L2-12) |
| 20 | `GET /api/public/cursos` | `@DoPublico` | `cidade?`, `modalidade?`, `q?` | `{cursos, cidades}` (= antigo, **sem `link_online`**: L2-3) | — | — |
| 21 | `GET /api/public/cursos/:slug` | `@DoPublico` | — | = antigo, com `inscritos` e `vagas_restantes`, **sem `link_online`** | 404 | — |
| 22 | `POST /api/public/cursos/:slug/inscrever` | `@SessaoOpcional('conta')` **[captcha]** | `nome`, `email`, `telefone`, `crefito?`, `obs?`, `captcha` | 201 `{codigo, status, valor, checkout}` | 409 `INSCRICOES_FECHADAS`, `CURSO_LOTADO`, `JA_INSCRITO` (sem código); 422; 429 | Transação com `select … for update` no curso: a lotação conta as confirmadas e as pendentes com a vaga ainda segura (L2-10). Grátis: `confirmada`. Pago: `pendente`, `segura_vaga_ate = now() + 1 h` e Checkout com `metadata.inscricao_id`. Notifica a clínica. E-mail `inscricao_recebida` com o código: era a promessa da tela sem backend (L2 §4.2) |
| 23 | `GET /api/public/inscricao/:codigo` | `@Publico` | — | = antigo L2 §2.2, **sem `id`** interno; `link_online` só com `status = 'confirmada'` e o curso online (decisão 7) | 404; 429 | `app.inscricao_do_codigo` |
| 24 | `POST /api/public/inscricao/:codigo/presenca` | `@Publico` **[captcha]** | `encontro_id`, `vai` (true, false ou null), `captcha` | `{ok, encontro_id, confirmada}` | 400; 409 (cancelada, ou encontro que já passou, por data de SP); 429 | Grava sob a `fronteira` da clínica do curso |
| 25 | `GET /api/vagas` | `@DaClinica('gestor','recepcao')` | — | = antigo | — | — |
| 26 | `POST /api/vagas` | idem | `titulo` e os `CAMPOS_VAGA` (S:3319) | 201 `{id, slug}` | 422 (`link_externo` sem https, e-mail inválido: L2-8) | O slug usa a cidade normalizada |
| 27 | `PUT /api/vagas/:id` | idem | idem | `{ok:true}` | 404; 422 | — |
| 28 | `DELETE /api/vagas/:id` | idem | — | `{removidos}` | 409 `VAGA_COM_CANDIDATOS` | — |
| 29 | `GET /api/vagas/:id/candidaturas` | idem | — | = antigo (`fisio_slug` = `perfil_slug`; `codigo` decifrado) | 404 | marca `visto_em` |
| 30 | `PUT /api/candidaturas/:id` | idem | `status` | `{ok:true}` | 404; 422 | — |
| 31 | `GET /api/public/vagas` | `@DoPublico` | `cidade?`, `tipo?`, `modalidade?`, `q?` | `{vagas, cidades, tipos}` (= antigo, **sem `candidatos`**: L2-17, nenhuma tela lê) | — | — |
| 32 | `GET /api/public/vagas/:slug` | `@DoPublico` | — | = antigo, mais `clinica_slug` | 404 | — |
| 33 | `POST /api/public/vagas/:slug/candidatar` | `@SessaoOpcional('conta')` **[captcha]** | `nome`, `email`, `telefone`, `crefito?`, `cidade?`, `perfil_url?` (`url`), `mensagem?`, `captcha` | 201 `{codigo, status}` | 409 `VAGA_FECHADA`, `JA_CANDIDATO` (sem código); 422; 429 | `perfil_slug` só de URL de `SITE_URL` ou `CURTO_URL` nos formatos `/fisioterapeuta-{cidade}/{slug}`, `/fisioterapeuta/{slug}` e `/{slug}`, com perfil público. Notifica. E-mail `candidatura_recebida` |
| 34 | `GET /api/public/candidatura/:codigo` | `@Publico` | — | = antigo L2 §2.3 | 404; 429 | — |
| 35 | `GET /api/public/mari/agenda` | `@Publico` | `from?`, `to?` (até 60 dias) | = antigo L2 §2.4 | 422 | `app.horarios_ocupados_da_mari` |
| 36 | `POST /api/public/mari/agendar` | `@DoPublico` **[captcha]** | `nome`, `email`, `whatsapp`, `data`, `hora`, `crefito?`, `cidade?`, `interesse?`, `obs?`, `origem?`, `captcha` | 201 `{codigo, data, hora, duracao, quando, inicio_utc, fim_utc}` | 409 `HORARIO_TOMADO`, `JA_TEM_CONVERSA`; 422; 429 | `horarioValido` (S:3574) no fuso de SP. E-mails `mari_nova_conversa` (`MARI_EMAIL`) e `mari_confirmacao`, com todos os campos escapados |
| 37 | `GET /api/admin/demos` | `@DaPlataforma` | — | = antigo | — | — |
| 38 | `PUT /api/admin/demos/:id` | `@DaPlataforma` | `status` (enum) | `{codigo, status}` | 404; 422 | — |

**Rotas apagadas:** `GET /api/conta/cursos` e `GET /api/conta/candidaturas` (nenhuma tela; casavam pelo e-mail de uma conta sem verificação: L2-6).

**Testes da P6:**
- **Link online:** não aparece em `/api/public/cursos*`, no SEO do curso nem na inscrição pendente; aparece só na confirmada (L2-3).
- **Pagamento:** com o webhook falso, um valor diferente não confirma; o pedido cancelado não vira pago (L2-4).
- **Códigos:** o 409 de e-mail repetido não tem o código, e o código vai para a caixa (Mailpit em memória) (L2-6); os códigos têm 26 caracteres base32 e são únicos; 21 buscas erradas dão 429 (L2-7).
- **Lotação:** 5 inscrições em paralelo num curso de 3 vagas terminam com 3 (L2-10); a pendente vencida libera a vaga pela rotina.
- **Referências:** a chamada com inscrição de outro curso é ignorada; `fisio_id` de outra clínica dá 422 (L2-12).
- **Formato:** `javascript:` em `perfil_url`, `link_externo` ou `link_online` dá 422; `cor` fora de `#RRGGBB` dá 422 (L2-8).

### P7 — Público, SEO e o serviço front (0070–0079)

**Migrations:**
- `0070_publico.sql`: `reservas`, `avaliacoes`, `app.reserva_do_codigo`, `app.avaliacoes_do_perfil` e as políticas `publico` de `pacotes` e `fisio_pacotes`;
- `0071_modelos_de_email_do_publico.sql`.

#### 4.7.1 Rotas da API

**Agendamento online** (L1 §4.4, item 16, revisto):
- **Conta:** `@DaConta({verificada: true})`.
- **Paciente:** a clínica de destino é a da ficha escolhida (`local`). O paciente é achado só:
  - por `conta_id`; ou
  - pelo **e-mail verificado da conta igual ao e-mail de um paciente sem conta** da clínica.

  Senão, um paciente novo é criado. **O telefone nunca liga a conta a um paciente** (R8, L2-5).
- **Concorrência:** a transação toma `pg_advisory_xact_lock` pela pessoa (o `usuario_id` da ficha, ou a ficha), confere o choque em todas as clínicas (`app.ocupacao_da_pessoa`, com a duração da sessão de 50 min) e só então grava. Fecha a corrida do L2-10.
- **Regras da clínica:** exige `clinicas.perfil.agenda_online = true` (L2-14). Recusa `hora` fora de `HH:MM` ou fora de 06:00–22:00, e data passada no fuso de SP.

| # | Rota | Acesso | Entrada | Saída | Erros | Efeitos |
|---|---|---|---|---|---|---|
| 1 | `GET /api/public/config` | `@Publico` | — | `{mapbox, google, turnstile}` (`turnstile` **novo**) | — | — |
| 2 | `GET /api/public/cidades` | `@DoPublico` | — | `[{cidade, slug, total}]` | — | Cache em memória de 5 min |
| 3 | `GET /api/public/profissionais` | `@DoPublico` | `lat?`, `lng?`, `cidade?` (slug) | = antigo L1 §3.17 (até 60, haversine, `preco` calculado) | 422 (lat ou lng fora da faixa) | — |
| 4 | `GET /api/public/profissionais/:id` | `@DoPublico` | slug ou uuid (o slug antigo **não** segue, = antigo) | = antigo: perfil + `colegas`, `pacotes` (a consulta individual primeiro), `galeria`, `locais` | 404 | `locais` vem de `app.locais_da_pessoa(ficha)` (2.2) |
| 5 | `GET /api/public/clinicas/:id` | `@DoPublico` | slug ou uuid | `{id, slug, nome, endereco, telefone, horario, perfil, equipe}` (= antigo), com `perfil` **só com as chaves públicas** (`titulo`, `bio`, `especialidades`, `faixa_preco`, `agenda_online`) | 404, também quando `perfil.visivel` é falso (L2-17) | — |
| 6 | `GET /api/public/clinica-do-host` | `@DoPublico` | o host do header `X-Forwarded-Host` posto pelo `front` (ou `?host=`) | `{id}` | 404 | Clínica no ar com `dominio_status = 'ativo'` |
| 7 | `GET /api/public/agenda/:fisioId` | `@DoPublico` | slug, uuid ou slug antigo; `from`, `to` (até 62 dias) | `[{data, hora, duracao}]` | 404; 422 | `app.ocupacao_da_pessoa` |
| 8 | `POST /api/public/agendar` | `@DaConta({verificada:true})` | `fisio_id` (slug ou uuid), `data`, `hora`, `semanas` (1–12), `obs?` (`texto_curto`), `telefone?`, `local?` | `{codigo, hora, criadas, conflitos, fisio_nome}` (= antigo) | 403 `EMAIL_NAO_VERIFICADO`, `AGENDA_ONLINE_DESLIGADA`; 404; 409 (nenhuma criada); 422; 429 (10 por conta por dia, 20 por IP) | `reservas` (código `PF-…` de 130 bits: R11) e N sessões `origem = 'site'` (a primeira "Avaliação inicial"). `telefone` só preenche o paciente **novo**. Notifica a ficha. E-mail `reserva_confirmada` para a conta |
| 9 | `GET /api/public/reserva/:codigo` | `@Publico` | — | `[{id, data, hora, tipo, fisio_nome, fisio_id}]` (= antigo) | 404; 429 | `app.reserva_do_codigo` |
| 10 | `POST /api/public/reserva/:codigo/remarcar` | `@Publico` **[captcha]** | `sessao_id`, `data`, `hora`, `captcha` | `{ok, data, hora}` | 404; 409 `CHOQUE_DE_AGENDA`; 422; 429 (10 por IP por hora) | A sessão precisa ser da reserva, futura e `agendada`. Com a trava da pessoa. Notifica |
| 11 | `POST /api/public/reserva/:codigo/cancelar` | `@Publico` **[captcha]** | `sessao_id`, `captcha` | `{ok:true}` | 404; 429 | Notifica (`cancelamento`) |
| 12 | `POST /api/public/leads-profissional` | `@DoPublico` **[captcha]** | `fisio_id`, `nome`, `telefone?`, `obs?` (`texto_curto`), `captcha` | `{ok:true}` | 404; 422 (`<` ou `>` no nome: R5); 429 (5 por IP por hora; 50 por clínica por dia) | lead `origem = 'Site PerFisio'`, `interesse = 'Avaliação fisioterapêutica'`. Notifica a ficha |
| 13 | `POST /api/public/leads` | `@DoPublico` **[captcha]** | `clinica_id`, `nome`, `telefone?`, `interesse?`, `obs?`, `captcha` | `{ok:true}` | 404; 422; 429 | Notifica a clínica |
| 14 | `GET /api/public/avaliacoes/:fisio` | `@DoPublico` | slug, uuid ou slug antigo | `{total, media, distribuicao, avaliacoes:[{id, nota, comentario, criado_em, nome, foto_url, paciente, primeiro_nome}]}` | 404 | `nome` = `primeiro_nome` e `foto_url = null` (R18; o shape fica). Até 50 |
| 15 | `GET /api/avaliacoes/:fisio/minha` | `@DaConta()` | — | `{id, nota, comentario}` ou `null` | 404 | — |
| 16 | `POST /api/avaliacoes` | `@DaConta({verificada:true})` | `fisio`, `nota`, `comentario?` (≤ 600) | `{id, nota, comentario}` | 403 `EMAIL_NAO_VERIFICADO`; 404; 422; 429 (10 por conta por dia) | Upsert. Notifica a ficha (`avaliacao`) |
| 17 | `DELETE /api/avaliacoes/:fisio` | `@DaConta()` | — | `{ok:true}` | 404 | — |
| 18 | `GET /api/public/qrcode/:slug.svg` | `@DoPublico` | — | SVG do QR para `{CURTO_URL}/{slug atual}`, `Cache-Control: public, max-age=86400` | 404 com SVG vazio | biblioteca `qrcode` (a única dependência nova da P7) |
| 19 | `GET /api/public/qrcode-clinica/:slug.svg` | `@DoPublico` | — | SVG para o domínio próprio ativo ou `{SITE_URL}/clinica/{slug}` | 404 | — |
| 20 | `GET /api/public/seo/perfil/:slug` | `@DoPublico` | slug, uuid ou slug antigo | `{redirecionar?, canonico, titulo, descricao, imagem?, jsonld, pf:null}` | 404 | `redirecionar` quando o caminho pedido não é o canônico (S:4578, S:5055–5066). Ficha não pública dá 404 (fecha o `/fisio.html?id=` do L2-17) |
| 21 | `GET /api/public/seo/curto/:slug` | `@DoPublico` | — | `{redirecionar?, canonico, titulo, descricao, imagem?, pf:{slug, curto:true}}` | 404 | S:4628–4655 |
| 22 | `GET /api/public/seo/clinica/:slug` | `@DoPublico` | slug ou uuid | `{redirecionar?, canonico, titulo, descricao, jsonld}` | 404 (inclusive `visivel = false`) | `MedicalClinic` |
| 23 | `GET /api/public/seo/cidade/:slug` | `@DoPublico` | — | `{canonico, titulo, descricao, jsonld}` | 404 (cidade sem profissional público) | — |
| 24 | `GET /api/public/seo/curso/:slug` | `@DoPublico` | — | `{canonico, titulo, descricao, jsonld, pf:{curso}}`: o `curso` traz `inscritos` e `vagas_restantes` (L2-19) e **nada de `link_online`** | 404 | `Course` + `CourseInstance` + `Offer` |
| 25 | `GET /api/public/seo/vaga/:slug` | `@DoPublico` | — | `{canonico, titulo, descricao, jsonld, pf:{vaga}}`: `vaga` com `clinica_slug` | 404 | `JobPosting`, com `directApply: false` quando há `link_externo` |
| 26 | `GET /api/public/seo/produto/:slug` | `@DoPublico` | — | `{canonico, titulo, descricao, jsonld, pf:{loja, produto, relacionados}}` | 404 | `Product` + `Offer` |
| 27 | `GET /api/public/seo/geral` | `@Publico` | — | `{desconto_loja, mari:{nome, duracao, whatsapp, frase, youtube}}` | — | Para as páginas de título fixo, para a Mari e para a loja |
| 28 | `GET /api/public/seo/sitemap` | `@DoPublico` | — | `{urls:[{caminho, prioridade, atualizado_em?}]}`, a tabela de L2 §3.3 sem os posts (o `front` acrescenta o blog) | — | Cache de 1 h |
| 29 | `GET /api/public/seo/host` | `@DoPublico` | `?host=` | `{tipo:'clinica', clinica:{id, slug, nome}}` | 404 | Para a raiz e o 404 dos domínios de clínica |

**Rotas apagadas:** `GET /api/public/perfis`, `GET /api/public/galeria/:fisioId` e `GET /api/conta/agendamentos` (R28).

#### 4.7.2 O serviço `front`

Node 24, sem dependência, em `servidor/`. As funções puras (tabela de rotas, injeção no `<head>`, lista de publicação) ficam separadas do HTTP e são testadas com `node --test`.

**Lista de publicação** (`servidor/publicacao.mjs`, que fecha o L2-1):
- **Publicados:**
  - as páginas da raiz: `index`, `login`, `cadastro`, `verificar-email`, `planos`, `cursos`, `curso`, `vagas`, `vaga`, `inscricao`, `candidatura`, `loja`, `produto`, `fale-com-a-mari`, `fisio`, `perfil-curto`, `clinica`, `cidade`, `blog`, `site-para-fisioterapeutas`, os 6 artigos do blog e as novas `nova-senha` e `descadastro`;
  - `app/*.html`, `admin/index.html` e `assets/**` (css, js, img, data, video e fontes).
- **Nunca publicados:**
  - `server/`, `servidor/`, `backend/`, `docs/`, `node_modules/`;
  - `package*.json`, `Dockerfile*` e `*.md`;
  - qualquer segmento que começa com `.`, e `..`, `\` e `%00`.
- **Decodificação:** o `decodeURIComponent` fica dentro de `try`, e o malformado dá 400 (L2-19).

**Roteamento por host** (L2 §3.1, em ordem). Os hosts vêm de `SITE_URL`, `APP_URL` e `CURTO_URL`:
1. **`/api/*`:** proxy para `API_URL_INTERNA` em qualquer host.
   - O corpo vai como stream, sem parse, com até 13 MB.
   - Os headers hop-by-hop saem; o `X-Forwarded-For` é somado; entram `X-Forwarded-Proto` e `X-Forwarded-Host`.
   - O tempo-limite é de 30 s (60 s para `POST /api/anexos` e para os uploads).
   - Nada de cache. O `Set-Cookie` é descartado.
2. **Apex:** `perfisio.com.br` dá 301 para `SITE_URL` + caminho.
3. **Host curto** (`perfis.io`, `www.perfis.io`; `curto-hml…`):
   - `/` dá 302 para o site; `/robots.txt` devolve `Disallow:` vazio com o sitemap do site;
   - `^/[a-z0-9-]{2,70}$` consulta `seo/curto/:slug`. Se há `redirecionar`, 301; achou, `perfil-curto.html` com SEO; senão, 302 para o site.
4. **Site:** os caminhos do sistema (`/login`, `/login.html`, `/cadastro*`, `/verificar-email*`, `/nova-senha*`, `/app/*`, `/admin*`) dão 301 para `APP_URL`. O resto segue para as páginas.
5. **Sistema:** `/` dá 302 para `/login.html`. Os caminhos do sistema seguem. O resto dá 301 para o site.
6. **Domínio de clínica** (qualquer outro host, conferido com `seo/host`):
   - `/` serve `clinica.html` **com** SEO, que hoje vai cru (`seo/clinica/<slug>`);
   - o caminho do sistema dá 301 para `APP_URL`;
   - as páginas do site respondem com `canonical` para `SITE_URL`;
   - um host que não é de clínica dá 404 seco.
   - **Cache do host:** LRU de 1.000 entradas e 60 s, com cache negativo (L2-13).
7. **Páginas de SEO:** as linhas de L2 §3.2, cada uma ligada ao seu `GET /api/public/seo/…`:

| Caminho | Arquivo | Endpoint | `window.__PF` |
|---|---|---|---|
| `/` | `index.html` | `seo/geral` | — |
| `/planos.html` | `planos.html` | — | — |
| `/cursos`, `/vagas`, `/loja` | `cursos.html`, `vagas.html`, `loja.html` | `seo/geral` | — |
| `/curso/:slug` | `curso.html` | `seo/curso` | `{curso}` |
| `/vaga/:slug` | `vaga.html` | `seo/vaga` | `{vaga}` |
| `/loja/:slug` | `produto.html` | `seo/produto` | `{loja, produto, relacionados}` |
| `/inscricao/:codigo` e `/candidatura/:codigo` | `inscricao.html` e `candidatura.html` | — | `{codigo}`; `noindex`, `no-referrer` |
| `/fale-com-a-mari` | `fale-com-a-mari.html` | `seo/geral` | `{mari, midia}` (a mídia procurada em `assets/` pelo próprio `front`, S:4899) |
| `/site-para-fisioterapeutas`, `/blog`, `/blog/:post` | os arquivos de hoje | — | — (o array `POSTS`, S:4684, passa para `servidor/blog.mjs`) |
| `/fisioterapeutas-em-:cidade` | `cidade.html` | `seo/cidade` | — |
| `/fisioterapeuta-:cidade/:slug`, `/fisioterapeuta/:slug` | `fisio.html` | `seo/perfil` (301 quando há `redirecionar`, mantendo a query) | — |
| `/clinica/:slug` | `clinica.html` | `seo/clinica` | — |
| `/verificar-email?t=` | `verificar-email.html` | `POST /api/auth/verificar-email` | `{estado}`; `no-store`, `no-referrer` |
| `/nova-senha?t=` | `nova-senha.html` (nova) | — | — (a página manda o token por POST) |
| `/descadastro?c=&e=&h=` | `descadastro.html` (nova) | — | — (a página chama a rota 29 da P4) |
| `/sitemap.xml` | gerado | `seo/sitemap` + blog | — |
| `/robots.txt` | gerado por host (L2 §3.3; no sistema, `Disallow: /`) | — | — |

8. **Redirecionamentos de legado:**
   - os de `HTML_CANONICO` (L2 §3.4);
   - a barra no fim (S:4725–4733);
   - `/fisio.html?id=` (só perfil público) e `/clinica.html?id=`;
   - `/{slug-do-post}` para `/blog/{slug}`.
9. **Arquivo estático** da lista; senão, 404 com `index.html` (ou `clinica.html` no domínio de clínica).

**Injeção no `<head>`** (`servidor/seo.mjs`):
- **O que entra:** o `<title>` é trocado; antes de `</head>` entram `description`, `canonical`, `og:*`, `twitter:card`, o JSON-LD e `<script>window.__PF = …</script>`.
- **Escape:** o texto passa pelo escape de `& < > " '`. O JSON escapa `<`, `>`, `&`, `U+2028` e `U+2029`.
- **Substituição:** é feita com **função de substituição**, nunca com o texto direto no `String.replace` (L2-18).
- **Cache:** o endpoint fica 60 s em memória (`SEO_CACHE_SEGUNDOS`).
- **API fora:** a página sai sem injeção, e o script dela busca o dado pelo `/api` (as telas já fazem isso quando não há `window.__PF`).

**Headers de toda resposta do `front`:**
- `X-Content-Type-Options: nosniff`, `Strict-Transport-Security: max-age=31536000` e `X-Frame-Options: DENY`;
- `Referrer-Policy: strict-origin-when-cross-origin` (`no-referrer` nas páginas com código ou token);
- `X-Robots-Tag: noindex` em `app/`, `admin/`, login, cadastro e as páginas com código;
- `Cache-Control` como hoje (L2 §3.5).

**CSP** (`Content-Security-Policy`):
```
default-src 'self'; script-src 'self' 'unsafe-inline' https://accounts.google.com https://api.mapbox.com
https://challenges.cloudflare.com https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com
https://api.mapbox.com https://accounts.google.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: <ARQUIVOS_PUBLICO_URL>
<ARQUIVOS_ENDPOINT> https://*.googleusercontent.com https://i.ytimg.com https://api.mapbox.com; connect-src 'self'
https://api.mapbox.com https://events.mapbox.com https://accounts.google.com; frame-src https://accounts.google.com
https://challenges.cloudflare.com https://www.youtube-nocookie.com; worker-src blob:; object-src 'none'; base-uri 'self';
form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'
```
O `'unsafe-inline'` fica porque as telas têm script inline e `onclick`. A CSP **não** substitui o escape da seção 8: ela corta a exfiltração por `connect-src` e `form-action`.

**Testes do `front`:**
- a tabela de rotas com os casos de L2 §3, em todos os hosts e nos três ambientes;
- `/server/server.js`, `/package.json`, `/backend/.env`, `/.git/config`, `/node_modules/x` e `/%2e%2e/` dão 404 (L2-1);
- `$&` num título não duplica o HTML (L2-18);
- o proxy passa o corpo do webhook sem mudar um byte (o hash bate);
- o `X-Forwarded-For` é somado;
- 10.000 hosts diferentes não passam de 1.000 entradas no cache;
- o teste de escape da seção 8.

#### 4.7.3 Testes da P7

- **Agendamento:**
  - um agendamento com o telefone de um paciente existente cria outro paciente e não mexe no `conta_id` do existente (R8);
  - a conta sem verificação recebe 403;
  - dois agendamentos no mesmo horário, em paralelo, criam um (L2-10);
  - `agenda_online` desligado dá 403.
- **Código da reserva:** 130 bits; 21 buscas erradas dão 429; o captcha falta e dá 422 (R11, R12).
- **Avaliações:** a pública não traz o nome inteiro nem a foto (R18); o selo de paciente vem certo.
- **Escopo público:** não vê ficha não pública, clínica com `visivel = false` nem curso sem plano.
- **SEO:** o perfil de ficha não pública dá 404.

### 4.8 Resumo das rotas

| Parte | Rotas da API | Novas | Apagadas |
|---|---|---|---|
| P1 | 19 | verificar-email (POST), esqueci e redefinir a senha, trocar a senha, sair (staff e conta), reenviar verificação da conta | — (o `GET /verificar-email` vira página do `front`) |
| P2 | 31 | — | — |
| P3 | 22 | — | — |
| P4 | 39 | `POST /api/public/descadastro` | — |
| P5 | 26 | — | 6 rotas de posts |
| P6 | 38 | — | `GET /api/conta/cursos`, `GET /api/conta/candidaturas` |
| P7 | 29 | 10 rotas `/api/public/seo/*` | `GET /api/public/perfis`, `GET /api/public/galeria/:fisioId`, `GET /api/conta/agendamentos` |
| **Total** | **204** | | **11** |

Mais o `GET /api/saude` da fundação. O `front` responde às rotas de página da tabela de 4.7.2.

---

## 5. Furos → requisitos → testes

Todos os furos de L1 §7 (R0–R28) e de L2 §6 (L2-1 a L2-19). "Teste" é o nome do caso que precisa existir; a parte é onde ele nasce.

| Furo | Requisito | Teste que prova | Parte |
|---|---|---|---|
| **R0** caixa alta pula o middleware | Autorização por decorador em cada rota; guard fechado por padrão; teste de inventário das rotas; políticas restritivas `alcance_do_fisio` | `GET /API/despesas` e `POST /API/usuarios` com token de fisio dão 403. O inventário quebra com uma rota sem decorador. Uma consulta crua no contexto do fisio não vê paciente alheio | P1, P3 |
| **R1** usuário apagado mantém acesso | Sessão no banco a cada requisição; vínculo conferido a cada requisição; sem vínculo, sessões revogadas; sem cache de perfil | Remover o acesso faz a mesma sessão receber 403 `sem_vinculo` na hora e 401 quando era o último vínculo | P1, P2 |
| **R2** segredo JWT padrão | Não existe JWT: token opaco de 256 bits, só o hash no banco. `CHAVE_CIFRAGEM` obrigatória (já na fundação) | Um token inventado dá 401. A configuração sem `CHAVE_CIFRAGEM` não sobe | P1 |
| **R3** webhook sem verificação | Assinatura sempre; segredo obrigatório em produção; `stripe_eventos` | Sem `Stripe-Signature`, 400. O mesmo evento duas vezes vale uma. Produção com a chave e sem o segredo não sobe | P5 |
| **R4** escalada da recepção | Papel em enum; matriz 3.2; só o gestor mexe em acesso; credencial só de conta que nunca entrou e foi criada pela clínica (serviço e política `credencial_de_quem_nunca_entrou`) | A recepção em `POST /api/usuarios` dá 403. `perfil:'xyz'` dá 422. `POST /api/fisios/:id/acesso` na ficha do gestor dá 403. O `update` cru em `usuarios` como `pf_app` não altera nada | P1, P2 |
| **R5** XSS armazenado | Campos de nome recusam `<>`; limites de tamanho; escape em todas as telas (seção 8); CSP; o `front` não serve o código | `POST /api/public/leads` com `nome:'<img onerror=…>'` dá 422. O teste de escape do `front` passa | P1 (regras), P7 (`front`), seção 8 |
| **R6** ids de outra clínica | FKs compostas e triplas; RLS `fronteira`; o `update` do contador com `clinica_id` | Para cada FK: gravar uma referência a outra clínica falha. O `PATCH` de status nunca toca paciente de outra clínica | P3, P4, P6 |
| **R7** clínica desativada logada | O guard confere `clinicas.ativa` a cada requisição; revogação das sessões | `PATCH ativa:false` faz a próxima requisição de um membro receber 403 `CLINICA_DESATIVADA` | P1, P5 |
| **R8** conta ligada pelo telefone | Ligação só por `conta_id` ou por e-mail verificado igual ao da ficha; o telefone nunca liga | Agendar com o telefone de outra pessoa cria um paciente novo. O paciente existente fica sem `conta_id` | P7 |
| **R9** prontuário apagável, sem auditoria | Exclusão lógica; sem `DELETE` no GRANT; sem cascade; `prontuario_historico`; leitura auditada; quem exclui na matriz | `delete from evolucoes` como `pf_app` dá permissão negada. O `DELETE` da rota deixa `excluido_em`. Editar gera histórico. A leitura grava `prontuario.ler` | P3 |
| **R10** token na URL | URL assinada (5 min na lista, 2 min no redirecionamento); `?t=` ignorado | `GET /api/anexos/:id/arquivo?t=<token>` sem header dá 401. A `url` da lista expira | P3, P4 |
| **R11** código de reserva fraco | 130 bits, hash e cifrado, limite por IP, captcha nas escritas | O formato do código. A 21ª busca errada dá 429. Remarcar sem captcha dá 422 | P7 |
| **R12** sem limite nem captcha | `Limitador` em toda rota anônima; Turnstile nas que criam ou mandam e-mail | Para cada rota marcada **[captcha]**: sem captcha, 422; acima do limite, 429 | P1, P4, P6, P7 |
| **R13** posse no perfil fisio | `paciente_id` imutável; tratamento e sessão do mesmo paciente (FK tripla); `comissao` dos colegas oculta | `PUT /api/evolucoes/:id` com outro `paciente_id` dá 422. Evolução com o tratamento de outro paciente dá 422. O F recebe `comissao: null` dos colegas | P2, P3 |
| **R14** superadmin sem revalidação, Google no superadmin, impersonação sem marca | Flag lida a cada requisição; Google recusado no superadmin; sessão de impersonação de 60 min marcada e auditada | Tirar a flag no banco faz a próxima chamada de admin dar 403. O Google do superadmin dá 403. A impersonação vence e fica na auditoria | P1, P5 |
| **R15** condições de corrida | Trava e transação no `PATCH` de status, no gerar comissão (índice único), na galeria (gatilho), na conversão de lead (`paciente_id` único), nos slugs na transação e em `membros_clinica` único; venda de pacote atômica opcional | Para cada caso, duas chamadas em paralelo dão o resultado de uma | P1–P4 |
| **R16** derivados inconsistentes | Créditos ajustados em toda troca de status, `PUT` e `DELETE`; pacote por id; nome de pacote único | Apagar uma sessão realizada devolve o crédito. Renomear o pacote mantém o paciente. A comissão não duplica linha | P3, P4 |
| **R17** exclusão física do profissional | Exclusão lógica pela clínica também; transferência do perfil; o histórico mantém o autor | Excluir mantém `fisio_id` em sessões e evoluções e passa avaliações e galeria à herdeira | P2 |
| **R18** dados pessoais expostos | Avaliação pública só com o primeiro nome e sem foto; convite não revela conta; campanha escapada, com descadastro | Os campos da avaliação. A resposta do convite é igual com e sem conta. Campanha com `<script>` no nome sai escapada. O descadastrado não recebe | P2, P4, P7 |
| **R19** arquivos em bytea | S3 (público e privado); tipo pelo conteúdo; limites; cota de anexos; `nosniff` | Um HTML com `mime: image/png` dá 422. 8 MB + 1 dá 413. A cota dá 409. Nenhuma coluna `bytea` (teste de esquema) | P2, P3, P4 |
| **R20** validação fraca | DTOs com as regras de 0.2 e enums no banco | Hora `25:00`, data `2026-02-30`, mês `2026-13`, `eva: 11`, e-mail sem `@`, senha de 7 caracteres: cada um dá 422 | todas |
| **R21** `urlBase` confia no `Host` | Links só de `APP_URL` e `SITE_URL` | Com `Host: mal.example`, o link do e-mail é o do `APP_URL` | P1 |
| **R22** segredos e recuperação | Token de e-mail em hash; esqueci e redefinir a senha; troca da própria senha; nenhuma senha gerada volta na resposta | O banco não tem o token em claro. O fluxo de redefinir funciona e revoga as sessões. `POST /api/fisios` devolve `acesso.senha: null` | P1, P2 |
| **R23** pré-sequestro | O Google numa conta sem verificação apaga a senha e as sessões; a conta precisa verificar o e-mail para agendar e avaliar | A senha do intruso para de funcionar depois do Google do dono. Conta sem verificação em `POST /api/avaliacoes` dá 403 | P1, P7 |
| **R24** webhook engole erros; exclusão não cancela a assinatura | 500 com rollback; cancelamento depois do commit com retentativa | Falha no tratador dá 500 e nada gravado. A clínica excluída tem o cancelamento chamado, ou a rotina repete | P5 |
| **R25** fuso horário | `hojeNoFuso` e `Relogio` em toda regra de data | Com o relógio às 22:30 de Brasília, "hoje", "mês" e "data passada" saem certos (agendar, comissões, presença, vagas) | todas |
| **R26** caches em memória | Sem cache de perfil nem de sessão; cache de host no `front` limitado; `Limitador` em memória documentado (uma instância) | A revogação vale na requisição seguinte. O cache de host não passa de 1.000 | P1, P7 |
| **R27** escala | Índices de 2.3; teto de 5.000 por lista; campanha em fila; slugs sem varredura | O `explain` das listas principais usa índice (teste de banco). A campanha responde antes de mandar | P3, P4 |
| **R28** rotas mortas | As 11 rotas sem tela saem; a tabela `posts` sai; `agenda_online` passa a valer | Inventário: essas rotas dão 404. Agendar com `agenda_online` desligado dá 403 | P5, P6, P7 |
| **L2-1** código do servidor publicado | O `front` serve só a lista de publicação; a API não serve arquivo | `/server/server.js`, `/package.json`, `/backend/.env` e `/node_modules/*` dão 404 | P7 |
| **L2-2** XSS nos painéis (CRM, agenda, admin) | O mesmo do R5, inclusive as linhas do `admin/index.html` | O teste de escape cobre `admin/index.html` | P7, seção 8 |
| **L2-3** curso online sem pagar | `curso_links` sem política pública; o link só na inscrição confirmada | O `link_online` não aparece em nenhuma rota pública nem no SEO, e aparece na confirmada | P6 |
| **L2-4** pagamento confirmado sem pagar | Assinatura; valor, moeda, sessão e estado conferidos; cancelado não volta | Webhook com valor diferente dá `divergente`, não confirma | P5, P6 |
| **L2-5** conta toma o cadastro de outra pessoa | = R8 | = R8 | P7 |
| **L2-6** o 409 devolve o código | 409 sem código; reenvio por e-mail; `conta/cursos` e `conta/candidaturas` apagadas | O corpo do 409 não tem `inscricao` nem `candidatura`, e o e-mail chegou | P6 |
| **L2-7** códigos fracos, sem limite | 130 bits, `crypto.randomBytes`, hash, limite | O formato e o 429 | P6, P7 |
| **L2-8** URL e cor sem conferir esquema | `url`, `url_https` e `cor` em 0.2 e CHECK no banco | `javascript:`, `data:` e `#zzz` dão 422 | P6 |
| **L2-9** POST público sem limite nem captcha | = R12; a pendente vence (a rotina libera) | = R12, mais a vaga liberada depois do prazo | P6, P7 |
| **L2-10** corrida de lotação e de agenda pública | `for update` no curso; trava pela pessoa no agendar e no remarcar | 5 em paralelo para 3 vagas dão 3. Dois agendamentos no mesmo horário dão 1 | P6, P7 |
| **L2-11** Pix e boleto nunca confirmam | `async_payment_succeeded`, `async_payment_failed` e `expired` tratados | Cada evento muda o estado esperado | P5, P6 |
| **L2-12** referências entre clínicas | Ver 2.6 | Os testes de FK | P3, P6 |
| **L2-13** cache de host sem limite | LRU no `front`; cache negativo | 10.000 hosts não passam de 1.000 entradas | P7 |
| **L2-14** agendamento ignora a clínica | `agenda_online` obrigatório; hora conferida | Os 403 e 422 | P7 |
| **L2-15** superadmin | = R14; `POST /api/admin/usuarios` com senha ≥ 8, `perfil` em enum e erro certo | 422 e 409 certos | P5 |
| **L2-16** o tratador de erro ignora o status | O `FiltroDeErros` respeita o `HttpException`; 23505 dá 409 | O `PUT` de curso inexistente dá 404, não 500 | P1 |
| **L2-17** dados demais nas rotas públicas | `perfil` só com as chaves públicas; `visivel` respeitado; `/fisio.html?id=` só para perfil público; sem `id` na inscrição; sem `candidatos` | O snapshot das respostas públicas | P6, P7 |
| **L2-18** `String.replace` com dado do usuário | Função de substituição no `seo.mjs` | `$&` no título | P7 |
| **L2-19** pequenos | `decodeURIComponent` dentro de `try`; `inscritos` no SEO do curso; `%` e `_` escapados no `q`; o processo cai num `unhandledRejection` (o padrão do Node 24) e o Dokploy o religa; **estoque continua informativo** | 400 no `%` malformado; `vagas_restantes` certo; `q=%` não lista tudo | P6, P7 |

---

## 6. Rotinas

Todas pelo `RotinasService` da fundação:
- escopo `plataforma`, numa transação, com a trava `pg_try_advisory_xact_lock` (uma instância por rodada);
- registradas no `onModuleInit` do módulo dono;
- desligadas nos testes, que chamam `executarAgora`.

Envio externo (e-mail, Stripe, S3) só depois do commit da rodada, com cada resultado gravado numa transação própria.

| Rotina | A cada | Parte | O que faz |
|---|---|---|---|
| `expurgo-de-repeticoes` | dia | fundação (existe) | limpa `idempotencia` depois de 24 h |
| `expurgo-do-registro-de-acesso` | dia | P1 | apaga de `registros_acesso` o que passou de 6 meses (Marco Civil, art. 15). A P1 dá `delete` ao `pf_app` com a política `so_plataforma_apaga` |
| `limpeza-da-identidade` | dia | P1 | apaga as sessões vencidas ou revogadas há mais de 30 dias e os tokens de e-mail usados ou vencidos há mais de 7 dias |
| `impersonacoes-vencidas` | 15 min | P1 | grava `impersonacao.encerrar` (motivo `vencida`) das sessões de impersonação que passaram do prazo sem sair. O acesso já parava no prazo |
| `convites-vencidos` | dia | P2 | passa a `vencido` os convites pendentes com `expira_em` no passado |
| `arquivos-a-remover` | hora | P2 | apaga do S3 as chaves da fila (até 500 por rodada; 10 tentativas, depois só fica no log) |
| `campanhas` | 1 min | P4 | manda até 200 e-mails da fila por rodada (`for update skip locked`), atualiza `enviados` e `falhas` e fecha a campanha como `enviada` |
| `notificacoes-antigas` | dia | P4 | apaga as notificações lidas com mais de 180 dias e as não lidas com mais de 365 dias |
| `assinaturas` | dia | P5 | sincroniza com a Stripe as clínicas com assinatura viva (cobre webhook perdido) e repete o cancelamento das clínicas com `cancelamento_pendente_em` |
| `inscricoes-pendentes` | 15 min | P6 | cancela as inscrições `pendente` com `segura_vaga_ate` no passado (`pagamento_expirado`) e libera a vaga. Antes, confere na Stripe se a sessão foi paga; se foi, confirma |
| `lembretes-de-sessao` | 15 min | P7 | e-mail `lembrete_de_sessao` para a conta dona da reserva, entre 24 h e 23 h antes de cada sessão `agendada` com `origem = 'site'` (só quem agendou online, que deu o e-mail para isso). Uma vez por sessão, pela coluna `agendamentos.lembrete_enviado_em` da 0070. Lembrete do paciente presencial fica para quando houver opção na clínica |

O estado de cada rotina aparece no `GET /api/saude`, como na fundação.

---

## 7. Variáveis de ambiente

### 7.1 API

As da fundação (`backend/.env.example`) continuam. Na tabela, **dev** é o desenvolvimento, **hml** é o ambiente `homologacao` do Dokploy e **prod** é o ambiente `production`. As novas de cada parte entram no `.env.example` e no `src/config/config.ts`, com a validação.

| Variável | Parte | dev | hml | prod | Regra |
|---|---|---|---|---|---|
| `NODE_ENV` / `AMBIENTE` | fundação | `development` / `desenvolvimento` | `production` / `homologacao` | `production` / `producao` | — |
| `DATABASE_URL` | fundação | `postgres://pf_app:pf_app@localhost:5434/perfisio` | `postgres://pf_app:<senha>@<host interno do db de homologacao>:5432/perfisio` | o mesmo, com o `db` de `production` | nunca `pf_dono` |
| `DATABASE_URL_MIGRACOES` | fundação | `…pf_dono…` | `…pf_dono…@<db hml>` | `…pf_dono…@<db prod>` | só o `iniciar.sh` |
| `APP_URL` | fundação | `http://app.perfisio.localhost:3300` | `https://app-hml.perfisio.com.br` | `https://app.perfisio.com.br` | links dos e-mails da equipe, retorno da Stripe |
| `SITE_URL` | fundação | `http://www.perfisio.localhost:3300` | `https://www-hml.perfisio.com.br` | `https://www.perfisio.com.br` | links da conta de paciente, canônicas |
| `CURTO_URL` | **P2** | `http://curto.perfisio.localhost:3300` | `https://curto-hml.perfisio.com.br` | `https://perfis.io` | QR e `url_curta` |
| `DOMINIO_ALVO` | **P2** | `app.perfisio.localhost` | `app-hml.perfisio.com.br` | `app.perfisio.com.br` | alvo do CNAME dos domínios de clínica |
| `DOMINIOS_DE_TESTE` | **P2** | `.clinica.localhost` | `-hml.perfisio.com.br` | vazio (a configuração recusa preenchido) | sufixos aceitos como domínio de clínica fora do DNS real |
| `ORIGENS` | fundação | vazio | vazio | vazio | tudo passa pelo `front` (mesma origem) |
| `CONFIAR_PROXY` | fundação, regra mudada na **P1** | `0` (ou `1` atrás do `front` local) | `2` | `2` (ou `3` com a Cloudflare em proxy e `TRAEFIK_CONFIA_NA_CLOUDFLARE=1`) | em produção, só `2` ou `3` |
| `CHAVE_CIFRAGEM` | fundação | gerada | uma por ambiente | uma por ambiente | também cifra os códigos públicos |
| `TURNSTILE_SECRET` | fundação | vazio (desligado) | o segredo de teste do Turnstile ou o real | o real | obrigatório em produção |
| `TURNSTILE_SITE_KEY` | **P1** | vazio | a chave do site | a chave do site | sai em `/api/public/config` |
| `SMTP_URL` | fundação | `smtp://localhost:1026` | `smtp://<host interno do email>:1025` (Mailpit) | `smtp://<usuário>:<senha>@send.ahasend.com:587?requireTLS=true` | — |
| `EMAIL_REMETENTE` | fundação | padrão | `PerFisio (homologação) <nao-responda@perfisio.com.br>` | `PerFisio <nao-responda@perfisio.com.br>` | — |
| `ARQUIVOS_*` | fundação | SeaweedFS do compose | `ARQUIVOS_ENDPOINT=https://arquivos-hml.perfisio.com.br`, `ARQUIVOS_PUBLICO_URL=https://midia-hml.perfisio.com.br/perfisio-publico`, as credenciais do `s3.json` do `arquivos` | `https://arquivos.perfisio.com.br`, `https://midia.perfisio.com.br/perfisio-publico` | o `arquivos` do ambiente (SeaweedFS) |
| `GOOGLE_CLIENT_ID` | **P1** | o de dev (ou vazio: 503) | o client de homologação | o client de produção | as origens autorizadas no console do Google são as de `APP_URL` e `SITE_URL` |
| `SESSAO_DIAS` | **P1** | `30` | `30` | `30` | — |
| `IMPERSONACAO_MINUTOS` | **P1** | `60` | `60` | `60` | de 5 a 240 |
| `COTA_ANEXOS_MB` | **P3** | `5120` | `5120` | `5120` | por clínica |
| `STRIPE_SECRET_KEY` | **P5** | vazio (503) ou `sk_test_…` | `sk_test_…` | vazio (Stripe desligada) ou `sk_live_…` | em produção, junto com o segredo do webhook |
| `STRIPE_WEBHOOK_SECRET` | **P5** | vazio ou o do `stripe listen` | `whsec_…` (endpoint `https://app-hml.perfisio.com.br/api/stripe/webhook`) | `whsec_…` | em produção, junto com a chave (um sem o outro, a API não sobe; os dois vazios, Stripe desligada) |
| `STRIPE_METODOS_AVULSOS` | **P5** | `card,pix,boleto` | idem | idem | só valores desta lista |
| `MAPBOX_TOKEN` | **P7** | token público | idem | idem | sai em `/api/public/config` |
| `LOJA_DESCONTO_FISIO` | **P6** | `5` | `5` | `5` | 0–50 |
| `MARI_NOME`, `MARI_EMAIL`, `MARI_WHATSAPP`, `MARI_FRASE`, `MARI_VIDEO_YOUTUBE` | **P6** | exemplo | os reais (o e-mail cai no Mailpit) | os reais | `MARI_EMAIL` obrigatório em produção (antes caía para `SUPERADMIN_EMAIL`, que deixa de existir) |
| `ROTINAS_LIGADAS` | fundação | `1` | `1` | `1` | — |

**Saem do sistema antigo:** `JWT_SECRET`, `DATABASE_SSL`, `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD`, `SMTP_HOST`/`PORT`/`USER`/`PASS`/`FROM` (viram `SMTP_URL` e `EMAIL_REMETENTE`), `APP_HOST`, `SITE_HOST` e `SHORT_HOST` (viram URLs).

### 7.2 Front

| Variável | dev | hml | prod | Regra |
|---|---|---|---|---|
| `PORT` | `3300` | `3000` | `3000` | — |
| `AMBIENTE` | `desenvolvimento` | `homologacao` | `producao` | — |
| `API_URL_INTERNA` | `http://localhost:3200` | `http://<host interno da api de homologacao>:3200` | `http://<host interno da api de production>:3200` | obrigatória; nunca pública |
| `SITE_URL`, `APP_URL`, `CURTO_URL` | os de 7.1 | idem | idem | os mesmos valores da API (o teste do CI compara) |
| `APEX_HOST` | vazio | vazio | `perfisio.com.br` | só faz o 301 |
| `ARQUIVOS_PUBLICO_URL`, `ARQUIVOS_ENDPOINT` | os de 7.1 | idem | idem | só para a CSP |
| `SEO_CACHE_SEGUNDOS` | `0` | `60` | `60` | — |
| `CONFIAR_PROXY` | `0` | `1` | `1` (ou `2` com a Cloudflare) | o `front` soma o `X-Forwarded-For` |

---

## 8. Mudanças no front

O mínimo para o front funcionar com o backend novo e para fechar os furos que dependem da tela. As linhas são as de hoje (branch `backend-nest`, commit `9cc235d`).

### 8.1 Obrigatórias (o contrato mudou)

| # | Arquivo:linha | Hoje | Muda para | Por quê |
|---|---|---|---|---|
| 1 | `app/prontuarios.html:695-696` (`urlAnexo`), usado em `:705`, `:707`, `:725` e `:971` | `/api/anexos/${id}/arquivo?t=<token>&c=…` | guardar o `url` da resposta de `GET /api/anexos`: `const URL_ANEXO = {}` preenchido em `carregarAnexos()` (`:698`) e na impressão (antes de `:971`), e `urlAnexo = id => URL_ANEXO[id]`. Se o `url` venceu (5 min), recarregar a lista antes de abrir | R10 |
| 2 | `app/aprovacoes.html:108` | `<img src="/api/social/${p.id}/imagem?t=…">` | `<img src="${p.imagem_url}">` | R10 |
| 3 | `app/equipe.html:655` (`carregarImagem`) | `new Image()` | acrescentar `i.crossOrigin = 'anonymous';` antes de `i.src`. A foto agora vem do balde público (outra origem), e sem isso o `<canvas>` fica "sujo" e o `toBlob` (`:494`, `:768`) falha | arquivos no S3 (decisão 6) |
| 4 | Captcha nos POST anônimos: `cadastro.html:245`, `login.html:132`, `assets/js/conta.js:167`, `index.html:965`, `fisio.html:710`, `:728`, `:777`, `clinica.html:244`, `curso.html:204`, `vaga.html:231`, `fale-com-a-mari.html:594`, `inscricao.html:156`, `assets/js/loja.js:248` e os novos formulários de esqueci a senha | sem captcha | um widget do Turnstile no formulário, com a chave vinda de `GET /api/public/config` (`turnstile`; as telas já leem essa rota), e `captcha: <token>` no corpo. Um helper em `assets/js/app.js`: `App.captcha(elemento)` devolve uma Promise com o token | decisão 8, R12 |
| 5 | `app/marketing.html:153` (e o badge em `:132-137`) | `status === 'enviada'`, senão "modo simulado" | tratar `status === 'enviando'`: "Campanha na fila: N e-mails" e o badge "enviando"; `'simulada'` não volta mais | R27 (campanha em fila) |
| 6 | `assets/js/sidebar.js:22-44` (menu) e `:16-18` | a recepção vê o mesmo menu do gestor | `perfil === 'recepcao'`: sem Prontuários, Assinatura e Configurações (as rotas dão 403) | matriz 3.2 |
| 7 | `app/agenda.html:599-600` | link "prontuário / registrar evolução" para todos | esconder quando `PF.user().perfil === 'recepcao'` | matriz 3.2 |
| 8 | Texto da senha mínima: `cadastro.html:109`, `:242`; `login.html:82`; `app/configuracoes.html:184`, `:376-377`; `assets/js/conta.js:146`; `admin/index.html:844` | "mín. 6 caracteres" e `length < 6` | 8 caracteres | política de senha (P1) |
| 9 | Páginas **novas**: `nova-senha.html` (o campo da senha nova e `POST /api/auth/redefinir-senha` com o `t` da URL; serve à equipe e à conta) e `descadastro.html` (`POST /api/public/descadastro` com `c`, `e` e `h` da URL) | não existem | criar, no estilo de `verificar-email.html` | R22, R18 |
| 10 | Links **novos** de "Esqueci a senha": `login.html` (perto de `:122`), `admin/index.html` (perto de `:522`) e o modal de `assets/js/conta.js` (perto de `:166`) | não existem | o formulário com e-mail + captcha, para `POST /api/auth/esqueci-senha` ou `POST /api/conta/esqueci-senha` | R22 |

### 8.2 Escape dos dados na tela (R5, L2-2)

A regra: **todo** texto que vem da API e entra em `innerHTML` ou num template passa por `esc()`. Toda URL que vem da API e vai para `href` ou `src` passa por `urlSegura()`, que só aceita `http:`, `https:` e caminho relativo, e senão devolve `#`. Toda cor vai por `corSegura()` (`#RRGGBB`, senão a cor padrão).
- **Os três helpers:** entram em `assets/js/api.js`, como `PF.esc`, `PF.urlSegura` e `PF.corSegura`.
- **Arquivos que já têm `esc` local:** continuam com ele.

**As linhas que os levantamentos apontam** (prioridade, porque o dado vem de formulário anônimo):
- `app/crm.html:98-100`: `l.nome`, `l.origem`, `l.interesse`, `l.obs`;
- `app/agenda.html:606-607` (`e.obs` e `nomeEv(e)`), `:715-723` (o `linha()` do modal: `pac.nome`, `e.obs`, `e.tipo`);
- `fisio.html:433-434`: `a.foto_url` no `src`, `a.primeiro_nome`;
- `admin/index.html:621`, `:636-637`, `:729-733`, `:885-889`;
- `app/vagas.html:326` (`perfil_url` no `href`: `urlSegura`), `vaga.html:91` (`link_externo`), `inscricao.html` (`link_online`);
- a `cor` em `style` em `curso.html` e `inscricao.html`.

**As outras interpolações sem `esc`** que a varredura achou (`${x.campo}` de texto vindo da API; a lista é o piso, porque concatenações com `+` também contam):

| Arquivo | Linhas |
|---|---|
| `admin/index.html` | 579, 589, 621, 637, 663, 667, 675, 701, 704, 783, 788, 789, 798, 860, 885, 886, 887, 952, 965, 979, 983, 991, 1062, 1064, 1200 |
| `app/agenda.html` | 166, 167, 172, 195, 249, 289, 335, 356, 721 |
| `app/aprovacoes.html` | 106 |
| `app/cartao.html` | 105, 106, 124 |
| `app/cartaz.html` | 91, 107 |
| `app/configuracoes.html` | 362, 368, 369 |
| `app/crm.html` | 69, 88, 98, 100, 105, 135, 139 |
| `app/cursos.html` | 293 |
| `app/dashboard.html` | 157, 189, 190 |
| `app/equipe.html` | 311, 331, 363, 389, 390, 398, 406, 447, 611, 783, 920 |
| `app/financeiro.html` | 266, 268, 270, 328, 356, 423, 457, 472 |
| `app/marketing.html` | 95, 113, 132 |
| `app/pacientes.html` | 85, 87, 115 |
| `app/prontuarios.html` | 339, 361, 426, 439, 442, 443, 604, 627, 628, 629, 630, 707, 711 |
| `app/vagas.html` | 276 |
| `assets/js/loja.js` | 55 |
| `assets/js/sidebar.js` | 69, 231, 232, 251 |
| `candidatura.html` | 131 |
| `cidade.html` | 180, 214, 215, 217 |
| `clinica.html` | 132, 142, 143, 144, 168, 170, 196, 200, 235 |
| `curso.html` | 247 |
| `cursos.html` | 208 |
| `fale-com-a-mari.html` | 602, 632 |
| `fisio.html` | 230, 236, 248, 250, 251, 254, 289, 351, 367, 372, 376, 377, 433, 434, 618, 638 |
| `index.html` | 793, 859, 860, 862, 936, 1106, 1107, 1108 |
| `inscricao.html` | 183 |
| `perfil-curto.html` | 140, 179, 240, 241, 248, 319, 360 |
| `vaga.html` | 126 |
| `vagas.html` | 232 |

**Regressão:** `servidor/testes/escape.test.mjs` varre os arquivos publicados atrás de interpolação (`${…}` e `' + x.` dentro de template HTML) dos campos de texto conhecidos sem `esc(`/`urlSegura(`/`corSegura(`, e falha com arquivo e linha. Uma exceção precisa de comentário `// esc: <motivo>` na linha.

### 8.3 Recomendadas (o front funciona sem elas)

| # | Arquivo:linha | Mudança | Por quê |
|---|---|---|---|
| 1 | `assets/js/api.js:23-28` (`logout`) | `fetch('/api/auth/sair', {method:'POST', headers:{Authorization:…}})` antes de limpar o `localStorage` | a sessão do servidor cai na hora (senão vale 30 dias) |
| 2 | `assets/js/sidebar.js:276-282` ("Voltar ao painel") | chamar `POST /api/auth/sair` com o token da impersonação antes de trocar | encerra a impersonação na trilha |
| 3 | `app/financeiro.html:506-517` | um `POST /api/pagamentos` só, com `pacote_id` e `creditar: true`, no lugar dos dois passos | venda de pacote atômica (R15) |
| 4 | `fisio.html:679` | o exemplo do `prompt` passa a "PF-…" com o código inteiro e o aviso "o código está no e-mail da reserva" | o código tem 26 caracteres |
| 5 | `app/configuracoes.html` | o bloco "Trocar minha senha" (`PUT /api/auth/senha`) | R22 |
| 6 | `assets/js/conta.js` | o aviso "confirme seu e-mail" quando `conta.email_verificado` é falso, com o botão de reenviar (`POST /api/conta/reenviar-verificacao`) | agendar e avaliar pedem e-mail verificado |
| 7 | `app/agenda.html:681` e outros `PF.api` | mostrar `erro` + `requestId` no toast de erro 500 | suporte |

---

## 9. Dependências entre partes e paralelismo

```
fundação (pronta)
   │
   ├── P1 Identidade e acesso ─────────────┐        P7.a front mínimo (servidor/: lista de publicação,
   │                                       │         roteamento por host, proxy /api, headers, sem SEO)
   │                                       │         ── em paralelo com a P1; pré-requisito da homologação
   ├── P2 Clínica e equipe ──┐  (P2 ∥ P3)  │
   ├── P3 Clínico ───────────┤             │
   │                         ▼             │
   ├── P4 Comercial e financeiro ── (P4 ∥ P5; a P5 junta as contagens do admin no fim)
   ├── P5 Stripe e admin ─────┘
   │
   ├── P6 Loja, cursos, vagas e Mari   (precisa de P2, P4 e P5)
   └── P7.b Público e SEO               (precisa de P2, P3, P4 e P6)
```

| Parte | Precisa de | Pode correr junto com | Por quê |
|---|---|---|---|
| P1 | fundação | P7.a | identidade é a base de toda rota |
| P7.a (front mínimo) | fundação | P1 | sem o proxy, as telas de hoje não chamam a API nova em homologação. O SEO entra na P7.b |
| P2 | P1 | P3 | a P3 só usa o núcleo de `fisios` e `clinicas`, que nasce na P1 |
| P3 | P1 | P2 | idem |
| P4 | P2 (`plano_social`, `fisio` com o perfil), P3 (pacientes, agendamentos) | P5 | pagamentos, comissão e conversão dependem da P3 |
| P5 | P1, P2; as contagens de `/api/admin/clinicas` e `/metricas` dependem da P3 e da P4 | P4 | o esqueleto do webhook e o admin de clínicas e fichas não dependem da P4 |
| P6 | P2 (`plano_cursos`, slugs), P4 (notificações), P5 (Stripe e webhook) | — | os tratadores da loja e dos cursos entram no registro da P5 |
| P7.b | P2, P3, P4 (leads, pacotes, notificações), P6 (SEO de curso, vaga e produto) | — | a última parte; faz a virada do `front` |

**Regras de integração:**
- **Ordem das migrations:** a faixa de cada parte garante a ordem. Duas partes em paralelo fundem na ordem numérica (P2 antes de P3; P4 antes de P5). O migrador da fundação recusa aplicar uma migration de número menor que a última aplicada, e a homologação recebe as partes nessa ordem.
- **Expandir antes de contrair:** como no Domínio, o que contrai (drop, rename, set not null) vai num deploy seguinte, com o comentário `-- contrato: <motivo>`.
- **Tipos:** cada parte regenera `src/infra/banco/tipos.gerados.ts` (`npm run tipos`) e `scripts/banco/privilegios.sql` (`npm run privilegios`).
- **Virada:**
  1. a P7.b fechada em homologação;
  2. criar os apps `api` e `front` no ambiente `production` do Dokploy;
  3. apontar os domínios (`www`, `app`, `perfis.io`, os das clínicas) para o `front`;
  4. **o banco novo começa vazio, sem importador** (decisão 11): as contas e clínicas de teste de hoje não vêm;
  5. o `server/server.js`, o `Dockerfile` antigo e as dependências da raiz (`express`, `jsonwebtoken`, `bcryptjs`, `pg`) saem num commit próprio.
- **Paralelismo local:** a máquina comporta duas partes ao mesmo tempo (16 GB e Testcontainers): P1 ∥ P7.a, P2 ∥ P3, P4 ∥ P5.

---

## 10. Decisões tomadas aqui que mudam o comportamento ou divergem dos levantamentos

Cada uma é uma escolha deste desenho dentro das decisões dadas. As marcadas com **(confirmar)** pedem o aval de quem decide o produto.

1. **Token no `localStorage`, não em cookie `HttpOnly`.** O R5 pede o token em cookie `HttpOnly`. A decisão 3 manda Bearer opaco e a decisão 1, o mesmo contrato, e o front guarda o token em `localStorage`. Este desenho segue as decisões. Ficam no lugar do cookie: o escape de toda tela (8.2, com teste de regressão), os campos de nome sem `<>`, a CSP (que corta a exfiltração, mas mantém `'unsafe-inline'`) e o `sair` no servidor. **Um XSS que escape dessas barreiras ainda leva o token.**
2. **Captcha.** A decisão 8 diz "Turnstile em todo POST público". Aqui, ele é exigido em toda rota anônima que cria registro ou manda e-mail, inclusive remarcar, cancelar e presença. **Ficam de fora**, só com o limite de tentativas: os dois logins, os dois logins pelo Google (o ID token do Google faz o papel), `verificar-email` e `redefinir-senha` (levam o token de 256 bits) e o webhook da Stripe. **(confirmar)**
3. **A recepção perde poderes que tem hoje** (3.2): acessos, usuários, convites, fichas, dados da clínica, domínio, assinatura, comissões e todo o conteúdo do prontuário. Hoje a recepção vale o gestor menos 7 rotas, e o menu dela é o do gestor. **(confirmar)**
4. **Papel por vínculo.** Um profissional pode ser gestor numa clínica e fisio noutra. Hoje, fora da clínica de origem, ele é sempre `fisio`. O `GET /api/me` já devolve o `perfil` da clínica ativa, e a `sidebar.js` recarrega quando ele muda.
5. **A conta de paciente precisa do e-mail verificado** para agendar e avaliar (R23, R12). Hoje, quem cria a conta agenda na hora. Com o Google, a verificação é imediata; com senha, é preciso clicar no e-mail. **(confirmar)**
6. **A senha mínima passa de 6 para 8 caracteres**, com mudança de texto em 6 telas (8.1, item 8).
7. **Nenhuma senha gerada pelo servidor volta na resposta** (R22). `POST /api/fisios` e `/acesso` sem `senha` mandam o e-mail "criar senha" e devolvem `acesso.senha: null` (a tela já ignora). A senha digitada pelo gestor continua valendo.
8. **O convite a um e-mail sem conta não dá mais 404** (R18). O convite fica esperando a conta ser criada e verificada.
9. **Os códigos públicos ficam longos** (`PF-` + 26 caracteres) e o 409 de e-mail repetido não leva mais à página da inscrição: o código vai por e-mail (L2-6). Quem digitava o código da reserva no `prompt` agora cola o que recebeu por e-mail.
10. **O agendamento online respeita `perfil.agenda_online`** (L2-14). Hoje ninguém aplica: a clínica que nunca ligou a opção para de receber agendamento pelo site. **(confirmar)**
11. **O telefone não liga mais a conta ao paciente** (R8). Um paciente antigo que agenda pelo site sem ter o mesmo e-mail na ficha vira um cadastro novo, e a clínica junta à mão.
12. **Prontuário:**
    - a exclusão é lógica em `pacientes`, `agendamentos`, `tratamentos`, `evolucoes` e `anexos`;
    - o anexo excluído continua no balde;
    - a impersonação do superadmin não lê prontuário, como no suporte do Domínio.
13. **A campanha vai para uma fila** (R27): a resposta sai com `status: 'enviando'`, e a tela precisa da mudança 8.1, item 5.
14. **Imagem do post social no balde privado** (URL assinada). A decisão 6 não lista o post social entre as imagens públicas, e ele é conteúdo ainda não aprovado. O prefixo `posts/` de `PREFIXOS_PUBLICOS` fica sem uso.
15. **Produto e curso não ganham imagem neste desenho.** Hoje não têm (ícone e cor). Os prefixos `loja/` e `cursos/` do balde público ficam reservados.
16. **Saem as rotas mortas** (R28 e L2): `conta/agendamentos`, `conta/cursos`, `conta/candidaturas`, `public/perfis`, `public/galeria/:fisioId`, `public/posts*` e `admin/posts*`, mais a tabela `posts`.
17. **A API fica sem domínio público.** Tudo passa pelo `front`, inclusive o webhook. Por isso `CONFIAR_PROXY` muda de regra (2 em produção), o que contraria a regra atual da fundação, que só aceita 2 com a Cloudflare.
18. **Na fundação, o `ValidationPipe` passa a ignorar campo desconhecido** (`forbidNonWhitelisted: false`) e o erro passa a sair em `erro`. São duas mudanças no que a fundação já testa: os testes dela mudam junto.
19. **O estoque da loja continua informativo** (L2-19 aponta). Passar a baixar o estoque é decisão de negócio. **(confirmar)**
20. **Cotas propostas:** 5 GB de anexos por clínica e 5 campanhas por dia. Os valores são propostas, não vêm de nenhuma decisão. **(confirmar)**
