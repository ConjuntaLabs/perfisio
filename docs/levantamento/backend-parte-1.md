# Levantamento do backend — parte 1

**Fonte:** `server/server.js` (branch `backend-nest`).

**Escopo:** linhas 1–2472 (esquema, slugs, seed, domínio próprio, planos/Stripe, autenticação, clínica, usuários, equipe, convites, notificações, anexos, fotos, comissões, campanhas, redes sociais, domínio, assinatura). Também entram aqui os trechos do APP que o arquivo põe **depois** da linha 2472, porque são temas desta parte: CRUD genérico `/api/:table`, ações de agenda e CRM, superadmin, blog e diretório/agendamento públicos (linhas 3703–4503).

A parte 2 cobre o resto: loja (2473–2924), cursos (2925–3303), vagas (3304–3544), Mari/demos (3545–3702) e o servidor de páginas/SEO (4505–5278). O boot (5245–5274) e o tratador de erros (5235–5242) aparecem aqui só onde mexem em autenticação ou no esquema.

**Números:** 33 tabelas no `SCHEMA` (21–467). 122 handlers HTTP analisados: 79 entre as linhas 1–2472 e 43 entre 3703–4503. O CRUD genérico atende 10 tabelas. Não existe módulo de exercícios ou prescrições: nenhuma tabela, rota ou tela.

---

## 1. Esquema

O esquema inteiro é um único `CREATE TABLE IF NOT EXISTS … ; ALTER TABLE … ADD COLUMN IF NOT EXISTS …`, executado a cada boot (`pool.query(SCHEMA)`, 5265). Não há versionamento de migrations. Todo `id` é `uuid PRIMARY KEY DEFAULT gen_random_uuid()` e todo `criado_em` é `timestamptz NOT NULL DEFAULT now()`; as tabelas abaixo omitem os dois. Colunas marcadas **(ALTER n)** foram acrescentadas depois, na linha n.

### 1.1 Núcleo da clínica

**clinicas** (22–28): é o próprio tenant.
- `nome text NOT NULL`; `cnpj`, `telefone`, `email`, `endereco`, `horario`, `resp_tecnico` text.
- `perfil jsonb NOT NULL DEFAULT '{}'`. Chaves usadas: `titulo`, `bio`, `especialidades`, `faixa_preco`, `visivel`, `agenda_online` (`app/configuracoes.html:349-350`).
- Status: `ativa bool NOT NULL DEFAULT true` **(ALTER 164)**; `excluida_em timestamptz` **(ALTER 240)**.
- Assinatura: `plano_social bool NOT NULL DEFAULT false` **(165)**; `stripe_customer_id text` **(166)**; `stripe_subscription_id text` **(167)**; `assinatura_status text NOT NULL DEFAULT 'gratuito'` **(168)**, com valores `gratuito`, `active`, `trialing`, `past_due` e `cancelado`; `licencas int NOT NULL DEFAULT 0` **(169)**; `assinatura_fim timestamptz` **(170)**; `plano_cursos bool NOT NULL DEFAULT false` **(368)**.
- Domínio: `dominio text` **(171)**; `dominio_status text NOT NULL DEFAULT 'nenhum'` **(172)**, com valores `nenhum`, `pendente` e `ativo`; `dominio_verificado_em timestamptz` **(173)**.
- Página pública: `slug text` **(208)**; `logo bytea`, `logo_mime text` **(211-212)**.
- Índices: `clinicas_dominio_uk` UNIQUE `(lower(dominio)) WHERE dominio IS NOT NULL` (174); `clinicas_slug_uk` UNIQUE `(slug) WHERE slug IS NOT NULL` (214).

**usuarios** (29–37): login da clínica e do superadmin.
- `clinica_id uuid REFERENCES clinicas ON DELETE CASCADE`. O NOT NULL foi removido em 163; o valor é nulo para o superadmin.
- `nome NOT NULL`.
- `email text NOT NULL UNIQUE`. A unicidade diferencia maiúsculas; o código grava em minúsculas.
- `senha_hash NOT NULL`. Quem nasce pelo Google recebe o hash de uma senha aleatória (1273).
- `perfil text NOT NULL DEFAULT 'gestor'`. Valores na prática: `gestor`, `recepcao`, `fisio`, `superadmin`. O texto é livre, sem CHECK.
- `fisio_id uuid`, **sem FK**; `ultimo_acesso timestamptz`.
- Colunas novas: `superadmin bool NOT NULL DEFAULT false` **(162)**; `email_verificado bool NOT NULL DEFAULT false` **(175)**; `token_verificacao text` **(176)**; `token_expira timestamptz` **(177)**; `verificado_em timestamptz` **(178)**; `google_id text` **(281)**.
- Índices: `usuarios_token_idx (token_verificacao) WHERE token_verificacao IS NOT NULL` (179); `usuarios_google_uk` UNIQUE `(google_id) WHERE google_id IS NOT NULL` (282).

**fisios** (38–44): a ficha do profissional em uma clínica.
- `clinica_id NOT NULL REFERENCES clinicas ON DELETE CASCADE`.
- `nome NOT NULL`; `crefito`, `esp` text.
- `cor text NOT NULL DEFAULT '#0DA189'`; `comissao numeric NOT NULL DEFAULT 40` (em %); `ativo bool NOT NULL DEFAULT true`.
- Colunas novas: `slug` **(213)**; `publico bool NOT NULL DEFAULT false` **(222)**; `especialidades text` (CSV) **(223)**; `domiciliar bool NOT NULL DEFAULT false` **(224)**; `bairro` **(225)**; `cidade` **(226)** no formato "Cidade/UF" do IBGE; `lat numeric` **(227)**; `lng numeric` **(228)**; `preco text` (legado) **(229)**; `bio` **(230)**; `whatsapp` **(231)**; `tratamentos` (CSV) **(232)**; `regioes` **(233)**; `instagram` **(234)**; `foto bytea`, `foto_mime` **(236-237)**; `excluido_em timestamptz` **(239)**; `valor_consulta numeric` **(248)**; `pessoa_id uuid NOT NULL DEFAULT gen_random_uuid()` **(266)**.
- Índices: `fisios_slug_uk` UNIQUE `(slug) WHERE slug IS NOT NULL` (215); `fisios_pessoa_idx (pessoa_id)` (267); `fisios_pessoa_clinica_uniq` UNIQUE `(pessoa_id, clinica_id) WHERE excluido_em IS NULL` (268).
- `pessoa_id` liga as fichas da mesma pessoa em clínicas diferentes.

**pacientes** (45–55):
- `clinica_id NOT NULL` com CASCADE; `nome NOT NULL`; `nascimento date`; `cpf`, `telefone`, `email` text, sem validação nem unicidade.
- `convenio text DEFAULT 'Particular'`: guarda o nome, sem FK para `convenios`.
- `queixa`, `obs`.
- `fisio_id REFERENCES fisios ON DELETE SET NULL`.
- `status text NOT NULL DEFAULT 'avaliacao'`, com valores `avaliacao`, `tratamento`, `alta` e `inativo`.
- `pacote_nome text`: guarda o nome do pacote, sem FK.
- `sessoes_total int NOT NULL DEFAULT 0`; `sessoes_feitas int NOT NULL DEFAULT 0`.
- `avaliacao jsonb NOT NULL DEFAULT '{}'`: legado, migrado para `tratamentos`.
- Colunas novas: `conta_id REFERENCES contas ON DELETE SET NULL` **(190)**; `endereco`, `sexo` **(209-210)**.

**leads** (56–65):
- `clinica_id NOT NULL` com CASCADE; `nome NOT NULL`; `telefone`, `origem`, `interesse`, `obs`. Leads que vêm do site entram com origem `'Site PerFisio'`.
- `valor numeric NOT NULL DEFAULT 0`.
- `fisio_id` com SET NULL.
- `col text NOT NULL DEFAULT 'novo'`, com valores `novo`, `contato`, `avaliacao`, `proposta` e `convertido` (`app/crm.html:56-62`).
- `atualizado_em timestamptz NOT NULL DEFAULT now()`.

**sessoes** (66–75):
- `clinica_id NOT NULL` com CASCADE.
- `paciente_id REFERENCES pacientes ON DELETE CASCADE`, nulo para bloqueio de horário ou turma.
- `fisio_id` com SET NULL; `titulo`.
- `tipo text NOT NULL DEFAULT 'Sessão de tratamento'`. O front oferece: Sessão de tratamento, Avaliação inicial, Reavaliação, Pilates (turma), Domiciliar.
- `data date NOT NULL`; `hora text NOT NULL` no formato "HH:MM".
- `duracao text DEFAULT '50 min'`. O front oferece 50 min, 30 min e 1h; o servidor interpreta com `duracaoEmMin`, 812–816.
- `obs`.
- `status text NOT NULL DEFAULT 'agendada'`, com valores `agendada`, `realizada`, `falta` e `cancelada`.
- Colunas novas: `tratamento_id REFERENCES tratamentos ON DELETE SET NULL` **(217)**; `reserva text` **(235)**, o código público PF-XXXXXX.
- Não há índice em `(clinica_id, data)`, `fisio_id` nem `reserva`.

**tratamentos**, as "ocorrências" (148–160):
- `clinica_id NOT NULL` com CASCADE; `paciente_id NOT NULL` com CASCADE.
- `titulo NOT NULL`.
- `regiao`, com valores `cervical`, `ombro`, `cotovelo`, `punho`, `coluna`, `lombar`, `quadril`, `joelho`, `tornozelo`, `neuro`, `respiratorio` e `outro` (`assets/js/bodymap.js`).
- `fisio_id` com SET NULL.
- `status NOT NULL DEFAULT 'ativo'`, com valores `ativo` e `concluido`.
- `inicio date NOT NULL DEFAULT CURRENT_DATE`; `alta date`.
- `avaliacao jsonb NOT NULL DEFAULT '{}'`, com as chaves `diag_clinico`, `diag_fisio`, `queixa`, `hma`, `hmp`, `exame`, `sinais_vitais`, `observacoes` e `conduta` (`app/prontuarios.html:682-685`).
- Coluna nova: `descricao` **(218)**.

**evolucoes** (76–84):
- `clinica_id NOT NULL` com CASCADE; `paciente_id NOT NULL` com CASCADE; `fisio_id` com SET NULL.
- `data date NOT NULL DEFAULT CURRENT_DATE`.
- `s`, `o`, `a`, `p` text (SOAP); `eva int`, sem CHECK de faixa.
- Colunas novas: `tratamento_id` com SET NULL **(216)**; `sessao_id REFERENCES sessoes ON DELETE SET NULL` **(220)**.

**anexos** (106–113):
- `clinica_id NOT NULL` com CASCADE; `paciente_id NOT NULL` com CASCADE.
- `nome NOT NULL`; `mime NOT NULL`; `tamanho int NOT NULL DEFAULT 0`; `dados bytea NOT NULL`.
- Coluna nova: `tratamento_id` com SET NULL **(219)**.

**pacotes** (85–91):
- `clinica_id NOT NULL` com CASCADE; `nome NOT NULL`; `descricao`.
- `valor numeric NOT NULL DEFAULT 0`; `sessoes int NOT NULL DEFAULT 1`.
- `tipo text DEFAULT 'pacote'`, com valores `pacote`, `avulsa` e `mensal`.

**pagamentos** (92–99):
- `clinica_id NOT NULL` com CASCADE; `paciente_id` com SET NULL.
- `descricao`; `forma`, com valores Pix, Cartão de crédito, Cartão de débito, Dinheiro, Boleto e Repasse convênio.
- `vencimento date`; `valor numeric NOT NULL DEFAULT 0`.
- `status NOT NULL DEFAULT 'aberto'`, com valores `aberto`, `pago` e `agendado`.

**convenios** (100–105):
- `clinica_id NOT NULL` com CASCADE; `nome NOT NULL`.
- `valor_sessao numeric NOT NULL DEFAULT 0`: nenhum cálculo usa essa coluna.
- `ativo bool NOT NULL DEFAULT true`.

**despesas** (135–147):
- `clinica_id NOT NULL` com CASCADE; `descricao NOT NULL`.
- `categoria NOT NULL DEFAULT 'operacional'`, com valores `comissao`, `aluguel`, `material`, `equipamento`, `salario`, `imposto`, `marketing`, `operacional` e `outro`.
- `fisio_id` com SET NULL; `competencia text` no formato "YYYY-MM".
- `valor numeric NOT NULL DEFAULT 0`; `vencimento date`.
- `status NOT NULL DEFAULT 'aberto'`, com valores `aberto` e `pago`; `obs`.
- Não há UNIQUE para a comissão do mês (ver R16).

**campanhas** (114–121):
- `clinica_id NOT NULL` com CASCADE; `assunto NOT NULL`; `corpo NOT NULL`.
- `filtro DEFAULT 'todos'`, que pode ser `todos` ou um status de paciente.
- `total`, `enviados`, `falhas` int `NOT NULL DEFAULT 0`.
- `status NOT NULL DEFAULT 'simulada'`, com valores `simulada` e `enviada`.

**notificacoes** (285–296):
- `clinica_id NOT NULL` com CASCADE.
- `fisio_id REFERENCES fisios ON DELETE CASCADE`. Nulo significa aviso da clínica; preenchido, só aquele profissional vê.
- `tipo NOT NULL DEFAULT 'info'`, com valores `info`, `agenda`, `cancelamento`, `lead` e `avaliacao`.
- `titulo NOT NULL`, cortado em 140 caracteres no código; `texto`, cortado em 400; `link`, cortado em 160.
- `lida bool NOT NULL DEFAULT false`.
- Índice `notificacoes_clinica_idx (clinica_id, criado_em DESC)` (296).

**posts_sociais** (297–309):
- `clinica_id NOT NULL` com CASCADE; `titulo`; `legenda NOT NULL`.
- `plataforma NOT NULL DEFAULT 'instagram'`; `data_prevista date`.
- `imagem bytea`, `imagem_mime`; `cor NOT NULL DEFAULT '#0DA189'`.
- `status NOT NULL DEFAULT 'pendente'`, com valores `pendente`, `aprovado` e `ajustes`; `comentario`.

**fisio_fotos**, a galeria (310–316):
- `clinica_id NOT NULL` com CASCADE; `fisio_id NOT NULL` com CASCADE.
- `nome`; `mime NOT NULL`; `dados bytea NOT NULL`.

**fisio_slugs_antigos** (242–246): `slug text PRIMARY KEY`; `fisio_id NOT NULL REFERENCES fisios ON DELETE CASCADE`; `criado_em`.

**fisio_pacotes** (251–256): `fisio_id` com CASCADE; `pacote_id` com CASCADE; `ativo bool NOT NULL`; `PRIMARY KEY (fisio_id, pacote_id)`. Sem linha, vale o padrão: pacote e mensal ligados, avulsa desligada.

**convites_clinica** (269–279):
- `clinica_id NOT NULL` com CASCADE.
- `pessoa_id uuid NOT NULL`, **sem FK**: não existe tabela de pessoa.
- `email NOT NULL`; `convidado_por REFERENCES usuarios ON DELETE SET NULL`.
- `status NOT NULL DEFAULT 'pendente'`, com valores `pendente`, `aceito`, `recusado` e `cancelado`; `respondido_em`.
- Índice `convites_pendente_uniq` UNIQUE `(clinica_id, pessoa_id) WHERE status='pendente'` (279).

### 1.2 Tabelas globais (sem clínica)

**contas**, os pacientes do site (181–189):
- `nome NOT NULL`; `email NOT NULL UNIQUE`.
- `senha_hash`, com o NOT NULL removido em **192** para contas criadas pelo Google.
- `telefone`; `ultimo_acesso`.
- Colunas novas: `google_id` **(193)**; `foto_url` **(194)**.
- Índice `contas_google_uk` UNIQUE parcial (195).
- O e-mail nunca é verificado.

**avaliacoes** (198–207):
- `fisio_id NOT NULL REFERENCES fisios ON DELETE CASCADE`; `conta_id NOT NULL REFERENCES contas ON DELETE CASCADE`.
- `nota int NOT NULL CHECK (nota BETWEEN 1 AND 5)`; `comentario`; `atualizado_em`.
- Índice `avaliacoes_fisio_conta_uk` UNIQUE `(fisio_id, conta_id)` (207).
- O tenant é indireto, pelo profissional.

**posts**, o blog (122–134):
- `slug NOT NULL UNIQUE`; `titulo NOT NULL`; `resumo`; `conteudo NOT NULL`.
- `categoria NOT NULL DEFAULT 'Gestão'`; `emoji DEFAULT '📄'`; `autor DEFAULT 'Equipe PerFisio'`.
- `publicado bool NOT NULL DEFAULT true`; `publicado_em date NOT NULL DEFAULT CURRENT_DATE`.
- Nenhuma tela usa essa tabela: o blog público vem do array `POSTS` (4684).

### 1.3 Tabelas de outros módulos criadas aqui

As rotas destes módulos estão na parte 2.

**produtos** (319–337), catálogo global:
- `slug UNIQUE`; `nome NOT NULL`; `categoria NOT NULL DEFAULT 'Geral'`; `marca`; `resumo`; `descricao`.
- `especificacoes jsonb NOT NULL DEFAULT '[]'`.
- `preco numeric(10,2) NOT NULL DEFAULT 0`; `preco_de numeric(10,2)`; `estoque int NOT NULL DEFAULT 0`.
- `icone NOT NULL DEFAULT 'caixa'`; `cor NOT NULL DEFAULT '#0DA189'`.
- `destaque`, `ativo` e `teste` bool `NOT NULL`, com padrão `false`, `true` e `false`.

**pedidos** (338–355):
- `codigo NOT NULL UNIQUE`.
- `clinica_id` e `usuario_id`, ambos `ON DELETE SET NULL`.
- `nome NOT NULL`; `email NOT NULL`; `telefone`, `cep`, `endereco`, `cidade`, `obs`.
- `profissional bool NOT NULL DEFAULT false`; `desconto_pct numeric(5,2)`.
- `subtotal`, `desconto`, `frete`, `total` em `numeric(10,2) NOT NULL DEFAULT 0`.
- `status NOT NULL DEFAULT 'novo'`; `pagamento`.
- Índice `(clinica_id, criado_em DESC)` (355).

**pedido_itens** (356–364):
- `pedido_id NOT NULL` com CASCADE; `produto_id` com SET NULL.
- `nome NOT NULL`; `qtd int NOT NULL DEFAULT 1`; `preco numeric(10,2)`.
- Índice `(pedido_id)`.

**cursos** (369–386):
- `clinica_id NOT NULL` com CASCADE; `fisio_id` com SET NULL; `slug UNIQUE`; `titulo NOT NULL`.
- `resumo`, `descricao`, `publico`, `carga_horaria`.
- `modalidade NOT NULL DEFAULT 'presencial'`; `local`, `cidade`, `link_online`.
- `preco numeric(10,2)`; `vagas int NOT NULL DEFAULT 0`, onde 0 significa sem limite.
- `cor`, `icone`.
- `publicado bool DEFAULT false`; `inscricoes_abertas bool DEFAULT true`.
- Índice `(clinica_id, criado_em DESC)`.

**curso_encontros** (387–393):
- `curso_id NOT NULL` com CASCADE; `titulo`; `data date NOT NULL`; `inicio`, `fim` text; `ordem int DEFAULT 1`.
- Índice `(curso_id, data, ordem)`.

**inscricoes** (394–406):
- `curso_id NOT NULL` com CASCADE; `conta_id` com SET NULL; `codigo NOT NULL UNIQUE`.
- `nome`, `email NOT NULL`, `telefone`, `crefito`, `obs`.
- `valor numeric(10,2)`.
- `status DEFAULT 'pendente'`, com valores `pendente`, `confirmada` e `cancelada`; `pagamento`.
- Índice UNIQUE `(curso_id, lower(email)) WHERE status <> 'cancelada'`.

**presencas** (407–415):
- `encontro_id` e `inscricao_id`, ambos com CASCADE.
- `confirmada bool`, a resposta do aluno; `presente bool`, a chamada.
- `atualizado_em`; `UNIQUE (encontro_id, inscricao_id)`.

**vagas** (419–441):
- `clinica_id NOT NULL` com CASCADE; `slug UNIQUE`; `titulo NOT NULL`.
- `tipo DEFAULT 'clt'`; `resumo`, `descricao`, `requisitos`, `beneficios`, `especialidade`.
- `modalidade DEFAULT 'presencial'`; `local`, `cidade`, `bairro`, `jornada`.
- `salario_min` e `salario_max` em `numeric(10,2)`; `salario_periodo DEFAULT 'mes'`; `salario_combinar bool`.
- `posicoes int DEFAULT 1`; `empresa`, `contato_email`, `contato_whatsapp`, `link_externo`.
- `expira_em date`; `publicado bool`; `aberta bool`.
- Índice `(clinica_id, criado_em DESC)`.

**candidaturas** (442–455):
- `vaga_id NOT NULL` com CASCADE; `fisio_id` e `conta_id` com SET NULL; `codigo NOT NULL UNIQUE`.
- `nome`, `email NOT NULL`, `telefone`, `crefito`, `cidade`, `perfil_url`, `mensagem`.
- `status DEFAULT 'nova'`; `visto_em`.
- UNIQUE `(vaga_id, lower(email))`; índice `(vaga_id, criado_em DESC)`.

**demos** (457–466), global:
- `codigo UNIQUE`; `nome`, `email NOT NULL`, `whatsapp`, `crefito`, `cidade`, `interesse`, `obs`.
- `data date NOT NULL`; `hora text NOT NULL`; `origem`.
- `status DEFAULT 'marcada'`.
- UNIQUE `(data, hora) WHERE status <> 'cancelada'`.

### 1.4 Migrações de dados que rodam no boot (5262–5272)

| Rotina | Linhas | O que faz |
|---|---|---|
| bloco `DO $$` | 258–263 | Converte o `fisios.preco` antigo (texto "R$ 1.234,56") em `valor_consulta` numérico, só onde ainda é nulo. |
| `migrarTratamentos()` | 507–527 | Cria um tratamento "inicial" para paciente com avaliação ou evolução e sem tratamento. Liga evoluções sem tratamento ao tratamento do paciente. Liga sessões sem tratamento quando o paciente tem exatamente um. Marca `plano_social=true` em clínica que já tem `posts_sociais`. |
| `preencherSlugs()` | 492–498 | Gera slug para clínica ou profissional que não tem. Também roda depois de cada cadastro. |
| `grandfatherVerificacao()` | 501–505 | Usuário criado antes de 2026-08-27 sem token conta como verificado. |
| `seedSuperadmin()` | 5245–5258 | Cria ou atualiza o superadmin a partir de `SUPERADMIN_EMAIL`/`SUPERADMIN_PASSWORD`, sincronizando a senha a cada boot. |
| `seedLoja()` | 2640 | Parte 2. |

### 1.5 Escopo por clínica (base do RLS)

Colunas que definem o tenant:

| Situação | Tabelas | Coluna de tenant |
|---|---|---|
| Tenant direto | `fisios`, `pacientes`, `leads`, `sessoes`, `evolucoes`, `pacotes`, `pagamentos`, `convenios`, `anexos`, `campanhas`, `despesas`, `tratamentos`, `notificacoes`, `posts_sociais`, `fisio_fotos`, `convites_clinica`, `cursos`, `vagas` | `clinica_id NOT NULL` |
| Tenant nulo possível | `usuarios` | `clinica_id`, nulo para o superadmin |
| Tenant nulo possível | `pedidos` | `clinica_id` (SET NULL) |
| Tenant indireto | `avaliacoes`, `fisio_slugs_antigos`, `fisio_pacotes` | via `fisio_id` |
| Tenant indireto | `curso_encontros` | via `curso_id` |
| Tenant indireto | `inscricoes` | via `curso_id` |
| Tenant indireto | `presencas` | via `encontro_id` e `inscricao_id` |
| Tenant indireto | `candidaturas` | via `vaga_id` |
| Tenant indireto | `pedido_itens` | via `pedido_id` |
| Globais | `contas`, `posts`, `produtos`, `demos` | — |

Hoje o filtro por clínica é sempre `WHERE clinica_id = req.auth.cid`, escrito à mão em cada rota. As leituras abaixo **cruzam clínicas de propósito** e vão precisar de política própria ou de função `SECURITY DEFINER` no RLS:

| Leitura entre clínicas | Linhas |
|---|---|
| Vínculos da pessoa: fichas com o mesmo `pessoa_id` | `vinculoNaClinica` 782, `vinculosDaPessoa` 791 |
| Conflito de agenda: lê `sessoes` das outras clínicas da pessoa | `choqueNaAgenda` 818 |
| Horários ocupados em outras clínicas | `/api/sessoes/ocupadas` 3808 |
| Agenda pública: horários de todas as clínicas | 4316 |
| Profissional abrindo a clínica B com `X-Clinica`/`?c=` | 802–807, 905–910 |
| Convites: o convidado (clínica A) lê o convite da clínica B | 1822, 1841 |
| Colunas da Equipe: outras clínicas, onde está o perfil, login de fora | `vinculoFisioSQL` 840–846 |
| Exclusão de ficha: move perfil e login para a ficha "herdeira" em outra clínica | 1691–1711 |
| Conta de paciente: sessões dela em todas as clínicas | `/api/conta/agendamentos` 1144 |
| Selo "paciente" nas avaliações | 1086 |
| Login, cadastro, verificação de e-mail e webhook da Stripe: sem tenant | — |
| Superadmin: tudo | — |
| Diretório público: só linhas públicas | — |

### 1.6 Observações de esquema para o novo backend

- `usuarios.fisio_id` não tem FK (34), e `convites_clinica.pessoa_id` não referencia nada (272). "Pessoa" é um conceito sem tabela.
- Vínculos feitos por nome em vez de FK:
  - `pacientes.pacote_nome` → `pacotes.nome`; a comissão faz JOIN por nome, em 2035.
  - `pacientes.convenio` → `convenios.nome`.
- Status, perfis e categorias são `text` sem CHECK.
- `hora`, `duracao` e `competencia` são texto.
- Dinheiro é `numeric` sem escala no núcleo; só loja e cursos usam `numeric(10,2)`.
- Faltam índices em `clinica_id`, nas FKs (`paciente_id`, `fisio_id`, `tratamento_id`) e em `sessoes(data)`/`sessoes(reserva)`. Só existem os índices listados acima. Com RLS isso vira varredura sequencial.
- Arquivos ficam em `bytea` dentro do banco: `anexos.dados`, `fisios.foto`, `clinicas.logo`, `fisio_fotos.dados`, `posts_sociais.imagem`.
- `sessoes.paciente_id` usa `ON DELETE CASCADE`: apagar o paciente apaga o histórico de sessões. O mesmo vale para evoluções, anexos e tratamentos.
- Os e-mails únicos diferenciam maiúsculas (`usuarios.email`, `contas.email`). Use `citext` ou um índice em `lower()`.

---

## 2. Autenticação e papéis

### 2.1 Tokens

| Token | Emissão | Claims | Validade | Uso |
|---|---|---|---|---|
| Usuário da clínica e superadmin | `sign` (742) | `{ uid, cid, sa }`, onde `cid = usuarios.clinica_id` e `sa = usuarios.superadmin` | 30 dias | Header `Authorization: Bearer`, guardado em `localStorage.pf_token` (`assets/js/api.js`). |
| Conta de paciente | `assinarConta` (967) | `{ conta, tipo: 'conta' }` | 90 dias | `localStorage.pf_conta_token` (`assets/js/conta.js`). |

- Ambos são HS256 com `JWT_SECRET`. Sem a variável, o segredo é `'perfisio-dev-secret'`; em produção o servidor só avisa no log (10–12).
- Não há refresh, logout no servidor nem lista de revogação.

### 2.2 Onde o token é lido

- **Header `Authorization: Bearer`**: lido em `auth()` (951), `authConta()` (969) e no middleware de perfil (894).
- **`?t=<jwt>` na URL**: aceito pelo middleware (895) e por duas rotas que validam o token por conta própria:
  - `GET /api/anexos/:id/arquivo` (1897–1902);
  - `GET /api/social/:id/imagem` (2169–2175).
  
  `auth()` **não** aceita `?t=`.
- **Contexto de clínica**: header `X-Clinica: <clinica_id>` (que `api.js` envia sempre que `pf_clinica` está definido) ou `?c=` (para `<img>`). Ver `contextoPedido` (802–807).

### 2.3 O que acontece em cada `/api/*` (middleware 890–949)

1. As rotas `/api/public/*`, `/api/conta/*` e `/api/auth/*` passam direto (893). O webhook da Stripe é registrado antes do middleware (696).
2. Sem token, ou com token inválido, a requisição segue. Quem barra é o `auth()` da rota.
3. Token de superadmin (`p.sa`) ou sem `uid`, como o de conta de paciente, segue sem nenhuma checagem (899).
4. O servidor carrega `perfilDoUsuario(uid)` (849–866), com cache de 30 s em memória. O resultado traz `perfil`, `fisio_id`, `clinica_id`, ficha excluída e clínica excluída.
5. Se `usuarios.clinica_id` mudou depois da emissão do token, vale o banco: `req.cidReal` (902).
6. Se o pedido traz `X-Clinica`/`?c=` diferente da clínica de origem, a pessoa precisa ter ficha viva naquela clínica (`vinculoNaClinica`); se não tiver, recebe **403** `codigo: 'sem_vinculo'` (904). Ali ela é **sempre `fisio`**, com a ficha de lá (905–910).
7. Clínica excluída (`excluida_em`) recebe **401** (912). Clínica só desativada (`ativa=false`) **não** é barrada.
8. Perfil diferente de `'fisio'` segue sem restrição (913). Isso vale para gestor, recepção, qualquer outro texto e também para usuário apagado, cujo perfil volta `null` (ver R1).
9. Perfil `fisio` com ficha excluída recebe **401** (915). Fora isso, só passa o que estiver em `REGRAS_FISIO` (seção 2.5); o resto recebe **403**.

Funções de guarda usadas nas rotas:
- **`auth()`** (951–964): exige Bearer válido e recusa token `tipo:'conta'` (403). Monta `req.auth = {uid, cid, sa}`, trocando `cid` pelo do contexto ou por `cidReal`.
- **`authConta()`** (969–978): exige token `tipo:'conta'` e define `req.conta`.
- **`superauth()`** (3867–3872): é `auth()` mais `req.auth.sa === true`. O `sa` vem do token e não é conferido no banco.
- **`gestor()`** (2332–2336): exige `usuarios.perfil === 'gestor'` no banco. Só é usada em 7 rotas: `PUT`/`DELETE /api/dominio` e `/api/billing/checkout`, `portal`, `licencas`, `social` e `cursos`.

### 2.4 Papéis

| Papel | Origem | O que pode |
|---|---|---|
| Visitante | — | Rotas `/api/public/*`, cadastro e login. |
| Conta de paciente | tabela `contas` | `/api/conta/*`, avaliações (1104–1141), `POST /api/public/agendar`. Na parte 2: cursos e candidaturas da conta. Não acessa o sistema da clínica: `auth()` devolve 403. |
| `gestor` | `usuarios.perfil` | Tudo da própria clínica, inclusive assinatura e domínio. |
| `recepcao` | `usuarios.perfil` | O mesmo que o gestor, menos as 7 rotas protegidas por `gestor()`. Pode criar outro gestor e trocar a senha do gestor (R4). O menu do front é o mesmo do gestor (`assets/js/sidebar.js:22-44`). |
| Qualquer outro texto em `perfil` | `POST /api/usuarios` aceita perfil livre (1400) | O mesmo que a recepção. |
| `fisio` | `usuarios.perfil` | Só a própria agenda (leitura e criação no próprio nome) e o prontuário dos pacientes dele (seção 2.5). No front vê agenda, prontuários e loja (`sidebar.js:16-18`). |
| Profissional em outra clínica | ficha com o mesmo `pessoa_id` + `X-Clinica` | Sempre `fisio` naquela clínica, seja qual for o perfil na clínica de origem (905–910). |
| `superadmin` | `usuarios.superadmin = true`, claim `sa`; criado por variável de ambiente no boot | Rotas `superauth` (`/api/admin/*`). Nas rotas da clínica opera com o próprio `clinica_id`, nulo, e por isso não vê dados. |

"Paciente dele" é o paciente com `pacientes.fisio_id` igual ao do profissional **ou** que já teve sessão com ele (`filtroPacienteDoFisio`, 872–873).

### 2.5 O que o perfil `fisio` pode fazer (`REGRAS_FISIO`, 749–775)

| Método e rota | Restrição aplicada |
|---|---|
| GET `/api/me`, `/api/clinica`, `/api/fisios`, `/api/pacotes`, `/api/convenios` | Nenhuma (a lista da equipe inclui a comissão dos colegas). |
| GET `/api/sessoes`, `/api/sessoes/ocupadas` | `req.query.fisio_id` é forçado para a ficha dele (926). |
| GET `/api/pacientes`, `/api/tratamentos`, `/api/evolucoes` | `req.escopoFisio`: o CRUD genérico filtra pelos pacientes dele (927, 3747–3753). |
| GET `/api/anexos` | `?paciente_id` precisa ser paciente dele. |
| GET `/api/anexos/:id/arquivo` | O anexo precisa ser de paciente dele. |
| POST `/api/evolucoes`, `/api/anexos`, `/api/tratamentos` | `body.paciente_id` precisa ser dele. `tratamento_id` e `sessao_id` não são checados. |
| POST `/api/pacientes` | `body.fisio_id` é forçado para a ficha dele (931). |
| POST `/api/sessoes` | `fisio_id` forçado; o paciente é opcional (bloqueio de horário), mas se vier precisa ser dele. |
| GET `/api/fisios/slug-disponivel`; PUT `/api/fisios/:id/slug` | No PUT, `:id` precisa ser a própria ficha (940). |
| PUT `/api/evolucoes/:id`, `/api/tratamentos/:id` | A linha precisa ser de paciente dele. O body pode trocar `paciente_id` para outro paciente da clínica (R13). |
| PUT `/api/pacientes/:id` | O paciente precisa ser dele; o servidor remove `fisio_id`, `pacote_nome`, `sessoes_total` e `sessoes_feitas` do body (928–929). |
| DELETE `/api/evolucoes/:id`, `/api/anexos/:id` | A linha precisa ser de paciente dele. |
| GET `/api/notificacoes`; POST `/api/notificacoes/lidas` | Filtrado por `fisio_id` dentro da rota (1741–1746). |
| GET `/api/loja/resumo`, `/api/loja/pedidos`; POST `/api/loja/pedidos` | Parte 2. |
| GET `/api/convites`; POST `/api/convites/:id/aceitar\|recusar` | Nenhuma. |

Todo o resto recebe 403: PATCH de status de sessão, PUT ou DELETE de sessão, financeiro, CRM, marketing, equipe e configurações.

**Furo:** a checagem compara `req.path` com `'/api/'` e com regexes em minúsculas, mas o roteamento do Express é case-insensitive. Pedir `/API/...` pula o middleware inteiro (R0).

### 2.6 Fluxos de entrada

**Cadastro do profissional ou clínica** (`POST /api/auth/register`, 1192–1224). Em uma transação, cria:
- a clínica, com nome e e-mail;
- a ficha `fisios`, com cor `#0DA189`;
- o usuário `gestor` amarrado à ficha;
- os 5 pacotes de exemplo (`seedClinica`).

Depois do COMMIT gera os slugs, cria o token de verificação de e-mail e manda o e-mail. A resposta já traz o token de sessão: a conta entra sem verificar.

**Login** (`POST /api/auth/login`, 1330–1344). Compara a senha com bcrypt. Recusa com 403 clínica desativada (exceto superadmin) e ficha de fisio excluída. Atualiza `ultimo_acesso` sem esperar a resposta.

**Google (profissional)** (`POST /api/auth/google`, 1228–1283).
- Valida o ID token em `https://oauth2.googleapis.com/tokeninfo`, conferindo `aud === GOOGLE_CLIENT_ID` e `email_verified`.
- Procura por `google_id` **ou e-mail**. Se acha, entra, grava `google_id`, marca o e-mail como verificado e responde `novo:false`. Isso vale também para a conta de superadmin.
- Se não acha, cria clínica, ficha e gestor verificados, como no cadastro, e responde `novo:true`.
- Não checa se a ficha de fisio foi excluída (o login por senha checa em 1338).

**Conta de paciente**:
- registrar, login, me e google (982–1048), com a mesma ideia: o Google liga pelo e-mail;
- sem verificação de e-mail e sem recuperação de senha.

**Verificação de e-mail**:
- `criarEnvioVerificacao` (1178–1189) gera um token de 32 bytes hex, válido por 48 h, salvo **em texto puro**.
- O link é `{APP_URL ou host da requisição}/verificar-email?t=…`. Sem SMTP, o link vai para o log.
- `GET /verificar-email` (1286) consome o token e serve a página com `window.__PF = {estado}`, onde o estado é `ok`, `expirado` ou `invalido`.
- Reenvio limitado a 1 por minuto por uid, num `Map` em memória (1316–1328).
- A verificação **não bloqueia nada**: o front só mostra uma faixa (`sidebar.js:246-262`).
- Usuários criados pelo gestor ou por convite nascem verificados (1406, 1464, 1472).

**Não existem**: "esqueci a senha", troca de senha pelo próprio usuário, rate limit nem captcha.

### 2.7 Impersonação (superadmin entra como a clínica)

`POST /api/admin/clinicas/:id/impersonar` (4070–4082):
- escolhe o primeiro usuário da clínica, dando preferência ao `gestor`;
- recusa clínica excluída ou desativada;
- devolve `sign(u)`, um token **normal de gestor** de 30 dias, com `sa:false`.

O painel guarda o próprio token em `localStorage.pf_admin_token` e troca a sessão (`admin/index.html:832-837`). O `sidebar.js` mostra uma faixa para voltar (267–280).

O token impersonado não tem marca própria, não há registro de auditoria e não há expiração curta.

### 2.8 Profissional em várias clínicas

- Cada clínica tem a própria ficha `fisios`, e as fichas compartilham `pessoa_id`. O login é um só (`usuarios.clinica_id` aponta a clínica de origem).
- `GET /api/me` devolve `vinculos[]`, e o front troca a clínica em uso com `PF.setClinica` (`sidebar.js:202-212`), que passa a enviar `X-Clinica`.
- A agenda do fisio soma as clínicas chamando a mesma rota uma vez por clínica (`app/agenda.html:237-243`).
- O perfil público é um só e fica na ficha **mais antiga** (`FICHA_DO_PERFIL`, 833–838). Fichas de outras clínicas não podem ficar com `publico=true` (3779, 4028).

---

## 3. Rotas

Legenda de **Quem**:
- **púb.**: sem login.
- **conta**: `authConta`.
- **clín.**: `auth()`, qualquer perfil que não seja fisio.
- **+fisio**: também liberado ao fisio pela `REGRAS_FISIO`.
- **gestor**: `gestor()`.
- **SA**: `superauth`.

Erros não tratados caem no handler global (5235): 400 "Dados inválidos na requisição" para os códigos pg `22P02`/`22007`/`22008` ou JSON malformado; 500 para o resto. O body JSON aceita até 12 MB (734). Toda resposta em `/api/` leva `X-Robots-Tag: noindex`, exceto rotas de foto, logo, galeria, imagem e capa (737–740).

### 3.1 Conta do paciente e avaliações

| Rota (linha) | Quem | Entrada e validação | Banco | Resposta | Efeitos e códigos |
|---|---|---|---|---|---|
| POST `/api/conta/registrar` (982) | púb. | `nome`, `email`, `telefone`, `senha`; obrigatórios nome, e-mail e senha; senha ≥6; regex de e-mail; e-mail em minúsculas | INSERT `contas` | `{token, conta:{id,nome,email,telefone}}` | 400; 409 se o e-mail já existe; 500 |
| POST `/api/conta/login` (1000) | púb. | `email`, `senha` | SELECT `contas`; UPDATE `ultimo_acesso` | igual ao registrar | 400 para conta só Google; 401 |
| GET `/api/conta/me` (1012) | conta | — | SELECT `contas` | `{conta:{id,nome,email,telefone}}` | 404 |
| POST `/api/conta/google` (1019) | púb. | `credential` (ID token do Google) | tokeninfo; SELECT por `google_id` ou e-mail; UPDATE ou INSERT `contas` | `{token, conta}` | 503 sem `GOOGLE_CLIENT_ID`; 400; 401 para aud, e-mail não verificado ou token inválido; 500 |
| GET `/api/conta/agendamentos` (1144) | conta | — | `sessoes` ⋈ `pacientes.conta_id` ⋈ `fisios` ⋈ `clinicas`, data ≥ hoje−30 | `[{data,hora,tipo,status,reserva,fisio_nome,fisio_slug,clinica_nome}]` | Nenhuma tela chama |
| GET `/api/public/avaliacoes/:fisio` (1081) | púb. | `:fisio` = slug, uuid ou slug antigo (`acharFisioPublico` 4304) | `avaliacoes` ⋈ `contas`; selo `paciente` = existe sessão passada desta conta com o profissional | `{total, media (1 casa), distribuicao[{nota,total}], avaliacoes[{id,nota,comentario,criado_em,nome,foto_url,paciente,primeiro_nome}]}`, até 50 | 404. Devolve o **nome completo** do avaliador (R18) |
| GET `/api/avaliacoes/:fisio/minha` (1104) | conta | — | SELECT `avaliacoes` | `{id,nota,comentario}` ou `null` | 404 |
| POST `/api/avaliacoes` (1113) | conta | `fisio`, `nota` 1–5, `comentario` com trim e até 600 caracteres | UPSERT `avaliacoes` | `{id,nota,comentario}` | `notificar` com tipo `avaliacao` para o profissional; 400, 404. Não exige ter sido atendido |
| DELETE `/api/avaliacoes/:fisio` (1136) | conta | — | DELETE | `{ok:true}` | 404 |

### 3.2 Autenticação da clínica

| Rota (linha) | Quem | Entrada e validação | Banco | Resposta | Efeitos e códigos |
|---|---|---|---|---|---|
| POST `/api/auth/register` (1192) | púb. | `clinica`, `nome`, `email`, `senha` obrigatórios; `senha.length ≥ 6`; **sem regex de e-mail** | Transação: SELECT de e-mail duplicado; INSERT `clinicas`, `fisios`, `usuarios` (gestor) e 5 `pacotes`; depois `preencherSlugs()` | `{token, usuario:{id,clinica_id,nome,email,perfil,clinica_nome,email_verificado:false}, verificacao:{enviado,para}}` | E-mail de verificação; 400; 409; 500. Se o slug falha depois do COMMIT, a resposta é 500 com a conta já criada (R15) |
| POST `/api/auth/google` (1228) | púb. | `credential`; `clinica`, opcional, nome da clínica nova | Igual ao register, ou UPDATE `google_id`/`email_verificado` | `{novo, token, usuario:{id,clinica_id,nome,email,perfil,fisio_id,clinica_nome,superadmin,email_verificado}}` | 503, 400, 401, 403 para clínica desativada, 500 |
| GET `/verificar-email?t=` (1286) | púb. | token | UPDATE `usuarios` (verifica e limpa o token) | Página HTML `verificar-email.html` com `__PF.estado` | — |
| GET `/api/auth/verificacao` (1311) | clín. e fisio (o middleware não roda em `/api/auth/`) | — | SELECT `usuarios` | `{email,email_verificado,verificado_em,smtp}` | — |
| POST `/api/auth/reenviar-verificacao` (1317) | clín. e fisio | — | UPDATE do token | `{ok,enviado,para}` ou `{ok,jaVerificado}` | E-mail; 404; 429 em menos de 60 s |
| POST `/api/auth/login` (1330) | púb. | `email`, `senha` | SELECT `usuarios` ⋈ `clinicas`; SELECT `fisios.excluido_em` | `{token, usuario:{id,clinica_id,nome,email,perfil,fisio_id,clinica_nome,superadmin,email_verificado}}` | 401; 403 para clínica desativada ou fisio excluído |
| GET `/api/me` (1346) | clín. e fisio | — | `usuarios` ⋈ `clinicas`; `vinculosDaPessoa` | `{id,clinica_id,nome,email,perfil,fisio_id,superadmin,email_verificado,clinica_nome,clinica_origem,vinculos[{fisio_id,clinica_id,clinica_nome,cor,ativo}]}`. Com contexto: `clinica_id`, `clinica_nome`, `perfil='fisio'` e `fisio_id` da outra clínica | 401 se o usuário não existe |

### 3.3 Clínica e usuários

| Rota (linha) | Quem | Entrada e validação | Banco | Resposta | Efeitos e códigos |
|---|---|---|---|---|---|
| GET `/api/clinica` (1361) | clín. e fisio | — | SELECT `clinicas` (sem o bytea do logo) | `{id,nome,slug,cnpj,telefone,email,endereco,horario,resp_tecnico,perfil,ativa,plano_social,dominio,dominio_status,assinatura_status,licencas,criado_em,tem_logo}` | — |
| PUT `/api/clinica` (1368) | clín. | `nome`, `cnpj`, `telefone`, `email`, `endereco`, `horario`, `resp_tecnico`, `perfil` (objeto); **nenhuma validação** | UPDATE com `COALESCE`: `null` não limpa; `perfil` substitui o jsonb inteiro | igual ao GET | — |
| POST `/api/clinica/logo` (1934) | clín. | `dados` em base64; `mime` ∈ {jpeg, png, webp}; até 4 MB | UPDATE `logo`, `logo_mime` | `{ok}` | 400 |
| DELETE `/api/clinica/logo` (1943) | clín. | — | UPDATE para NULL | `{ok}` | — |
| GET `/api/public/clinica-logo/:id` (1948) | púb. | slug ou uuid; clínica ativa | SELECT `logo` | binário; `Cache-Control: public, 1h` | 404 |
| GET `/api/usuarios` (1382) | clín. | — | `usuarios` ⋈ `fisios` da clínica | `[{id,nome,email,perfil,fisio_id,fisio_nome,ultimo_acesso,criado_em}]` | — |
| POST `/api/usuarios` (1389) | clín. (inclui recepção) | `nome`, `email`, `senha` obrigatórios; **sem tamanho mínimo de senha nem regex de e-mail**; `perfil` livre, padrão `fisio`; `fisio_id` precisa ser da clínica e não ter login | Transação: INSERT `usuarios` (verificado); se `perfil='fisio'` sem ficha, INSERT `fisios` (`criarFichaFisio` 1427) | `{id,nome,email,perfil,fisio_id,fisio_criado?}` | 400; 409 também para **qualquer** outro erro (1421) |

### 3.4 Equipe (fichas, acesso, username, pacotes do perfil, fotos)

O middleware 1496–1501 normaliza `cidade` em POST e PUT de `/api/(admin/)fisios(/:id)`. A cidade precisa estar na lista do IBGE (`assets/data/municipios-br.json`) e é gravada como "Cidade/UF"; fora da lista, 400.

| Rota (linha) | Quem | Entrada e validação | Banco | Resposta | Efeitos e códigos |
|---|---|---|---|---|---|
| GET `/api/fisios` (CRUD 3734) | clín. e fisio | Filtros por qualquer coluna de `TABLES.fisios` | SELECT da clínica, `excluido_em IS NULL`, mais `vinculoFisioSQL` | `SELECT_COLS.fisios` (3724; sem bytea, com `tem_foto`) + `outras_clinicas`, `ficha_do_perfil`, `clinica_do_perfil` e, se não for fisio, `login_de_fora` | — |
| POST `/api/fisios` (1503) | clín. | `nome` obrigatório; colunas de `TABLES.fisios` (3704); `email`/`senha` opcionais | Transação: INSERT `fisios`; se houver e-mail, `darAcessoAoFisio` (cria login `fisio` com senha provisória de 8 caracteres) | ficha + `acesso:{criado,usuario_id,email,senha,perfil}` | Devolve a senha provisória em claro; 400 "Dados inválidos"; 409 para e-mail em uso |
| PUT `/api/fisios/:id` (CRUD 3776) | clín. | Colunas de `TABLES.fisios`; `publico=true` vira `false` se a ficha não for a do perfil (3779) | UPDATE | ficha | 404 |
| DELETE `/api/fisios/:id` (1684) | clín. | — | Transação. Se a pessoa tem outras fichas: a primeira viva vira herdeira; se esta era a ficha do perfil, slug, campos públicos, slugs antigos e galeria passam para a herdeira; login fisio muda de clínica; login gestor só troca de ficha. Se não tem: solta `usuarios.fisio_id`. Depois, **DELETE físico** da ficha | `{ok, continua_em}` | CASCADE apaga avaliações, galeria, notificações e `fisio_pacotes`; sessões, pacientes, evoluções e despesas perdem o `fisio_id` (R17) |
| POST `/api/fisios/:id/acesso` (1531) | clín. | `email` (regex), `senha` opcional (≥6) | `darAcessoAoFisio`: cria login, ou **atualiza e-mail e senha do login existente dessa ficha, mesmo que seja gestor** | `{criado,usuario_id,email,senha,perfil}` | 400 se a pessoa já tem login em outra clínica; 404; 409. Ver R4 |
| DELETE `/api/fisios/:id/acesso` (1552) | clín. | — | DELETE `usuarios` | `{ok, removido}` | 400 para o próprio acesso, para gestor e para quem atende em outra clínica. O token do removido continua valendo (R1) |
| GET `/api/fisios/slug-disponivel` (1632) | clín. e fisio | `?slug`, `?id` | `fisios`, `fisio_slugs_antigos` | `{disponivel, motivo, slug}` | — |
| PUT `/api/fisios/:id/slug` (1637) | clín.; fisio só a própria ficha | `slug` (regras em 4.3) | Transação: guarda o slug anterior em `fisio_slugs_antigos` e atualiza | `{slug, mudou, anterior?}` | 400, 404, 409 |
| GET `/api/fisios/:id/pacotes` (1648) | clín. | — | `pacotes` ⟕ `fisio_pacotes` | `[{id,nome,descricao,valor,sessoes,tipo,ativo}]` | 404 |
| PUT `/api/fisios/:id/pacotes` (1658) | clín. | `ativos: [pacote_id]` | Transação: UPSERT de uma linha por pacote da clínica | `{ok, ativos, total}` | 404 |
| POST `/api/fisios/:id/foto` (1922) | clín. | base64; jpeg, png ou webp; até 4 MB | UPDATE `foto` | `{ok}` | 400, 404 |
| DELETE `/api/fisios/:id/foto` (1960) | clín. | — | UPDATE para NULL | `{ok}` | — |
| GET `/api/fisios/:id/galeria` (1965) | clín. | — | `fisio_fotos` | `[{id,nome,criado_em}]` | — |
| POST `/api/fisios/:id/galeria` (1972) | clín. | base64; jpeg, png ou webp; até 4 MB; no máximo 12 fotos | INSERT `fisio_fotos` | `{id,nome}` | 400, 404 |
| DELETE `/api/fisio-galeria/:id` (1987) | clín. | — | DELETE | `{ok}` | — |
| GET `/api/public/fisio-foto/:id` (1993) | púb. | uuid; precisa de `publico` | SELECT `foto` | binário, cache 1 h | 404 |
| GET `/api/public/galeria/:fisioId` (2001) | púb. | `publico` | SELECT | `[{id,nome}]` | Nenhuma tela chama |
| GET `/api/public/galeria-foto/:id` (2008) | púb. | `publico` | SELECT `dados` | binário | 404 |
| GET `/api/public/qrcode/:slug.svg` (1051) | púb. | slug, uuid ou slug antigo | `acharFisioPublico` | SVG do QR para `https://{SHORT_HOST}/{slug atual}`, cache 1 dia | 404 com SVG vazio |
| GET `/api/public/qrcode-clinica/:slug.svg` (1063) | púb. | slug ou uuid; clínica ativa | SELECT `clinicas` | SVG para o domínio próprio ativo ou para `https://{HOST_CANONICO}/clinica/{slug}` | 404 |

### 3.5 Convites entre clínicas

| Rota (linha) | Quem | Entrada e validação | Banco | Resposta | Efeitos e códigos |
|---|---|---|---|---|---|
| GET `/api/fisios/convites` (1769) | clín. | — | Pendentes ou respondidos nos últimos 15 dias | `[{id,email,status,criado_em,respondido_em,nome}]` | — |
| POST `/api/fisios/convites` (1779) | clín. | `email` (regex) | Procura um login com ficha viva e que não seja superadmin; recusa se a pessoa já está na equipe; INSERT ON CONFLICT DO NOTHING | `{ok,id,nome,email_enviado}` | E-mail de convite com link `{urlBase}/login.html`; 400; 404 (revela se o e-mail tem login: R18); 409 |
| DELETE `/api/fisios/convites/:id` (1814) | clín. | — | UPDATE para `cancelado` | `{ok}` | — |
| GET `/api/convites` (1822) | clín. e fisio | — | Convites pendentes para o `pessoa_id` do login (cruza clínicas) | `[{id,criado_em,clinica_nome,clinica_endereco,convidado_por}]` | — |
| POST `/api/convites/:id/:acao` (1834) | clín. e fisio | `acao` ∈ {aceitar, recusar}; `id` uuid | Transação com `FOR UPDATE`. Ao aceitar, cria a ficha na clínica que convidou, copiando nome, crefito, esp, cor, especialidades, cidade, bairro e domiciliar, com `publico=false` | `{ok,clinica_id,clinica_nome,fisio_id}` | 404 |

### 3.6 Notificações (sino)

| Rota (linha) | Quem | Banco | Resposta |
|---|---|---|---|
| GET `/api/notificacoes` (1748) | clín. e fisio | Últimas 30 da clínica; o fisio vê só as com o `fisio_id` dele | `{naoLidas, itens[{id,tipo,titulo,texto,link,lida,criado_em}]}` |
| POST `/api/notificacoes/lidas` (1758) | clín. e fisio | UPDATE `lida=true` com o mesmo filtro | `{ok}` |

As notificações são gravadas por `notificar()` (1730–1738), que engole o erro. Chamadas nesta parte:

| Evento | Linha | Tipo | Destino |
|---|---|---|---|
| Avaliação | 1126 | `avaliacao` | o profissional |
| Agendamento pelo site | 4400 | `agenda` | o profissional |
| Remarcação pelo site | 4436 | `agenda` | o profissional |
| Cancelamento pelo site | 4455 | `cancelamento` | o profissional |
| Lead pelo perfil | 4474 | `lead` | o profissional |
| Lead pelo site da clínica | 4496 | `lead` | a clínica |

A parte 2 também chama `notificar` em 2778, 2911, 3219 e 3510.

### 3.7 Prontuário: pacientes, tratamentos, evoluções e anexos

Pacientes, tratamentos e evoluções passam pelo CRUD genérico (seção 3.15). Anexos têm rotas próprias:

| Rota (linha) | Quem | Entrada e validação | Banco | Resposta | Efeitos e códigos |
|---|---|---|---|---|---|
| GET `/api/anexos` (1874) | clín. e fisio | `?paciente_id` obrigatório | SELECT sem bytea | `[{id,paciente_id,tratamento_id,nome,mime,tamanho,criado_em}]` | 400 |
| POST `/api/anexos` (1882) | clín. e fisio | `paciente_id`, `nome`, `mime` e `dados` (base64) obrigatórios; mime ∈ {jpeg, png, webp, heic, pdf}; até 8 MB; o paciente precisa ser da clínica. `tratamento_id` **não é validado** | INSERT bytea | `{id,nome,mime,tamanho,criado_em}` | 400, 404 |
| GET `/api/anexos/:id/arquivo` (1897) | token no header **ou `?t=`**; aceita `?c=` | — | SELECT `dados` por clínica (contexto, `cidReal` ou token) | binário `inline`, `Cache-Control: private, 1h` | 401, 404 |
| DELETE `/api/anexos/:id` (1914) | clín.; fisio só de paciente dele | — | **DELETE físico** | `{ok}` | — |

### 3.8 Agenda e sessões

O CRUD de `sessoes` está na seção 3.15. As rotas específicas:

| Rota (linha) | Quem | Entrada e validação | Banco | Resposta | Efeitos e códigos |
|---|---|---|---|---|---|
| GET `/api/sessoes/ocupadas` (3808) | clín. e fisio (`fisio_id` forçado) | `from`, `to` obrigatórios; `fisio_id` opcional | Sessões não canceladas, em **outras** clínicas, das pessoas desta equipe | `[{fisio_id,data,hora(HH:MM),duracao,clinica_nome?}]`; `clinica_nome` só vem quando o próprio usuário é a pessoa | 400 |
| PATCH `/api/sessoes/:id/status` (3831) | clín. | `status` ∈ {agendada, realizada, falta, cancelada} | UPDATE `sessoes`. Ao entrar em `realizada`: `sessoes_feitas+1`. Ao sair de `realizada`: `-1`, com piso 0. **Os UPDATE de paciente não filtram por clínica** | sessão + `creditos:{pacote,total,usadas,saldo}` | 400; 404; 409 se reativar uma cancelada que agora conflita em outra clínica |

### 3.9 CRM

| Rota (linha) | Quem | Banco | Resposta | Notas |
|---|---|---|---|---|
| POST `/api/leads/:id/converter` (3855) | clín. | INSERT `pacientes` (nome, telefone, `interesse`→`queixa`, `fisio_id`, `status='avaliacao'`); UPDATE `leads.col='convertido'` | `{paciente}` | Sem transação; pode converter o mesmo lead duas vezes; 404 |

### 3.10 Financeiro: comissões

| Rota (linha) | Quem | Entrada | Banco | Resposta | Notas |
|---|---|---|---|---|---|
| GET `/api/financeiro/comissoes` (2020) | clín. | `?mes=YYYY-MM`, padrão o mês atual em UTC; sem validação | Agrega `fisios` ativos ⟕ sessões realizadas do mês ⟕ pacientes ⟕ pacotes (por nome) ⟕ primeira avulsa | `{mes, linhas[{id,nome,cor,comissao,sessoes,base,despesa_id,valor}], total}` | Regra em 4.6 |
| POST `/api/financeiro/comissoes/gerar` (2050) | clín. | `mes` obrigatório; `vencimento` | Mesma agregação; INSERT em `despesas` com `categoria='comissao'`, `competencia=mes`, `status='aberto'`, pulando o que já existe | `{ok, criadas}` | Sem transação nem UNIQUE (R16) |

### 3.11 Marketing: campanhas de e-mail

| Rota (linha) | Quem | Entrada | Banco | Resposta | Efeitos |
|---|---|---|---|---|---|
| GET `/api/marketing/status` (2108) | clín. | — | — | `{smtp, from}` | — |
| GET `/api/campanhas` (2112) | clín. | — | SELECT * | `[{assunto,corpo,filtro,total,enviados,falhas,status,criado_em,…}]` | — |
| POST `/api/campanhas/enviar` (2117) | clín. | `assunto` e `corpo` obrigatórios; `filtro` = `todos` ou status de paciente | Pacientes com e-mail; INSERT `campanhas` | campanha criada | Manda **um e-mail por paciente, em sequência, dentro da requisição**, trocando `{{nome}}` (primeiro nome) e `{{clinica}}`; `\n` vira `<br>`. Sem SMTP, status `simulada`. 400 se nenhum paciente tem e-mail |

### 3.12 Redes sociais (aprovações)

| Rota (linha) | Quem | Entrada | Banco | Resposta | Notas |
|---|---|---|---|---|---|
| GET `/api/social` (2161) | clín. | — | `posts_sociais` da clínica | `[{id,titulo,legenda,plataforma,data_prevista,cor,status,comentario,criado_em,tem_imagem}]` | — |
| GET `/api/social/:id/imagem` (2169) | token no header **ou `?t=`** | — | Usa `payload.cid` direto, sem `cidReal` nem contexto | binário, cache privado 1 h | 401, 404 |
| POST `/api/social/:id/aprovar` (2184) | clín. | — | `status='aprovado'`, limpa `comentario` | `{ok}` | 404 |
| POST `/api/social/:id/ajustes` (2192) | clín. | `comentario` obrigatório | `status='ajustes'` | `{ok}` | 400, 404 |
| GET `/api/admin/social` (2203) | SA | — | Todos ⋈ `clinicas` | posts + `clinica_id`, `clinica_nome` | — |
| POST `/api/admin/social` (2211) | SA | `clinica_id` e `legenda` obrigatórios; `titulo`, `plataforma`, `data_prevista`, `cor`, `imagem` (base64, até 4 MB), `imagem_mime` **sem validação** | Exige `plano_social` e clínica ativa; INSERT | `{id,titulo,status}` | 400, 404 |
| PUT `/api/admin/social/:id` (2233) | SA | `titulo`, `legenda`, `plataforma`, `data_prevista`, `cor`, `status` (livre), `comentario` | UPDATE | `{ok}` | 400, 404 |
| DELETE `/api/admin/social/:id` (2244) | SA | — | DELETE | `{ok}` | — |

### 3.13 Domínio próprio

| Rota (linha) | Quem | Entrada | Banco | Resposta | Notas |
|---|---|---|---|---|---|
| GET `/api/dominio` (2250) | clín. | — | SELECT | `{nome,dominio,dominio_status,dominio_verificado_em,alvo,automatico:false}` | — |
| PUT `/api/dominio` (2256) | **gestor** | `dominio`, normalizado por `normalizarDominio` (565): tira esquema, caminho e porta; regex; recusa hosts do sistema | Checa duplicado (case-insensitive); `dominio_status='pendente'`; limpa o cache de host | `{ok,dominio,alvo,status:'pendente',registro:{automatico:false,motivo}}` | Só grava um aviso no log: o domínio é cadastrado à mão no Dokploy (608–612); 400, 409 |
| DELETE `/api/dominio` (2270) | **gestor** | — | Volta para `dominio=NULL`, `status='nenhum'` | `{ok}` | — |
| POST `/api/dominio/verificar` (2279) | clín. (sem checar gestor) | — | `dnsAponta` (589): CNAME para `APP_HOST`, ou registro A igual ao do `APP_HOST`; se apontar, `status='ativo'` | `{ok,via,valor,erro?,dominio,alvo,status}` | 400 |
| GET `/api/public/clinica-do-host` (2291) | púb. | header `Host` | `clinicaDoHost` (576): cache de 60 s; exige `ativa` e `dominio_status='ativo'` | `{id}` | 404 |

### 3.14 Assinatura (Stripe)

| Rota (linha) | Quem | Entrada | Banco e Stripe | Resposta | Notas |
|---|---|---|---|---|---|
| GET `/api/public/planos` (2305) | púb. | — | — | `{pagamento, limite_gratis:10, planos[{chave,nome,descricao,centavos,unidade,tipo}]}` | — |
| GET `/api/billing` (2318) | clín. | — | `contexto()` (2309): clínica + fisios ativos + consultas não canceladas do mês | `{pagamento,limite_gratis,planos,nome,status,licencas,plano_social,plano_cursos,assinatura_fim,assinante,fisios_ativos,consultas_mes,mensal}` | `mensal` = licenças × R$40 + R$149 (social) + R$99 (cursos) |
| POST `/api/billing/checkout` (2349) | **gestor** | `social` (bool) | Cria o customer se faltar (`clienteStripe` 2338); Checkout Session `mode=subscription` com `quantity = max(fisios_ativos,1)` e add-on social opcional; metadata `clinica_id` | `{url}` | 503 sem Stripe; 400 se já assina; 500 |
| POST `/api/billing/portal` (2373) | **gestor** | — | Sessão do Billing Portal | `{url}` | 503, 500 |
| POST `/api/billing/licencas` (2390) | **gestor** | — | `subscriptions.update` da quantidade para `max(fisios_ativos,1)` com proration; `sincronizarAssinatura` | `{ok,licencas,mudou}` | 400, 500 |
| POST `/api/billing/social` (2410) | **gestor** | `ativo` (padrão true) | Inclui ou remove o item `perfisio_social_mensal` com proration; sincroniza | `{ok,plano_social}` | 400 sem assinatura |
| POST `/api/billing/cursos` (2432) | **gestor** | `ativo` | O mesmo, com `perfisio_cursos_mensal` | `{ok,plano_cursos}` | 400 |
| POST `/api/billing/sincronizar` (2455) | clín. (sem checar gestor) | — | `subscriptions.list` do customer; escolhe a ativa (ou a primeira); grava metadata se faltar; sincroniza | `{ok,encontrada,status?}` | Usada ao voltar do checkout |
| POST `/api/stripe/webhook` (696) | Stripe | Corpo cru. A assinatura **só é verificada se `STRIPE_WEBHOOK_SECRET` existir**; sem ele, o servidor faz `JSON.parse` do corpo | Ver seção 5.1 | `{recebido:true}` | 503 sem Stripe; 400 para assinatura inválida; erro de processamento é **engolido** e a resposta é 200 |

### 3.15 CRUD genérico `/api/:table` (3703–3803)

Rotas registradas depois das específicas. `tableGuard` (3729) recusa com 404 tabela fora de `TABLES`. O nome da tabela e das colunas vem de listas fixas, então não há SQL injection por aqui.

| Método | Comportamento |
|---|---|
| **GET `/api/:table`** (3734) | `WHERE clinica_id=$cid` mais `coluna=valor` para cada query param que esteja na lista da tabela (igualdade). Em `sessoes`, também `from`/`to` sobre `data`. Escopo do fisio (3747). `SELECT *`, exceto `fisios`. Sem paginação. Ordem: `ORDER[t]` ou `criado_em`. |
| **POST `/api/:table`** (3759) | Colunas presentes no body e na lista; `''` vira `null`; colunas jsonb (`avaliacao`) passam por `JSON.stringify`. `clinica_id` vem do token. **Os IDs estrangeiros não são validados contra a clínica.** `RETURNING *`. Falha de banco vira 400 "Dados inválidos". |
| **PUT `/api/:table/:id`** (3776) | Mesmas regras de colunas; `WHERE id AND clinica_id`; 404 se não achar. |
| **DELETE `/api/:table/:id`** (3800) | `DELETE … WHERE id AND clinica_id`, físico; devolve `{ok}`. |

| Tabela | Colunas aceitas (3704–3715) | Ordem | Regras especiais |
|---|---|---|---|
| `fisios` | nome, crefito, esp, cor, comissao, ativo, publico, especialidades, domiciliar, bairro, cidade, lat, lng, preco, bio, whatsapp, tratamentos, regioes, instagram, valor_consulta | criado_em | POST e DELETE têm rota própria (1503, 1684). GET esconde excluídos e soma `vinculoFisioSQL`. PUT força `publico=false` fora da ficha do perfil. `cidade` passa pelo IBGE. |
| `pacientes` | nome, nascimento, cpf, telefone, email, endereco, sexo, convenio, queixa, obs, fisio_id, status, pacote_nome, sessoes_total, sessoes_feitas, avaliacao | criado_em | Para o fisio: GET filtrado, POST com `fisio_id` forçado, PUT sem os 4 campos de pacote ou responsável. DELETE apaga em cascata sessões, evoluções, anexos e tratamentos. |
| `leads` | nome, telefone, origem, interesse, obs, valor, fisio_id, col | criado_em DESC | PUT também grava `atualizado_em=now()`. |
| `sessoes` | paciente_id, tratamento_id, fisio_id, titulo, tipo, data, hora, duracao, obs, status | data, hora | POST e PUT com status ≠ cancelada checam `choqueNaAgenda` **só contra outras clínicas** e devolvem 409 com `avisoChoque` (829). Para o fisio: GET com `fisio_id` forçado; POST com `fisio_id` forçado. PUT e DELETE não mexem em `sessoes_feitas`. |
| `tratamentos` | paciente_id, titulo, regiao, descricao, fisio_id, status, inicio, alta, avaliacao | criado_em | Para o fisio: GET filtrado; POST e PUT exigem paciente dele. |
| `evolucoes` | paciente_id, tratamento_id, sessao_id, fisio_id, data, s, o, a, p, eva | data DESC, criado_em DESC | Para o fisio: GET filtrado; POST, PUT e DELETE exigem paciente dele. |
| `pacotes` | nome, descricao, valor, sessoes, tipo | criado_em | — |
| `pagamentos` | paciente_id, descricao, forma, vencimento, valor, status | vencimento NULLS LAST, criado_em DESC | — |
| `convenios` | nome, valor_sessao, ativo | criado_em | — |
| `despesas` | descricao, categoria, fisio_id, competencia, valor, vencimento, status, obs | criado_em | — |

O que as telas usam de volta: o objeto inteiro de cada linha. A agenda usa `id`, `paciente_id`, `tratamento_id`, `fisio_id`, `tipo`, `data`, `hora`, `duracao`, `status`, `obs` e `titulo`. Pacientes usa `status`, `sessoes_total`, `sessoes_feitas`, `pacote_nome` e `criado_em`. Relatórios e dashboard calculam tudo no navegador a partir das listas completas.

### 3.16 Superadmin

Todas as rotas usam `superauth`.

| Rota (linha) | Entrada | Banco | Resposta | Notas |
|---|---|---|---|---|
| GET `/api/admin/clinicas` (3874) | — | Todas, com contagens (usuários, pacientes, leads, sessões em 30 dias, receita paga, última atividade) | `[{id,nome,email,endereco,ativa,plano_social,plano_cursos,criado_em,excluida_em,assinatura_status,licencas,assinante,dominio,dominio_status,visivel,usuarios,pacientes,leads,sessoes_30d,receita,ult_atividade}]` | — |
| GET `/api/admin/metricas` (3893) | — | Totais da plataforma e clínicas novas por mês (6 meses) | `{clinicas,clinicas_ativas,no_diretorio,pacientes,sessoes_30d,leads_site,receita_total,clinicas_por_mes[{mes,novas}]}` | — |
| POST `/api/admin/clinicas` (3910) | `nome`, `gestor_nome`, `email`, `senha` (≥6); `telefone`, `endereco`, `plano_social` | Transação: clínica, ficha, gestor e seed; slugs | `{id,nome,email}` | O gestor nasce **não verificado** (sem token), e a faixa aparece; 409; 500 |
| GET `/api/admin/clinicas/:id` (3939) | — | Clínica, fichas (inclusive excluídas) e usuários | clínica + `fisios[]` + `usuarios[]` | 404 |
| PUT `/api/admin/clinicas/:id` (3955) | nome, cnpj, email, telefone, endereco, horario, plano_social, plano_cursos | UPDATE | `{ok}` | Liga add-ons sem passar pela Stripe; o próximo sync desfaz |
| PATCH `/api/admin/clinicas/:id` (4084) | `ativa` (bool) | UPDATE se não excluída | `{id,nome,ativa}` | Não derruba sessões abertas (R7) |
| DELETE `/api/admin/clinicas/:id` (4094) | — | Exclusão lógica (`excluida_em`, `ativa=false`); limpa os caches de perfil e de host | `{ok,nome,usuarios_bloqueados,assinante,assinatura_status}` | **Não cancela a assinatura na Stripe** |
| POST `/api/admin/clinicas/:id/restaurar` (4107) | — | Desfaz a exclusão | `{ok,nome}` | — |
| POST `/api/admin/clinicas/:id/impersonar` (4070) | — | Primeiro usuário (gestor antes) | `{token, usuario}` | Seção 2.7 |
| GET `/api/admin/fisios` (3968) | — | Todas as fichas com clínica e sessões futuras | fichas + `url_publica`, `url_curta` | — |
| POST `/api/admin/fisios` (4015) | `clinica_id`, `nome`; `ADMIN_FISIO_COLS` (3965) | INSERT; slugs | `{id,nome}` | — |
| PUT `/api/admin/fisios/:id` (4027) | `ADMIN_FISIO_COLS`; regra de `publico` | UPDATE | `{ok}` | — |
| DELETE `/api/admin/fisios/:id` (3988) | — | Exclusão lógica: `excluido_em`, `ativo=false`, `publico=false`; limpa o cache de perfil | `{ok,nome,logins_bloqueados}` | — |
| POST `/api/admin/fisios/:id/restaurar` (3998) | — | Volta `ativo=true`, mantendo `publico=false` | `{ok,nome}` | — |
| PUT `/api/admin/fisios/:id/slug` (4010) | `slug` | `trocarSlugFisio` sem filtro de clínica | `{slug,mudou,anterior}` | — |
| POST `/api/admin/usuarios` (4039) | `clinica_id`, `nome`, `email`, `senha` (sem tamanho mínimo); `perfil` livre | INSERT; se fisio, cria ficha | `{id,nome,email}` | 409 para qualquer erro |
| PUT `/api/admin/usuarios/:id/senha` (4060) | `senha` ≥6 | UPDATE, exceto em superadmin | `{ok}` | 400, 404 |
| GET `/api/admin/posts`, POST, PUT `/:id`, DELETE `/:id` (4140–4169) | título e conteúdo; slug por `slugify` (4119) com sufixo se duplicado | `posts` | linha | **Nenhuma tela chama** |

### 3.17 Diretório e agendamento públicos

| Rota (linha) | Quem | Entrada | Banco | Resposta | Efeitos e notas |
|---|---|---|---|---|---|
| GET `/api/public/posts`, `/api/public/posts/:slug` (4122, 4130) | púb. | `limit` ≤50 | `posts` | lista ou post + `outros` | Nenhuma tela chama |
| GET `/api/public/config` (4173) | púb. | — | — | `{mapbox, google}` (tokens públicos) | — |
| GET `/api/public/cidades` (4179) | púb. | — | `cidadesPublicas` (4617) | `[{cidade,slug,total}]` | — |
| GET `/api/public/profissionais` (4183) | púb. | `lat`, `lng`, `cidade` (slug) | Fisios públicos e ativos de clínica ativa; distância haversine; limite 60 | `[{id,slug,nome,crefito,esp,cor,especialidades[],domiciliar,bairro,cidade,preco (texto),valor_consulta,bio,lat,lng,tem_foto,clinica_id,clinica_slug,clinica_nome,clinica_endereco,agenda_online,distancia,url}]` | `agenda_online` é só informativo: ninguém aplica |
| GET `/api/public/profissionais/:id` (4222) | púb. | slug ou uuid | Ficha + colegas + pacotes ligados + galeria + locais (todas as clínicas da pessoa) | ficha + `colegas[]`, `pacotes[]` (consulta individual primeiro), `galeria[]`, `locais[{fisio_id,valor_consulta,clinica_id,nome,slug,endereco,telefone,horario}]` | 404 |
| GET `/api/public/clinicas/:id` (4276) | púb. | slug ou uuid | Clínica ativa + equipe com o perfil público de cada pessoa | `{id,slug,nome,endereco,telefone,horario,perfil,equipe[]}` | 404 |
| GET `/api/public/perfis` (4483) | púb. | — | Clínicas com `perfil.visivel` | `[{id,nome,endereco,perfil}]` | Nenhuma tela chama |
| GET `/api/public/agenda/:fisioId` (4316) | púb. | `from`, `to` sem validação nem limite de intervalo | Sessões não canceladas de **todas** as fichas da pessoa | `[{data,hora,duracao}]` | — |
| POST `/api/public/agendar` (4331) | **conta** | `fisio_id` (slug ou uuid do perfil), `data` ≥ hoje (UTC), `hora` (sem validação), `semanas` 1–12, `obs`, `telefone` (sobrepõe o da conta), `local` (ficha de outra clínica da pessoa) | Acha ou cria o paciente (4.4); INSERT de N sessões semanais, pulando conflitos em todas as clínicas | `{codigo, hora, criadas[], conflitos[], fisio_nome}` | `notificar` com tipo `agenda`; 400, 401, 404; 409 se nenhuma sessão foi criada |
| GET `/api/public/reserva/:codigo` (4411) | púb. | código | Sessões futuras e agendadas da reserva | `[{id,data,hora,tipo,fisio_nome,fisio_id}]` | 404 |
| POST `/api/public/reserva/:codigo/remarcar` (4422) | púb. (sem login) | `sessao_id`, `data`, `hora` | Checa conflito em todas as clínicas; UPDATE | `{ok,data,hora}` | Notifica; 400, 404, 409 |
| POST `/api/public/reserva/:codigo/cancelar` (4446) | púb. (sem login) | `sessao_id` | UPDATE para `cancelada` | `{ok}` | Notifica com tipo `cancelamento`; 404 |
| POST `/api/public/leads-profissional` (4465) | púb. | `fisio_id`, `nome` obrigatórios; `telefone`, `obs` | INSERT `leads` (origem `Site PerFisio`, interesse "Avaliação fisioterapêutica") | `{ok}` | Notifica o profissional |
| POST `/api/public/leads` (4488) | púb. | `clinica_id`, `nome` obrigatórios; `telefone`, `interesse`, `obs` | Clínica ativa; INSERT `leads` | `{ok}` | Notifica a clínica |

---

## 4. Regras de negócio

### 4.1 Nova clínica

1. **Cadastro** (1192–1224; Google 1263–1277; superadmin 3910–3936). Cria:
   - a clínica, com `email` igual ao do usuário;
   - a ficha do profissional, com o nome do usuário e cor `#0DA189`;
   - o usuário `gestor` com `fisio_id` da ficha. O gestor também é profissional e ocupa licença;
   - os pacotes de exemplo;
   - os slugs.
2. **Pacotes de exemplo** (`SEED_PACOTES`, 530–536):

   | Nome | Descrição | Valor | Sessões | Tipo |
   |---|---|---|---|---|
   | Sessão avulsa | Fisioterapia ortopédica / esportiva | R$160 | 1 | avulsa |
   | Pacote 10 sessões | R$ 140/sessão · validade 3 meses | R$1400 | 10 | pacote |
   | Pacote 20 sessões | R$ 130/sessão · validade 5 meses | R$2600 | 20 | pacote |
   | Mensal Pilates · 2x/semana | Turmas de até 5 alunos | R$680 | 8 | mensal |
   | Atendimento domiciliar | Por sessão · deslocamento incluso | R$240 | 1 | avulsa |

   A "validade" está só no texto: nada expira.

### 4.2 Equipe e acessos

3. **Profissional com login.**
   - `POST /api/fisios` com e-mail cria um usuário `fisio`, verificado, com senha provisória de 8 caracteres. O alfabeto (1440) não tem `i`, `l`, `o`, `0` nem `1`. A senha é devolvida ao gestor.
   - `POST /api/usuarios` com `perfil='fisio'` e sem ficha cria a ficha, com cor sorteada entre 5 (1425–1434).
   - A trava "um login por ficha" é só uma checagem (1396), sem constraint.
4. **Remover acesso** (1552–1566). Não remove o próprio acesso, o de um gestor nem o de quem atende em outra clínica com o mesmo login.
5. **Excluir profissional pela clínica** (1684–1724). É DELETE físico, com herança do perfil público e do login quando a pessoa tem outras clínicas. A exclusão pelo superadmin é lógica e reversível (3988–4007).

### 4.3 Slugs e endereços

6. **`slugificar`** (471–474): remove acento, `&` vira "e", só `[a-z0-9-]`, até 70 caracteres.
7. **Slug único** (478–489): se ocupado, acrescenta `-2`, `-3`… Para profissionais, um slug antigo de outra pessoa também conta como ocupado.
8. **Username do profissional** (1572–1597):
   - 3 a 40 caracteres em `[a-z0-9-]`;
   - sem hífen no começo, no fim nem repetido;
   - fora da lista de reservados (1572–1577): api, app, admin, login, cadastro, blog, planos, clinica, fisioterapeuta, vagas, cursos, loja e outros.
9. **Troca de username** (`trocarSlugFisio`, 1599–1623). O endereço antigo vai para `fisio_slugs_antigos`, nunca é liberado para outra pessoa e redireciona para o atual (`slugAtualPorApelido` 1626; `acharFisioPublico` 4311–4313). Se a pessoa retoma um slug antigo dela, o apelido é apagado.
10. **Caminho do perfil** (4578–4581): `/fisioterapeuta-{cidade}/{slug}`; sem cidade, `/fisioterapeuta/{slug}`. O link curto é `https://{SHORT_HOST}/{slug}` (1054).
11. **Cidade** (1481–1501): só município do IBGE, gravado como "Nome/UF".

### 4.4 Agenda

12. **Conflito de horário** (`choqueNaAgenda`, 818–830).
    - Um horário conflita quando os intervalos `[hora, hora+duração)` se sobrepõem, ignorando sessões canceladas.
    - A duração vem do texto: "50 min" vale 50; "1h" vale 60; sem número, 50.
    - Na agenda interna, a checagem é **só contra as outras clínicas** da pessoa. "Dentro da mesma clínica, a recepção decide": encaixe duplo é permitido.
    - No agendamento público, a checagem é contra **todas** as clínicas, com duração fixa de 50 min.
13. **Recorrência no app é feita pelo navegador** (`app/agenda.html:666-677`). Para cada data o front faz um POST, e um conflito não derruba as outras:

    | Opção | Dias somados à data inicial |
    |---|---|
    | Semanal | +7, +14, +21, +28 |
    | 2x por semana | +3, 7, 10, 14, 17, 21, 24, 28 |
    | 3x por semana | +2, 4, 7, 9, 11, 14, 16, 18, 21, 23, 25, 28 |

    O agendamento público repete semanalmente, de 1 a 12 semanas (4376–4382). A primeira sessão é "Avaliação inicial" e as outras "Sessão de tratamento".
14. **Check-in e saldo do pacote** (3831–3852).
    - Mudar para `realizada` soma 1 em `pacientes.sessoes_feitas`; sair de `realizada` subtrai 1, com piso 0.
    - A resposta devolve o saldo: `sessoes_total − sessoes_feitas`.
    - PUT ou DELETE genérico de sessão **não** ajustam o contador.
    - Não há trava de saldo: sessão realizada com saldo zero deixa o saldo negativo.
15. **Venda de pacote é feita pelo navegador** (`app/financeiro.html:502-517`). O front faz `POST /api/pagamentos` e depois `PUT /api/pacientes/:id` com `pacote_nome` e `sessoes_total = total em cache + pacote.sessoes`. Não é atômico.
16. **Agendamento online cria ou liga o paciente** (4354–4374). A ordem de busca, por clínica, é:
    1. pela `conta_id`;
    2. pelo telefone, comparando só os dígitos (o do body vale mais que o da conta), e então grava `conta_id` se estiver vazio;
    3. se não achar, cria o paciente com `status='avaliacao'`, `queixa = obs`, `fisio_id` do local e `conta_id`.

    As sessões recebem `obs = 'Agendado pelo site · …'` e `reserva = 'PF-' + 6 caracteres base36` (4328). O código serve para consultar, remarcar e cancelar sem login.

### 4.5 CRM

17. **Conversão de lead** (3855–3864): copia nome e telefone, `interesse` vira `queixa`, `fisio_id`; o paciente entra com status `avaliacao` e o lead vai para a coluna `convertido`.
18. **Leads públicos** entram com `origem='Site PerFisio'`. A métrica `leads_site` do superadmin conta essa origem (3900).

### 4.6 Financeiro

19. **Comissão** (2020–2047, 2050–2084).
    - Para cada ficha **ativa**, a base soma, por sessão `realizada` no mês `YYYY-MM`:
      1. `pacote.valor / pacote.sessoes`, se o paciente tem `pacote_nome` igual ao nome de um pacote da clínica com `sessoes > 0`;
      2. senão, `fisios.valor_consulta`;
      3. senão, o valor da avulsa mais antiga da clínica;
      4. senão, 0.
    - O valor é `base × fisios.comissao / 100`.
    - Gerar cria uma despesa `comissao` por profissional e competência, com valor > 0, sem duplicar. A descrição segue "Comissão {nome} · {mes} ({n} sessões · {pct}%)".
    - `convenios.valor_sessao` não entra no cálculo.
20. **Despesa recorrente é feita pelo navegador** (`app/financeiro.html:386-396`): 3, 6 ou 12 meses; uma despesa por mês, com `competencia` = mês do vencimento. Só a primeira mantém o status escolhido; as outras entram em aberto.
21. **Relatórios e dashboard** são calculados no navegador a partir das listas completas (`app/relatorios.html:111-154`, `app/dashboard.html:108-109`): sessões realizadas e faltas, receita paga por mês, receita por profissional (pacientes do fisio), funil de leads e status dos pacientes.

### 4.7 Planos e assinatura

22. **Planos** (618–635):

    | Plano | Preço | Unidade |
    |---|---|---|
    | `fisio` | R$40 | por profissional ativo, por mês |
    | `social` (add-on) | R$149 | por clínica, por mês |
    | `cursos` (add-on) | R$99 | por clínica, por mês |

    - Gratuito: `LIMITE_GRATIS = 10` consultas por mês (635). **O limite não é aplicado**: o servidor só informa `consultas_mes`, e a tela avisa "Nada foi bloqueado" (`app/assinatura.html:201-210`).
    - Licenças: `max(fisios ativos, 1)` no checkout (2356). Depois o ajuste é **manual**, por `POST /api/billing/licencas`; cadastrar profissional não muda a assinatura.
    - `plano_social` libera receber posts (2217). `plano_cursos` libera o módulo de cursos (2937–2948).
    - A assinatura conta como ativa nos status `active`, `trialing` e `past_due` (664). Fora deles, a clínica volta a `cancelado` e perde licenças e add-ons.

### 4.8 Perfil público

23. **Pacotes no perfil do profissional** (1646): `COALESCE(fisio_pacotes.ativo, tipo <> 'avulsa')`. Antes da lista vem a "Consulta individual", que usa o `valor_consulta` do profissional (4263–4268).
24. **Avaliações**: uma por conta por profissional (UPSERT). O selo "paciente" aparece se a conta tem paciente com sessão passada com aquele profissional (1086–1087). A média é arredondada para 1 casa.

### 4.9 Avisos, campanhas e redes sociais

25. **Quem vê o quê no sino**: o fisio vê só os avisos com o `fisio_id` dele; gestor e recepção veem todos os da clínica, inclusive os destinados a um profissional (1748–1756).
26. **Campanhas** (2117–2157):
    - filtro por status do paciente; só pacientes com e-mail;
    - placeholders `{{nome}}` (primeiro nome) e `{{clinica}}`;
    - remetente `SMTP_FROM`, ou o nome da clínica com `SMTP_USER`;
    - sem SMTP, a campanha é gravada como `simulada`, com `enviados=0`.
27. **Redes sociais**: o superadmin cria o post só para clínica com `plano_social` e ativa. A clínica aprova ou pede ajustes com comentário. Voltar o post para `pendente` é feito pelo superadmin (`admin/index.html:1111`).

### 4.10 Domínio próprio

28. **Fluxo** `nenhum → pendente → ativo`:
    - PUT grava o domínio como `pendente`;
    - verificar ativa quando o CNAME aponta para `APP_HOST`, ou quando um IP do registro A coincide com o do `APP_HOST`;
    - o certificado é emitido à mão no Dokploy;
    - a página pública descobre a clínica pelo header `Host` (2291; cache de 60 s, 572–586).
    - Domínios do sistema não podem ser cadastrados (553–568): `APP_HOST`, `SITE_HOST` e o apex, `SHORT_HOST`, `perfisio.com.br`, `localhost` e `*.traefik.me`.

### 4.11 Várias clínicas e verificação de e-mail

29. **Convites** (1769–1868):
    - a clínica convida pelo **e-mail de login** de alguém que já é fisio no PerFisio;
    - só pode haver um convite pendente por clínica e pessoa;
    - aceitar cria a ficha na clínica que convidou, com `publico=false`, e o perfil público continua o da ficha mais antiga;
    - recusar ou cancelar só muda o status;
    - a lista da clínica mostra pendentes e respondidos nos últimos 15 dias.
30. **Verificação de e-mail**:
    - token válido por 48 h;
    - contas criadas antes de 2026-08-27 entram como verificadas (501–505);
    - Google e contas criadas pelo gestor nascem verificadas;
    - a verificação não bloqueia nenhum acesso.

---

## 5. Integrações e variáveis

### 5.1 Stripe (614–672, 696–732, 2298–2470)

- **Cliente**: `require('stripe')(STRIPE_SECRET_KEY)`. Sem a chave, `stripe = null` e as rotas de pagamento respondem 503.
- **Produtos e preços**: criados sob demanda por `precoStripe` (639–653). O servidor procura um Price ativo pelo `lookup_key`; se não existe, cria o Product "PerFisio — {nome}" e um Price recorrente mensal em BRL. O id fica em cache na memória.

  | lookup_key | Valor |
  |---|---|
  | `perfisio_fisio_mensal` | 4000 centavos, com quantidade = licenças |
  | `perfisio_social_mensal` | 14900 centavos |
  | `perfisio_cursos_mensal` | 9900 centavos |

- **Customer**: criado com `name`, `email` e `metadata.clinica_id`; o id vai para `clinicas.stripe_customer_id` (2338–2346).
- **Checkout**:
  - `mode=subscription`, `locale=pt-BR`, `allow_promotion_codes`;
  - `metadata` e `subscription_data.metadata` com `clinica_id`;
  - retorno para `/app/assinatura.html?ok=1` ou `?cancelado=1`.
- **Billing Portal**: retorno para `/app/assinatura.html`. Se o portal não estiver configurado na Stripe, o erro sai traduzido (2384–2385).
- **Alterações**: `subscriptions.update` com `proration_behavior: 'create_prorations'`.
- **Webhook** (`POST /api/stripe/webhook`, corpo cru):

  | Evento | Tratamento |
  |---|---|
  | `checkout.session.completed` com `subscription` | `subscriptions.retrieve`; grava `metadata.clinica_id` na assinatura se faltar; `sincronizarAssinatura`. |
  | `checkout.session.completed` com `payment_status='paid'` e `metadata.inscricao` | `inscricoes.status='confirmada'`, `pagamento='stripe:{session}'`. |
  | `checkout.session.completed` com `payment_status='paid'` e `metadata.pedido` | `pedidos.status='pago'`. |
  | `customer.subscription.*` (qualquer um) | `sincronizarAssinatura(o)`. |

- **`sincronizarAssinatura`** (656–672) espelha a assinatura em `clinicas`, usando `metadata.clinica_id`. Atualiza `stripe_customer_id` e `assinatura_fim` (`items[0].current_period_end`), e:
  - se a assinatura está ativa: `stripe_subscription_id`, `assinatura_status = sub.status`, `licencas` = quantidade do item fisio, `plano_social` e `plano_cursos` conforme os itens;
  - se não está: `stripe_subscription_id=NULL`, `assinatura_status='cancelado'`, `licencas=0`, `plano_social=false`, `plano_cursos=false`.
- **Não tratado**: falha de pagamento, fatura ou reembolso de inscrição e pedido. Não há idempotência por `event.id`.

### 5.2 Outras integrações

| Integração | Onde | Detalhe |
|---|---|---|
| SMTP (nodemailer) | 2087–2106, 2132–2151 | `secure` quando a porta é 465. Sem `SMTP_HOST`, `SMTP_USER` e `SMTP_PASS`, o envio é simulado e só vai para o log. Um transporte novo é criado a cada envio. |
| Google Identity | 1019–1048, 1228–1283 | O ID token vem do botão GIS e é validado em `oauth2.googleapis.com/tokeninfo`, com `aud`. `GOOGLE_CLIENT_ID` é exposto em `/api/public/config`. |
| Mapbox | 4173–4175 | O servidor só expõe `MAPBOX_TOKEN`. A geocodificação roda no navegador (`app/equipe.html`, `api.mapbox.com/geocoding/v5`) e grava `lat`/`lng` na ficha. |
| DNS | 589–603 | `dns.resolveCname` e `dns.resolve4` do Node. |
| Dokploy/Traefik | 605–612 | Domínio e certificado são manuais; não há API. |
| QR code | 1055, 1073 | Pacote `qrcode`, gerando SVG. |
| IBGE | 1481–1487 | Arquivo local `assets/data/municipios-br.json`. |

### 5.3 Variáveis de ambiente

| Variável | Padrão | Uso |
|---|---|---|
| `PORT` | 3000 | listen |
| `DATABASE_URL` | — | Pool `pg`. Sem ela, o servidor sobe só com estático (5261). |
| `DATABASE_SSL` | — | `'true'` liga TLS com `rejectUnauthorized:false` |
| `JWT_SECRET` | `'perfisio-dev-secret'` | Assina os dois tipos de token |
| `NODE_ENV` | — | Só o aviso de segredo |
| `APP_HOST` | `app.perfisio.com.br` | Host do app e alvo do CNAME |
| `SITE_HOST` | vazio | Separa site e app; o apex é derivado |
| `SHORT_HOST` | `perfis.io` | Link curto |
| `APP_URL` | — | Base dos links de e-mail e do retorno da Stripe. Sem ela, usa `X-Forwarded-Proto` e `Host` (2298). |
| `STRIPE_SECRET_KEY` | — | Liga a Stripe |
| `STRIPE_WEBHOOK_SECRET` | — | Verifica a assinatura do webhook. **Sem ela, aceita sem verificar.** |
| `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | — | E-mail |
| `GOOGLE_CLIENT_ID` | — | Login com Google |
| `MAPBOX_TOKEN` | — | Mapa |
| `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD` | — | Cria ou sincroniza o superadmin no boot |
| `LOJA_DESCONTO_FISIO`, `MARI_*` | — | Parte 2 |

---

## 6. Rotinas e tarefas em segundo plano

**Não há** jobs, filas, cron nem `setInterval`/`setTimeout` no arquivo. O que existe:

- **Boot** (5260–5274): `SCHEMA` → `migrarTratamentos` → `preencherSlugs` → `grandfatherVerificacao` → `seedSuperadmin` → `seedLoja` → `listen`.
- **Fire-and-forget**: atualização de `ultimo_acesso` (1008, 1342) e `notificar()` (o erro só vai para o log).
- **Caches em memória do processo**:

  | Cache | Linha | TTL |
  |---|---|---|
  | `cachePerfil` | 847 | 30 s |
  | `cacheHost` | 572 | 60 s |
  | `cachePrecos` | 638 | para sempre |
  | `reenvios` (rate limit) | 1316 | — |

  Com mais de uma instância, a invalidação (`esquecerPerfil`, `limparCacheHost`) não chega às outras.
- **Trabalho pesado dentro da requisição**: envio de campanha (um e-mail por paciente, 2139–2149), e-mails de verificação e convite, chamadas à Stripe e ao DNS, `preencherSlugs` varrendo as tabelas inteiras.
- **Tarefas que hoje dependem de ação manual** e que o novo backend pode automatizar:
  - ajustar licenças quando a equipe muda;
  - sincronizar a assinatura quando o webhook falha;
  - expirar pacotes ("validade 3 meses" só existe no texto);
  - lembretes de sessão (não existem);
  - fila de campanhas.

---

## 7. Furos e riscos

Em ordem de gravidade. Cada item vira requisito do backend novo.

| # | Gravidade | Furo | Onde | Por que importa |
|---|---|---|---|---|
| R0 | Crítico | **O middleware de perfil é pulado com caixa alta.** O teste usa `rota.startsWith('/api/')` e regexes em minúsculas, mas o Express roteia sem diferenciar maiúsculas. `GET /API/despesas` ou `POST /API/usuarios` chegam à rota sem passar pelo middleware (testado com Express 4.19.2). | 892, 919, 3734 | Um fisio vira gestor de fato: lê o financeiro, cria usuários e apaga pacientes. O pedido também escapa da checagem de clínica excluída, ficha excluída e `X-Clinica`. Requisito: autorização por guarda declarada em cada rota, não por prefixo de caminho, e RLS no banco como segunda barreira. |
| R1 | Crítico | **Usuário apagado mantém acesso de gestor.** `perfilDoUsuario` devolve `perfil:null`, a condição `null !== 'fisio'` libera tudo, e `auth()` só confere a assinatura do JWT, válido por 30 dias. "Remover acesso" do profissional faz exatamente isso. | 856–857, 913, 951–964, 1564 | Um profissional desligado continua com acesso total à clínica. Requisito: carregar o usuário do banco em toda requisição (ou guardar uma versão de sessão no token) e negar por padrão. |
| R2 | Crítico | **Segredo JWT padrão.** Sem `JWT_SECRET`, o servidor usa `'perfisio-dev-secret'` e em produção só avisa no log. | 10–12 | Qualquer pessoa forja um token com `sa:true` (superadmin) ou de qualquer clínica. Requisito: falhar no boot sem segredo forte. |
| R3 | Crítico | **Webhook da Stripe sem verificação** quando `STRIPE_WEBHOOK_SECRET` falta: o corpo é aceito com `JSON.parse`. | 698–703 | Um POST forjado marca pedido como pago, confirma inscrição ou dá licenças e add-ons a qualquer `clinica_id`. Requisito: assinatura obrigatória e idempotência por `event.id`. |
| R4 | Crítico | **Escalada de privilégio da recepção.** `POST /api/usuarios` aceita qualquer `perfil`, inclusive `gestor`. `POST /api/fisios/:id/acesso` na ficha do gestor **troca o e-mail e a senha do gestor**. Fora as 7 rotas com `gestor()`, recepção e perfis inventados têm o mesmo poder do gestor. | 1389–1423, 1400, 1531–1550, 1453–1468, 913, 2332 | Tomada da conta do dono da clínica. Requisito: matriz de permissões explícita por papel, enum de perfis e proibição de mexer em login de papel igual ou superior. |
| R5 | Crítico | **XSS armazenado a partir de formulários públicos.** Nome de lead, nome da conta, `obs` do agendamento, nome de paciente e campos da clínica são gravados sem saneamento e renderizados com `innerHTML` sem escape: CRM em `app/crm.html:98`, agenda em `app/agenda.html:606-607`, perfil público em `fisio.html:434` (`primeiro_nome`). O JWT de 30 dias fica no `localStorage`. | 4488–4495, 4465–4473, 982–991, 4336–4372 | Um lead malicioso rouba a sessão do gestor ao abrir o CRM. Requisito: validar e limitar texto no servidor, escapar na saída, CSP, e token em cookie `HttpOnly`. |
| R6 | Alto | **IDs de outra clínica aceitos.** O CRUD genérico não confere se `paciente_id`, `fisio_id`, `tratamento_id` e `sessao_id` pertencem à clínica; a FK só garante que existem. O `PATCH /api/sessoes/:id/status` atualiza `pacientes.sessoes_feitas` **sem filtro de clínica** e devolve o pacote e o saldo desse paciente. O `POST /api/anexos` não valida `tratamento_id`. | 3759–3774, 3776–3798, 3842–3849, 1892 | Escrita e leitura entre clínicas por quem conhece um uuid. Requisito: FKs compostas `(clinica_id, id)` ou checagem explícita, mais RLS. |
| R7 | Alto | **Clínica desativada continua logada.** O middleware só olha `excluida_em`; `ativa=false` barra apenas o login novo. | 853, 912, 1337, 4084–4090 | Bloqueio por inadimplência ou abuso não tem efeito por até 30 dias. |
| R8 | Alto | **Conta ligada a paciente pelo telefone.** No agendamento online, o telefone do body (que vale mais que o da conta) acha um paciente existente e grava `conta_id` nele. | 4339, 4359–4367 | Quem sabe o telefone de alguém passa a ver os agendamentos dessa pessoa (`/api/conta/agendamentos`, 1144) e ganha o selo "paciente" nas avaliações. Requisito: só ligar com verificação (OTP) ou pela clínica. |
| R9 | Alto | **Prontuário apagável e sem auditoria.** O DELETE de paciente apaga em cascata sessões, evoluções, anexos e tratamentos. Evoluções e anexos têm DELETE físico, ao alcance da recepção. Não há log de quem leu ou alterou o prontuário. | 3800–3803, 1914–1917, 69, 79, 109, 151 | O prontuário tem dever legal de guarda (COFFITO/CFM) e é dado de saúde sensível (LGPD). Requisito: exclusão lógica, trilha de auditoria e regra de quem pode excluir. |
| R10 | Alto | **Token na URL.** `?t=<jwt de 30 dias>` vai em `<img src>` de anexos e de posts sociais. | 895, 1897–1902, 2169–2175; `app/prontuarios.html:695`, `app/aprovacoes.html` | O token vaza para histórico, logs de proxy e Referer. Requisito: URL assinada de curta duração ou cookie. |
| R11 | Alto | **Código de reserva fraco e rotas abertas.** `'PF-' + Math.random` com 6 caracteres base36; consultar, remarcar e cancelar não exigem login nem têm rate limit. | 4328, 4411–4462 | É possível testar códigos por força bruta e cancelar ou mover sessões de outras pessoas. Requisito: código aleatório criptográfico, exigir a conta dona e rate limit. |
| R12 | Alto | **Sem rate limit nem captcha** em login, cadastro, conta, Google, leads públicos, agendamento (12 sessões por chamada, chamadas ilimitadas) e avaliações. | 982, 1000, 1192, 1330, 4331, 4465, 4488, 1113 | Força bruta de senha, spam no CRM e na agenda, avaliações falsas (contas sem verificação). |
| R13 | Alto | **Furos de posse no perfil fisio.** No `PUT` de evolução ou tratamento, o body pode trocar `paciente_id` para um paciente que não é dele. O `POST` de evolução não confere `tratamento_id` nem `sessao_id`. O fisio lê a comissão dos colegas. | 762, 755, 3780; 750 | Vazamento e mistura de prontuários dentro da clínica. |
| R14 | Alto | **Superadmin sem revalidação.** O `sa` vem do token e nunca é conferido no banco. Login pelo Google entra na conta de superadmin. A impersonação gera um token comum de gestor de 30 dias, sem marca nem auditoria. | 742, 899, 3867–3872, 1245–1260, 4070–4082 | Revogar o superadmin não tem efeito imediato, e as ações durante a impersonação não deixam rastro. Requisito: claim de impersonação, expiração curta e log. |
| R15 | Médio | **Condições de corrida.** O PATCH de status lê e grava fora de transação (dois cliques "realizada" contam duas sessões). Gerar comissão não tem UNIQUE e duplica a despesa. O limite de 12 fotos é checado e depois inserido. A venda de pacote soma no navegador. Converter o mesmo lead duas vezes duplica o paciente. `preencherSlugs` roda depois do COMMIT sem lock e pode responder 500 com a conta criada. `POST /api/usuarios` checa `fisio_id` sem constraint. | 3834–3844, 2072–2081, 1977–1983, `financeiro.html:514`, 3855–3864, 1209, 1276, 486–496, 1396 | Contadores e financeiro errados. Requisito: transações, constraints únicas e operações atômicas no servidor (ex.: "vender pacote", "dar baixa em sessão"). |
| R16 | Médio | **Dados derivados inconsistentes.** `sessoes_feitas` não é recalculado quando a sessão é apagada ou editada pelo CRUD. Pacote e convênio do paciente são texto: renomear um pacote quebra o vínculo, e dois pacotes com o mesmo nome duplicam linhas no JOIN da comissão. | 3776–3803, 52, 49, 2035 | O saldo de sessões e a comissão podem ficar errados. Requisito: pacote vendido como entidade própria (paciente ↔ pacote ↔ pagamento) e saldo derivado das sessões. |
| R17 | Médio | **Exclusão física do profissional pela clínica.** Apaga avaliações, galeria e notificações em cascata e solta o `fisio_id` do histórico, que perde a autoria. O usuário fica órfão com perfil `fisio` e sem ficha. A exclusão pelo superadmin é lógica. | 1717, 200, 288, 313, 1713–1715 vs 3988 | Perda de histórico e de comissões; comportamentos diferentes para a mesma ação. |
| R18 | Médio | **Exposição de dados pessoais.** As avaliações públicas devolvem nome completo e foto do avaliador. O convite revela se um e-mail tem login no PerFisio e o nome da pessoa. As campanhas não têm descadastro, e o corpo leva o nome do paciente sem escape no HTML. | 1085, 1097–1099; 1782–1791; 2127–2145 | LGPD e enumeração de usuários. |
| R19 | Médio | **Arquivos em `bytea`, sem cota.** JSON de até 12 MB inteiro em memória. Anexo de até 8 MB, foto e logo de até 4 MB, galeria com 12 fotos, sem limite total por clínica. O mime é o declarado pelo cliente, sem checar o conteúdo; o mime da imagem do post social nem é validado. Falta o header `nosniff`. | 734, 1871–1893, 1922–1985, 2212–2229 | O banco e os backups incham, e um arquivo pode ser servido com tipo errado. Requisito: storage de objetos, limites por clínica e checagem de tipo pelo conteúdo. |
| R20 | Médio | **Validação fraca de entrada.** Data e hora em texto livre; `mes` sem formato; `eva` sem faixa; e-mail sem regex no register e em `/api/usuarios`; senha sem mínimo em `/api/usuarios` e `/api/admin/usuarios`; `filtro` e `status` livres; `PUT /api/clinica` grava `perfil` arbitrário e não deixa limpar campos (COALESCE); `from` e `to` sem limite na agenda pública. | vários; 1192–1195, 1389–1391, 1368–1379, 2021, 4316–4324 | Dados sujos e erros 500. Requisito: DTOs validados (class-validator, zod) com enums. |
| R21 | Médio | **`urlBase` confia no `Host`.** Sem `APP_URL`, os links de verificação, convite e retorno da Stripe usam `Host` e `X-Forwarded-Proto` da requisição. | 2298–2299 | Host header injection em e-mails. Requisito: `APP_URL` obrigatório. |
| R22 | Médio | **Segredos e recuperação.** O token de verificação é salvo em texto puro. Não há "esqueci a senha" nem troca de senha pelo próprio usuário. A senha provisória volta em claro na resposta. | 1179–1182, 1475 | — |
| R23 | Médio | **Pré-sequestro de conta.** A conta de paciente não verifica e-mail, e o login Google liga pelo e-mail; o mesmo vale para usuários da clínica. | 982–998, 1034, 1245 | Quem pré-cadastra o e-mail da vítima com senha divide a conta com ela depois. |
| R24 | Médio | **Webhook engole erros.** Responde 200 mesmo quando o processamento falha, então a Stripe não reenvia. | 730–731 | Assinatura dessincronizada. A exclusão de clínica também não cancela a assinatura (4094). |
| R25 | Baixo | **Fuso horário.** "Hoje" é calculado em UTC no Node (`toISOString`) e com `CURRENT_DATE` no banco. | 4334, 4425, 2021, 1152 | Depois das 21 h em Brasília, "hoje" vira amanhã: datas e meses errados. Requisito: `America/Sao_Paulo` explícito. |
| R26 | Baixo | **Caches em memória.** Perfil por 30 s, host por 60 s, rate limit de reenvio. | 847, 572, 1316 | A revogação atrasa, e não funciona com várias instâncias. |
| R27 | Baixo | **Escala.** GET genérico sem paginação; relatórios montados no navegador; faltam índices em `clinica_id` e nas FKs; `preencherSlugs` varre as tabelas inteiras a cada cadastro; campanha enviada dentro da requisição. | 3755, 1.6, 492–498, 2139 | — |
| R28 | Baixo | **Rotas mortas** (nenhuma tela chama): `/api/conta/agendamentos`, `/api/public/galeria/:fisioId`, `/api/public/perfis`, `/api/public/posts*`, `/api/admin/posts*` e a tabela `posts`. `agenda_online` não é aplicado. | 1144, 2001, 4483, 4122–4169 | Superfície sem dono. Decidir se migra ou se apaga. |

**Sem SQL injection.** Toda interpolação em SQL vem de listas fixas: `TABLES` e `tableGuard` (3703, 3729), `TABELAS_SLUG` (476), as listas de colunas do admin (2234, 3956, 3965, 4157) e `HORAS_TOKEN` (1181). Os valores sempre vão por parâmetro. Manter isso no Kysely.

---

## 8. Telas que usam cada rota

`sidebar.js` entra em todas as páginas de `app/*.html`; `conta.js` entra em `fisio.html`, `perfil-curto.html` e `curso.html`.

| Rota | Telas |
|---|---|
| POST `/api/auth/login` | `login.html`, `admin/index.html` |
| POST `/api/auth/register` | `login.html`, `cadastro.html` |
| POST `/api/auth/google` | `login.html`, `cadastro.html` |
| GET `/verificar-email` | `verificar-email.html` (link do e-mail) |
| GET `/api/auth/verificacao`, POST `/api/auth/reenviar-verificacao` | `assets/js/sidebar.js` |
| GET `/api/me` | `sidebar.js`, `app/agenda.html`, `app/prontuarios.html`, `cadastro.html`, `admin/index.html` |
| POST `/api/conta/registrar`, `/login`, `/google`; GET `/api/conta/me` | `assets/js/conta.js` (em `fisio.html`, `perfil-curto.html`, `curso.html`) |
| GET `/api/conta/agendamentos` | — (morta) |
| GET `/api/public/avaliacoes/:fisio` | `fisio.html`, `perfil-curto.html` |
| GET `/api/avaliacoes/:fisio/minha`, POST `/api/avaliacoes`, DELETE `/api/avaliacoes/:fisio` | `fisio.html`, `perfil-curto.html` |
| GET `/api/clinica` | `app/configuracoes.html`, `app/dashboard.html`, `app/cartao.html`, `app/prontuarios.html` |
| PUT `/api/clinica` | `app/configuracoes.html`, `cadastro.html` |
| POST/DELETE `/api/clinica/logo` | `app/configuracoes.html` |
| GET `/api/public/clinica-logo/:id` | `app/cartao.html` |
| GET `/api/usuarios` | `app/configuracoes.html`, `app/equipe.html` |
| POST `/api/usuarios` | `app/configuracoes.html` |
| GET `/api/fisios` | `app/agenda.html`, `configuracoes`, `crm`, `cursos`, `dashboard`, `equipe`, `financeiro`, `pacientes`, `prontuarios`, `relatorios`, `cartao`; `cadastro.html` |
| POST `/api/fisios` | `app/equipe.html` |
| PUT `/api/fisios/:id` | `app/equipe.html`, `cadastro.html` |
| DELETE `/api/fisios/:id` | `app/equipe.html` |
| POST/DELETE `/api/fisios/:id/acesso` | `app/equipe.html` |
| GET `/api/fisios/slug-disponivel`, PUT `/api/fisios/:id/slug` | `cadastro.html`, `assets/js/username.js` (em `app/agenda.html`, `app/equipe.html`) |
| GET/PUT `/api/fisios/:id/pacotes` | `app/equipe.html` |
| POST/DELETE `/api/fisios/:id/foto` | `app/equipe.html` (POST também em `cadastro.html`) |
| GET/POST `/api/fisios/:id/galeria`, DELETE `/api/fisio-galeria/:id` | `app/equipe.html` |
| GET `/api/public/fisio-foto/:id` | `index.html`, `fisio.html`, `perfil-curto.html`, `clinica.html`, `cidade.html`, `app/equipe.html`; og:image das páginas SEO |
| GET `/api/public/galeria-foto/:id` | `fisio.html`, `app/equipe.html` |
| GET `/api/public/galeria/:fisioId` | — (morta) |
| GET `/api/public/qrcode/:slug.svg` | `app/cartaz.html`, `app/cartao.html` |
| GET `/api/public/qrcode-clinica/:slug.svg` | `app/cartao.html` |
| GET/POST `/api/fisios/convites`, DELETE `/api/fisios/convites/:id` | `app/equipe.html` |
| GET `/api/convites`, POST `/api/convites/:id/:acao` | `assets/js/sidebar.js` |
| GET `/api/notificacoes`, POST `/api/notificacoes/lidas` | `assets/js/sidebar.js` |
| GET `/api/pacientes` | `app/agenda`, `dashboard`, `equipe`, `financeiro`, `marketing`, `pacientes`, `prontuarios`, `relatorios` |
| POST `/api/pacientes` | `app/pacientes.html`, `app/agenda.html` |
| PUT `/api/pacientes/:id` | `app/pacientes.html`, `app/prontuarios.html`, `app/financeiro.html` (venda de pacote) |
| DELETE `/api/pacientes/:id` | `app/pacientes.html` |
| GET/POST/PUT `/api/tratamentos` | `app/prontuarios.html`, `app/agenda.html` (GET e POST) |
| GET/POST/DELETE `/api/evolucoes` | `app/prontuarios.html` |
| GET/POST `/api/anexos`, DELETE `/api/anexos/:id`, GET `/api/anexos/:id/arquivo` | `app/prontuarios.html` |
| GET `/api/sessoes` | `app/agenda`, `dashboard`, `equipe`, `prontuarios`, `relatorios` |
| POST/PUT/DELETE `/api/sessoes` | `app/agenda.html` |
| GET `/api/sessoes/ocupadas` | `app/agenda.html` |
| PATCH `/api/sessoes/:id/status` | `app/agenda.html`, `app/dashboard.html` |
| GET `/api/leads` | `app/crm.html`, `app/dashboard.html`, `app/relatorios.html` |
| POST/PUT/DELETE `/api/leads` | `app/crm.html` |
| POST `/api/leads/:id/converter` | `app/crm.html` |
| GET `/api/pacotes` | `app/financeiro.html`, `app/pacientes.html`, `app/equipe.html` |
| POST/PUT/DELETE `/api/pacotes` | `app/financeiro.html` |
| GET `/api/pagamentos` | `app/financeiro`, `dashboard`, `equipe`, `relatorios` |
| POST/PUT/DELETE `/api/pagamentos` | `app/financeiro.html` |
| `/api/convenios` (GET, POST, DELETE) | `app/financeiro.html` |
| `/api/despesas` (GET, POST, PUT, DELETE) | `app/financeiro.html` |
| GET `/api/financeiro/comissoes`, POST `/api/financeiro/comissoes/gerar` | `app/financeiro.html` |
| GET `/api/marketing/status`, GET `/api/campanhas`, POST `/api/campanhas/enviar` | `app/marketing.html` |
| GET `/api/social`, GET `/api/social/:id/imagem`, POST `/api/social/:id/aprovar`, POST `/api/social/:id/ajustes` | `app/aprovacoes.html` |
| `/api/admin/social` (GET, POST, PUT, DELETE) | `admin/index.html` |
| GET/PUT/DELETE `/api/dominio`, POST `/api/dominio/verificar` | `app/configuracoes.html` |
| GET `/api/public/clinica-do-host` | `clinica.html` |
| GET `/api/public/planos` | `planos.html` |
| GET `/api/billing`, POST `/api/billing/checkout`, `/portal`, `/licencas`, `/social`, `/cursos`, `/sincronizar` | `app/assinatura.html` |
| POST `/api/stripe/webhook` | Stripe |
| `/api/admin/clinicas` (GET, POST, GET/PUT/PATCH/DELETE `:id`, `restaurar`, `impersonar`), GET `/api/admin/metricas` | `admin/index.html` |
| `/api/admin/fisios` (GET, POST, PUT/DELETE `:id`, `restaurar`, `slug`) | `admin/index.html` |
| POST `/api/admin/usuarios`, PUT `/api/admin/usuarios/:id/senha` | `admin/index.html` |
| `/api/admin/posts*`, `/api/public/posts*`, `/api/public/perfis` | — (mortas) |
| GET `/api/public/config` | `index.html`, `fisio.html`, `clinica.html`, `app/equipe.html`, `login.html`, `cadastro.html`, `assets/js/conta.js` |
| GET `/api/public/cidades` | `index.html`, `cidade.html` |
| GET `/api/public/profissionais` | `index.html`, `cidade.html` (`?cidade=`) |
| GET `/api/public/profissionais/:id` | `fisio.html`, `perfil-curto.html`, `app/cartaz.html` |
| GET `/api/public/clinicas/:id` | `clinica.html` |
| GET `/api/public/agenda/:fisioId` | `fisio.html`, `perfil-curto.html` |
| POST `/api/public/agendar` | `fisio.html`, `perfil-curto.html` |
| GET `/api/public/reserva/:codigo`, POST `…/remarcar`, POST `…/cancelar` | `fisio.html` |
| POST `/api/public/leads-profissional` | `fisio.html`, `index.html` |
| POST `/api/public/leads` | `clinica.html` |
