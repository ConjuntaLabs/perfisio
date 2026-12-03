-- ============================================================
-- 0001 — Fundação do banco do PerFisio em PostgreSQL puro
--
-- Só a infraestrutura que as partes seguintes usam; nenhuma tabela de
-- negócio (contas, clínicas, pacientes...) nasce aqui:
--
-- - o schema `app`, com as funções que leem o contexto da requisição
--   (quem chama, a clínica ativa, o papel, o escopo, o IP e o id da
--   requisição), base das políticas de RLS de toda tabela;
-- - a fronteira entre clínicas (`app.na_fronteira`), que as tabelas de dado
--   de clínica usam como política;
-- - o gatilho de `atualizado_em` (controle de versão do PATCH com If-Match);
-- - a lista das migrations aplicadas, para a API conferir na subida;
-- - a auditoria (só inserção e leitura), o registro de acesso do Marco
--   Civil (só inserção), as respostas guardadas pela Idempotency-Key e os
--   modelos de e-mail (sem nenhum modelo ainda).
--
-- Regras para toda tabela daqui em diante (um teste confere cada uma):
--   - RLS ligada e pelo menos uma política;
--   - GRANT explícito ao pf_app só do que a API precisa;
--   - `atualizado_em` com o gatilho (app.instalar_triggers), salvo trilha
--     que só recebe inserção.
--
-- Roda como pf_dono. O papel da API, pf_app, recebe GRANT em cada tabela.
-- ============================================================

-- ------------------------------------------------------------
-- Contexto da requisição
--
-- O Nest leva quem está chamando ao Postgres com set_config(..., true),
-- local à transação (src/infra/banco/contexto-postgres.ts). Um parâmetro já
-- usado na conexão volta como '' e não como NULL, daí o nullif em todas as
-- leituras.
-- ------------------------------------------------------------
create schema app;
grant usage on schema app to pf_app;

create function app.request_id_atual() returns text
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.request_id', true), '') $$;

create function app.usuario_atual() returns uuid
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.usuario_id', true), '')::uuid $$;

create function app.clinica_atual() returns uuid
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.clinica_id', true), '')::uuid $$;

create function app.papel_atual() returns text
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.papel', true), '') $$;

-- 'plataforma' = lê várias clínicas de propósito: o superadmin, um comando
-- ou uma rotina agendada. 'publico' = rota sem login que lê o que as
-- políticas públicas liberam (perfil publicado, por exemplo). Nulo = só a
-- clínica ativa.
create function app.escopo_atual() returns text
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.escopo', true), '') $$;

create function app.ip_atual() returns inet
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.ip', true), '')::inet $$;

-- ------------------------------------------------------------
-- RLS de fronteira entre clínicas
--
-- A política de toda tabela de dado de clínica: a linha é da clínica ativa,
-- ou a requisição declarou o escopo da plataforma. Rede de segurança embaixo
-- das regras do Nest: um serviço que esqueça o filtro de clínica ainda assim
-- só enxerga e só grava a clínica do contexto. Nenhum papel da aplicação tem
-- BYPASSRLS; o dono do schema (as migrations) não passa por RLS.
--
--   create policy fronteira on <tabela>
--     using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
-- ------------------------------------------------------------
create function app.na_fronteira(clinica uuid) returns boolean
  language sql stable parallel safe
  as $$ select clinica = app.clinica_atual() or app.escopo_atual() = 'plataforma' $$;

-- ------------------------------------------------------------
-- atualizado_em
--
-- Mantido em todo UPDATE: é a base do controle de versão (PATCH com
-- If-Match, src/infra/versao). Toda tabela nova com a coluna chama
-- app.instalar_triggers('<tabela>') logo depois do create table.
-- ------------------------------------------------------------
create function app.tocar_atualizado_em() returns trigger
  language plpgsql
  as $$
begin
  new.atualizado_em := now();
  return new;
end
$$;

create function app.instalar_triggers(tabela regclass) returns void
  language plpgsql
  as $$
begin
  execute format(
    'create trigger trg_tocar_atualizado_em before update on %s
       for each row execute function app.tocar_atualizado_em()', tabela);
end
$$;
revoke execute on function app.instalar_triggers(regclass) from public;

-- ------------------------------------------------------------
-- As migrations aplicadas, só os nomes, em ordem
--
-- A API confere na subida que nenhuma está pendente e mostra a última no
-- /api/saude. O pf_app não lê o schema migracoes (não apaga o histórico):
-- lê por esta função, que roda como o dono.
-- ------------------------------------------------------------
create function app.migracoes_aplicadas() returns setof text
  language sql stable security definer set search_path = migracoes, pg_temp
  as $$ select name::text from migracoes.kysely_migration order by name $$;
revoke all on function app.migracoes_aplicadas() from public;
grant execute on function app.migracoes_aplicadas() to pf_app;

-- ------------------------------------------------------------
-- Auditoria: quem fez o quê
--
-- Gravada pelo servidor na mesma transação da ação (src/infra/auditoria);
-- quem chama, o papel, a clínica, o IP e o id da requisição vêm do contexto,
-- pelos defaults. Sem conteúdo clínico. As FKs de usuario_id e clinica_id
-- entram com as tabelas de contas e de clínicas (identidade e acesso).
-- ------------------------------------------------------------
create table auditoria (
  id          uuid primary key default gen_random_uuid(),
  quando      timestamptz not null default now(),
  usuario_id  uuid default app.usuario_atual(),
  papel       text default app.papel_atual(),
  clinica_id  uuid default app.clinica_atual(),
  acao        text not null,
  recurso     text not null,
  recurso_id  text,
  detalhes    jsonb not null default '{}',
  ip          inet default app.ip_atual(),
  request_id  text default app.request_id_atual(),
  constraint auditoria_detalhes_objeto check (jsonb_typeof(detalhes) = 'object')
);
create index idx_auditoria_clinica on auditoria (clinica_id, quando desc);
create index idx_auditoria_usuario on auditoria (usuario_id, quando desc);

alter table auditoria enable row level security;
-- A clínica lê só a dela; evento sem clínica (login, troca de senha) também
-- é gravado, e só a plataforma o lê
create policy fronteira on auditoria
  using (app.na_fronteira(clinica_id))
  with check (clinica_id is null or app.na_fronteira(clinica_id));

grant select, insert on auditoria to pf_app;

-- ------------------------------------------------------------
-- Registro de acesso: Marco Civil da Internet, art. 15
--
-- Data e hora de uso a partir de um IP, guardados por 6 meses. Separado do
-- log da aplicação (que não leva IP) e sem leitura pela API: ela só insere,
-- depois da resposta (src/infra/registro-de-acesso).
-- ------------------------------------------------------------
create table registros_acesso (
  id          uuid primary key default gen_random_uuid(),
  quando      timestamptz not null default now(),
  ip          inet not null,
  metodo      text not null,
  rota        text not null,
  status      integer not null,
  usuario_id  uuid,
  request_id  text
);
create index idx_registros_acesso_quando on registros_acesso (quando);
create index idx_registros_acesso_usuario on registros_acesso (usuario_id, quando) where usuario_id is not null;

alter table registros_acesso enable row level security;
-- Só a inserção: sem SELECT, UPDATE nem DELETE para o pf_app, a política
-- não abre leitura nenhuma
create policy so_insercao on registros_acesso for insert with check (true);

grant insert on registros_acesso to pf_app;

-- ------------------------------------------------------------
-- Idempotência
--
-- Respostas de escrita guardadas por 24 h, por quem chamou e pela chave que
-- o front mandou (Idempotency-Key). A linha nasce na mesma transação da
-- escrita: se ela for desfeita, a chave some junto e a repetição grava de
-- verdade (src/infra/idempotencia).
-- ------------------------------------------------------------
create table idempotencia (
  usuario_id    uuid not null,
  chave         text not null,
  metodo        text not null,
  rota          text not null,
  status        integer,
  corpo         jsonb,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  primary key (usuario_id, chave),
  constraint idempotencia_chave_check check (length(chave) between 8 and 128)
);
create index idx_idempotencia_criado on idempotencia (criado_em);
select app.instalar_triggers('idempotencia');

alter table idempotencia enable row level security;
-- Cada conta vê e grava só as próprias respostas; a rotina do expurgo
-- (escopo da plataforma) apaga as vencidas de todos
create policy da_propria_conta on idempotencia
  using (usuario_id = app.usuario_atual() or app.escopo_atual() = 'plataforma')
  with check (usuario_id = app.usuario_atual());

grant select, insert, update, delete on idempotencia to pf_app;

-- ------------------------------------------------------------
-- Modelos de e-mail
--
-- O servidor renderiza o modelo na hora de enviar (src/infra/email), com a
-- sintaxe {{ .Variavel }}. Cada parte que manda e-mail cria o seu modelo
-- numa migration (o pf_app não cria nem apaga modelo); a plataforma edita
-- só o texto.
-- ------------------------------------------------------------
create table modelos_email (
  chave          text primary key,
  nome           text not null,
  descricao      text,
  variaveis      text,
  assunto        text not null,
  corpo          text not null,
  assunto_padrao text not null,
  corpo_padrao   text not null,
  ordem          integer not null default 100,
  ativo          boolean not null default true,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);
select app.instalar_triggers('modelos_email');

alter table modelos_email enable row level security;
-- Qualquer contexto lê (o cadastro manda e-mail antes de existir login);
-- só a plataforma muda o texto
create policy leitura on modelos_email for select using (true);
create policy edicao_da_plataforma on modelos_email for update
  using (app.escopo_atual() = 'plataforma')
  with check (app.escopo_atual() = 'plataforma');

grant select on modelos_email to pf_app;
grant update (assunto, corpo, atualizado_em) on modelos_email to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on schema app is 'Funções do contexto da requisição, da RLS e dos gatilhos genéricos. O pf_app só as usa.';
comment on function app.na_fronteira(uuid) is 'RLS de fronteira: a linha é da clínica ativa, ou a requisição declarou o escopo da plataforma.';
comment on function app.migracoes_aplicadas() is 'Os nomes das migrations aplicadas, em ordem. A API confere na subida que nenhuma está pendente e mostra a última no /api/saude; o pf_app não lê o schema migracoes.';
comment on table auditoria is 'Quem fez o quê, gravado pelo servidor. Só inserção e leitura para a aplicação.';
comment on table registros_acesso is 'Registro de acesso exigido pelo Marco Civil (art. 15): IP, data e hora, por 6 meses. A aplicação só insere.';
comment on table idempotencia is 'Respostas de escrita guardadas pela Idempotency-Key, para a repetição de uma requisição não gravar duas vezes. Vale 24 h.';
comment on table modelos_email is 'Os modelos dos e-mails que o servidor manda. Criados por migration; a plataforma edita o texto, o servidor renderiza na hora de enviar.';
