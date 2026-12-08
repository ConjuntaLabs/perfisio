# API do PerFisio

NestJS 12 + PostgreSQL 17 + Kysely. É a API nova do PerFisio, que substitui, parte por parte, o Express de `../server/server.js`. O front (as páginas HTML da raiz, `app/`, `admin/`, `assets/`) chama a API com caminho relativo, `/api/...`, e o token no `Authorization: Bearer`: o prefixo de todas as rotas é `api`.

A **fundação** é a infraestrutura que todas as partes usam (banco com RLS, contexto da requisição, erros, validação, logs, e-mail, arquivos, rotinas, saúde) e o acesso fechado por padrão. A **P1, identidade e acesso**, está feita (contas, sessões, a clínica ativa, os papéis, o superadmin, a conta de paciente: veja [Identidade e acesso](#identidade-e-acesso-p1)), a **P2, clínica e equipe**, também (a clínica, as fichas com o perfil público, os acessos, os convites, o domínio próprio: veja [Clínica e equipe](#clínica-e-equipe-p2)), a **P3, clínico**, também (os pacientes, a agenda, o prontuário e os anexos: veja [Clínico](#clínico-p3)), a **P4, comercial e financeiro**, também (o CRM, os pacotes, o financeiro, as campanhas, as redes sociais e o sino: veja [Comercial e financeiro](#comercial-e-financeiro-p4)), a **P5, Stripe e admin**, também (a assinatura, o webhook da Stripe e o painel do superadmin: veja [Stripe e admin](#stripe-e-admin-p5)), a **P6, loja, cursos, vagas e Mari**, também (a loja, os cursos, as vagas e a apresentação ao vivo com os apresentadores: veja [Loja, cursos, vagas e Mari](#loja-cursos-vagas-e-mari-p6)), e a **P7, público, SEO e diretório**, também (o diretório e os perfis, o agendamento online, as avaliações, os dados das páginas de SEO, os domínios das clínicas no CORS e o diretório de clínicas do `main`: veja [Público, SEO e diretório](#público-seo-e-diretório-p7)); o que falta está nas [próximas partes](#próximas-partes). O contrato de todas é o `docs/desenho.md`.

## Rodar no desenvolvimento

Precisa de Node 24 e Docker.

```sh
cp .env.example .env     # e preencha a CHAVE_CIFRAGEM: openssl rand -base64 32
docker compose up -d     # Postgres (5434), SeaweedFS/S3 (8334) e Mailpit (8026 web, 1026 SMTP)
npm ci
npm run migrar           # aplica as migrations como pf_dono
npm run dev              # API em http://localhost:3200
```

- Saúde: `GET http://localhost:3200/api/saude` (com o banco) e `GET http://localhost:3200/api/saude/vivo` (sem tocar o banco)
- OpenAPI: `http://localhost:3200/api/docs` (fora de produção)
- E-mails enviados: `http://localhost:8026`

As portas fogem das de outros projetos da máquina (3000, 3010, 3100, 5433, 8333, 8025 e 1025 já têm dono). Para parar: `docker compose down` (os dados ficam nos volumes; `docker compose down -v` apaga).

## As pastas

```
migrations/              SQL puro, numerado (0001_fundacao.sql, ...), aplicado pelo npm run migrar
scripts/
  migrar.ts              aplica as migrations com o DATABASE_URL_MIGRACOES (pf_dono)
  iniciar.sh             a subida do container: migra, tira a credencial do dono e sobe a API
  conferir-migracoes.mjs a peneira do CI: ordem, migration aplicada intocada, contrato
  postgres/              papeis.sql (pf_dono, pf_app e o banco) e o 01-papeis.sh do docker-compose
  banco/                 privilegios.sql (gerado) e o gerador dele
  seaweedfs/s3.json      as credenciais do S3 de desenvolvimento
src/
  main.ts                sobe a API (recusa a credencial do dono no processo, em produção)
  configurar-app.ts      helmet, limite do corpo, trust proxy, CORS, prefixo api, desligamento
  app.module.ts          liga os módulos de infraestrutura, os guards, o filtro e o pipe
  config/                a configuração (zod), validada na subida
  infra/
    acesso/              AcessoGuard (fechado por padrão), os decoradores de quem pode o quê, as sessões e o inventário das rotas
    campos/              as regras de campo do contrato para os DTOs (nome, email, telefone, senha, token; texto, número, cor, booleano, data, hora, duração, id e lista)
    ganchos/             eventos entre módulos, na transação de quem os provoca (clinica-criada, conta-staff-verificada)
    arquivos/            S3 por aws4fetch: balde privado (URL assinada) e público (CDN); tipo pelo conteúdo
    auditoria/           quem fez o quê, na mesma transação da ação
    banco/               Kysely, transação por requisição, contexto no Postgres, migrador, conferências
    captcha/             Turnstile
    codigos/             os códigos públicos (PED-, CUR-, VAG-: 130 bits, em hash e cifrados), os limites da busca e o reenvio
    contexto/            quem chama (usuário, clínica, papel, escopo, IP, id da requisição)
    cors/                as origens confiáveis
    cripto/              cifra AES-256-GCM, HMAC, tokens aleatórios
    datas/               relógio da API e o "hoje" em America/Sao_Paulo
    email/               SMTP (nodemailer), modelos do banco, envio depois do commit
    erros/               ErroDeNegocio, o filtro, a tradução dos erros do Postgres, a validação
    idempotencia/        Idempotency-Key
    ids/                 uuid da rota em minúsculas
    limites/             limite de tentativas por chave
    listas/              o teto das listas que saem inteiras (5.000, X-Lista-Cortada)
    logs/                pino, sem IP, sem query e sem credencial
    paginacao/           cursor (keyset)
    registro-de-acesso/  Marco Civil, art. 15
    rotinas/             rotinas agendadas, uma instância por vez
    saude/               /api/saude e /api/saude/vivo
    versao/              If-Match com atualizado_em
  modulos/               os módulos de negócio, um por parte
    identidade/          P1: cadastro, login (senha e Google), /api/me, a conta de paciente, e-mail e senha, impersonação
    clinica/             P2: a clínica (cadastro, perfil público, logo) e o domínio próprio
    equipe/              P2: as fichas e o perfil público, os acessos, o username, a foto e a galeria, os convites
    clinico/             P3: os pacientes, a agenda (/api/sessoes), as ocorrências, as evoluções e os anexos
    comercial/           P4: o CRM (leads), os pacotes, as contas a receber e a pagar, os convênios, as comissões
    marketing/           P4: as campanhas de e-mail (a fila e o descadastro) e os posts das redes sociais
    notificacoes/        P4: o sino e o NotificacoesService.notificar() das outras partes
    stripe/              P5: os planos, a assinatura da clínica, o webhook da Stripe (assinado e idempotente) e o registro de tratadores
    admin/               P5: o painel do superadmin (clínicas, fichas, contas, métricas, impersonação)
    loja/                P6: o catálogo, os pedidos e o pagamento avulso da loja
    cursos/              P6: os cursos, as inscrições, a presença e o pagamento avulso dos cursos
    vagas/               P6: as vagas e as candidaturas
    apresentacoes/       P6: a apresentação ao vivo (a Mari e os apresentadores), a indicação e a comissão
    publico/             P7: o diretório e os perfis, o agendamento online, as avaliações, o QR code, o SEO, o CORS das clínicas
    clinicas-mapa/       P7: o diretório de clínicas do `main` (/clinicas), o claim, o CRM do superadmin e a importação
  comandos/              comandos de operação (bootstrap:superadmin, seed:loja, importar:clinicas-mapa)
dados/                   o CSV em gzip do diretório de clínicas (a importação; o mesmo de ../server/dados até a virada)
test/
  apoio/                 Postgres de teste, banco por arquivo, app de teste, contexto
  banco/                 migrations, migrador, privilégios, contexto, conexões
  isolamento/            a RLS de cada tabela
  e2e/                   a API por HTTP
  integracao/            o adaptador S3 contra um SeaweedFS de verdade
  operacao/              papéis, privilegios.sql, iniciar.sh, a peneira das migrations
```

## Convenções

### Acesso

- **Padrão fechado:** o `AcessoGuard` é global. Toda rota sem decorador de acesso responde **401** (`NAO_AUTENTICADO`), mesmo que alguém esqueça de pôr a regra; o teste do inventário (`inventarioDasRotas`) quebra com ela. Rota sem login que lê dado das clínicas (o diretório, o perfil público) usa `@DoPublico()`: a transação roda no escopo `publico`, e só as políticas públicas do banco decidem o que sai.
- **Os decoradores** (`src/infra/acesso/decoradores.ts`, desenho 3.1), um por rota:
  - `@Publico()`, `@DoPublico()`;
  - `@SessaoOpcional('staff' | 'conta')`: o Bearer válido entra no contexto; o inválido vale como visitante;
  - `@DaConta({ verificada? })`: a sessão da conta de paciente (403 `EMAIL_NAO_VERIFICADO` com `verificada`);
  - `@DoUsuario()`: a sessão da equipe (a clínica entra no contexto se o `X-Clinica`, ou a padrão, valer);
  - `@DaClinica(...papeis)`: o vínculo com a clínica ativa (`X-Clinica` ou a padrão), no ar, com o papel na lista (`gestor`, `recepcao`, `fisio`; vazia = qualquer um). Sem vínculo, 403 `sem_vinculo`; desativada, 403 `CLINICA_DESATIVADA`; excluída, 401;
  - `@DaPlataforma()`: o superadmin, com a flag lida no banco a cada requisição, no escopo `plataforma`;
  - `@SemImpersonacao()`, junto de `@DaClinica`/`@DoUsuario`: 403 `NAO_NA_IMPERSONACAO` na sessão de impersonação.
  - `@ComPlano('cursos' | 'social')`, junto de `@DaClinica`: a clínica precisa do add-on (lido a cada requisição); sem ele, 403 `sem_plano_cursos` (o código que o front compara) ou `SEM_PLANO_SOCIAL`.
- **A sessão** é conferida no banco a cada requisição, sem cache: revogar vale na requisição seguinte. O token só vem do header `Authorization: Bearer` (nunca da URL). O guard preenche o contexto (`usuarioId`, `tipoConta`, `sessaoId`, `clinicaId`, `papel`, `fisioId`, `impersonacao`, `superadmin`), que a transação leva ao Postgres (`app.usuario_staff_atual()`, `app.conta_atual()`, `app.fisio_atual()`, `app.sessao_atual()`, `app.impersonando()`, `app.na_plataforma()`).
- O guard roda antes dos interceptors: o contexto já está no lugar quando a transação abre.

### Banco, transação e RLS

- **Uma transação por requisição** (`TransacaoInterceptor`): erro no handler desfaz tudo o que ele gravou. Repositório consulta por `BancoService.db()`; fora de transação (ou numa rota `@SemTransacao()`), a consulta falha em vez de rodar sem contexto.
- **O contexto vai ao Postgres** a cada transação, por `set_config(..., true)` (local à transação, nunca grudado na conexão do pool): `app.request_id`, `app.usuario_id`, `app.clinica_id`, `app.papel`, `app.escopo` e `app.ip`. No banco, as funções `app.request_id_atual()`, `app.usuario_atual()`, `app.clinica_atual()`, `app.papel_atual()`, `app.escopo_atual()` e `app.ip_atual()` leem esses valores (a 0001).
- **RLS em toda tabela, com política.** Um teste (`test/isolamento/rls.spec.ts`) quebra se uma tabela do `public` não tiver a RLS ligada ou não tiver política. Tabela de dado de clínica usa a fronteira:
  ```sql
  alter table <tabela> enable row level security;
  create policy fronteira on <tabela>
    using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
  ```
  A linha é da clínica ativa, ou a requisição declarou o escopo `plataforma`.
- **Os escopos:** comando e rotina usam `BancoService.comoPlataforma()`; dentro de uma requisição, a leitura pontual que cruza clínicas usa `lerComoPlataforma()`, e a pública, `lerComoPublico()` (as duas na mesma transação, com savepoint, devolvendo o contexto no fim). `emTransacaoPropria()` abre outra transação do pool, para o que não pode ir junto com a da requisição.
- **Depois do commit:** e-mail e qualquer efeito fora do banco vão por `BancoService.depoisDoCommit()`: nada sai sobre o que foi desfeito.
- **Dois papéis:** `pf_dono` é dono do banco e do schema e só roda migrations (`DATABASE_URL_MIGRACOES`); `pf_app` é o da API (`DATABASE_URL`), sem ser dono de nada, sem superusuário e sem `BYPASSRLS`, com `GRANT` explícito tabela a tabela. O `pf_app` não roda DDL (um teste confere).
- **Datas:** `date` vem do banco como texto (`'2026-10-02'`), `numeric` como texto (dinheiro não passa por ponto flutuante). O "hoje" de negócio é o de `America/Sao_Paulo` (`Calendario.hoje()`), pelo relógio da API (`Relogio`), que os testes param num instante escolhido. Carimbos (`criado_em`, `*_em`) vêm do banco.
- **Ids:** `@Param('id', ID_DA_ROTA)` (400 se não for uuid, e sempre em minúsculas); no corpo, `@Transform(minusculo)` antes do `@IsUUID`.

### Erros e validação

- Todo erro sai no mesmo formato: `{ erro, codigo, campo?, detalhes?, requestId }`. O `erro` é a frase em português para a tela (o front lê `data.erro`); o `codigo` é estável e é o que o front usa para decidir (nunca o texto). O `requestId` é o que o suporte pede para achar o caso no log.
- Erro de regra: `throw new ErroDeNegocio('CODIGO', 'Frase para a pessoa.', status, campo?)`. O status padrão é **422**.
- Os códigos e status do padrão:
  - **400** `REQUISICAO_INVALIDA`, `IDENTIFICADOR_INVALIDO`, `CURSOR_INVALIDO`, `VERSAO_INVALIDA`, `CHAVE_DE_IDEMPOTENCIA_INVALIDA`;
  - **401** `NAO_AUTENTICADO`; **403** `SEM_PERMISSAO`; **404** `NAO_ENCONTRADO`;
  - **409** `DUPLICADO` (UNIQUE ou EXCLUDE), `EM_USO` (FK no delete), `CONFLITO_CONCORRENCIA`, `VERSAO_DESATUALIZADA`;
  - **413** `CONTEUDO_GRANDE_DEMAIS` (corpo acima de 1 MB), `ARQUIVO_GRANDE_DEMAIS`;
  - **422** `DADOS_INVALIDOS`, `CAMPO_OBRIGATORIO`, `REFERENCIA_INVALIDA`, `REGRA_DE_NEGOCIO` (o `raise` do banco), `TIPO_DE_ARQUIVO_INVALIDO`, `CHAVE_DE_IDEMPOTENCIA_REUSADA`;
  - **428** `VERSAO_OBRIGATORIA`; **429** `LIMITE_DE_REQUISICOES`, `LIMITE_DE_TENTATIVAS`;
  - **500** `ERRO_INTERNO`; **503** `BANCO_INDISPONIVEL`, `TEMPO_ESGOTADO`.
- Mensagem interna (do Postgres, do Node, de biblioteca) nunca chega ao cliente. Constraint que o usuário pode violar ganha a frase em `src/infra/erros/mensagens-do-banco.ts`; a que não estiver lá cai na genérica.
- **Validação de entrada:** DTO com class-validator. Só chegam ao serviço os campos que o DTO declara; o campo desconhecido sai do corpo sem erro (desenho 0.1: o front manda campos a mais). As regras de campo do contrato (`nome`, `email`, `telefone`…) estão em `src/infra/campos`. A frase de cada regra fica no próprio DTO, em português; a regra sem frase própria ganha uma frase em português com o limite.
- **Regra do banco com nome:** o `raise ... using constraint = '<nome>'` sai com o status e o código de `REGRAS_DO_BANCO` (`mensagens-do-banco.ts`; o último gestor dá 409 `ULTIMO_GESTOR`); a UNIQUE com código próprio, por `CODIGOS_DE_UNICIDADE` (o e-mail repetido dá 409 `EMAIL_EM_USO`).

### Escritas

- **Idempotency-Key:** a escrita com o header e com usuário no contexto grava a resposta (24 h, por conta, com RLS). A repetição com a mesma chave devolve a resposta da primeira vez (`Idempotency-Replayed: true`), sem gravar de novo. Rota cuja resposta não pode ficar guardada (dado clínico) usa `@SemIdempotencia()`.
- **Controle de versão:** toda tabela tem `atualizado_em`, mantido pelo gatilho (`select app.instalar_triggers('<tabela>')` na migration). O GET devolve a versão (`versao(sql.ref('t.atualizado_em'))`), o PATCH a manda em `If-Match` (`@VersaoLida()`) e grava só `where naVersao(versao)`: quem gravou no meio ganha 409 `VERSAO_DESATUALIZADA`, em vez de a última escrita apagar a anterior.
- **Listas que crescem sem parar:** cursor por (momento, id) (`src/infra/paginacao/cursor.ts`), nunca `offset`.
- **Listas que saem inteiras** (as do CRUD antigo, que o front lê de uma vez): a consulta pede `LINHAS_PARA_O_TETO` e `cortarNoTeto()` corta em 5.000 com `X-Lista-Cortada: 1` (`src/infra/listas/teto.ts`).
- **Auditoria:** `AuditoriaService.registrar({ acao, recurso, recursoId, detalhes })`, na mesma transação da ação. Quem, papel, clínica, IP e id da requisição vêm do contexto, pelos defaults da tabela. Nunca conteúdo clínico, senha ou token nos detalhes.

### O resto da infraestrutura

- **Logs:** pino, uma linha por requisição com id, método, rota (sem query string) e status. Sem IP, sem corpo, sem cabeçalho de credencial. O IP fica só no **registro de acesso** (Marco Civil, art. 15), gravado depois da resposta numa tabela em que a API só insere.
- **E-mail:** `EmailService.enviarModelo(chave, para, variaveis)` lê o modelo de `modelos_email` (sintaxe `{{ .Variavel }}`, valor escapado no HTML, assunto numa linha só) e agenda o envio para depois do commit. Os modelos nascem por migration; a parte que manda e-mail cria o seu e acrescenta a chave ao tipo `ModeloDeEmail`. Com `{ semEsperar: true }`, o envio sai em segundo plano depois do commit, sem segurar a resposta (o "esqueci a senha", cujo tempo não pode dizer se a conta existe). Na homologação com SMTP de verdade, `EMAIL_SO_PARA` restringe os destinos. Quem precisa do resultado de cada envio (a rotina das campanhas) monta com `montarModelo` (o 4º argumento leva as variáveis que o servidor já montou em HTML seguro, que entram sem escapar) e manda com `enviarJa`, que não espera commit e deixa a falha subir; a mensagem aceita o nome do remetente, o Reply-To e cabeçalhos a mais (`List-Unsubscribe`).
- **Arquivos:** qualquer S3 (SeaweedFS no desenvolvimento), pela credencial da configuração e nunca pela cadeia da AWS. A imagem que chega em base64 no corpo JSON (`{dados, mime}`, a foto, o logo, a galeria) passa por `conferirImagemEmBase64()` (o tipo pelo conteúdo, até 4 MB, sem metadados); essas rotas têm o limite de corpo próprio (`CORPOS_COM_ARQUIVO` em `src/configurar-app.ts`: 6 MB; o anexo do paciente, 12 MB), lido antes do geral de 1 MB. A chave que sai de uso vai para a fila `arquivos_a_remover` (`FilaDeRemocao.enfileirar`, na transação), e o objeto sai do balde depois do commit.
  - O **privado** (anexos de paciente, documentos): só por URL assinada e curta; `conferirArquivo()` confere presença, tamanho e o tipo **pelo conteúdo** (nunca pelo nome nem pelo que o navegador declarou), recusando macro, Office antigo e DTD; `guardarComLinha()` apaga o objeto se a gravação da linha falhar.
  - O **público** (fotos de perfil, logo da clínica, posts, loja, cursos): só imagem conferida pelo conteúdo (`tipoDeImagemPublica()`), sem os metadados (`tirarMetadados()`), com chave do servidor (`chavePublica(prefixo, dono, id, tipo)`), atrás do CDN com cache de um ano. Os dois armazenamentos recusam a chave um do outro.
- **Rotinas agendadas:** `RotinasService.registrar({ nome, intervaloMs, executar })` no `onModuleInit`. Rodam no escopo da plataforma, numa transação, e só numa instância por vez (`pg_try_advisory_xact_lock`); a primeira volta sai entre 30 s e 5 min depois de subir; o estado de cada uma aparece no `/api/saude`. Nos testes ficam desligadas, e os testes chamam `executarAgora(nome)`. Hoje: `expurgo-de-repeticoes` (diária, as respostas guardadas há mais de 24 h), `expurgo-do-registro-de-acesso` (diária, o que passou de 6 meses), `limpeza-da-identidade` (diária, as sessões vencidas ou revogadas há mais de 30 dias e os links usados ou vencidos há mais de 7), `impersonacoes-vencidas` (a cada 15 min, fecha na auditoria a impersonação que venceu), `convites-vencidos` (diária, o convite pendente fora do prazo vira `vencido`), `arquivos-a-remover` (de hora em hora, tira do balde até 500 chaves da fila; 10 tentativas, depois só o log), `campanhas` (a cada minuto, manda até 200 e-mails da fila das campanhas), `notificacoes-antigas` (diária, as lidas com mais de 180 dias e as não lidas com mais de 365), `assinaturas` (diária, repete o cancelamento na Stripe da clínica excluída e sincroniza as assinaturas vivas), `inscricoes-pendentes` (a cada 15 min, a inscrição paga com a vaga vencida: confere a sessão na Stripe, confirma a paga e cancela a que venceu) e `lembretes-de-sessao` (a cada 15 min, o e-mail da sessão do agendamento online, entre 24 h e 23 h antes, uma vez por sessão).
- **Limites:** 300 requisições por minuto por IP (o `ThrottlerGuard`, antes do acesso); o login, o cadastro, o Google, os links e as senhas têm limite próprio por IP e por e-mail ou conta (`Limitador`, 429 `LIMITE_DE_TENTATIVAS`; os valores em `src/modulos/identidade/limites.ts`). A saúde fica fora do limite.
- **Captcha:** `Captcha.verificar(token, ip)` nas rotas públicas que criam coisa (Turnstile, `TURNSTILE_SECRET`). Sem segredo, fica desligado, o que só vale fora de produção.
- **Cifra:** `Cifra` (AES-256-GCM com a `CHAVE_CIFRAGEM`) para segredo guardado no banco; `hmac()` para o código de pouca entropia; `tokenAleatorio()` e `hashDeToken()` para os links.
- **CORS:** o sistema (`APP_URL`), o site (`SITE_URL`), as `ORIGENS` e o domínio próprio ativo de uma clínica no ar (P7, lido do banco), sem credencial (o front usa Bearer). As respostas saem com `Cache-Control: no-store` e os cabeçalhos do helmet.

## Testes

```sh
npm test
```

Cada execução sobe um Postgres 17 descartável (Testcontainers; o Docker precisa estar rodando), cria os papéis pelo `scripts/postgres/papeis.sql`, aplica as migrations num banco modelo e clona um banco por arquivo de teste. Os testes conectam como `pf_app`, o mesmo papel da API, nunca como superusuário: senão os testes de privilégio e de RLS passariam sem provar nada. Os de `test/integracao/` sobem também um SeaweedFS.

- `src/**/*.spec.ts`: unidade, ao lado do código.
- `test/e2e/`: a API por HTTP (`criarAppDeTeste`, o `AppModule` de verdade, com controllers de teste para exercitar a infraestrutura).

Antes de commitar: `npm run lint && npm run format:check && npm run typecheck && npm test`.

## Banco

- Migrations em SQL puro, numeradas (`migrations/<NNNN>_<nome>.sql`), aplicadas em ordem e todas numa transação pelo `npm run migrar`. Número repetido é recusado. **Migration aplicada não se edita:** a mudança vira a próxima.
- Toda tabela nova, na própria migration: `grant` só do que a API precisa, RLS ligada com política, e `app.instalar_triggers` se tiver `atualizado_em`.
- Depois de mudar o schema:
  - `npm run tipos` regenera `src/infra/banco/tipos.gerados.ts` (do banco de desenvolvimento migrado);
  - `npm run privilegios` regenera `scripts/banco/privilegios.sql` (os GRANT e REVOKE, para reaplicar depois de restaurar um backup). Um teste quebra se ele estiver velho; `npm run privilegios -- --conferir` só confere.
- **Expandir antes de contrair:** a imagem anterior tem de funcionar sobre o banco migrado (o rollback e o deploy `start-first` dependem disso). O que contrai (`drop`, `rename`, `set not null`…) vai num deploy seguinte, com o comentário `-- contrato: <motivo>`; `node scripts/conferir-migracoes.mjs <base>` recusa sem ele.
- Ao instalar ou atualizar dependência, confira que o `package-lock.json` manteve os binários nativos de todas as plataformas (Rolldown, oxlint, lightningcss): instalações parciais do npm os apagam, e o `npm ci` de outra máquina quebra. Se sumirem: `rm -rf node_modules package-lock.json && npm install`. O `vite` está nas devDependencies por isso: só como par do vitest, o npm apagava os binários do Rolldown a cada `npm install`.

## Deploy

Homologação e produção no Dokploy, pela imagem do `Dockerfile` (porta 3200, `HEALTHCHECK` no `/api/saude/vivo`).

- **As migrations rodam na subida do container**, pelo `scripts/iniciar.sh` (o `CMD` da imagem), com o `DATABASE_URL_MIGRACOES` (o `pf_dono`). A API sobe depois, por `exec env -u DATABASE_URL_MIGRACOES`: a credencial do dono nunca chega ao processo dela. Com `MIGRAR_NA_SUBIDA=0`, só sobe.
- **Em produção, a API recusa subir** com o dono ou um superusuário no `DATABASE_URL`, com o `DATABASE_URL_MIGRACOES` no próprio ambiente, com migration pendente e com os padrões do desenvolvimento na configuração (localhost, http, sem captcha, sem credencial de arquivos, sem `CONFIAR_PROXY`).
- **`CONFIAR_PROXY`:** a API não tem domínio público; tudo chega pelo Traefik do Dokploy e pelo serviço `front`: `2` (a Cloudflare só DNS); `3` só com a Cloudflare em proxy e o Traefik confiando nas faixas dela (`TRAEFIK_CONFIA_NA_CLOUDFLARE=1`). Em produção, a configuração recusa outro valor. Com o valor errado, todo cliente vira o IP do proxy.
- **Os papéis** nascem do `scripts/postgres/papeis.sql` (`psql -v ON_ERROR_STOP=1 -U postgres -d postgres -v dono_senha=... -v app_senha=... -f papeis.sql`), no Postgres do Dokploy, antes do primeiro deploy. Depois de restaurar um backup, reaplique o `scripts/banco/privilegios.sql`.
- **A configuração** vem toda de variável de ambiente: a lista comentada está no `.env.example` e é validada na subida pelo `src/config/config.ts`. `AMBIENTE` diz `homologacao` ou `producao`; o `/api/saude` mostra o ambiente, a versão, o commit e a última migration.

## Identidade e acesso (P1)

As rotas são as de `docs/desenho.md` (4, P1), em `src/modulos/identidade`: `POST /api/auth/register`, `/google`, `/login`, `GET /api/auth/verificacao`, `POST /api/auth/reenviar-verificacao`, `/verificar-email`, `/esqueci-senha`, `/redefinir-senha`, `PUT /api/auth/senha`, `POST /api/auth/sair`, `GET /api/me` e as da conta de paciente em `/api/conta/*` (`registrar`, `login`, `me`, `google`, `reenviar-verificacao`, `esqueci-senha`, `senha`, `sair`).

- **As contas:** `usuarios` (a equipe e o superadmin) e `contas` (paciente, aluno, candidato) são tabelas separadas, com sessões de tipos separados (`pfs_…` e `pfc_…`, 256 bits; no banco, só o SHA-256). O papel está no vínculo (`membros_clinica`): a mesma pessoa é gestor numa clínica e fisio noutra. O último gestor de uma clínica não sai (gatilho, 409 `ULTIMO_GESTOR`).
- **A sessão** é deslizante (`SESSAO_DIAS`, uma escrita por hora no máximo) e cai quando: a pessoa sai; troca a senha (as outras); redefine pelo link (todas); perde o último vínculo (`SessoesService.aoRemoverAcesso`); a clínica sai do ar (`aoTirarClinicaDoAr`, plataforma); a conta é bloqueada ou removida.
- **As senhas:** argon2id (os parâmetros do Domínio), de 8 a 128 caracteres e não só números (422 `SENHA_FRACA`). Os links de e-mail (confirmar 48 h, redefinir 1 h, criar a senha 7 dias) são de uso único e guardados só em hash; saem sempre do `APP_URL` (equipe) ou do `SITE_URL` (conta), nunca do `Host`.
- **O Google:** o ID token é conferido no servidor (JWKS do Google, `aud = GOOGLE_CLIENT_ID`, e-mail verificado). Sem a variável, 503. A conta achada pelo e-mail sem verificação perde a senha e as sessões (o pré-sequestro); o superadmin entra só pela senha.
- **A impersonação** (`ImpersonacaoService.iniciar`, chamada pela rota da P5): uma sessão própria do superadmin como gestor da clínica, com prazo fixo (`IMPERSONACAO_MINUTOS`), auditada no início e no fim; toda ação nela sai na auditoria com `impersonacao = true`. Não abre `@DaPlataforma` nem `@SemImpersonacao`.
- **O primeiro superadmin** vem do comando, que grava como o dono do banco (o `pf_app` não grava a coluna `superadmin`) e manda o link de criar a senha só por e-mail:
  ```sh
  npm run bootstrap:superadmin -- --email pessoa@perfisio.com.br --nome "Fulana"
  # no container: node dist/src/comandos/bootstrap-superadmin.js --email … --nome …  (com o DATABASE_URL_MIGRACOES)
  ```
- **Os ganchos** (`src/infra/ganchos`): `clinica-criada` (a P2 faz os slugs; a P4, os pacotes) e `conta-staff-verificada` (a P2 liga os convites), na transação de quem os provoca.

## Clínica e equipe (P2)

As rotas são as de `docs/desenho.md` (4, P2), em `src/modulos/clinica` e `src/modulos/equipe`: `GET`/`PUT /api/clinica`, `POST`/`DELETE /api/clinica/logo`, `GET /api/public/clinica-logo/:id`, `GET`/`POST /api/usuarios`, `GET`/`POST /api/fisios`, `PUT`/`DELETE /api/fisios/:id`, `POST`/`DELETE /api/fisios/:id/acesso`, `GET /api/fisios/slug-disponivel`, `PUT /api/fisios/:id/slug`, `POST`/`DELETE /api/fisios/:id/foto`, `GET`/`POST /api/fisios/:id/galeria`, `DELETE /api/fisio-galeria/:id`, `GET /api/public/fisio-foto/:id`, `GET /api/public/galeria-foto/:id`, `GET`/`POST /api/fisios/convites`, `DELETE /api/fisios/convites/:id`, `GET /api/convites`, `POST /api/convites/:id/:acao` e `GET`/`PUT`/`DELETE /api/dominio`, `POST /api/dominio/verificar`. As migrations são a `0020` (as colunas de `clinicas` e `fisios`, `fisio_slugs_antigos`, `fisio_fotos`, `arquivos_a_remover`, as funções e as políticas `publico`), a `0021` (os 5.571 municípios do IBGE) e a `0022` (`convites_clinica` e os modelos de e-mail do convite).

- **Quem pode o quê:** a matriz 3.2. Só o gestor muda a clínica, cria conta, mexe em acesso, ficha, foto, galeria, convite e domínio; a recepção lê a equipe, os usuários, a galeria e os convites; o fisio lê a equipe (a `comissao` dos colegas sai nula, R13) e troca o próprio username. A impersonação não cria conta, não mexe em acesso nem no domínio e não aceita convite (`@SemImpersonacao`; o banco também recusa).
- **As contas que a clínica cria** (`POST /api/usuarios`, `POST /api/fisios` com e-mail, `POST /api/fisios/:id/acesso`): `criado_por_clinica_id` e `clinica_padrao_id` são a clínica; a senha nunca volta na resposta (R22); sem senha, sai o e-mail `criar_senha` (7 dias). O e-mail que já tem conta não ganha outra: a pessoa vem pelo convite. A clínica só troca o e-mail ou a senha da conta que ela criou, que nunca entrou e não é de gestor (403 `CONTA_PROTEGIDA`; a política `credencial_de_quem_nunca_entrou` também recusa).
- **A ficha nunca se apaga** (R17): `DELETE /api/fisios/:id` grava `excluido_em`; o vínculo de fisio sai (e, sem vínculo nenhum, as sessões caem); o gestor ou a recepção que tinha a ficha continua, sem ela. A ficha que carrega o perfil o passa à outra ficha viva mais antiga da pessoa (`app.transferir_perfil`: username, campos públicos, foto, galeria e usernames antigos).
- **Os endereços:** o slug da clínica e o username da ficha nascem no cadastro (o gancho `clinica-criada`) e no `POST /api/fisios`, únicos com "-2", "-3"…, com o endereço travado na transação (`pg_advisory_xact_lock`): cadastros simultâneos com o mesmo nome não se atropelam. O username anterior vira apelido (`fisio_slugs_antigos`) e nunca passa para outra pessoa.
- **As imagens** ficam no balde público (`clinicas/<clínica>/<uuid>.<ext>`, `perfil/<ficha>/<uuid>.<ext>`); a leitura pública (`/api/public/*-foto/:id`, `/api/public/clinica-logo/:id`) responde 302 para o CDN, só da ficha pública ou da clínica no ar (o escopo público e as políticas `publico`). A galeria tem 12 fotos no máximo, pelo gatilho `app.limite_da_galeria` (409 `GALERIA_CHEIA`).
- **Os convites:** a resposta é a mesma exista a conta ou não (R18); o convite se liga à conta verificada com aquele e-mail (agora, ou pelo gancho `conta-staff-verificada`), vale 30 dias e é aceito só por `app.aceitar_convite`, que cria a ficha e o vínculo `fisio` (origem `convite`) na clínica que convidou. 20 convites por clínica por dia.
- **O domínio próprio:** normalizado e recusado quando é host do sistema, subdomínio nosso ou IP; único (409 `DOMINIO_EM_USO`); ativo quando o DNS aponta (CNAME para `DOMINIO_ALVO` ou o mesmo A), conferido fora de transação, 10 vezes por hora. Fora da produção, os sufixos de `DOMINIOS_DE_TESTE` passam. O certificado continua manual no Dokploy.
- **Os planos** (`plano_social`, `plano_cursos`) nascem aqui e já saem em `app.acesso_a_clinica`; quem os muda é só a plataforma (a P5: o GRANT e o gatilho `planos_da_plataforma`).

## Clínico (P3)

As rotas são as de `docs/desenho.md` (4, P3), em `src/modulos/clinico`: `GET`/`POST /api/pacientes`, `PUT`/`DELETE /api/pacientes/:id`, `GET`/`POST /api/sessoes`, `PUT`/`DELETE /api/sessoes/:id`, `PATCH /api/sessoes/:id/status`, `GET /api/sessoes/ocupadas`, `GET`/`POST /api/tratamentos`, `PUT`/`DELETE /api/tratamentos/:id`, `GET`/`POST /api/evolucoes`, `PUT`/`DELETE /api/evolucoes/:id`, `GET`/`POST /api/anexos`, `GET /api/anexos/:id/arquivo` e `DELETE /api/anexos/:id`. As migrations são a `0030` (`pacientes`, `agendamentos`, `app.paciente_do_fisio_atual` e `app.ocupacao_da_pessoa`) e a `0031` (`tratamentos`, `evolucoes`, `anexos`, `prontuario_historico` e os gatilhos do prontuário).

- **Quem pode o quê:** a matriz 3.2. Todos leem e cadastram pacientes e sessões; só o gestor exclui paciente; o gestor e a recepção mexem na agenda (o fisio só marca, no nome dele). O prontuário (ocorrências, evoluções, anexos) é do gestor e do fisio; a recepção e a impersonação leem as ocorrências sem a `avaliacao` e não chegam às evoluções, aos anexos nem ao histórico (`@SemImpersonacao`; as políticas restritivas `sem_recepcao` e `sem_impersonacao` também recusam). A evolução só muda pelo autor ou pelo gestor.
- **O alcance do fisio:** os pacientes da ficha dele e os que já tiveram sessão com ele (`app.paciente_do_fisio_atual`), pelo filtro do serviço e pela política restritiva `alcance_do_fisio`: nem uma consulta sem filtro abre o paciente alheio (R0). Paciente fora do alcance dá 404, como o inexistente.
- **Nada do clínico se apaga de verdade** (R9): nenhuma tabela da P3 tem `DELETE` no GRANT nem FK em cascata; excluir grava `excluido_em` e `excluido_por`, e a linha some das listas. Excluir o paciente tira da agenda as sessões dele ainda por vir. Cada alteração e cada exclusão de ocorrência, evolução ou anexo guarda a versão anterior em `prontuario_historico` (gatilho `app.guardar_versao_do_prontuario`), e a leitura das listas do prontuário fica na auditoria (`prontuario.ler`).
- **As referências** são FKs compostas com `clinica_id` (R6) e triplas com `paciente_id` (R13): a ocorrência, a sessão e o anexo citados são do mesmo paciente, que não muda depois (gatilho `app.paciente_imutavel`, 422 `PACIENTE_IMUTAVEL`). Trocar o paciente de uma sessão que já tem evolução dá 409 `SESSAO_COM_EVOLUCAO`.
- **A agenda:** o choque é só com as outras clínicas da pessoa da ficha (409 `CHOQUE_DE_AGENDA`, com a frase do antigo), conferido com a pessoa travada (`pg_advisory_xact_lock`); dentro da mesma clínica, o encaixe duplo continua. A recorrência continua no navegador, um POST por data. `GET /api/sessoes/ocupadas` lê só data, hora e duração das outras clínicas (o nome da clínica, só para a própria pessoa).
- **Os créditos do pacote** (R15, R16): `sessoes_feitas` muda no servidor, na transação, com a sessão travada (`for update`), sempre que a sessão entra em `realizada` ou sai dela, pelos quatro caminhos (o `PATCH` de status, o `PUT`, o `DELETE` e a troca de paciente); nunca abaixo de 0. O pacote é guardado por id: a P3 não tem pacotes (`SemPacotes`), e a P4 liga o catálogo dela em `PacotesDoPaciente` (`clinico.module.ts`).
- **Os anexos** ficam no balde privado (`anexos/<clínica>/<paciente>/<id>.<ext>`), com o tipo pelo conteúdo (JPEG, PNG, WebP, HEIC ou PDF), até 8 MB; a lista traz a `url` assinada de 5 minutos, e `GET /api/anexos/:id/arquivo` responde 302 para a de 2 minutos (o `?t=` não vale mais, R10). A cota da clínica é `COTA_ANEXOS_MB` (409 `COTA_DE_ANEXOS`), contando os excluídos, que seguem no balde como guarda do prontuário.
- **Concorrência:** o `PUT` de paciente, sessão, ocorrência e evolução aceita `If-Match` com a `versao` da saída (409 `VERSAO_DESATUALIZADA`). As escritas do clínico não guardam resposta de idempotência (`@SemIdempotencia`).

## Comercial e financeiro (P4)

As rotas são as de `docs/desenho.md` (4, P4), em `src/modulos/comercial`, `src/modulos/marketing` e `src/modulos/notificacoes`: `GET`/`POST /api/leads`, `PUT`/`DELETE /api/leads/:id`, `POST /api/leads/:id/converter`, `GET`/`POST /api/pacotes`, `PUT`/`DELETE /api/pacotes/:id`, `GET`/`PUT /api/fisios/:id/pacotes`, `GET`/`POST /api/pagamentos`, `PUT`/`DELETE /api/pagamentos/:id`, o mesmo para `/api/convenios` e `/api/despesas`, `GET /api/financeiro/comissoes`, `POST /api/financeiro/comissoes/gerar`, `GET /api/marketing/status`, `GET /api/campanhas`, `POST /api/campanhas/enviar`, `POST /api/public/descadastro` (nova), `GET /api/social`, `GET /api/social/:id/imagem`, `POST /api/social/:id/aprovar` e `/ajustes`, `GET`/`POST /api/admin/social`, `PUT`/`DELETE /api/admin/social/:id`, `GET /api/notificacoes` e `POST /api/notificacoes/lidas`. As migrations são a `0040` (`leads`, `pacotes`, `fisio_pacotes`, a FK de `pacientes.pacote_id` e os pacotes de exemplo das clínicas que já existiam), a `0041` (`pagamentos`, `convenios`, `despesas`), a `0042` (`campanhas`, `campanha_envios`, `descadastros`, `posts_sociais` e o modelo de e-mail `campanha`) e a `0043` (`notificacoes`).

- **Quem pode o quê:** a matriz 3.2. O CRM, as contas a receber e a pagar, os convênios, as campanhas e as aprovações são da gestão e da recepção; o catálogo de pacotes, toda a equipe lê e só o gestor muda; as comissões são só do gestor (a recepção não: desenho, 10, item 3). O fisio não chega a nada disso, e vê no sino só os avisos dele. A impersonação faz o que o gestor faz, menos gerar comissão, mandar campanha e marcar o sino como lido. Os posts são criados e mudados só pela plataforma (`/api/admin/social`).
- **Os pacotes:** toda clínica nova nasce com os 5 de exemplo do antigo (o gancho `clinica-criada`). O nome é único na clínica sem diferença de maiúsculas (409 `PACOTE_EM_USO`) e o paciente guarda o pacote por id (`PacotesDaClinica` em `src/modulos/clinico/pacotes-do-paciente.ts`): renomear não solta o paciente (R16); apagar o pacote solta o paciente e a cobrança (`set null` só do `pacote_id`) e apaga as escolhas dos perfis. Sem escolha salva, o perfil mostra pacote e mensal e esconde a avulsa (S:1646).
- **O CRM:** converter cria o paciente uma vez só: com o lead travado (`for update`) e o `paciente_id` único, a segunda conversão, repetida ou ao mesmo tempo, devolve o mesmo paciente (R15). A ficha do lead que já saiu não impede a conversão (o paciente nasce sem responsável); o paciente da conversão que foi excluído não conta (converter de novo cria outro).
- **A venda do pacote:** `POST /api/pagamentos` com `pacote_id` e `creditar: true` grava a cobrança, soma as sessões do pacote no saldo do paciente e põe o pacote nele, na mesma transação (R15). O front de hoje ainda faz em dois passos (desenho, 8.3, item 3).
- **As comissões:** a regra de S:2020–2047, com o pacote pelo id. Tudo em `numeric` no banco; base e valor de cada linha arredondados a centavos só no fim (o valor sai da base exata), e o total é a soma dos centavos das linhas; a saída é em número, como o antigo. O mês padrão é o de hoje em São Paulo (R25). Gerar lança uma despesa `comissao` (origem `comissao_gerada`) por profissional com valor e sem comissão já lançada (gerada ou à mão), com o índice único segurando a geração em paralelo (R15).
- **As campanhas:** enviar só põe na fila (`campanha_envios`) e responde com `status: 'enviando'` (R27); a rotina `campanhas` reserva até 200 envios por rodada (`for update skip locked`, com a marca `tentado_em`), manda depois do commit pelo modelo `campanha` e grava cada resultado numa transação própria; a falha volta à fila depois de 10 minutos, até a 3ª tentativa (então conta em `falhas`), e a campanha vira `enviada` quando a fila dela esvazia. O texto da clínica é texto puro: escapado inteiro, com `{{nome}}` (o primeiro nome) e `{{clinica}}` escapados e as quebras de linha em `<br>` (R18); o remetente leva o nome da clínica e a resposta vai para o e-mail dela. Cada clínica põe até `CAMPANHAS_POR_DIA` campanhas na fila por dia (padrão 5, proposta à espera da confirmação do produto; 429 acima); a sem destinatário dá 400 e não conta.
- **O descadastro:** o rodapé da campanha e o cabeçalho `List-Unsubscribe` levam o link `{SITE_URL}/descadastro?c=<clínica>&e=<e-mail>&h=<HMAC>` (o HMAC é o da `CHAVE_CIFRAGEM`); a página chama `POST /api/public/descadastro`, que confere o HMAC (qualquer coisa errada: o mesmo 400 `DESCADASTRO_INVALIDO`), grava sob a fronteira da clínica do link e tira da fila os envios pendentes para aquele e-mail. O descadastrado não entra em campanha nova (R18). 30 tentativas por hora por IP.
- **As redes sociais:** a imagem do post vai para o balde **privado** (`social/<clínica>/<id>.<ext>`), conferida pelo conteúdo (JPEG, PNG ou WebP, até 4 MB, sem metadados; o corpo da rota vai até 6 MB, `CORPOS_COM_ARQUIVO`), só para a clínica no ar e com o plano social (409 `SEM_PLANO_SOCIAL`, `CLINICA_DESATIVADA`). A clínica vê a imagem pela `imagem_url` assinada de 10 minutos da lista; `GET /api/social/:id/imagem` responde 302 para a de 2 minutos, só com o Bearer (o `?t=` não vale mais, R10). Apagar o post põe a imagem na fila de remoção.
- **O sino:** `NotificacoesService.notificar({clinicaId, fisioId?, tipo, titulo, texto?, link?})` (exportado pelo `NotificacoesModule`, para a P6 e a P7) grava na transação de quem chama, com a clínica no contexto: se falhar, a ação inteira é desfeita. O título e o texto são cortados em 140 e 400 caracteres; o link só vale como caminho do próprio site (uma barra, e não duas, até 160), e o resto vira nenhum. A gestão e a recepção veem os 30 últimos da clínica; o fisio, só os dele.
- **Os relatórios** continuam calculados no navegador, a partir das listas (o teto de 5.000 por lista, com os índices que as cobrem).
- **Concorrência:** o `PUT` de lead, pacote, cobrança, convênio e despesa aceita `If-Match` com a `versao` da saída (409 `VERSAO_DESATUALIZADA`). O `numeric` sai em texto, como o `pg` do antigo (`"1400"`, `"140.5"`), menos onde o antigo convertia para número (as comissões e `GET /api/fisios/:id/pacotes`).

## Stripe e admin (P5)

As rotas são as de `docs/desenho.md` (4, P5), em `src/modulos/stripe` e `src/modulos/admin`: `GET /api/public/planos`; `GET /api/billing`, `POST /api/billing/checkout`, `/portal`, `/licencas`, `/social`, `/cursos` e `/sincronizar`; `POST /api/stripe/webhook`; e o painel do superadmin, `GET`/`POST /api/admin/clinicas`, `GET /api/admin/metricas`, `GET`/`PUT`/`PATCH`/`DELETE /api/admin/clinicas/:id`, `POST /api/admin/clinicas/:id/restaurar` e `/impersonar`, `GET`/`POST /api/admin/fisios`, `PUT`/`DELETE /api/admin/fisios/:id`, `POST /api/admin/fisios/:id/restaurar`, `PUT /api/admin/fisios/:id/slug`, `POST /api/admin/usuarios` e `PUT /api/admin/usuarios/:id/senha`. As 6 rotas de posts do blog (`/api/admin/posts*`, `/api/public/posts*`) saíram (R28). A migration é a `0050` (as colunas da assinatura em `clinicas`, `stripe_eventos`, os gatilhos das colunas da plataforma e os GRANT).

- **Quem pode o quê:** a assinatura é só do gestor; a impersonação lê `GET /api/billing` e não chega a nenhuma escrita dela (`@SemImpersonacao`, inclusive o `sincronizar`: a matriz 3.2 vale sobre a linha da rota 8, que não o marcava). Todo `/api/admin/*` é `@DaPlataforma`: a conta de clínica recebe 403 em qualquer caixa do caminho, e a impersonação, 403 `NAO_NA_IMPERSONACAO`.
- **O que só a plataforma muda:** os planos (`plano_social`, `plano_cursos`), a assinatura (`stripe_*`, `assinatura_status`, `licencas`, `assinatura_fim`, `cancelamento_pendente_em`) e o estado (`ativa`, `excluida_em`) de `clinicas`. A RLS escolhe linhas, não colunas: o `pf_app` tem o UPDATE dessas colunas, e os gatilhos `planos_da_plataforma`, `assinatura_da_plataforma` e `estado_da_plataforma` recusam a mudança (42501, a API responde 403) fora do escopo da plataforma, nem para o gestor, nem na impersonação. O dono das tabelas (migrations, comandos) passa, como na RLS. A rota da clínica que mexe na assinatura (Checkout, licenças, add-ons) grava o espelho por `lerComoPlataforma`, depois de conferir na Stripe que a assinatura é do cliente desta clínica.
- **A Stripe** é chamada por `fetch` (`ClienteStripeHttp`, sem o pacote `stripe`), atrás da porta `ClienteStripe`, que os testes trocam por uma Stripe em memória (`test/apoio/stripe.ts`). Os preços nascem pelo `lookup_key` (`perfisio_fisio_mensal`, `perfisio_social_mensal`, `perfisio_cursos_mensal`) na primeira vez e ficam em memória; o que cria algo (o cliente, o produto, o preço) leva `Idempotency-Key`. Sem `STRIPE_SECRET_KEY` (o desenvolvimento e a homologação sem conta na Stripe; a produção não sobe sem ela), as rotas de pagamento respondem 503 `INTEGRACAO_DESLIGADA`; a falha da Stripe vira 502 `STRIPE_FALHOU`, com a mensagem dela só no log.
- **O espelho da assinatura** (`AssinaturasService.aplicar`, o `sincronizarAssinatura` do antigo): a clínica é a do `metadata.clinica_id` (sem ele, a do cliente) e o cliente da assinatura tem de ser o `stripe_customer_id` dela; senão, `divergente`, e nada muda. A assinatura que não é a gravada: cancelada, é antiga e não apaga a viva (`ignorado`); viva com a gravada também viva, são duas (`divergente`); a gravada morta, a nova toma o lugar. Os status vivos são `active`, `trialing` e `past_due`; fora deles, `cancelado`, sem licenças nem add-ons. Os add-ons ligados à mão pelo superadmin valem até a próxima sincronização (= antigo).
- **O webhook** (`POST /api/stripe/webhook`): o corpo chega cru (o parser `CORPO_CRU` de `configurar-app.ts`, antes de qualquer JSON) e a assinatura `Stripe-Signature` é conferida sempre, com `node:crypto` (HMAC-SHA256 de `<t>.<corpo>`, comparação em tempo constante, janela de 5 minutos contra a repetição); sem ela, 400 `ASSINATURA_INVALIDA`; sem `STRIPE_WEBHOOK_SECRET` (o desenvolvimento e a homologação sem conta na Stripe), 503 (R3). Depois, numa transação no escopo da plataforma, `insert into stripe_eventos … on conflict do nothing`: a entrega repetida, ou simultânea (que espera a primeira no índice), responde 200 sem tratar de novo. Os tratadores do tipo rodam na mesma transação; uma exceção desfaz tudo, inclusive o evento, e a resposta é 500 para a Stripe reenviar (R24). O resultado fica em `stripe_eventos` (`processado`, `ignorado`, `divergente`, com os ids e o motivo, nunca o payload).
- **Os tratadores** se registram por `StripeService.aoEvento(tipo, tratador)` no `onModuleInit` de quem trata; vários por tipo rodam em ordem e o desfecho combina (`divergente` > `processado` > `ignorado`). A P5 registra a assinatura: `checkout.session.completed` de assinatura, `customer.subscription.created`, `.updated` e `.deleted` (a assinatura é relida da Stripe: os eventos chegam fora de ordem) e `invoice.payment_failed` (o status fica `past_due` e o aviso, tipo `info`, vai para o sino da clínica pelo `NotificacoesService.notificar` da P4, na transação do evento, com a clínica no contexto). A P6 registra a loja e os cursos no mesmo registro.
- **O painel do superadmin** roda no escopo da plataforma e reusa a identidade e a equipe com a clínica no contexto (`naClinica` em `src/modulos/admin/comum.ts`): o cadastro da clínica é o criador da P1 (vínculo de origem `plataforma`, slugs, e-mail de confirmação); as fichas e as contas usam `FichasService`, `CriacaoDeFicha`, `SlugsService` e `AcessosService`, com as mesmas regras (a cidade do IBGE, o `publico` só na ficha do perfil, o perfil passado à herdeira na exclusão, a senha de 8 ou mais, o perfil numa lista: L2-15), e a auditoria sai na trilha da clínica, com o superadmin como autor. As contagens de leads e de receita (os pagamentos `pago`) da lista e das métricas vêm das tabelas da P4 (`IndicadoresComerciais`), agrupadas pela clínica de cada linha; as métricas contam os leads do site (origem `Site PerFisio`).
- **Desativar e excluir** (R7, R24): o guard já recusa a clínica na próxima requisição, e caem as sessões de quem só tinha vínculo com ela e as impersonações abertas nela. A exclusão grava `cancelamento_pendente_em` na mesma transação quando há assinatura e cancela na Stripe depois do commit; se a Stripe falha, a marca fica e a rotina `assinaturas` repete. Restaurar tira a marca (a assinatura que ainda não tinha sido cancelada continua) e não recria assinatura.
- **A impersonação** (`POST /api/admin/clinicas/:id/impersonar`): a sessão da P1, de `IMPERSONACAO_MINUTOS`, marcada e auditada com o motivo (R14).

**As variáveis da P5** (no `.env.example`, validadas em `src/config/config.ts`):

| Variável | Desenvolvimento | Homologação | Produção |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | vazio (pagamento desligado, 503) ou `sk_test_…` | vazio até haver a conta na Stripe (503, como no desenvolvimento); depois, `sk_test_…` (a live é recusada fora da produção) | `sk_live_…` (ou `rk_live_…`); **obrigatória**, a de teste é recusada |
| `STRIPE_WEBHOOK_SECRET` | vazio (o webhook responde 503) ou o do `stripe listen --forward-to localhost:3200/api/stripe/webhook` | vazio até haver a conta (o webhook responde 503); depois, o `whsec_…` do endpoint `https://app-hml.perfisio.com.br/api/stripe/webhook` | o `whsec_…` do endpoint `https://app.perfisio.com.br/api/stripe/webhook`; **obrigatório** (a API não sobe sem ele) |
| `STRIPE_METODOS_AVULSOS` | `card,pix,boleto` | idem | idem (só valores desta lista; a P6 usa) |

O endpoint do webhook no Dashboard da Stripe assina os eventos `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted` e `invoice.payment_failed`, e os da P6: `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` e `checkout.session.expired` (a loja e os cursos) e `invoice.payment_succeeded` (a comissão da indicação). O Customer Portal precisa estar ativo no Dashboard (Settings → Billing → Customer portal), senão `POST /api/billing/portal` responde 502 com a orientação.

## Loja, cursos, vagas e Mari (P6)

As rotas são as de `docs/desenho.md` (4, P6) e as dos apresentadores do `main` do antigo (4c6e479 e e35e05a), em `src/modulos/loja`, `cursos`, `vagas` e `apresentacoes`:

- **A loja:** `GET /api/public/loja/produtos`, `GET /api/public/loja/produtos/:slug`, `GET /api/loja/resumo`, `POST /api/loja/pedidos`, `GET /api/public/loja/pedido/:codigo`, `GET /api/loja/pedidos`, `GET`/`POST /api/admin/produtos`, `PUT`/`DELETE /api/admin/produtos/:id`, `GET /api/admin/pedidos` e `PUT /api/admin/pedidos/:id`.
- **Os cursos:** `GET`/`POST /api/cursos`, `PUT`/`DELETE /api/cursos/:id`, `GET /api/cursos/:id/inscricoes`, `PUT /api/inscricoes/:id`, `POST /api/encontros/:id/chamada`, `GET /api/public/cursos`, `GET /api/public/cursos/:slug`, `POST /api/public/cursos/:slug/inscrever`, `GET /api/public/inscricao/:codigo`, `POST /api/public/inscricao/:codigo/presenca` e `GET /api/conta/cursos`.
- **As vagas:** `GET`/`POST /api/vagas`, `PUT`/`DELETE /api/vagas/:id`, `GET /api/vagas/:id/candidaturas`, `PUT /api/candidaturas/:id`, `GET /api/public/vagas`, `GET /api/public/vagas/:slug`, `POST /api/public/vagas/:slug/candidatar`, `GET /api/public/candidatura/:codigo` e `GET /api/conta/candidaturas`.
- **A apresentação ao vivo:** `GET /api/public/apresentadores`, `GET /api/public/apresentadores/:slug/agenda`, `POST /api/public/apresentadores/:slug/agendar`, os endereços antigos `GET /api/public/mari/agenda` e `POST /api/public/mari/agendar`, `GET /api/public/apresentador/:chave/painel`, `GET`/`POST /api/admin/apresentadores`, `PUT`/`DELETE /api/admin/apresentadores/:id`, `GET /api/admin/demos`, `PUT /api/admin/demos/:id`, `GET /api/admin/comissoes` e `PUT /api/admin/comissoes/:id`.

As migrations são a `0060` (`produtos`, `pedidos`, `pedido_itens`, `app.pedido_do_codigo`), a `0061` (`cursos`, `curso_links`, `curso_encontros`, `inscricoes`, `presencas`, `app.inscricao_do_codigo`, `app.vagas_ocupadas`, `app.instrutor_do_curso`, `app.cursos_da_conta`), a `0062` (`vagas`, `candidaturas`, `app.candidatura_do_codigo`, `app.candidaturas_da_conta`), a `0063` (`apresentadores`, `demos`, `comissoes_indicacao`, a indicação em `clinicas`, `app.horarios_ocupados`, `app.conversa_marcada`, `app.painel_do_apresentador`) e a `0064` (os modelos de e-mail `pedido_recebido`, `inscricao_recebida`, `inscricao_confirmada`, `candidatura_recebida`, `codigo_reenviado`, `mari_nova_conversa` e `mari_confirmacao`).

- **Quem pode o quê:** a matriz 3.2. O painel dos cursos e das vagas é da gestão e da recepção (e da impersonação); o fisio não chega; os cursos exigem o add-on (`@ComPlano('cursos')`: 403 `sem_plano_cursos`). A loja da clínica (`GET /api/loja/pedidos`) é de toda a equipe. O catálogo, todos os pedidos, as conversas, os apresentadores e as comissões são da plataforma (`/api/admin/*`). O que é público lê no escopo `publico` (o diretório, o quadro, a vitrine, a agenda) e grava pela fronteira da clínica de destino (2.6): a inscrição na do curso, a candidatura na da vaga, a presença na do curso.
- **Os códigos públicos** (`src/infra/codigos`): `PED-`, `CUR-` e `VAG-` com 26 caracteres em base32 de Crockford (130 bits de `crypto.randomBytes`); no banco, só o SHA-256 (a busca, pelas funções `app.*_do_codigo`) e o cifrado com a `CHAVE_CIFRAGEM` (o painel de quem é dono decifra). A entrada vira maiúscula, sem espaço, com `I`/`L` em `1` e `O` em `0`. A busca conta 60 por IP por hora e 20 erros por IP por hora (a 21ª errada dá 429), juntas para o pedido, a inscrição, a candidatura e o painel de quem apresenta. O e-mail repetido na inscrição e na candidatura dá 409 (`JA_INSCRITO`, `JA_CANDIDATO`) **sem o código**, que vai para a caixa daquele e-mail (`codigo_reenviado`, 3 por e-mail por dia; L2-6).
- **A loja:** o preço vem do banco; o desconto (`LOJA_DESCONTO_FISIO`, 5%) é de quem compra logado na equipe, com a clínica no ar, e é por unidade, arredondado: o `total` é exatamente o que a Stripe cobra (`valor_centavos`). O pedido do visitante grava no escopo público, sem clínica; o de quem está logado, na clínica dele, que é avisada no sino. O estoque é só informativo (nada o confere nem o baixa: decisão de negócio pendente, 10, item 19). Os produtos de teste não nascem no boot: `npm run seed:loja` (só fora da produção) cria os 36 do antigo, marcados como teste, e rodar de novo não duplica.
- **Os cursos:** o link da aula online fica em `curso_links`, sem política pública: não sai no diretório, no curso público nem na inscrição pendente; só na confirmada de curso online (L2-3). O instrutor é uma ficha da clínica (FK composta, 422; L2-12). A inscrição trava o curso (`for update`): a lotação conta as confirmadas e as pendentes com a vaga segura (`segura_vaga_ate`: 1 hora do Checkout; com o Pix ou o boleto emitido, até o vencimento + 1 dia), e cinco inscrições ao mesmo tempo num curso de três vagas terminam com três (L2-10). Sem a Stripe, a pendente espera a clínica confirmar, sem segurar vaga. A presença é por data de São Paulo (o encontro que passou dá 409), com captcha e 30 por código por hora. A chamada só marca as inscrições do mesmo curso (as FKs de `presencas` prendem o encontro e a inscrição ao curso). O curso e a vaga com inscrição ou candidatura (mesmo cancelada) não se apagam: despublique.
- **O pagamento avulso** (`CheckoutAvulso` em `src/modulos/stripe`): o Checkout `mode: 'payment'` com os métodos de `STRIPE_METODOS_AVULSOS`, 1 hora de prazo, o boleto de 3 dias e o dono (`pedido_id`, `inscricao_id`) no metadata e na Idempotency-Key. Sem a chave da Stripe (o desenvolvimento e a homologação sem conta), ou com a Stripe fora do ar, o pedido e a inscrição ficam gravados com `checkout: null`, para a confirmação à mão (= antigo); a produção não sobe sem a chave. Os tratadores do webhook (`checkout.session.completed`, `async_payment_succeeded`, `async_payment_failed`, `expired`) confirmam só com a sessão gravada, em BRL e o valor gravado; senão `divergente`, e nada muda (L2-4). O pedido cancelado não volta a pago, e a inscrição cancelada só volta com vaga e sem outra inscrição viva do e-mail; senão `divergente`, com o reembolso apontado no `pagamento` e no sino. O Pix e o boleto confirmam pelo `async_payment_succeeded`; o `failed` e o `expired` cancelam a inscrição pendente e liberam a vaga (L2-11). O pedido (e o curso e a inscrição) ficam travados: a entrega simultânea de dois eventos da mesma sessão confirma uma vez. A rotina `inscricoes-pendentes` confere na Stripe a sessão da pendente vencida (o webhook perdido): paga, confirma; aberta, espera; o resto, cancela.
- **As vagas:** o quadro público mostra a vaga publicada, de clínica no ar, dentro do prazo pelo dia de São Paulo (a política do banco), sem o número de candidatos (L2-17). O link externo só https; o perfil do candidato só vira `perfil_slug` (no JSON, `fisio_slug`) quando o link é de um host nosso (`SITE_URL`, `CURTO_URL`) num dos formatos do perfil e o perfil é público (L2-12); o resto fica como link declarado (http ou https, L2-8).
- **A apresentação ao vivo:** o desenho previa a agenda única da Mari; o `main` do antigo fez dela o molde de vários apresentadores, e é o que vale: cada pessoa tem a página (`/fale-com/<slug>`, servida pelo `front`), a agenda (os dias, os horários, a antecedência e a janela dela), o link de indicação e a comissão. A agenda e a conversa são no fuso de São Paulo, pelo relógio da API; um horário por pessoa (409 `HORARIO_TOMADO`, também com a corrida: o horário fica travado) e uma conversa futura por e-mail com cada pessoa (409 `JA_TEM_CONVERSA`); 3 por IP por hora, com captcha. Os e-mails (`mari_nova_conversa` para quem apresenta e `mari_confirmacao`, com o Reply-To dela, para quem marcou) levam tudo escapado. `/api/public/mari/*` responde pela pessoa do `MARI_SLUG` (cadastre-a no /admin: o banco novo começa vazio). O painel de quem apresenta (`/meus-resultados/<chave>`) abre por uma chave de 256 bits, só em hash, com os limites da busca por código.
- **A indicação e a comissão:** o cadastro (e o Google) aceita `ref` (o slug que o `assets/js/indicacao.js` do `main` guarda por 90 dias) e, pelo gancho `clinica-criada`, liga a clínica nova a quem a indicou (sem `ref`, à última conversa marcada com o e-mail do cadastro); a falha nunca derruba o cadastro. A indicação (`clinicas.apresentador_id`, `indicada_em`) só muda no escopo da plataforma (o gatilho `indicacao_da_plataforma`). Cada `invoice.payment_succeeded` da clínica indicada, dentro do prazo (`comissao_meses` contados da indicação; 0 = enquanto durar), vira uma comissão (`comissoes_indicacao`: o percentual do que foi pago, em centavos), uma por fatura (o id dela é único).
- **As contas:** `GET /api/conta/cursos` e `GET /api/conta/candidaturas` (o desenho as apagava; o pedido da P6 as mantém) listam o que está ligado à conta e, só com o e-mail da conta verificado, o que foi feito com aquele e-mail (L2-6).
- **O que fica para a P7 e para o `front`:** as páginas `/fale-com/<slug>`, `/fale-com-a-mari` e `/meus-resultados/<chave>` (o `window.__PF` com o apresentador e a mídia), o SEO do curso (com `inscritos`, sem `link_online`), da vaga e do produto, e o `Referrer-Policy: no-referrer` e o `noindex` das páginas de código.

**As variáveis da P6** (no `.env.example`, validadas em `src/config/config.ts`):

| Variável | Desenvolvimento | Homologação | Produção |
|---|---|---|---|
| `LOJA_DESCONTO_FISIO` | `5` | `5` | `5` (de 0 a 50) |
| `MARI_SLUG` | `mari` | `mari` | o username da pessoa que atende `/fale-com-a-mari` (padrão `mari`) |

## Público, SEO e diretório (P7)

As rotas são as de `docs/desenho.md` (4.7.1), em `src/modulos/publico`: `GET /api/public/config`, `/cidades`, `/profissionais`, `/profissionais/:id`, `/clinicas/:id`, `/clinica-do-host`, `/agenda/:fisioId`, `POST /api/public/agendar`, `GET /api/public/reserva/:codigo`, `POST /api/public/reserva/:codigo/remarcar` e `/cancelar`, `POST /api/public/leads-profissional` e `/leads`, `GET /api/public/avaliacoes/:fisio`, `GET /api/avaliacoes/:fisio/minha`, `POST /api/avaliacoes`, `DELETE /api/avaliacoes/:fisio`, `GET /api/public/qrcode/:slug.svg` e `/qrcode-clinica/:slug.svg`, e os dados das páginas de SEO, `GET /api/public/seo/perfil/:slug`, `/curto/:slug`, `/clinica/:slug`, `/cidade/:slug`, `/curso/:slug`, `/vaga/:slug`, `/produto/:slug`, `/geral`, `/sitemap` e `/host`, mais `/apresentador/:slug` (a página `/fale-com/<slug>` dos apresentadores do `main`, que o desenho não tinha). As três rotas sem tela (`GET /api/public/perfis`, `/api/public/galeria/:fisioId` e `/api/conta/agendamentos`) não existem (R28). E as do diretório de clínicas do `main` do antigo (3e19717, bae5ae8, d84a0bf, e35e05a, 937f503), em `src/modulos/clinicas-mapa`: `GET /api/public/clinicas-mapa`, `/filtros`, `/:slug`, `POST /api/public/clinicas-mapa/:slug/claim`, `GET /api/public/claim/:codigo`, `GET /api/public/seo/clinicas` e `/seo/clinica-mapa/:slug` (as duas páginas do diretório, para o `front`), `GET`/`PUT /api/admin/clinicas-mapa(/:id)` e `GET`/`PUT /api/admin/crm(/:id)`; o `claim` do cadastro e do Google; e o `clinica_mapa` da apresentação marcada. As migrations são a `0070` (`reservas`, `avaliacoes`, a reserva e o lembrete na agenda, as funções do público, a agenda pública em `app.ocupacao_da_pessoa`, as avaliações em `app.transferir_perfil` e as políticas `publico` de `pacotes` e `fisio_pacotes`), a `0071` (os modelos `reserva_confirmada` e `lembrete_de_sessao`), a `0075` (`clinicas_mapa`, `clinicas_mapa_funil`, `clinicas_mapa_claims`, `demos.clinica_mapa_id` e as funções do claim e do funil) e a `0076` (o modelo `claim_recebido`).

- **O escopo público decide o que existe.** O perfil é a ficha publicada, ativa, viva, de clínica no ar; a página da clínica, só a com `perfil.visivel` (e o `perfil` sai só com as chaves públicas: L2-17); o curso, só com o plano; a vaga, dentro do prazo. A ficha escondida dá 404 no perfil, na agenda, nas avaliações, no QR e no SEO (fecha o `/fisio.html?id=`). O username antigo leva ao atual onde o antigo levava (a agenda, o agendamento, as avaliações, o QR, o SEO, que devolve `redirecionar`), e não no `GET /api/public/profissionais/:id` (= antigo). O que cruza fichas (os `locais` da pessoa, a equipe pública da clínica, a agenda da pessoa) sai por funções `SECURITY DEFINER` que conferem a ficha pública e devolvem só o necessário.
- **O agendamento online** (`@DaConta({verificada: true})`): a conta precisa do e-mail verificado (R23); a clínica do local escolhido, da agenda online ligada (403 `AGENDA_ONLINE_DESLIGADA`; a clínica nova nasce com ela ligada, como a tela de configurações já mostrava); a hora das 06:00 às 22:00 e o instante ainda por vir, no relógio de São Paulo (422 `HORARIO_INVALIDO`). A pessoa fica travada (a mesma trava da agenda do painel, `agenda:<conta da equipe>`), o choque é conferido em todas as clínicas dela (50 min) e as sessões entram na mesma transação: dois agendamentos no mesmo horário dão um (L2-10). Das N semanas, as que chocam vão para `conflitos`; nenhuma livre, 409 `HORARIOS_OCUPADOS` e nada gravado. O paciente é o da conta na clínica; senão o paciente sem conta com o e-mail verificado da conta (que passa a ser dela); senão um novo, com o telefone pedido. **O telefone nunca liga** (R8, L2-5). A reserva tem o código `PF-` de 130 bits (no banco, o hash e o cifrado; o painel da gestão e da recepção vê o código em `reserva`, o fisio não), que vai no e-mail `reserva_confirmada` com o link do perfil. 10 por conta e 20 por IP por dia.
- **A reserva pelo código** (`@Publico`): a busca conta 60 por IP por hora e 20 erros (a 21ª errada dá 429, juntas com as dos códigos da P6); remarcar e cancelar exigem captcha e contam 10 por IP por hora, só a sessão da reserva, agendada, de hoje em diante; remarcar confere o choque da pessoa (sem a própria sessão) e volta o lembrete a valer. A rotina `lembretes-de-sessao` manda o `lembrete_de_sessao` entre 24 h e 23 h antes, uma vez por sessão do site.
- **As avaliações:** uma por conta e perfil (upsert), da conta verificada, 10 por conta por dia; a lista pública só com o primeiro nome e sem a foto (R18), com a média e a distribuição de todas e o selo de paciente (a conta é paciente com sessão agendada ou realizada, até hoje em São Paulo, com a mesma pessoa em qualquer clínica). Vão com o perfil quando ele passa a outra ficha.
- **Os contatos do site:** captcha, 5 por IP por hora e 50 por clínica por dia, o nome sem `<` e `>` (R5); o lead grava pela fronteira da clínica de destino (origem `Site PerFisio`) com o aviso no sino.
- **O SEO:** a API devolve os dados (título, descrição, canônico do `SITE_URL`, imagem, JSON-LD, `window.__PF`); quem escapa e monta o `<head>` é o `front`. O curso leva `inscritos` e `vagas_restantes` e nunca o link da aula; a vaga, o `directApply` só sem link externo; o sitemap (1 h em memória) traz as URLs de dado, e o `front` soma as fixas e o blog.
- **O QR code** é gerado aqui (`src/modulos/publico/qrcode.ts`: modo byte, correção M, conferido módulo a módulo contra a biblioteca `qrcode` do antigo), sem dependência nova.
- **O CORS dos domínios das clínicas:** a origem `https://<domínio>` passa quando é o domínio ativo de uma clínica no ar (fora da produção, também `http` com porta), lida no escopo público, num cache de 1.000 hosts por 60 s, com a resposta negativa (L2-13, R26).
- **O diretório de clínicas** (`clinicas_mapa`): a ficha pública só tem o que a página mostra; o funil (`clinicas_mapa_funil`) e os pedidos de claim (`clinicas_mapa_claims`, com quem pediu) são só da plataforma (a RLS escolhe linhas, não colunas: o público nunca os alcança). Cada pedido de claim tem o código dele (`CLI-`, 130 bits, em hash e cifrado), que aparece só na resposta 201 e no e-mail da equipe (`COMERCIAL_EMAIL`); pedir de novo não sobrescreve o pedido de antes nem devolve o código dele; a ficha já assumida dá 409. O cadastro e o Google com o `claim` assumem a ficha uma vez só (o código usado e o da ficha já assumida não fazem nada, e nunca derrubam o cadastro), põem o funil em cliente e trazem o telefone e o endereço. A conversa marcada com o `clinica_mapa` fica ligada à ficha, e o funil anda (claim: contato; conversa: apresentação, com quem apresenta como responsável; nunca para trás). O superadmin oculta e mostra a ficha (tirar de "assumida" a desliga da clínica) e move o funil; tudo auditado.
- **A importação do diretório** é um comando, nunca na subida (23 mil linhas atrasariam o healthcheck): idempotente pelo `place_id` (o mesmo arquivo de novo não muda nada; a planilha nova só acrescenta e atualiza os dados da listagem, sem tocar na situação, na clínica nem no slug), o nome sem conteúdo nasce oculto (e não volta a se esconder se o superadmin o mostrar), as categorias em inglês entram traduzidas, e cada campo entra limpo. O `REIMPORTAR_CLINICAS_MAPA` do antigo deixa de ser preciso.
  ```sh
  npm run importar:clinicas-mapa                                   # o dados/clinicas-mapa.csv.gz
  npm run importar:clinicas-mapa -- --arquivo outra.csv.gz
  # no container: node dist/src/comandos/importar-clinicas-mapa.js  (o arquivo vai na imagem, em dados/)
  ```

**As variáveis da P7** (no `.env.example`, validadas em `src/config/config.ts`):

| Variável | Desenvolvimento | Homologação | Produção |
|---|---|---|---|
| `MAPBOX_TOKEN` | o token público de teste (ou vazio: sem mapa) | o token público | o token público |
| `CONTA_EXIGE_EMAIL_VERIFICADO` | `1` | `1` | `1` (desenho, 10, item 5, à espera do produto; `0` volta ao antigo) |
| `EXIGIR_AGENDA_ONLINE` | `1` | `1` | `1` (desenho, 10, item 10, à espera do produto; `0` volta ao antigo) |
| `COMERCIAL_EMAIL` | vazio | o e-mail do comercial (cai no Mailpit) | o e-mail do comercial (vazio = só o painel) |
| `CLINICAS_MAPA_INDEXAR` | `0` | `0` | `0` (o `main`: o diretório fora do índice; `1` o abre ao buscador) |

## Próximas partes

1. **Identidade e acesso (feita):** contas, login (o Bearer do front), sessões revogáveis, links de e-mail, papéis (`@DaClinica`), a clínica ativa, o superadmin (escopo `plataforma`), a impersonação, a conta de paciente.
2. **Clínica e equipe (feita):** a clínica, os fisioterapeutas e o perfil público, os acessos, os convites, o domínio próprio.
3. **Clínico (feita):** pacientes, agenda (o choque entre clínicas e o check-in com os créditos do pacote), prontuário (ocorrências, evolução SOAP, o histórico de versões), anexos (o balde privado).
4. **Comercial e financeiro (feita):** leads e CRM, pacotes, pagamentos, convênios, despesas, comissões, campanhas, redes sociais, o sino.
5. **Stripe e admin (feita):** a assinatura (Checkout, portal, licenças, add-ons), o webhook assinado e idempotente com o registro de tratadores, o painel do superadmin, a impersonação.
6. **Loja, cursos, vagas e Mari (feita):** o catálogo e os pedidos, os cursos e as inscrições, as vagas e as candidaturas, a apresentação ao vivo com os apresentadores, a indicação e a comissão.
7. **Público, SEO e domínios (feita):** o diretório e os perfis (`@DoPublico`), o agendamento online, as avaliações, o SEO e o sitemap, os domínios próprios das clínicas (no CORS também), os links curtos, e o diretório de clínicas do `main` (o claim e o CRM). A virada (o `front` com o SEO, os apps no Dokploy) segue o desenho, 9.
