# Levantamento do backend — parte 2 (`server/server.js` 2473–5278)

Escopo: LOJA, CURSOS, VAGAS, APRESENTAÇÃO COM A MARI e tudo o que vem depois no arquivo — CRUD genérico `/api/:table`, ações especiais da agenda/CRM, superadmin (clínicas, profissionais, usuários, impersonação), blog, diretório público e agendamento online, roteamento por host, páginas com SEO montadas no servidor, sitemap/robots, estático, 404, tratador de erro e boot.
Base: branch `backend-nest`, commit `9cc235d`. Levantamento só por leitura de código (nada foi executado nem alterado).

Convenções deste documento:
- "linha N" e "`:N`" = `server/server.js:N`.
- **Quem chama**: *público* (sem token); *auth* = middleware `auth` (`:951`) — qualquer usuário de clínica com JWT válido, exceto token de paciente (`tipo:'conta'` → 403); o perfil `fisio` ainda passa pelo filtro global `REGRAS_FISIO` (`:749-775`, aplicado em `:890-949`), que responde 403 a tudo que não está na lista; *superadmin* = `superauth` (`:3867`, exige `sa` no JWT); *conta* = `authConta` (`:969`, token de paciente/aluno).
- Todo handler é envolvido por `envolver` (`:680-693`): exceção em handler async vai para o tratador de erro final (`:5235`).

---

## 1. Esquema usado

### 1.1 Tabelas dos módulos deste intervalo (todas criadas no `SCHEMA`, `:21-467`, executado a cada boot em `:5264`)

| Tabela (linha) | Colunas | Restrições e índices | Escopo / dono |
|---|---|---|---|
| `produtos` (`:319`) | `id uuid PK`, `slug text UNIQUE`, `nome NOT NULL`, `categoria NOT NULL DEFAULT 'Geral'`, `marca`, `resumo`, `descricao`, `especificacoes jsonb DEFAULT '[]'`, `preco numeric(10,2) DEFAULT 0`, `preco_de numeric(10,2)`, `estoque int DEFAULT 0`, `icone DEFAULT 'caixa'`, `cor DEFAULT '#0DA189'`, `destaque bool`, `ativo bool DEFAULT true`, `teste bool`, `criado_em` | `slug` único; sem CHECK de preço ≥ 0 | Global (catálogo único do PerFisio; só superadmin escreve) |
| `pedidos` (`:338`) | `id`, `codigo text NOT NULL UNIQUE`, `clinica_id → clinicas ON DELETE SET NULL`, `usuario_id → usuarios ON DELETE SET NULL`, `nome`, `email` (NOT NULL), `telefone`, `cep`, `endereco`, `cidade`, `obs`, `profissional bool`, `desconto_pct numeric(5,2)`, `subtotal`, `desconto`, `frete`, `total` (numeric(10,2)), `status text DEFAULT 'novo'`, `pagamento text`, `criado_em` | `pedidos_clinica_idx (clinica_id, criado_em DESC)` (`:355`); status sem CHECK | `clinica_id` nulo para visitante; com valor quando o comprador está logado numa clínica ativa |
| `pedido_itens` (`:356`) | `id`, `pedido_id → pedidos ON DELETE CASCADE`, `produto_id → produtos ON DELETE SET NULL`, `nome`, `qtd int`, `preco numeric(10,2)` | `pedido_itens_idx (pedido_id)` (`:364`) | Via `pedido_id` (não tem `clinica_id`) |
| `clinicas.plano_cursos` (`:368`) | `boolean NOT NULL DEFAULT false` | — | Liga o add-on de cursos (mantido por `sincronizarAssinatura`, `:656-672`) |
| `cursos` (`:369`) | `id`, `clinica_id NOT NULL → clinicas CASCADE`, `fisio_id → fisios SET NULL`, `slug UNIQUE`, `titulo NOT NULL`, `resumo`, `descricao`, `publico`, `carga_horaria` (texto), `modalidade DEFAULT 'presencial'`, `local`, `cidade`, `link_online`, `preco numeric(10,2) DEFAULT 0`, `vagas int DEFAULT 0` (0 = sem limite), `cor`, `icone DEFAULT 'ideia'`, `publicado bool DEFAULT false`, `inscricoes_abertas bool DEFAULT true`, `criado_em` | `cursos_clinica_idx (clinica_id, criado_em DESC)` (`:386`); slug global | Clínica |
| `curso_encontros` (`:387`) | `id`, `curso_id NOT NULL → cursos CASCADE`, `titulo`, `data date NOT NULL`, `inicio text`, `fim text`, `ordem int` | `encontros_curso_idx (curso_id, data, ordem)` (`:393`) | Via `curso_id` |
| `inscricoes` (`:394`) | `id`, `curso_id → cursos CASCADE`, `conta_id → contas SET NULL`, `codigo UNIQUE`, `nome`, `email` (NOT NULL), `telefone`, `crefito`, `obs`, `valor numeric(10,2)`, `status DEFAULT 'pendente'` (pendente/confirmada/cancelada), `pagamento text`, `criado_em` | `inscricoes_curso_email_uniq (curso_id, lower(email)) WHERE status <> 'cancelada'` (`:405`) | Via `curso_id` (sem `clinica_id`) |
| `presencas` (`:407`) | `id`, `encontro_id → curso_encontros CASCADE`, `inscricao_id → inscricoes CASCADE`, `confirmada bool` (aluno), `presente bool` (chamada), `atualizado_em` | `UNIQUE (encontro_id, inscricao_id)` | Via encontro/inscrição; nada garante que ambos sejam do mesmo curso |
| `vagas` (`:419`) | `id`, `clinica_id NOT NULL → clinicas CASCADE`, `slug UNIQUE`, `titulo`, `tipo DEFAULT 'clt'`, `resumo`, `descricao`, `requisitos`, `beneficios`, `especialidade`, `modalidade DEFAULT 'presencial'`, `local`, `cidade`, `bairro`, `jornada`, `salario_min/max numeric(10,2)`, `salario_periodo DEFAULT 'mes'`, `salario_combinar bool`, `posicoes int DEFAULT 1`, `empresa`, `contato_email`, `contato_whatsapp`, `link_externo`, `expira_em date`, `publicado bool DEFAULT false`, `aberta bool DEFAULT true`, `criado_em` | `vagas_clinica_idx (clinica_id, criado_em DESC)` (`:441`); enums só no código (`:3304-3307`) | Clínica (não é add-on) |
| `candidaturas` (`:442`) | `id`, `vaga_id → vagas CASCADE`, `fisio_id → fisios SET NULL`, `conta_id → contas SET NULL`, `codigo UNIQUE`, `nome`, `email`, `telefone`, `crefito`, `cidade`, `perfil_url`, `mensagem`, `status DEFAULT 'nova'`, `visto_em`, `criado_em` | `candidaturas_vaga_email_uniq (vaga_id, lower(email))` (`:454`, inclusive recusadas); `candidaturas_vaga_idx` (`:455`) | Via `vaga_id` (sem `clinica_id`) |
| `demos` (`:457`) | `id`, `codigo UNIQUE`, `nome`, `email`, `whatsapp`, `crefito`, `cidade`, `interesse`, `obs`, `data date`, `hora text`, `origem`, `status DEFAULT 'marcada'`, `criado_em` | `demos_horario_uniq (data, hora) WHERE status <> 'cancelada'` (`:466`) — impede dois agendamentos no mesmo horário | Global (agenda da Mari; superadmin) |
| `posts` (`:122`) | `id`, `slug UNIQUE`, `titulo`, `resumo`, `conteudo NOT NULL`, `categoria DEFAULT 'Gestão'`, `emoji`, `autor`, `publicado bool DEFAULT true`, `publicado_em date`, `criado_em` | slug único | Global (blog do superadmin; hoje sem tela) |

Nenhum status tem CHECK no banco; os enums vivem no código: `STATUS_PEDIDO` (`:2902`), `STATUS_INSCRICAO` (`:3087`), `TIPOS_VAGA`/`MODALIDADES_VAGA`/`PERIODOS_VAGA`/`STATUS_CANDIDATURA` (`:3304-3307`), `STATUS_DEMO` (`:3686`).

### 1.2 Tabelas criadas antes da linha 2473 e usadas aqui (colunas de que este intervalo depende)

- `clinicas` (`:22` + ALTERs `:164-240`, `:368`): `id, nome, slug, email, telefone, endereco, horario, cnpj, perfil jsonb` (chaves lidas: `visivel`, `agenda_online`, `bio`, e a tela lê `titulo`, `faixa_preco`), `ativa, excluida_em, plano_social, plano_cursos, dominio, dominio_status, stripe_customer_id, stripe_subscription_id, assinatura_status, licencas, assinatura_fim, criado_em`.
- `usuarios` (`:29`): `id, clinica_id, nome, email, senha_hash, perfil` (`gestor`/`fisio`/`recepcao`/`superadmin`), `fisio_id, superadmin, ultimo_acesso, criado_em`.
- `fisios` (`:38` + `:213-268`): `id, clinica_id, pessoa_id, slug, nome, crefito, esp, cor, comissao, ativo, publico, especialidades, domiciliar, bairro, cidade, lat, lng, preco` (texto antigo), `valor_consulta, bio, whatsapp, tratamentos, regioes, instagram, foto, foto_mime, excluido_em, criado_em`. Índices `fisios_slug_uk`, `fisios_pessoa_idx`, `fisios_pessoa_clinica_uniq`.
- `fisio_slugs_antigos` (`:242`), `fisio_pacotes` (`:251`), `fisio_fotos` (`:310`, só `id, nome, fisio_id, criado_em`), `pacotes` (`:85`), `notificacoes` (`:285`, escrita via `notificar` `:1730`).
- `contas` (`:181`): `id, nome, email UNIQUE, telefone` (conta de paciente/aluno; criada sem verificação de e-mail em `:982`).
- `pacientes` (`:45`): `id, clinica_id, nome, telefone, fisio_id, status, queixa, conta_id` (`:190`), `pacote_nome, sessoes_total, sessoes_feitas`.
- `sessoes` (`:66`): `id, clinica_id, paciente_id, fisio_id, tipo, data, hora, duracao, obs, status, reserva` (`:235`).
- `leads` (`:56`), `pagamentos` (`:92`) e as demais tabelas do CRUD genérico (`TABLES`, `:3703-3716`): `fisios, pacientes, leads, sessoes, tratamentos, evolucoes, pacotes, pagamentos, convenios, despesas`.

### 1.3 Notas para o desenho com RLS
- `pedido_itens`, `curso_encontros`, `inscricoes`, `presencas` e `candidaturas` não têm `clinica_id`: a política de RLS teria de fazer JOIN até `cursos`/`vagas`/`pedidos`. Melhor denormalizar `clinica_id` e usar FKs compostas `(clinica_id, id)` para impedir referência cruzada entre clínicas (ver 6.12).
- `produtos`, `demos`, `posts` são globais (só superadmin escreve); `pedidos` tem dono opcional (visitante).
- Códigos públicos (`pedidos.codigo`, `inscricoes.codigo`, `candidaturas.codigo`, `demos.codigo`, `sessoes.reserva`) são credenciais de acesso sem senha — hoje são buscados com `upper(codigo) = upper($1)` sem índice funcional (seq scan).

---

## 2. Rotas

83 rotas de API neste intervalo (+ 24 registros de páginas/SEO, seção 3). Colunas: **L** = linha; **T** = tabelas (r = lê, w = escreve).

### 2.1 LOJA (`:2473-2918`)

Constantes: `LOJA = { desconto: LOJA_DESCONTO_FISIO||5, frete: 29.9, freteGratis: 399 }` (`:2477`); `PRODUTO_COLS` (`:2483`); 34 produtos de teste semeados por `seedLoja` quando a tabela está vazia (`:2488-2653`, chamado no boot `:5269`).

| L | Rota | Quem | Entrada e validação | T | Saída (campos que a tela usa) | Efeitos / status |
|---|---|---|---|---|---|---|
| 2655 | `GET /api/public/loja/produtos` | público | `?categoria` (igualdade), `?q` (ILIKE em nome/resumo/categoria/marca; `%`/`_` do usuário não escapados) | r produtos (`ativo`) | `{loja, categorias:[{categoria,n}], produtos:[id,slug,nome,categoria,marca,resumo,descricao,especificacoes,preco,preco_de,estoque,icone,cor,destaque,ativo]}` | 200 |
| 2670 | `GET /api/public/loja/produtos/:slug` | público | slug | r produtos | `{loja, produto, relacionados}` (≤4 da mesma categoria) | 404 |
| 2709 | `GET /api/loja/resumo` | público; token opcional (`quemPede` `:2682`) | — | r usuarios ⨝ clinicas | `{loja, profissional, desconto_pct, nome, email, clinica_nome}` | 200 sempre (token inválido = visitante) |
| 2720 | `POST /api/loja/pedidos` | público; token de usuário opcional dá desconto (perfil fisio liberado em `:770`) | `itens[{id uuid, qtd}]` (dedup; qtd 1–99; itens inativos ignorados); `nome`≥3 (ou do login), `email` regex (ou do login), `telefone` 10–13 dígitos, `endereco`≥8, `cidade` obrigatória; `cep`, `obs` livres. Preço sempre do banco; **estoque não é checado** | r produtos; w pedidos, pedido_itens (transação `:2752-2775`) | 201 `{codigo, subtotal, desconto, frete, total, desconto_pct, profissional, checkout}` | `notificar` à clínica do comprador (`:2777`); Stripe Checkout `mode:'payment'` BRL com linhas já descontadas + linha "Frete", `success_url https://HOST_CANONICO/loja?pedido=COD&pago=1`, `cancel_url …/loja?pedido=COD`, `metadata.pedido` (`:2787-2808`); grava `pedidos.pagamento='stripe:cs_…'`; falha da Stripe só loga (pedido fica `novo`). 400 validação; 500 erro de banco |
| 2813 | `GET /api/public/loja/pedido/:codigo` | público (só o código) | código (case-insensitive) | r pedidos, pedido_itens | `{codigo,nome,cidade,status,profissional,desconto_pct,subtotal,desconto,frete,total,criado_em,itens[{nome,qtd,preco}]}` | 404 |
| 2827 | `GET /api/loja/pedidos` | auth (inclui fisio, `:769`) | — | r pedidos ⨝ itens `WHERE clinica_id` | array `{id,codigo,status,profissional,desconto_pct,subtotal,desconto,frete,total,criado_em,cidade,itens}` (≤60) | 200 |
| 2840 | `GET /api/admin/produtos` | superadmin | — | r produtos (inclusive inativos) | `{loja, produtos:[…PRODUTO_COLS, teste, criado_em]}` | 200 |
| 2848 | `POST /api/admin/produtos` | superadmin | `nome` obrigatório; slug do nome (+sufixo base36 se existir); `preco` `Number()||0`, `estoque` parseInt, sem checar negativos; `especificacoes` array | w produtos | 201 PRODUTO_COLS | 400 |
| 2865 | `PUT /api/admin/produtos/:id` | superadmin | campos de `CAMPOS_PRODUTO` (`:2845`) + `especificacoes`; slug não muda | w produtos | PRODUTO_COLS | 400 nada a alterar; 404 |
| 2883 | `DELETE /api/admin/produtos/:id` | superadmin | id | w produtos (DELETE físico; itens antigos ficam com `produto_id` nulo) | `{removidos}` | 200 |
| 2888 | `GET /api/admin/pedidos` | superadmin | — | r pedidos ⨝ clinicas ⨝ itens (≤200) | `{id,codigo,status,nome,email,telefone,cep,endereco,cidade,obs,profissional,…valores,pagamento,criado_em,clinica_nome,itens}` | 200 |
| 2903 | `PUT /api/admin/pedidos/:id` | superadmin | `status ∈ novo/pago/enviado/entregue/cancelado` (qualquer transição) | w pedidos | `{codigo, clinica_id, status, total}` | `notificar` à clínica (exceto `novo`); 400/404 |

### 2.2 CURSOS (`:2920-3297`)

Painel exige `plano_cursos` (`clinicaDeCursos` `:2937` → 403 `{codigo:'sem_plano_cursos'}`); perfil `fisio` recebe 403 em todas as rotas de painel (não estão em `REGRAS_FISIO`). Público usa `CURSO_PUBLICO = publicado AND clínica ativa, não excluída AND plano_cursos` (`:2928`). `OCUPADAS` = inscrições não canceladas (`:2935`).

| L | Rota | Quem | Entrada e validação | T | Saída | Efeitos / status |
|---|---|---|---|---|---|---|
| 2960 | `GET /api/cursos` | auth + plano | — | r cursos, fisios, curso_encontros, inscricoes | `{clinica:{nome}, cursos:[CURSO_COLS, fisio_nome, encontros[{id,titulo,data,inicio,fim,ordem}], inscritos, confirmados, receita]}` | 403/404 |
| 2972 | `POST /api/cursos` | auth + plano | `titulo`≥4; `modalidade` → online/presencial; `cidade` normalizada IBGE ou texto livre (`:3065`); `preco` `Number()||0` (aceita negativo); `vagas` parseInt; `cor`/`icone`/`link_online` livres; **`fisio_id` sem checar se é da clínica**; `encontros[]` | w cursos, curso_encontros (curso e encontros em transações separadas) | 201 `{id, slug}` | slug global gerado por `slugDeCurso` (`:2950`, corrida → 23505 → 500) |
| 2991 | `PUT /api/cursos/:id` | auth + plano | campos `CAMPOS_CURSO` (`:2956`) + `encontros[]` (lista inteira substitui a anterior) | w cursos, curso_encontros (apagar encontro apaga presenças em cascata) | `{ok:true}` | 400 nada; 404; dono checado em `salvarEncontros` (`:3031-3034`, mas o 404 dali vira 500 — ver 6.16) |
| 3015 | `DELETE /api/cursos/:id` | auth + plano | id | r inscricoes (contagem **sem filtro de clínica**); w cursos | `{removidos}` | 409 se houver inscrição não cancelada |
| 3071 | `GET /api/cursos/:id/inscricoes` | auth + plano | id (dono checado) | r cursos, encontros, inscricoes, presencas | `{curso:{id,titulo,encontros}, inscricoes:[{id,codigo,nome,email,telefone,crefito,obs,status,valor,pagamento,criado_em,presencas[{encontro_id,confirmada,presente}]}]}` | 404 |
| 3088 | `PUT /api/inscricoes/:id` | auth + plano | `status ∈ pendente/confirmada/cancelada`; escopo por JOIN `cursos.clinica_id` | w inscricoes | `{codigo, status}` | confirmar sem pagamento grava `pagamento='confirmado pela clínica'`; reativar não checa lotação e pode bater no índice único (23505 → 500) |
| 3102 | `POST /api/encontros/:id/chamada` | auth + plano | encontro da clínica (checado); `presencas[{inscricao_id uuid, presente true/false/null}]` — **inscrição não é checada como do mesmo curso** | w presencas (upsert `presente`) | `{ok, marcados}` (conta também os inválidos) | 404 |
| 3122 | `GET /api/public/cursos` | público | `?cidade` (slug → cidade real), `?modalidade`, `?q` (a tela não usa: filtra no navegador) | r cursos, clinicas, fisios, encontros, inscricoes | `{cursos:[CURSO_COLS (**inclui link_online**), clinica_nome, clinica_slug, fisio_nome, encontros, inscritos], cidades:[{cidade,n}]}` (≤100, ordem pela 1ª data) | 200 |
| 3149 | `GET /api/public/cursos/:slug` | público | slug | idem | CURSO_COLS + `clinica_telefone, fisio_nome, fisio_slug, fisio_esp, fisio_tem_foto, fisio_id, encontros, inscritos, vagas_restantes` | 404 |
| 3174 | `POST /api/public/cursos/:slug/inscrever` | público; token `conta` opcional (`contaDoAluno` `:3165`) liga `conta_id` | curso público; `inscricoes_abertas` (409); lotação `inscritos >= vagas` (409); `nome`≥3, `email` regex, `telefone` 10–13 dígitos; `crefito`, `obs` livres; e-mail já inscrito → **409 `{erro, codigo, inscricao}` com o código existente** | r cursos, inscricoes; w inscricoes | 201 `{codigo, status, valor, checkout}` | código `CUR-XXXXXX` (`:3207`); grátis → `confirmada`, pago → `pendente`; `notificar` à clínica; com Stripe: Checkout `mode:'payment'` (`success_url …/inscricao/COD?pago=1`, `cancel_url …/curso/slug`, `metadata.inscricao`) e grava `pagamento='stripe:cs_…'`. **Nenhum e-mail ao aluno** |
| 3264 | `GET /api/public/inscricao/:codigo` | público (código) | código | r inscricoes, cursos, clinicas, fisios, encontros, presencas | `{id,codigo,nome,email,status,valor,criado_em,titulo,slug,resumo,modalidade,local,cidade,link_online,cor,icone,carga_horaria,clinica_nome,fisio_nome,encontros,presencas}` | 404; `link_online` vem mesmo com status `pendente` |
| 3270 | `POST /api/public/inscricao/:codigo/presenca` | público (código) | `encontro_id` uuid do curso; `vai` true/false/null; sem limite de data no servidor | w presencas (upsert `confirmada`) | `{ok, encontro_id, confirmada}` | 409 cancelada; 400 encontro inválido |
| 3288 | `GET /api/conta/cursos` | conta | — | r inscricoes (por `conta_id` **ou** e-mail da conta), cursos, clinicas, encontros | `[{codigo,status,valor,criado_em,titulo,slug,modalidade,cidade,cor,icone,clinica_nome,comeca}]` | sem tela no front |

### 2.3 VAGAS (`:3299-3539`)

Qualquer clínica ativa usa (sem plano); perfil `fisio` recebe 403 no painel. `VAGA_PUBLICA = publicado AND clínica ativa, não excluída AND (expira_em IS NULL OR expira_em >= current_date)` (`:3315`). `valorDeVaga` (`:3324`) força enums com padrão, `salario_*` numérico ou nulo, `posicoes`≥1, `expira_em` só `YYYY-MM-DD`, texto vazio → nulo; **URLs e e-mails não são validados**.

| L | Rota | Quem | Entrada e validação | T | Saída | Efeitos / status |
|---|---|---|---|---|---|---|
| 3344 | `GET /api/vagas` | auth | — | r vagas, candidaturas | `{vagas:[VAGA_COLS, candidatos, novas, entrevistas, ultima_candidatura]}` | 200 |
| 3354 | `POST /api/vagas` | auth | `titulo`≥4 + `CAMPOS_VAGA` (`:3319`) | w vagas | 201 `{id, slug}` | slug de título+cidade (cidade crua, antes de normalizar) |
| 3368 | `PUT /api/vagas/:id` | auth | `CAMPOS_VAGA` | w vagas (`WHERE id AND clinica_id`) | `{ok:true}` | 400/404 |
| 3383 | `DELETE /api/vagas/:id` | auth | id | r candidaturas (contagem **sem filtro de clínica**); w vagas | `{removidos}` | 409 se tiver candidato |
| 3394 | `GET /api/vagas/:id/candidaturas` | auth | id (dono checado) | r vagas, candidaturas, fisios; w candidaturas | `{vaga:{id,titulo,slug,tipo}, candidaturas:[{id,codigo,nome,email,telefone,crefito,cidade,perfil_url,mensagem,status,visto_em,criado_em,fisio_slug}]}` | marca `visto_em=now()` nas não vistas (`:3405`); 404 |
| 3409 | `PUT /api/candidaturas/:id` | auth | `status ∈ nova/triagem/entrevista/aprovada/recusada` (qualquer transição) | w candidaturas (escopo via EXISTS em vagas) | `{ok:true}` | 400/404; sem aviso ao candidato |
| 3421 | `GET /api/public/vagas` | público | `?cidade` (slug), `?tipo`, `?modalidade` (enums), `?q` (a tela não usa) | r vagas, clinicas, candidaturas | `{vagas:[VAGA_COLS, clinica_nome, clinica_slug, candidatos], cidades:[{cidade,n}], tipos:[{tipo,n}]}` (≤200) | 200 |
| 3453 | `GET /api/public/vagas/:slug` | público | slug | r vagas, clinicas | VAGA_COLS + `clinica_nome, clinica_slug, clinica_telefone` | 404 |
| 3462 | `POST /api/public/vagas/:slug/candidatar` | público (token `conta` opcional; a tela não envia) | vaga pública e `aberta` (409); `nome`≥3, `email`, `telefone` 10–13; `crefito`, `cidade` (normalizada ou crua), `perfil_url`, `mensagem` livres; e-mail repetido → **409 `{erro, codigo, candidatura}`** | r vagas, fisios; w candidaturas | 201 `{codigo, status}` | código `VAG-XXXXXX`; `fisio_id` deduzido de `perfil_url` por regex `/fisioterapeuta/{slug}` (`:3490`, de qualquer domínio); `notificar` à clínica; nenhum e-mail |
| 3520 | `GET /api/public/candidatura/:codigo` | público (código) | código | r candidaturas, vagas, clinicas | `{codigo,nome,email,telefone,crefito,cidade,mensagem,status,criado_em,titulo,slug,tipo,modalidade,vaga_cidade,local,empresa,aberta,publicado,clinica_nome}` | 404 |
| 3532 | `GET /api/conta/candidaturas` | conta | — | r candidaturas (por `conta_id` **ou** e-mail da conta) | `[{codigo,status,criado_em,titulo,slug,tipo,cidade,empresa,clinica_nome}]` | sem tela no front |

### 2.4 APRESENTAÇÃO COM A MARI (`:3541-3701`)

| L | Rota | Quem | Entrada e validação | T | Saída | Efeitos / status |
|---|---|---|---|---|---|---|
| 3584 | `GET /api/public/mari/agenda` | público | `?from`, `?to` (`YYYY-MM-DD`; padrão hoje em SP → hoje+60 dias UTC; intervalo não limitado) | r demos (`status <> 'cancelada'`) | `{dias, horas, duracao, janela, agora:'YYYY-MM-DD HH:MM' (SP + 3h), ocupados:[{data,hora}]}` | 200 |
| 3618 | `POST /api/public/mari/agendar` | público | `nome`≥3, `email`, `whatsapp` 10–13 dígitos, `data`+`hora` por `horarioValido` (`:3574`); `crefito`, `cidade`, `interesse`, `obs`, `origem` livres | r/w demos | 201 `{codigo, data, hora, duracao, quando, inicio_utc, fim_utc}` (a tela monta o `.ics`) | 409 se o e-mail já tem conversa `marcada` futura; 409 se o horário foi tomado (23505 do índice parcial); e-mail para `MARI.email` e confirmação para o e-mail informado (`:3665-3674`, HTML com `esc`); falha de SMTP só loga |
| 3687 | `GET /api/admin/demos` | superadmin | — | r demos (≤200) | `{mari:{nome,duracao,horas,dias}, demos:[{id,codigo,nome,email,whatsapp,crefito,cidade,interesse,obs,status,origem,data,hora,criado_em}]}` | 200 |
| 3695 | `PUT /api/admin/demos/:id` | superadmin | `status ∈ marcada/confirmada/feita/faltou/cancelada` | w demos | `{codigo, status}` | cancelar libera o horário (índice parcial); nenhum e-mail |

### 2.5 CRUD genérico (`:3703-3803`)

`TABLES` (`:3703`) define as colunas graváveis por tabela; `JSONB_COLS = {avaliacao, itens}`; `ORDER` (`:3718`); `SELECT_COLS.fisios` evita devolver `foto` (`:3723`). `tableGuard` (`:3729`) → 404 para tabela fora da lista. As rotas com nome próprio (`/api/cursos`, `/api/vagas`, `/api/anexos`…) vêm antes e não caem aqui.

| L | Rota | Quem | Entrada e validação | T | Saída | Efeitos / status |
|---|---|---|---|---|---|---|
| 3734 | `GET /api/:table` | auth; fisio só `fisios/pacotes/convenios`, `sessoes` (travado no próprio), `pacientes/tratamentos/evolucoes` (escopo dos pacientes dele) | filtro de igualdade por qualquer coluna da lista (`?coluna=valor`); `sessoes`: `?from`, `?to` | r a tabela (`WHERE clinica_id`), fisios com colunas de vínculo (`vinculoFisioSQL` `:840`) e sem excluídos | `SELECT *` (ou `SELECT_COLS`) | valor inválido → 22P02/22007 → 400 |
| 3759 | `POST /api/:table` | auth; fisio só `pacientes`/`sessoes` (fisio_id forçado) e `evolucoes`/`tratamentos` (paciente dele) | colunas da lista; `''` → null; `sessoes` checa choque de agenda em outras clínicas (`choqueNaAgenda` `:818`) → 409; **FKs (paciente_id, fisio_id, tratamento_id, sessao_id) não são checadas contra a clínica** | w a tabela | linha criada | `fisios` → `preencherSlugs()`; erro → 400 `Dados inválidos` |
| 3776 | `PUT /api/:table/:id` | auth; fisio: `evolucoes/tratamentos` (dono), `pacientes` (dono, sem mexer em pacote) | idem; `fisios.publico=true` só na ficha que carrega o perfil (`ehFichaDoPerfil` `:835`); `sessoes` checa choque | w a tabela (`WHERE id AND clinica_id`) | linha atualizada | `leads` ganha `atualizado_em`; 404; 400 |
| 3800 | `DELETE /api/:table/:id` | auth; fisio só `evolucoes` (dono) | id | w a tabela (DELETE físico; `pacientes` apaga sessões/evoluções/anexos em cascata) | `{ok}` | 200 |

### 2.6 Ações especiais (`:3805-3864`)

| L | Rota | Quem | Entrada e validação | T | Saída | Efeitos / status |
|---|---|---|---|---|---|---|
| 3808 | `GET /api/sessoes/ocupadas` | auth (fisio: travado no próprio `fisio_id`) | `from`, `to` obrigatórios; `?fisio_id` | r fisios (mesma `pessoa_id` em outras clínicas), sessoes, clinicas, usuarios | `[{fisio_id, data, hora, duracao, clinica_nome?}]` (`clinica_nome` só se é a própria pessoa logada) | 400 sem período |
| 3831 | `PATCH /api/sessoes/:id/status` | auth (fisio: 403) | `status ∈ agendada/realizada/falta/cancelada`; reativar cancelada checa choque | w sessoes; w pacientes `sessoes_feitas ±1` **sem filtro de clínica** (`:3842-3844`) | sessão + `creditos {pacote,total,usadas,saldo}` | 400/404/409; sem transação |
| 3855 | `POST /api/leads/:id/converter` | auth (fisio: 403) | id do lead da clínica | r leads; w pacientes (status `avaliacao`), leads (`col='convertido'`) | `{paciente}` | pode converter duas vezes (duplica paciente) |

### 2.7 Superadmin (`:3866-4116`)

| L | Rota | Entrada e validação | T | Saída / efeitos |
|---|---|---|---|---|
| 3874 | `GET /api/admin/clinicas` | — | r clinicas + contagens (usuarios, pacientes, leads, sessoes 30d, receita, última atividade) | array com `id,nome,email,endereco,ativa,plano_social,plano_cursos,criado_em,excluida_em,assinatura_status,licencas,assinante,dominio,dominio_status,visivel,usuarios,pacientes,leads,sessoes_30d,receita (numeric → string),ult_atividade` |
| 3893 | `GET /api/admin/metricas` | — | r clinicas, pacientes, sessoes, leads, pagamentos | `{clinicas, clinicas_ativas, no_diretorio, pacientes, sessoes_30d, leads_site, receita_total, clinicas_por_mes[{mes,novas}]}` |
| 3910 | `POST /api/admin/clinicas` | `nome, gestor_nome, email, senha`≥6, `telefone, endereco, plano_social` | transação: w clinicas, fisios (ficha do gestor), usuarios (gestor, sem `email_verificado`), pacotes (`seedClinica` `:538`) | `{id, nome, email}`; 409 e-mail repetido; `preencherSlugs` |
| 3939 | `GET /api/admin/clinicas/:id` | id | r clinicas, fisios, usuarios | dados da clínica + `perfil` + `fisios[]` + `usuarios[{id,nome,email,perfil,ultimo_acesso}]` |
| 3955 | `PUT /api/admin/clinicas/:id` | `nome, cnpj, email, telefone, endereco, horario, plano_social, plano_cursos` (sem checar tipo) | w clinicas | `{ok}`; liga add-ons sem passar pela Stripe (a próxima sincronização sobrescreve) |
| 3968 | `GET /api/admin/fisios` | — | r fisios ⨝ clinicas + sessões futuras | linhas + `url_publica` (`https://SITE_HOST/fisioterapeuta-{cidade}/{slug}`) e `url_curta` (`https://SHORT_HOST/{slug}`) |
| 3988 | `DELETE /api/admin/fisios/:id` | id | w fisios (`excluido_em, ativo=false, publico=false`) | `{ok, nome, logins_bloqueados}`; derruba cache de perfil (`esquecerPerfil`) |
| 3998 | `POST /api/admin/fisios/:id/restaurar` | id | w fisios (volta ativo; público fica desligado) | `{ok, nome}` |
| 4010 | `PUT /api/admin/fisios/:id/slug` | `slug` (`trocarSlugFisio` `:1599`) | w fisios, fisio_slugs_antigos | `{slug, mudou, anterior}`; 400/404/409 |
| 4015 | `POST /api/admin/fisios` | `clinica_id`, `nome` + `ADMIN_FISIO_COLS` (`:3965`); `cidade` normalizada pelo middleware `:1496` | w fisios | `{id, nome}`; `preencherSlugs` |
| 4027 | `PUT /api/admin/fisios/:id` | `ADMIN_FISIO_COLS`; `publico` só na ficha do perfil | w fisios | `{ok}`; 404 |
| 4039 | `POST /api/admin/usuarios` | `clinica_id, nome, email, senha` (**sem tamanho mínimo**), `perfil` (texto livre, padrão `fisio`) | w usuarios (+ ficha em fisios se `fisio`) | `{id,nome,email}`; qualquer erro vira 409 "E-mail já cadastrado" |
| 4060 | `PUT /api/admin/usuarios/:id/senha` | `senha`≥6; não altera superadmin | w usuarios | `{ok}`; 404 |
| 4070 | `POST /api/admin/clinicas/:id/impersonar` | id; clínica ativa e não excluída | r usuarios (gestor primeiro, senão o mais antigo) | `{token (JWT 30 dias), usuario}`; sem registro de auditoria |
| 4084 | `PATCH /api/admin/clinicas/:id` | `ativa` boolean | w clinicas | `{id,nome,ativa}`; 400/404 |
| 4094 | `DELETE /api/admin/clinicas/:id` | id | w clinicas (`excluida_em, ativa=false`) | `{ok, nome, usuarios_bloqueados, assinante, assinatura_status}`; `esquecerPerfil` de todos, `limparCacheHost()`; **assinatura Stripe não é cancelada** |
| 4107 | `POST /api/admin/clinicas/:id/restaurar` | id | w clinicas | `{ok, nome}`; limpa caches |

Todas exigem superadmin (`superauth` `:3867`: confia no `sa` do JWT, sem reler o banco).

### 2.8 Blog (`:4118-4169`) — sem tela no front (o blog atual é estático, seção 3)

| L | Rota | Quem | Entrada | T | Saída |
|---|---|---|---|---|---|
| 4122 | `GET /api/public/posts` | público | `?limit` ≤50 (padrão 20) | r posts (`publicado`) | `[{slug,titulo,resumo,categoria,emoji,autor,publicado_em}]` |
| 4130 | `GET /api/public/posts/:slug` | público | slug | r posts | `SELECT *` + `outros` (3); 404 |
| 4140 | `GET /api/admin/posts` | superadmin | — | r posts | todos |
| 4144 | `POST /api/admin/posts` | superadmin | `titulo`, `conteudo` obrigatórios; demais com COALESCE | w posts | linha criada (slug com sufixo se repetido) |
| 4156 | `PUT /api/admin/posts/:id` | superadmin | colunas permitidas | w posts | linha; 404 |
| 4166 | `DELETE /api/admin/posts/:id` | superadmin | id | w posts | `{ok}` |

### 2.9 Diretório público e agendamento online (`:4171-4503`)

| L | Rota | Quem | Entrada e validação | T | Saída (campos usados) | Efeitos / status |
|---|---|---|---|---|---|---|
| 4173 | `GET /api/public/config` | público | — | — | `{mapbox: MAPBOX_TOKEN, google: GOOGLE_CLIENT_ID}` | — |
| 4179 | `GET /api/public/cidades` | público | — | r fisios ⨝ clinicas (`cidadesPublicas` `:4617`) | `[{cidade, slug, total}]` | — |
| 4183 | `GET /api/public/profissionais` | público | `?lat`, `?lng` (distância por haversine), `?cidade` (slug) | r fisios ⨝ clinicas (`publico AND ativo AND c.ativa`), ≤60 | `[{id,slug,nome,crefito,esp,cor,especialidades[],domiciliar,bairro,cidade,preco (texto exibido),valor_consulta,bio,lat,lng,tem_foto,clinica_id,clinica_slug,clinica_nome,clinica_endereco,agenda_online,distancia (m),url}]` | cidade inexistente → `[]` |
| 4222 | `GET /api/public/profissionais/:id` | público | slug ou uuid | r fisios, clinicas, pacotes, fisio_pacotes, fisio_fotos | perfil + `whatsapp, tratamentos[], regioes, instagram, clinica_telefone, clinica_horario, colegas[≤6], pacotes[consulta individual + pacotes ligados], galeria[{id,nome}], locais[{fisio_id,valor_consulta,clinica_id,nome,slug,endereco,telefone,horario}]` | 404 (não segue username antigo; quem redireciona é a rota de página, 301 em `:5063-5066`) |
| 4276 | `GET /api/public/clinicas/:id` | público | slug ou uuid; `ativa` (não checa `perfil.visivel`) | r clinicas, fisios | `{id,slug,nome,endereco,telefone,horario,perfil (JSON inteiro), equipe[…]}` | 404 |
| 4316 | `GET /api/public/agenda/:fisioId` | público | slug/uuid/username antigo (`acharFisioPublico` `:4304`); `?from`, `?to` | r sessoes de todas as fichas da pessoa | `[{data, hora, duracao}]` (sem dado de paciente) | 404 |
| 4331 | `POST /api/public/agendar` | conta | `fisio_id` (slug/uuid), `data` (≥ hoje UTC, formato não checado → 400 via cast), `hora` (**não validada**), `semanas` 1–12, `obs`, `local` (ficha da mesma pessoa em outra clínica), `telefone` (**sobrepõe o da conta**) | r contas, fisios, pacientes; w pacientes (cria ou vincula `conta_id`), sessoes | `{codigo, hora, criadas[], conflitos[], fisio_nome}` | paciente achado por `conta_id`, depois por telefone, senão criado (`:4354-4374`); uma sessão por semana se não houver choque em nenhuma clínica (`todasClinicas`); `reserva = PF-XXXXXX`; `notificar` (tipo `agenda`); 409 se nenhuma criada; **não checa `perfil.agenda_online` nem horário de atendimento** |
| 4411 | `GET /api/public/reserva/:codigo` | público (código) | código | r sessoes ⨝ fisios (agendadas, futuras) | `[{id,data,hora,tipo,fisio_nome,fisio_id}]` | 404 |
| 4422 | `POST /api/public/reserva/:codigo/remarcar` | público (código) | `sessao_id`, `data` (≥ hoje), `hora` (não validada) | w sessoes | `{ok, data, hora}` | choque → 409; `notificar` |
| 4446 | `POST /api/public/reserva/:codigo/cancelar` | público (código) | `sessao_id` | w sessoes (`status='cancelada'`) | `{ok}` | `notificar` (tipo `cancelamento`) |
| 4465 | `POST /api/public/leads-profissional` | público | `fisio_id` (slug/uuid), `nome` obrigatório; `telefone`, `obs` livres | w leads (`origem 'Site PerFisio'`, `interesse 'Avaliação fisioterapêutica'`) | `{ok}` | `notificar` (tipo `lead`); 404 |
| 4483 | `GET /api/public/perfis` | público | — | r clinicas (`perfil.visivel`, ativa, ≤24) | `[{id,nome,endereco,perfil}]` | sem tela no front |
| 4488 | `POST /api/public/leads` | público | `clinica_id` uuid de clínica ativa, `nome`; `telefone`, `interesse`, `obs` livres | w leads | `{ok}` | `notificar`; 404 |

Nenhuma rota deste intervalo gera QR code nem recebe arquivo (os QR ficam em `:1051`/`:1063`, parte 1). Arquivos só são lidos: HTML das páginas (`lerPagina` `:4559`) e mídia da Mari (`midiaDaMari` `:4899`).

---

## 3. Páginas renderizadas no servidor e roteamento por host

### 3.1 Hosts

Definidos antes deste intervalo (`:546-586`): `HOST_APP = APP_HOST || 'app.perfisio.com.br'`, `HOST_SITE = SITE_HOST || ''`, `HOST_APEX` = SITE_HOST sem `www.`, `HOST_CURTO = SHORT_HOST || 'perfis.io'`. `hostDoSistema` (`:562`) = app, site, apex, curto, `www.`+curto, `localhost`, `127.0.0.1`, `perfisio.com.br`, `www.perfisio.com.br` ou qualquer `*.traefik.me`. `HOST_CANONICO = HOST_SITE || HOST_APP` (`:4554`) — URLs canônicas, sitemap, Open Graph e `success_url` da Stripe usam sempre a env, nunca o `Host` da requisição.

Ordem dos middlewares depois das rotas de API:

1. **Separação site × app** (`:4518-4534`, só com `SITE_HOST`). `/api/*`, `/assets/*`, `/.well-known*` passam direto. Caminhos "do sistema" (`ehDoSistema` `:4513`): `/login.html`, `/login`, `/verificar-email.html`, `/cadastro`, `/cadastro.html`, `/app/*`, `/admin*`.
   | Host | Comportamento |
   |---|---|
   | apex (`perfisio.com.br`) | 301 → `https://SITE_HOST` + URL original |
   | `SITE_HOST` | sistema → 301 para `https://APP_HOST…`; resto segue |
   | `APP_HOST` | `/` → 302 `/login.html`; sistema segue; resto → 301 para o site |
   | outros (domínio de clínica, perfis.io, `*.traefik.me`, localhost) | sistema em host que não é do sistema (domínio de clínica) → 301 para o app; resto segue |
   Sem `SITE_HOST`, site e app respondem no mesmo host e nada disso roda.
2. **Domínio próprio da clínica na raiz** (`:4538-4545`): `GET /` num host que não é do sistema → `clinicaDoHost` (`:576`, cache de 60 s em `Map`, só `dominio_status='ativo'` e clínica ativa) → `sendFile(clinica.html)` cru (sem meta tags; a página chama `/api/public/clinica-do-host`, `:2291`). Os outros caminhos do domínio próprio servem o site inteiro (perfis, loja, cursos, `/api/*`) com canonical para o domínio principal.
3. **Link curto** (`:4628-4655`, host `perfis.io`/`www.perfis.io`): `/` → 302 site; caminho fora de `^[a-z0-9-]{2,70}$` (inclusive `/robots.txt`, maiúsculas) → 302 para a home do site; slug de profissional público, ativo e de clínica ativa → `perfil-curto.html` com SEO; username antigo → 301 `/{novo}`; não achou → 302 site.
4. Rotas de página (3.2), depois `HTML_CANONICO` (3.4), `express.static` (3.5), 404 (`:5224`) e tratador de erro (`:5235`).

`*.traefik.me` (domínio de teste do Dokploy) conta como host do sistema: serve site e app juntos, nunca é tratado como domínio de clínica e não pode ser cadastrado como domínio próprio (`normalizarDominio` `:565`).

### 3.2 Páginas com SEO injetado (`servirSeo` `:4589-4613`)

`servirSeo` lê o HTML (cache por `mtime`, `:4559`), troca o `<title>` e injeta antes de `</head>`: `meta description`, `link canonical`, `og:type`, `og:site_name=PerFisio`, `og:locale=pt_BR`, `og:title`, `og:description`, `og:url`, `og:image` (opcional), `twitter:card=summary_large_image`, JSON-LD (`<script type="application/ld+json">`) e dados da página em `<script>window.__PF = …</script>`. Textos passam por `esc` (`:4568`, escapa `& < > "`); JSON tem `<` trocado por `<`. Resposta com `Cache-Control: no-cache`.

| Rota (linha) | Arquivo | Título / descrição | og:type / imagem | JSON-LD | `window.__PF` | Observações |
|---|---|---|---|---|---|---|
| host curto `/{slug}` (`:4646`) | `perfil-curto.html` | "{nome} — agende sua sessão \| PerFisio" / bio ou "Agende online com…" | `profile` / `/api/public/fisio-foto/{id}` | — | `{slug, curto:true}` | canonical = perfil completo no host canônico |
| `/` (`:4658`) | `index.html` | fixos | website | `WebSite` | — | domínio de clínica e host curto respondem antes |
| `/planos.html` (`:4672`) | `planos.html` | fixos | website | — | — | `/planos` → 301 aqui |
| `/cursos` (`:4736`) | `cursos.html` | fixos | website | `CollectionPage` | — | |
| `/curso/:slug` (`:4751`) | `curso.html` | "{titulo} — {clinica} \| PerFisio" / resumo, descrição ou frase montada | `article` | `Course` (+`CourseInstance` com 1ª data, `courseMode`, `location`; `Offer` se pago) | `{curso}` = CURSO_COLS (**com `link_online`**) + `clinica_nome, fisio_nome, encontros` | **sem `inscritos`**: a tela calcula vagas restantes = total (`curso.html` usa `c.inscritos || 0`); curso não público → `next()` → 404 |
| `/vagas` (`:4795`) | `vagas.html` | fixos | website | `CollectionPage` | — | |
| `/vaga/:slug` (`:4810`) | `vaga.html` | "{titulo} — {cidade} \| Vagas PerFisio" | `article` | `JobPosting` (employmentType via `EMPREGO_SCHEMA` `:4789`, `validThrough`, `jobLocation` de "Cidade/UF", `baseSalary` com `PERIODO_SCHEMA` `:4793`, `directApply:true` mesmo com `link_externo`, `TELECOMMUTE` se online) | `{vaga}` = VAGA_COLS + `clinica_nome` (sem `clinica_slug`: some o link "ver o perfil") | vaga expirada/despublicada → 404 |
| `/candidatura/:codigo` (`:4866`) | `candidatura.html` | fixos | website | — | `{codigo}` | `X-Robots-Tag: noindex`; responde 200 para qualquer código |
| `/inscricao/:codigo` (`:4879`) | `inscricao.html` | fixos | website | — | `{codigo}` | idem |
| `/fale-com-a-mari` (`:4918`) | `fale-com-a-mari.html` | "Converse com a {MARI_NOME}…" | `profile` | `WebPage` sobre `SoftwareApplication` | `{mari:{nome,duracao,whatsapp,frase}, midia:{foto,video,poster,youtube,youtubeExemplo}}` | mídia procurada em `assets/img/mari.*`, `assets/video/mari.*`, `assets/img/mari-poster.*`; sem vídeo usa YouTube `MARI_VIDEO_YOUTUBE` ou o exemplo `eIho2S0ZahI` (`:4897`); cache de 30 s |
| `/loja` (`:4941`) | `loja.html` | fixos (cita o % de desconto) | website | `CollectionPage` | — | |
| `/loja/:slug` (`:4956`) | `produto.html` | "{nome} · {marca} — Loja do PerFisio" | `product` | `Product` + `Offer` (preço cheio; `InStock`/`OutOfStock` pelo estoque) | `{loja, produto, relacionados}` | produto inativo → 404 |
| `/site-para-fisioterapeutas` (`:4983`) | mesmo nome `.html` | fixos | website | — | — | |
| `/blog` (`:4993`) | `blog.html` | fixos | website | `Blog` com `blogPost[]` de `POSTS` (`:4684`) | — | blog é a constante `POSTS` (6 artigos, slugs do WordPress antigo), não a tabela `posts` |
| `/{slug-do-post}` (`:5013`) | — | — | — | — | — | 301 → `/blog/{slug}` |
| `/blog/{slug}` (`:5014`) | `{slug}.html` | "{titulo} \| PerFisio" / descrição do POSTS | `article` / capa | `BlogPosting` | — | |
| `/fisioterapeutas-em-:cidade` (`:5035`) | `cidade.html` | "Fisioterapeutas em {cidade} — agende online" / com total | website | `CollectionPage` sobre `Place` | — | cidade sem profissional público → 404; grafias diferentes servem 200 com canonical normalizado (sem 301) |
| `/fisioterapeuta-:cidade/:slug` e `/fisioterapeuta/:slug` (`:5094-5095`, `servirPerfilFisio` `:5055`) | `fisio.html` | "Fisioterapeuta em {cidade} — {nome}" / nome, especialidade, cidade, bio ou preço | `profile` / foto | `Physician` (`medicalSpecialty: Physiotherapy`, `worksFor`, `address`) | — | caminho diferente do canônico (`caminhoPerfil` `:4578`: cidade errada, formato antigo, barra no fim) → 301 mantendo a query; username antigo → 301 |
| `/clinica/:slug` (`:5098`) | `clinica.html` | "{nome} — Fisioterapia · {fim do endereço}" / `perfil.bio` ou frase | website | `MedicalClinic` (`telephone`, `address.streetAddress`, `openingHours` = texto livre) | — | não respeita `perfil.visivel` (o sitemap respeita) |

Redirecionamentos de legado e de formato:
- `/fisio.html?id={uuid}` (`:5130`) → 301 para o perfil canônico (não checa `publico`); sem id válido → estático.
- `/clinica.html?id={uuid}` (`:5137`, `redirLegado` `:5122`) → 301 `/clinica/{slug}`.
- Barra no fim (`:4725-4733`): `/{a}/` ou `/{a}/{b}/` só com `[a-z0-9-]` → 301 sem barra quando é uma das rotas de conteúdo (`/site-para-fisioterapeutas`, `/blog`, `/loja`, `/fale-com-a-mari`, `/cursos`, `/vagas`, `/blog/{post}`) ou começa com `/loja/`, `/curso/`, `/inscricao/`, `/vaga/`, `/candidatura/`. Os caminhos são fixos ou relativos: não há open redirect.

### 3.3 robots.txt e sitemap.xml

`/robots.txt` (`:5139`), `text/plain`, sem Cache-Control próprio:
```
User-agent: *
Allow: /
Allow: /api/public/
Disallow: /api/

Sitemap: https://{HOST_CANONICO}/sitemap.xml
```
`/app/` e `/admin/` não são bloqueados de propósito: saem do índice pelo `X-Robots-Tag: noindex` do estático. No host curto, `/robots.txt` cai na regra do slug e leva 302 para a home do site (não para o robots).

`/sitemap.xml` (`:5146`), `application/xml`, montado a cada requisição (6 consultas em paralelo, sem `lastmod`, sem cache), sempre com `https://{HOST_CANONICO}`:

| URL | Prioridade | Fonte |
|---|---|---|
| `/` | 1.0 | fixo |
| `/planos.html` | 0.8 | fixo |
| `/site-para-fisioterapeutas` | 0.9 | fixo |
| `/fale-com-a-mari`, `/cursos`, `/vagas`, `/loja` | 0.8 | fixo |
| `/curso/{slug}` | 0.7 | `CURSO_PUBLICO` |
| `/vaga/{slug}` | 0.7 | `VAGA_PUBLICA` |
| `/loja/{slug}` | 0.6 | produtos ativos |
| `/blog`, `/blog/{post}` | 0.6 | `POSTS` |
| `/fisioterapeutas-em-{cidade}` | 0.9 | `cidadesPublicas()` |
| perfil canônico | 0.8 | fisios públicos e ativos de clínica ativa |
| `/clinica/{slug}` | 0.7 | clínicas ativas com `perfil.visivel = true` |

Erro → 500 `text/plain`.

### 3.4 URL única por página (`HTML_CANONICO` `:5186-5198`)

GET/HEAD → 301 preservando a query: `/index.html`→`/`, `/planos`→`/planos.html`, `/cadastro.html`→`/cadastro`, `/loja.html`→`/loja`, `/fale-com-a-mari.html` e `/fale-com-mari`→`/fale-com-a-mari`, `/cursos.html`→`/cursos`, `/site-para-fisioterapeutas.html`→sem extensão, `/blog.html`→`/blog`, `/{post}.html`→`/blog/{post}`. Faltam `vagas.html`, `vaga.html`, `curso.html`, `produto.html`, `inscricao.html`, `candidatura.html`, `cidade.html`, `fisio.html`, `clinica.html` (servidos crus pelo estático, com `noindex`).

### 3.5 Estático, 404, erro e boot

- `express.static(ROOT)` (`:5207`), `ROOT = server/..` (`:4506`), `extensions: ['html']` (então `/login` serve `login.html`). Cabeçalhos: `.html` → `X-Robots-Tag: noindex` + `Cache-Control: no-cache`; `.css/.js/.svg/.json/.webmanifest` → `no-cache`; demais (imagens, fontes, vídeo) → `public, max-age=86400`. Respostas de `/api/*` levam `noindex` salvo caminhos com foto/logo/galeria/imagem/capa (`:737`, parte 1). **Serve todo o diretório da aplicação** — ver 6.1.
- 404 (`:5224`): em domínio de clínica ativo → `clinica.html` com 404; senão `index.html` com 404 (inclusive para caminhos `/api/...` sem rota de 2+ segmentos).
- Erro (`:5235`): loga; `22P02`, `22007`, `22008` e JSON malformado → 400 `{erro:'Dados inválidos na requisição'}`; o resto → 500 `{erro:'Erro interno do servidor'}`. Ignora `err.status`.
- Boot (`:5261-5273`): sem `DATABASE_URL` só avisa e sobe (estático funciona, API falha); com banco roda `SCHEMA`, `migrarTratamentos`, `preencherSlugs`, `grandfatherVerificacao`, `seedSuperadmin` (`:5245`, cria ou **regrava a senha** do superadmin a partir da env a cada boot), `seedLoja`, depois `listen(PORT)`. Falha no boot → `exit(1)`. `unhandledRejection`/`uncaughtException` só logam e o processo segue (`:5277-5278`).

---

## 4. Regras de negócio

### 4.1 Loja
- Catálogo único do PerFisio; só superadmin mantém (`server/server.js:2840-2886`). Produtos de teste entram uma vez com `teste=true` (`server/server.js:2640-2653`).
- **Desconto de quem usa o sistema**: `LOJA.desconto` = `LOJA_DESCONTO_FISIO` (padrão 5%) (`server/server.js:2478`). Vale quando o `Authorization: Bearer` é de um `usuarios` (não `conta`) cuja clínica existe, está ativa e não excluída — qualquer perfil (gestor, recepção, fisio), em plano grátis ou pago, com ou sem e-mail verificado (`server/server.js:2682-2699`). Calculado no servidor e gravado no pedido (`desconto_pct`, `profissional`) (`server/server.js:2746-2763`). Com `SITE_HOST` ligado o token mora no host do app: comprar pelo site (`/loja`) não leva desconto; dentro do app (`app/loja.html`) leva.
- **Conta** (`contaDoPedido` `server/server.js:2702-2707`): subtotal = Σ preço×qtd; desconto = subtotal × % (arredondado a centavos); frete R$ 29,90, grátis quando subtotal − desconto ≥ R$ 399; total = subtotal − desconto + frete. Na Stripe o desconto é aplicado por unidade (`server/server.js:2795`), então o total cobrado pode diferir alguns centavos do `pedidos.total`.
- **Fluxo**: pedido nasce `novo` (`server/server.js:351`) → com Stripe, o cliente vai ao Checkout e o webhook (`server/server.js:717-726`, parte 1) muda para `pago` quando `payment_status='paid'`; sem Stripe, a equipe confirma à mão. Superadmin troca para `pago/enviado/entregue/cancelado` sem máquina de estados (`server/server.js:2902-2918`) e a clínica do comprador recebe aviso no sino. O comprador acompanha por `/loja?pedido=COD` (`server/server.js:2813`).
- `pedidos.pagamento` recebe `stripe:cs_…` ao **criar** o Checkout, não ao pagar (`server/server.js:2806`).
- Estoque é só informativo (página e JSON-LD); nunca é checado nem baixado.

### 4.2 Cursos
- Add-on `plano_cursos` (Stripe `PLANOS.cursos`, R$ 99/mês, `server/server.js:629-633`; ligado por `/api/billing/cursos`, parte 1). Sem o plano: painel responde 403 `sem_plano_cursos` e os cursos somem do público (`CURSO_PUBLICO`, `server/server.js:2928`), mas páginas de inscrição por código continuam abertas.
- Curso nasce despublicado e com inscrições abertas (`server/server.js:2985-2986`). Encontros: até 60, só os com data `YYYY-MM-DD`, ordem = posição na lista; salvar substitui a lista e mantém presenças dos encontros que continuam (`server/server.js:3029-3062`).
- **Preço**: `preco = 0` → inscrição `confirmada` na hora; `preco > 0` → `pendente`, `valor` congelado no preço do momento (`server/server.js:3204-3214`). Com Stripe, Checkout de um item; o webhook confirma (`status='confirmada'`, `pagamento='stripe:cs_…'`). Sem Stripe (ou se o Checkout falhar), a clínica confirma em `PUT /api/inscricoes/:id` (`pagamento='confirmado pela clínica'`, `server/server.js:3092-3096`).
- **Lotação**: `vagas = 0` é ilimitado; ocupadas = inscrições não canceladas, inclusive pendentes que nunca pagaram (`server/server.js:2935`, `3184`). Inscrições fechadas → 409 (`server/server.js:3183`). Um e-mail por curso (índice parcial `server/server.js:405` + checagem `server/server.js:3193`).
- **Presença**: o aluno diz se vai (`presencas.confirmada`) por encontro usando só o código (`server/server.js:3270-3285`; a tela esconde os botões depois da data, o servidor não). A clínica faz a chamada (`presencas.presente`) por encontro (`server/server.js:3102-3119`).
- Receita do painel = soma de `valor` das inscrições `confirmada` (inclui confirmadas à mão) (`server/server.js:2966`).
- Promessas da tela sem backend: `curso.html` diz "instruções de pagamento por e-mail" e `inscricao.html` diz "você recebe um e-mail" — o servidor não envia e-mail nenhum no fluxo de cursos.

### 4.3 Vagas
- Toda clínica ativa publica vagas (não é add-on). Vaga nasce despublicada e aberta (`server/server.js:437-438`). Aparece no quadro se publicada, clínica ativa/não excluída e `expira_em` nula ou ≥ `current_date` do banco (`server/server.js:3315`); `aberta=false` mantém a vaga visível mas recusa candidaturas (409, `server/server.js:3470`). `posicoes` é informativo.
- Candidato não precisa de conta; recebe código `VAG-XXXXXX` e acompanha por `/candidatura/COD` (`server/server.js:3497`, `3520`). Uma candidatura por e-mail por vaga, para sempre (índice `server/server.js:454`). Se `perfil_url` contém `/fisioterapeuta/{slug}` de um perfil público, liga `fisio_id` (`server/server.js:3489-3493`) — o formato canônico atual `/fisioterapeuta-{cidade}/{slug}` não casa com essa regex.
- Situações: `nova → triagem → entrevista → aprovada | recusada`, sem ordem obrigatória (`server/server.js:3307`, `3409-3418`); abrir a lista marca `visto_em` (`server/server.js:3405`). Candidato não é avisado de mudança.
- Vaga com `link_externo`: a tela manda candidatar no site de fora (`vaga.html`), mas o JSON-LD diz `directApply: true` (`server/server.js:4837`).
- Excluir só sem candidatos (`server/server.js:3384-3389`).

### 4.4 Agenda da Mari
- Configuração fixa em `MARI` (`server/server.js:3545-3558`): conversa de 30 min, segunda a sexta, 14 horários (09:00–11:30 e 14:00–17:30 de meia em meia hora), antecedência mínima de 3 h, janela de 60 dias, fuso `America/Sao_Paulo`. Nome, e-mail, WhatsApp, frase e vídeo vêm de env.
- **Horários livres**: a tela recebe `dias`, `horas`, `agora` (SP + 3 h) e `ocupados` (`server/server.js:3584-3592`) e calcula; o servidor revalida em `horarioValido` (`server/server.js:3574-3582`): formato, horário da lista, dia útil (calculado ao meio-dia UTC), `data hora` ≥ agora+3 h em SP (comparação de texto), data ≤ hoje+60 dias (em UTC). Feriados e bloqueios não existem.
- **Onde o agendamento vai**: tabela `demos` (`server/server.js:3647-3655`); índice único parcial `(data, hora)` impede dois no mesmo horário (`server/server.js:466`, tratado em `:3659`); um agendamento `marcada` futuro por e-mail (`server/server.js:3632-3641`; `confirmada` não conta). E-mail para `MARI_EMAIL` (ou `SUPERADMIN_EMAIL`) e confirmação ao profissional (`server/server.js:3665-3674`). O link da videochamada é enviado à mão ("o link chega antes"). Gestão no `/admin` (aba de demos, `server/server.js:3687-3701`); cancelar libera o horário; remarcar = responder o e-mail.
- A tela gera o `.ics` com `inicio_utc`/`fim_utc` calculados com `-03:00` fixo (`server/server.js:3677-3678`).

### 4.5 Agendamento online do paciente (diretório)
- Exige conta de paciente (`authConta`); nome vem da conta, telefone da conta ou do corpo (`server/server.js:4336-4339`). O profissional atende em várias clínicas: o paciente escolhe a ficha (`local`) (`server/server.js:4343-4352`).
- Paciente da clínica: por `conta_id`; senão pelo telefone; senão é criado com status `avaliacao` (`server/server.js:4354-4374`).
- Recorrência semanal até 12 semanas; cada data só entra se a pessoa não tem sessão sobreposta em nenhuma clínica (duração assumida 50 min) (`server/server.js:4376-4398`). Primeira = "Avaliação inicial", demais "Sessão de tratamento". Todas compartilham o código de reserva `PF-XXXXXX`, que permite listar, remarcar e cancelar sem login (`server/server.js:4411-4462`).

---

## 5. Integrações e variáveis

| Variável / integração | Uso neste intervalo |
|---|---|
| `STRIPE_SECRET_KEY` (`stripe`, `:615`) | Checkout avulso da loja (`:2787-2808`) e de cursos (`:3226-3244`); sem a chave, pedidos/inscrições ficam para confirmação manual |
| `STRIPE_WEBHOOK_SECRET` (`:698`, parte 1) | Confirma pedido/inscrição pagos (`:717-726`); vazio = aceita JSON sem assinatura |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_PORT`, `SMTP_FROM` (`enviarEmail` `:2090`) | E-mails da Mari (`:3665-3674`); sem SMTP o envio é simulado no log |
| `MARI_NOME`, `MARI_EMAIL` (fallback `SUPERADMIN_EMAIL`), `MARI_WHATSAPP`, `MARI_FRASE`, `MARI_VIDEO_YOUTUBE` | Página e agenda da Mari (`:3545-3549`, `:4906`) |
| `LOJA_DESCONTO_FISIO` | % de desconto da loja (`:2478`) |
| `SITE_HOST`, `APP_HOST`, `SHORT_HOST` | Roteamento por host, canonical, sitemap, `success_url` (`:4518`, `:4554`, `:4628`, `:3978-3982`) |
| `MAPBOX_TOKEN`, `GOOGLE_CLIENT_ID` | Devolvidos por `/api/public/config` (`:4174`) |
| `JWT_SECRET` (padrão `'perfisio-dev-secret'`, `:10`) | `quemPede` (`:2686`), `contaDoAluno` (`:3169`), `auth`/`authConta`/`superauth`, token de impersonação (`:4079`) |
| `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD` | `seedSuperadmin` (`:5245-5259`) |
| `DATABASE_URL`, `PORT` | Boot (`:5262`, `:5272`) |
| YouTube (`i.ytimg.com`, `youtube-nocookie.com`) | Vídeo de exemplo da Mari `eIho2S0ZahI` (`:4897`) |
| Schema.org / Google | JSON-LD `WebSite`, `CollectionPage`, `Course`, `JobPosting` (Google Empregos), `Product`, `Blog(Posting)`, `Physician`, `MedicalClinic`, `WebPage` |
| `Intl` / fuso | `America/Sao_Paulo` na agenda da Mari (`:3562-3569`) |
| Sistema de arquivos | HTML das páginas (`:4559`), mídia da Mari (`:4899-4916`), `assets/data/municipios-br.json` via `normalizarCidade` (`:1481-1494`, parte 1) |
| Notificações internas | `notificar` (`:1730`) em pedido, mudança de pedido, inscrição, candidatura, agendamento, remarcação, cancelamento e leads |

---

## 6. Furos e riscos

Ordenados por gravidade.

1. **Código do servidor publicado na web** — `express.static(ROOT)` com `ROOT = server/..` (`server/server.js:4506`, `:5207`) serve tudo o que está em `/app` no container; o `Dockerfile` copia `server/` e `node_modules/` para lá. `GET /server/server.js`, `/package.json` e `/node_modules/**` respondem 200 (dotfiles são ignorados, o resto não). Expõe toda a lógica, os nomes de env e o segredo JWT padrão `'perfisio-dev-secret'` (`:10`): se `JWT_SECRET` faltar em algum ambiente, qualquer um forja token de superadmin (`sa:true`). No Nest: servir só uma pasta `public/`.
2. **XSS armazenado a partir de entrada anônima nos painéis** — o servidor grava texto livre e as telas interpolam sem escapar, e o token fica em `localStorage` (`pf_token`), então o script rouba a sessão:
   - CRM: `POST /api/public/leads` e `/api/public/leads-profissional` (`:4488`, `:4465`) → `app/crm.html:98-100` (`l.nome`, `l.interesse`, `l.obs`).
   - Agenda: `POST /api/public/agendar` grava `obs` (140 caracteres) e o nome da conta (`:4372`, `:4396`; conta criada sem verificar e-mail, `:982`) → `app/agenda.html:607` (`e.obs`) e `:721` (`pac.nome`).
   - Superadmin: `GET /api/admin/clinicas` e `/api/admin/fisios` (`:3874`, `:3968`) devolvem nome/e-mail/CREFITO/especialidade/bairro digitados por qualquer clínica (cadastro é público) → `admin/index.html:621`, `:636`, `:729-733`, `:885-889` sem escape. O token de superadmin vale 30 dias e não é reconferido no banco (`:3869`, `:899`).
3. **Curso online pago acessível sem pagar** — `link_online` está em `CURSO_COLS` (`:2926`) e sai em `/api/public/cursos` (`:3137`), `/api/public/cursos/:slug` (`:3150`), no `window.__PF` de `/curso/:slug` (`:4754`, `:4766`) e em `/api/public/inscricao/:codigo` com status `pendente` (`:3253`). Só a tela esconde (`inscricao.html` exige `confirmada`).
4. **Pagamento confirmado sem pagar** — se `STRIPE_WEBHOOK_SECRET` estiver vazio, o webhook aceita JSON sem assinatura (`:701-703`) e marca pedido `pago` ou inscrição `confirmada` pelo código em `metadata` (`:717-726`). Mesmo assinado, o webhook não confere valor nem estado anterior (reconfirma inscrição cancelada; pedido `cancelado` volta a `pago`).
5. **Conta de paciente se apropria do cadastro de outra pessoa** — `/api/public/agendar` aceita `telefone` no corpo (`:4339`), acha o paciente da clínica por esse telefone e grava `conta_id` nele se estiver vazio (`:4359-4367`). A partir daí `/api/conta/agendamentos` (`:1144`, parte 1) lista as sessões da vítima com o código de reserva, que permite remarcar e cancelar (`:4422-4462`); o agendamento do atacante também entra no prontuário da vítima.
6. **E-mail vira código, código vira dado pessoal** — o 409 de inscrição (`:3196-3200`) e de candidatura (`:3481-3485`) devolvem o código de quem já se inscreveu. Com e-mail + slug, qualquer um abre `/api/public/inscricao/:codigo` (nome, e-mail, `link_online`, presenças, e pode alterar a presença) e `/api/public/candidatura/:codigo` (nome, e-mail, telefone, CREFITO, mensagem). `/api/conta/cursos` e `/api/conta/candidaturas` também casam por e-mail de conta não verificada (`:3294`, `:3536`).
7. **Códigos de acesso fracos, sem limite de tentativas** — `Math.random().toString(36)` com 6 caracteres (`PF` pedido `:2754`, `CUR-` `:3207`, `VAG-` `:3497`, `PF-` reserva `:4328`) e 5 caracteres na Mari (`:3645`). O PRNG do V8 é previsível a partir de saídas observadas (cada POST devolve um código) e não há rate limit. A reserva permite remarcar/cancelar sessão de saúde só com o código.
8. **URLs gravadas sem checar o esquema** — `perfil_url` do candidato anônimo (`:3489`, `:3505`) vira `<a href>` em `app/vagas.html:326`; `link_externo` (`:3321`) em `vaga.html:91`; `link_online` em `inscricao.html`; `cor` em `style="--c:…"` (`curso.html`, `inscricao.html`). `javascript:` passa pelo `esc` (todos com `target="_blank"`, o que reduz mas não garante). Validar `http(s)` e hex no servidor.
9. **Nenhum rate limit/captcha nos POST públicos** (pedidos, inscrições, candidaturas, Mari, leads, agendar, reserva). Efeitos: spam no CRM e no sino; lotar curso pago com inscrições pendentes falsas (pendentes ocupam vaga para sempre, `:2935`, `:3184`); ocupar os ~600 horários da Mari em 60 dias; usar o SMTP do PerFisio para mandar e-mail a qualquer endereço com o nome escolhido pelo atacante (`:3671`).
10. **Corridas de lotação** — checa e insere sem trava: inscrição (`:3184` → `:3208`) e agendamento público (`choqueNaAgenda` `:4388` → INSERT `:4391`, sem constraint de sobreposição) permitem overbooking; inscrição concorrente com o mesmo e-mail estoura o índice e vira 500.
11. **Pagamentos assíncronos nunca confirmam** — o webhook só trata `checkout.session.completed` com `paid` (`:717`); Pix/boleto (`checkout.session.async_payment_succeeded`) e `checkout.session.expired` não são tratados (a vaga pendente não é liberada).
12. **Referências entre clínicas (o que o RLS precisa fechar)** — `cursos.fisio_id` aceita profissional de outra clínica e a página pública mostra nome/slug/especialidade dele como instrutor (`:2982`, `:3003`, `:3152`); a chamada aceita `inscricao_id` de outro curso/clínica (`:3110-3116`); o CRUD genérico não confere `paciente_id`, `fisio_id`, `tratamento_id`, `sessao_id` (`:3764-3770`, `:3790-3794`); `PATCH /api/sessoes/:id/status` altera `sessoes_feitas` de paciente de outra clínica e devolve o pacote dele (`:3842-3849`); as contagens de `DELETE /api/cursos/:id` e `/api/vagas/:id` não filtram por clínica (`:3017`, `:3384`). Também `perfil_url` de qualquer domínio com `/fisioterapeuta/{slug}` liga a candidatura ao perfil real de outra pessoa (`:3490`).
13. **Cache de host sem limite** — `cacheHost` (`:572`) guarda uma entrada por `Host` e nunca apaga; `/` (`:4538`) e o 404 (`:5224`) consultam com o `Host` recebido. Se o proxy repassar hosts arbitrários, memória cresce sem fim (e cada host novo é uma consulta ao banco).
14. **Agendamento ignora regras da clínica** — não confere `perfil.agenda_online` (só devolvido em `:4199`), dias/horário de atendimento, nem formato de `hora` (`:4332`, `:4423`); aceita qualquer texto em `sessoes.hora`.
15. **Superadmin** — `sa` no JWT sem revalidação (`:3869`); impersonação sem auditoria e com token de 30 dias (`:4070-4081`); `POST /api/admin/usuarios` sem tamanho de senha, `perfil` livre e todo erro vira "E-mail já cadastrado" (`:4040-4057`); excluir clínica não cancela a assinatura Stripe (`:4094-4105`).
16. **Tratador de erro ignora `err.status`** (`:5235-5242`): o `erroHttp(404)` de `salvarEncontros` (`:3033`) vira 500; violações de unicidade (23505) viram 500.
17. **Dados demais em rotas públicas** — `/api/public/clinicas/:id` e `/api/public/perfis` devolvem `clinicas.perfil` inteiro, que é JSON livre da clínica (`:4278`, `:4485`); `/clinica/:slug` e a API ignoram `perfil.visivel` (`:5103`, `:4279`); `/fisio.html?id=` revela slug e cidade de profissional não público (`:5133`); `/api/public/inscricao` devolve o `id` interno; `/api/public/vagas` expõe o número de candidatos.
18. **`String.replace` com dados do usuário** em `servirSeo` (`:4611-4612`): `$&`, `` $` `` ou `$'` num título/descrição/JSON (curso, vaga, produto, clínica, bio) são interpretados como padrões de substituição e duplicam pedaços do HTML. Não vira XSS (o resto está escapado), mas quebra a página. Usar função de substituição.
19. **Pequenos** — `decodeURIComponent` fora do `try` no host curto (`:4633`) → `%` malformado dá 500; SSR de `/curso/:slug` sem `inscritos` mostra vagas cheias como livres; `/api/public/loja/produtos?q=` não escapa `%`/`_`; estoque nunca checado; `unhandledRejection`/`uncaughtException` mantêm o processo vivo em estado incerto (`:5277-5278`).

Checado e sem problema: SQL é sempre parametrizado (nomes de coluna vêm de listas fixas: `:2868`, `:2995`, `:3371`, `:3739`, `:3764`); redirecionamentos usam destino fixo ou slug do banco, sem open redirect (`:4522`, `:4632-4642`, `:4732`, `:5066`, `:5074`, `:5127`, `:5197`); URLs canônicas, sitemap e `success_url` usam a env, não o `Host` (`:4554`, `:4615`); JSON embutido no HTML escapa `<` (`:4592-4594`); e-mails da Mari escapam os campos (`:3594-3616`).

---

## 7. Telas que usam cada rota

| Rota | Tela(s) |
|---|---|
| `GET /api/public/loja/produtos` | `loja.html`, `app/loja.html` |
| `GET /api/public/loja/produtos/:slug` | `produto.html` (só sem `window.__PF`) |
| `GET /api/loja/resumo`, `POST /api/loja/pedidos` | `assets/js/loja.js` (em `loja.html`, `produto.html`, `app/loja.html`) |
| `GET /api/public/loja/pedido/:codigo` | `loja.html` (`?pedido=`) |
| `GET /api/loja/pedidos` | `app/loja.html` |
| `/api/admin/produtos` (GET/POST/PUT/DELETE), `/api/admin/pedidos` (GET/PUT) | `admin/index.html` |
| `/api/cursos` (GET/POST/PUT/DELETE), `GET /api/cursos/:id/inscricoes`, `PUT /api/inscricoes/:id`, `POST /api/encontros/:id/chamada` | `app/cursos.html` |
| `GET /api/public/cursos` | `cursos.html` |
| `GET /api/public/cursos/:slug`, `POST …/inscrever` | `curso.html` |
| `GET /api/public/inscricao/:codigo`, `POST …/presenca` | `inscricao.html` |
| `GET /api/conta/cursos`, `GET /api/conta/candidaturas` | nenhuma |
| `/api/vagas` (GET/POST/PUT/DELETE), `GET /api/vagas/:id/candidaturas`, `PUT /api/candidaturas/:id` | `app/vagas.html` |
| `GET /api/public/vagas` | `vagas.html` |
| `GET /api/public/vagas/:slug`, `POST …/candidatar` | `vaga.html` |
| `GET /api/public/candidatura/:codigo` | `candidatura.html` |
| `GET /api/public/mari/agenda`, `POST /api/public/mari/agendar` | `fale-com-a-mari.html` |
| `/api/admin/demos` (GET/PUT) | `admin/index.html` |
| `GET/POST/PUT/DELETE /api/fisios` (CRUD genérico) | GET: `app/agenda`, `configuracoes`, `crm`, `cursos`, `dashboard`, `equipe`, `financeiro`, `pacientes`, `prontuarios`, `relatorios`, `cadastro.html`; PUT: `app/equipe.html`, `cadastro.html`; DELETE: `app/equipe.html` |
| `/api/pacientes` | GET: `app/agenda`, `dashboard`, `equipe`, `financeiro`, `marketing`, `pacientes`, `prontuarios`, `relatorios`; POST/DELETE: `app/pacientes.html`; PUT: `app/financeiro`, `pacientes`, `prontuarios` |
| `/api/sessoes` | GET: `app/agenda`, `dashboard`, `equipe`, `prontuarios`, `relatorios`; POST/PUT/DELETE: `app/agenda.html` |
| `/api/leads` | GET: `app/crm`, `dashboard`, `relatorios`; POST/PUT/DELETE: `app/crm.html` |
| `/api/tratamentos` | GET: `app/agenda`, `prontuarios`; POST/PUT: `app/prontuarios.html` |
| `/api/evolucoes` | GET/POST/DELETE: `app/prontuarios.html` |
| `/api/pacotes` | GET: `app/equipe`, `financeiro`, `pacientes`; POST/PUT/DELETE: `app/financeiro.html` |
| `/api/pagamentos` | GET: `app/dashboard`, `equipe`, `financeiro`, `relatorios`; POST/PUT/DELETE: `app/financeiro.html` |
| `/api/convenios`, `/api/despesas` | `app/financeiro.html` |
| `GET /api/sessoes/ocupadas` | `app/agenda.html` |
| `PATCH /api/sessoes/:id/status` | `app/agenda.html`, `app/dashboard.html` |
| `POST /api/leads/:id/converter` | `app/crm.html` |
| `/api/admin/clinicas*`, `/api/admin/metricas`, `/api/admin/fisios*`, `/api/admin/usuarios*` | `admin/index.html` |
| `/api/public/posts*`, `/api/admin/posts*` | nenhuma |
| `GET /api/public/config` | `index.html`, `login.html`, `cadastro.html`, `clinica.html`, `fisio.html`, `app/equipe.html`, `assets/js/conta.js` |
| `GET /api/public/cidades` | `index.html`, `cidade.html` |
| `GET /api/public/profissionais` | `index.html`, `cidade.html` |
| `GET /api/public/profissionais/:id` | `fisio.html`, `perfil-curto.html`, `app/cartaz.html` |
| `GET /api/public/clinicas/:id` | `clinica.html` |
| `GET /api/public/agenda/:fisioId`, `POST /api/public/agendar` | `fisio.html`, `perfil-curto.html` (agendar via `Conta.api`) |
| `GET /api/public/reserva/:codigo`, `POST …/remarcar`, `POST …/cancelar` | `fisio.html` |
| `POST /api/public/leads-profissional` | `index.html`, `fisio.html` |
| `POST /api/public/leads` | `clinica.html` |
| `GET /api/public/perfis` | nenhuma |
| Páginas SSR | `/`→`index.html`; `/planos.html`; `/cursos`; `/curso/:slug`→`curso.html`; `/vagas`; `/vaga/:slug`→`vaga.html`; `/candidatura/:codigo`; `/inscricao/:codigo`; `/fale-com-a-mari`; `/loja`; `/loja/:slug`→`produto.html`; `/site-para-fisioterapeutas`; `/blog` e `/blog/{post}`→`{post}.html`; `/fisioterapeutas-em-:cidade`→`cidade.html`; perfis→`fisio.html`; host curto→`perfil-curto.html`; `/clinica/:slug` e raiz de domínio próprio→`clinica.html` |
