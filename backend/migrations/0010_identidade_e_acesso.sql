-- ============================================================
-- 0010 — Identidade e acesso (docs/desenho.md, P1)
--
-- As contas e o acesso:
--
-- - as clínicas (o núcleo; a P2 e a P5 acrescentam colunas);
-- - as contas da equipe (`usuarios`) e o vínculo de cada uma com cada
--   clínica (`membros_clinica`), com o papel numa lista fechada: gestor,
--   recepcao ou fisio. A mesma pessoa pode ser gestor numa clínica e fisio
--   noutra;
-- - a ficha do profissional na clínica (`fisios`, o núcleo; a P2 acrescenta
--   o perfil público);
-- - as contas de paciente, aluno e candidato (`contas`), separadas da equipe;
-- - as sessões de login, pelo token opaco do Bearer, guardado só em hash;
--   a de impersonação (o superadmin agindo como gestor de uma clínica) tem
--   prazo fixo;
-- - os links de e-mail (confirmar o e-mail, redefinir e criar a senha), de
--   uso único, só em hash.
--
-- A RLS de cada tabela é a segunda barreira, embaixo do guard e dos
-- serviços. A leitura que precisa acontecer antes de haver contexto (o login,
-- a sessão do Bearer, o link de e-mail, a clínica ativa) passa só pelas
-- funções SECURITY DEFINER daqui, que devolvem só o necessário.
--
-- Roda como pf_dono.
-- ============================================================

-- E-mail sem diferença de maiúsculas (a unicidade e a busca)
create extension if not exists citext with schema public;

-- ------------------------------------------------------------
-- Contexto da requisição: o que a P1 acrescenta
--
-- O Nest leva estes valores com set_config(..., true), como os da 0001
-- (src/infra/banco/contexto-postgres.ts).
-- ------------------------------------------------------------

-- 'staff' (usuarios) ou 'conta' (contas): o app.usuario_id é de uma das
-- duas tabelas, e um id nunca vale pela outra
create function app.tipo_conta_atual() returns text
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.tipo_conta', true), '') $$;

create function app.sessao_atual() returns uuid
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.sessao_id', true), '')::uuid $$;

-- A ficha (fisios.id) do vínculo de quem chama na clínica ativa
create function app.fisio_atual() returns uuid
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.fisio_id', true), '')::uuid $$;

-- A sessão é de impersonação: o superadmin agindo como gestor da clínica
create function app.impersonando() returns boolean
  language sql stable parallel safe
  as $$ select coalesce(nullif(current_setting('app.impersonacao', true), '') = '1', false) $$;

create function app.usuario_staff_atual() returns uuid
  language sql stable parallel safe
  as $$ select case when app.tipo_conta_atual() = 'staff' then app.usuario_atual() end $$;

create function app.conta_atual() returns uuid
  language sql stable parallel safe
  as $$ select case when app.tipo_conta_atual() = 'conta' then app.usuario_atual() end $$;

create function app.na_plataforma() returns boolean
  language sql stable parallel safe
  as $$ select coalesce(app.escopo_atual() = 'plataforma', false) $$;

create function app.no_publico() returns boolean
  language sql stable parallel safe
  as $$ select coalesce(app.escopo_atual() = 'publico', false) $$;

-- A auditoria separa a equipe da conta de paciente: o id de uma conta nunca
-- cai em usuario_id. E marca a sessão e a impersonação de cada ação.
alter table auditoria
  alter column usuario_id set default app.usuario_staff_atual(),
  add column conta_id uuid default app.conta_atual(),
  add column sessao_id uuid default app.sessao_atual(),
  add column impersonacao boolean not null default app.impersonando();
create index idx_auditoria_conta on auditoria (conta_id, quando desc) where conta_id is not null;

-- ------------------------------------------------------------
-- Clínicas (o núcleo)
-- ------------------------------------------------------------
create table clinicas (
  id            uuid primary key default gen_random_uuid(),
  nome          text not null,
  -- o contato da clínica (o e-mail do cadastro)
  email         citext,
  -- false = desativada pelo superadmin: o guard recusa a clínica
  ativa         boolean not null default true,
  -- exclusão lógica (a clínica nunca se apaga)
  excluida_em   timestamptz,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint clinicas_nome_check
    check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint clinicas_email_check check (email is null or char_length(email) <= 254),
  constraint clinicas_excluida_inativa check (excluida_em is null or not ativa)
);
select app.instalar_triggers('clinicas');

-- ------------------------------------------------------------
-- Contas da equipe e o superadmin
-- ------------------------------------------------------------
create table usuarios (
  id                    uuid primary key default gen_random_uuid(),
  nome                  text not null,
  email                 citext not null,
  -- argon2id; nulo = só Google, ou conta criada pela clínica que ainda não criou a senha
  senha_hash            text,
  email_verificado_em   timestamptz,
  google_sub            text,
  -- a flag da plataforma: só o comando de bootstrap liga (o pf_app não grava a coluna)
  superadmin            boolean not null default false,
  -- a clínica que vale sem o X-Clinica (a "clínica de origem" do antigo)
  clinica_padrao_id     uuid references clinicas (id) on delete set null,
  criado_por_clinica_id uuid references clinicas (id) on delete set null,
  senha_alterada_em     timestamptz,
  -- nulo = nunca entrou: só então a clínica que criou a conta mexe na credencial
  ultimo_acesso_em      timestamptz,
  bloqueado_em          timestamptz,
  excluido_em           timestamptz,
  criado_em             timestamptz not null default now(),
  atualizado_em         timestamptz not null default now(),
  constraint usuarios_email_key unique (email),
  constraint usuarios_google_sub_key unique (google_sub),
  constraint usuarios_nome_check
    check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint usuarios_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint usuarios_senha_hash_check check (senha_hash is null or senha_hash like '$argon2id$%')
);
select app.instalar_triggers('usuarios');

-- ------------------------------------------------------------
-- A ficha do profissional numa clínica (o núcleo)
-- ------------------------------------------------------------
create table fisios (
  id             uuid primary key default gen_random_uuid(),
  clinica_id     uuid not null references clinicas (id) on delete restrict,
  -- as fichas da mesma pessoa em clínicas diferentes
  usuario_id     uuid references usuarios (id) on delete set null,
  nome           text not null,
  crefito        text,
  esp            text,
  cor            text not null default '#0DA189',
  comissao       numeric(5,2) not null default 40,
  ativo          boolean not null default true,
  -- a ficha que carrega o perfil público da pessoa
  carrega_perfil boolean not null default true,
  -- a ficha nunca se apaga
  excluido_em    timestamptz,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now(),
  constraint fisios_clinica_id_id_key unique (clinica_id, id),
  -- o alvo da FK do vínculo: a ficha é da mesma pessoa do vínculo
  constraint fisios_clinica_id_id_usuario_id_key unique (clinica_id, id, usuario_id),
  constraint fisios_nome_check
    check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint fisios_crefito_check check (char_length(crefito) <= 30 and crefito !~ '[<>[:cntrl:]]'),
  constraint fisios_esp_check check (char_length(esp) <= 120 and esp !~ '[<>[:cntrl:]]'),
  constraint fisios_cor_check check (cor ~ '^#[0-9A-Fa-f]{6}$'),
  constraint fisios_comissao_check check (comissao between 0 and 100)
);
select app.instalar_triggers('fisios');
-- Uma ficha viva por pessoa em cada clínica, e um perfil público por pessoa
create unique index fisios_uma_ficha_por_clinica on fisios (usuario_id, clinica_id)
  where usuario_id is not null and excluido_em is null;
create unique index fisios_um_perfil_por_pessoa on fisios (usuario_id)
  where carrega_perfil and usuario_id is not null and excluido_em is null;
create index idx_fisios_clinica on fisios (clinica_id) where excluido_em is null;

-- ------------------------------------------------------------
-- O vínculo da conta com a clínica e o papel nela
-- ------------------------------------------------------------
create table membros_clinica (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  usuario_id    uuid not null references usuarios (id) on delete restrict,
  papel         text not null,
  -- a ficha da pessoa nesta clínica
  fisio_id      uuid,
  origem        text not null,
  criado_por    uuid default app.usuario_staff_atual() references usuarios (id) on delete set null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint membros_clinica_clinica_id_usuario_id_key unique (clinica_id, usuario_id),
  -- A ficha é desta clínica e desta pessoa (um vínculo nunca aponta a ficha de
  -- outra). Conferida no commit: quem liga uma ficha sem login a uma conta
  -- grava a ficha e o vínculo em qualquer ordem.
  constraint membros_clinica_ficha_da_pessoa_fkey foreign key (clinica_id, fisio_id, usuario_id)
    references fisios (clinica_id, id, usuario_id) on delete restrict deferrable initially deferred,
  constraint membros_clinica_papel_check check (papel in ('gestor', 'recepcao', 'fisio')),
  constraint membros_clinica_origem_check check (origem in ('cadastro', 'criado_pela_clinica', 'convite', 'plataforma')),
  constraint membros_clinica_fisio_tem_ficha check (papel <> 'fisio' or fisio_id is not null)
);
select app.instalar_triggers('membros_clinica');
-- Um login por ficha
create unique index membros_clinica_um_login_por_ficha on membros_clinica (clinica_id, fisio_id)
  where fisio_id is not null;
create index idx_membros_clinica_usuario on membros_clinica (usuario_id);

-- O último gestor de uma clínica não sai nem é rebaixado. A trava pela
-- clínica enfileira duas remoções simultâneas: a segunda conta de novo depois
-- que a primeira terminou. SECURITY DEFINER para contar todos os gestores,
-- seja qual for o contexto de quem apaga.
create function app.manter_um_gestor() returns trigger
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if old.papel <> 'gestor' or (tg_op = 'UPDATE' and new.papel = 'gestor') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('gestores:' || old.clinica_id::text, 0));
  if not exists (
    select 1 from membros_clinica m
     where m.clinica_id = old.clinica_id and m.papel = 'gestor' and m.id <> old.id
  ) then
    raise exception 'A clínica precisa de pelo menos um gestor.'
      using errcode = 'P0001', constraint = 'ultimo_gestor';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$$;
revoke all on function app.manter_um_gestor() from public;
create trigger trg_manter_um_gestor before update of papel or delete on membros_clinica
  for each row execute function app.manter_um_gestor();

-- ------------------------------------------------------------
-- Contas de paciente, aluno e candidato (separadas da equipe)
-- ------------------------------------------------------------
create table contas (
  id                  uuid primary key default gen_random_uuid(),
  nome                text not null,
  email               citext not null,
  -- argon2id; nulo = só Google
  senha_hash          text,
  telefone            text,
  telefone_digitos    text generated always as (regexp_replace(telefone, '[^0-9]', '', 'g')) stored,
  google_sub          text,
  -- o avatar do Google
  foto_url            text,
  email_verificado_em timestamptz,
  senha_alterada_em   timestamptz,
  ultimo_acesso_em    timestamptz,
  bloqueado_em        timestamptz,
  criado_em           timestamptz not null default now(),
  atualizado_em       timestamptz not null default now(),
  constraint contas_email_key unique (email),
  constraint contas_google_sub_key unique (google_sub),
  constraint contas_nome_check
    check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint contas_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint contas_telefone_check check (
    telefone ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(telefone, '[^0-9]', '', 'g')) between 10 and 13
  ),
  constraint contas_foto_url_check check (foto_url ~ '^https://' and char_length(foto_url) <= 500),
  constraint contas_senha_hash_check check (senha_hash is null or senha_hash like '$argon2id$%')
);
select app.instalar_triggers('contas');

-- ------------------------------------------------------------
-- Sessões de login (o Bearer do front), da equipe e das contas
--
-- O token opaco (pfs_… da equipe, pfc_… da conta; 256 bits) nunca é
-- guardado: só o SHA-256. O guard confere a sessão a cada requisição, e a
-- revogação vale na seguinte.
-- ------------------------------------------------------------
create table sessoes (
  id                      uuid primary key default gen_random_uuid(),
  token_hash              text not null,
  tipo                    text not null,
  usuario_id              uuid references usuarios (id) on delete cascade,
  conta_id                uuid references contas (id) on delete cascade,
  ultimo_uso_em           timestamptz not null default now(),
  -- deslizante (o último uso + SESSAO_DIAS); na impersonação, fixo
  expira_em               timestamptz not null,
  revogada_em             timestamptz,
  motivo_revogacao        text,
  -- a impersonação: o superadmin (usuario_id) como gestor desta clínica
  impersonacao_clinica_id uuid references clinicas (id) on delete cascade,
  impersonacao_motivo     text,
  ip                      inet,
  agente                  text,
  criado_em               timestamptz not null default now(),
  atualizado_em           timestamptz not null default now(),
  constraint sessoes_token_hash_key unique (token_hash),
  constraint sessoes_token_hash_formato check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint sessoes_tipo_check check (tipo in ('staff', 'conta')),
  constraint sessoes_staff_tem_usuario check ((tipo = 'staff') = (usuario_id is not null)),
  constraint sessoes_conta_tem_conta check ((tipo = 'conta') = (conta_id is not null)),
  constraint sessoes_impersonacao_so_staff check (impersonacao_clinica_id is null or tipo = 'staff'),
  constraint sessoes_revogada_com_motivo check ((revogada_em is null) = (motivo_revogacao is null)),
  constraint sessoes_motivo_revogacao_check check (motivo_revogacao in (
    'saiu', 'senha_trocada', 'senha_redefinida', 'acesso_removido', 'usuario_removido', 'clinica_desativada',
    'clinica_excluida', 'superadmin_revogou', 'impersonacao_encerrada', 'conta_bloqueada'
  )),
  constraint sessoes_impersonacao_motivo_check check (char_length(impersonacao_motivo) <= 300),
  constraint sessoes_agente_check check (char_length(agente) <= 300)
);
select app.instalar_triggers('sessoes');
create index idx_sessoes_usuario on sessoes (usuario_id) where revogada_em is null;
create index idx_sessoes_conta on sessoes (conta_id) where revogada_em is null;
create index idx_sessoes_expira on sessoes (expira_em);
create index idx_sessoes_impersonacao on sessoes (impersonacao_clinica_id)
  where impersonacao_clinica_id is not null and revogada_em is null;

-- ------------------------------------------------------------
-- Links de e-mail de uso único (R22: nunca em claro)
-- ------------------------------------------------------------
create table tokens_uso_unico (
  id            uuid primary key default gen_random_uuid(),
  finalidade    text not null,
  usuario_id    uuid references usuarios (id) on delete cascade,
  conta_id      uuid references contas (id) on delete cascade,
  -- SHA-256 do token de 256 bits
  hash          text not null,
  -- confirmar 48 h; redefinir 1 h; criar_senha 7 dias
  expira_em     timestamptz not null,
  usado_em      timestamptz,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint tokens_uso_unico_hash_key unique (hash),
  constraint tokens_uso_unico_hash_formato check (hash ~ '^[0-9a-f]{64}$'),
  constraint tokens_uso_unico_finalidade_check
    check (finalidade in ('confirmar_email', 'redefinir_senha', 'criar_senha')),
  constraint tokens_uso_unico_um_dono check ((usuario_id is null) <> (conta_id is null))
);
select app.instalar_triggers('tokens_uso_unico');
create index idx_tokens_usuario on tokens_uso_unico (usuario_id, finalidade) where usado_em is null;
create index idx_tokens_conta on tokens_uso_unico (conta_id, finalidade) where usado_em is null;
create index idx_tokens_expira on tokens_uso_unico (expira_em);

-- ------------------------------------------------------------
-- RLS e GRANT
--
-- Os nomes das políticas são os de docs/desenho.md (2.1 e 2.3). Uma
-- política vale para um comando ou para todos: onde o desenho diz
-- "(select, update)", são duas, a de leitura com o nome do desenho e a de
-- alteração com o sufixo _alteracao.
-- ------------------------------------------------------------

-- clinicas
alter table clinicas enable row level security;
create policy da_clinica on clinicas for select
  using (id = app.clinica_atual() or app.na_plataforma());
create policy da_clinica_alteracao on clinicas for update
  using (id = app.clinica_atual() or app.na_plataforma())
  with check (id = app.clinica_atual() or app.na_plataforma());
create policy dos_meus_vinculos on clinicas for select
  using (exists (
    select 1 from membros_clinica m where m.clinica_id = clinicas.id and m.usuario_id = app.usuario_staff_atual()
  ));
-- O cadastro cria a clínica no escopo da plataforma (cria um tenant)
create policy insercao_da_plataforma on clinicas for insert with check (app.na_plataforma());
grant select, insert on clinicas to pf_app;
-- Cada parte acrescenta as colunas que muda (a P2, o cadastro; a P5, ativa e excluida_em)
grant update (nome, email) on clinicas to pf_app;

-- usuarios
alter table usuarios enable row level security;
create policy propria on usuarios for select using (id = app.usuario_staff_atual());
create policy propria_alteracao on usuarios for update
  using (id = app.usuario_staff_atual()) with check (id = app.usuario_staff_atual());
create policy da_equipe on usuarios for select
  using (exists (
    select 1 from membros_clinica m where m.usuario_id = usuarios.id and m.clinica_id = app.clinica_atual()
  ));
-- Só o gestor cria conta, fora da impersonação (R4; matriz 3.2)
create policy conta_criada_pela_clinica on usuarios for insert
  with check (
    criado_por_clinica_id = app.clinica_atual()
    and app.papel_atual() = 'gestor'
    and not app.impersonando()
    and not superadmin
  );
-- Uma conta que já entrou não tem senha nem e-mail trocados por outra pessoa
-- da clínica: só pelo próprio dono ou pelo superadmin (R4). E nunca a de um
-- gestor, nem pela recepção, nem na impersonação.
create policy credencial_de_quem_nunca_entrou on usuarios for update
  using (
    criado_por_clinica_id = app.clinica_atual()
    and app.papel_atual() = 'gestor'
    and not app.impersonando()
    and ultimo_acesso_em is null
    and not superadmin
    and not exists (select 1 from membros_clinica m where m.usuario_id = usuarios.id and m.papel = 'gestor')
  );
create policy plataforma on usuarios using (app.na_plataforma()) with check (app.na_plataforma());
grant select on usuarios to pf_app;
-- Sem a coluna superadmin: só o comando de bootstrap (como o dono) liga a flag
grant insert (
  id, nome, email, senha_hash, email_verificado_em, google_sub, clinica_padrao_id, criado_por_clinica_id,
  senha_alterada_em, ultimo_acesso_em, bloqueado_em, excluido_em
) on usuarios to pf_app;
grant update (
  nome, email, senha_hash, email_verificado_em, google_sub, clinica_padrao_id, senha_alterada_em,
  ultimo_acesso_em, bloqueado_em, excluido_em, atualizado_em
) on usuarios to pf_app;

-- membros_clinica
alter table membros_clinica enable row level security;
create policy fronteira on membros_clinica
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy proprios on membros_clinica for select using (usuario_id = app.usuario_staff_atual());
-- Só o gestor mexe em acesso, fora da impersonação (R4; matriz 3.2). Papel
-- nulo é o escopo da plataforma e o cadastro (que cria a clínica nele).
create policy so_o_gestor_insere on membros_clinica as restrictive for insert
  with check (app.papel_atual() is null or (app.papel_atual() = 'gestor' and not app.impersonando()));
create policy so_o_gestor_altera on membros_clinica as restrictive for update
  using (app.papel_atual() is null or (app.papel_atual() = 'gestor' and not app.impersonando()))
  with check (app.papel_atual() is null or (app.papel_atual() = 'gestor' and not app.impersonando()));
create policy so_o_gestor_apaga on membros_clinica as restrictive for delete
  using (app.papel_atual() is null or (app.papel_atual() = 'gestor' and not app.impersonando()));
grant select, insert, delete on membros_clinica to pf_app;
grant update (papel, fisio_id) on membros_clinica to pf_app;

-- fisios
alter table fisios enable row level security;
create policy fronteira on fisios using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
-- Sem delete: a ficha nunca se apaga (R17)
grant select, insert, update on fisios to pf_app;

-- contas
alter table contas enable row level security;
-- O cadastro gera o id no serviço e põe a conta no contexto antes do insert
create policy propria on contas using (id = app.conta_atual()) with check (id = app.conta_atual());
create policy plataforma on contas using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert, update on contas to pf_app;

-- sessoes: a busca pelo token passa só por app.sessao_do_token
alter table sessoes enable row level security;
create policy propria on sessoes
  using (usuario_id = app.usuario_staff_atual() or conta_id = app.conta_atual())
  with check (usuario_id = app.usuario_staff_atual() or conta_id = app.conta_atual());
create policy plataforma on sessoes using (app.na_plataforma()) with check (app.na_plataforma());
-- A sessão de impersonação nasce só no escopo da plataforma (a rota do superadmin)
create policy impersonacao_da_plataforma on sessoes as restrictive for insert
  with check (impersonacao_clinica_id is null or app.na_plataforma());
-- Quem apaga é a rotina da limpeza, no escopo da plataforma
create policy so_plataforma_apaga on sessoes as restrictive for delete using (app.na_plataforma());
grant select, insert, delete on sessoes to pf_app;
grant update (ultimo_uso_em, expira_em, revogada_em, motivo_revogacao) on sessoes to pf_app;

-- tokens_uso_unico: a busca pelo hash passa só por app.token_de_email
alter table tokens_uso_unico enable row level security;
create policy propria on tokens_uso_unico
  using (usuario_id = app.usuario_staff_atual() or conta_id = app.conta_atual())
  with check (usuario_id = app.usuario_staff_atual() or conta_id = app.conta_atual());
create policy plataforma on tokens_uso_unico using (app.na_plataforma()) with check (app.na_plataforma());
create policy so_plataforma_apaga on tokens_uso_unico as restrictive for delete using (app.na_plataforma());
grant select, insert, delete on tokens_uso_unico to pf_app;
grant update (usado_em) on tokens_uso_unico to pf_app;

-- registros_acesso: o expurgo dos 6 meses (Marco Civil, art. 15), pela
-- rotina, no escopo da plataforma. O DELETE com a data no WHERE precisa ler
-- a coluna da data: só ela, e só na plataforma. O IP continua sem leitura.
create policy so_plataforma_le on registros_acesso for select using (app.na_plataforma());
create policy so_plataforma_apaga on registros_acesso for delete using (app.na_plataforma());
grant select (quando) on registros_acesso to pf_app;
grant delete on registros_acesso to pf_app;

-- ------------------------------------------------------------
-- Funções SECURITY DEFINER: as leituras de antes do contexto
--
-- Toda função aqui tem search_path fixo, sai do PUBLIC, confere quem chama
-- (quando há o que conferir) e devolve só as colunas necessárias.
-- ------------------------------------------------------------

-- A sessão do Bearer, pelo hash. Qualquer um chama: o hash de 256 bits é a prova.
create function app.sessao_do_token(p_hash text)
  returns table (
    sessao_id uuid, tipo text, usuario_id uuid, conta_id uuid, ultimo_uso_em timestamptz, expira_em timestamptz,
    revogada_em timestamptz, impersonacao_clinica_id uuid, superadmin boolean, email_verificado boolean,
    bloqueado boolean, excluido boolean
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select s.id, s.tipo, s.usuario_id, s.conta_id, s.ultimo_uso_em, s.expira_em, s.revogada_em,
         s.impersonacao_clinica_id,
         coalesce(u.superadmin, false),
         coalesce(u.email_verificado_em, c.email_verificado_em) is not null,
         coalesce(u.bloqueado_em, c.bloqueado_em) is not null,
         u.excluido_em is not null
    from sessoes s
    left join usuarios u on u.id = s.usuario_id
    left join contas c on c.id = s.conta_id
   where s.token_hash = p_hash
$$;

-- Estica o prazo da sessão deslizante (no máximo uma escrita por hora); a
-- de impersonação tem prazo fixo. Só a sessão que está no contexto. O
-- instante vem do relógio da API, que os testes param.
create function app.tocar_sessao(p_sessao uuid, p_agora timestamptz, p_dias integer)
  returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if p_sessao is distinct from app.sessao_atual() then
    raise exception 'app.tocar_sessao: a sessão não é a do contexto' using errcode = '42501';
  end if;
  if p_dias is null or p_dias not between 1 and 90 then
    raise exception 'app.tocar_sessao: prazo inválido' using errcode = '22023';
  end if;
  update sessoes
     set ultimo_uso_em = p_agora,
         expira_em = p_agora + make_interval(days => p_dias)
   where id = p_sessao
     and revogada_em is null
     and impersonacao_clinica_id is null
     and ultimo_uso_em < p_agora - interval '1 hour';
end
$$;

-- As credenciais para o login (só o serviço de login, com limite de
-- tentativas). Com o google_sub, a conta ligada ao Google vem antes da do e-mail.
create function app.credenciais_staff(p_email citext, p_google_sub text default null)
  returns table (
    id uuid, senha_hash text, google_sub text, email_verificado boolean, bloqueado boolean, excluido boolean,
    superadmin boolean
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select u.id, u.senha_hash, u.google_sub, u.email_verificado_em is not null, u.bloqueado_em is not null,
         u.excluido_em is not null, u.superadmin
    from usuarios u
   where u.email = p_email or (p_google_sub is not null and u.google_sub = p_google_sub)
   order by (p_google_sub is not null and u.google_sub = p_google_sub) desc
   limit 1
$$;

create function app.credenciais_conta(p_email citext, p_google_sub text default null)
  returns table (
    id uuid, senha_hash text, google_sub text, email_verificado boolean, bloqueado boolean, excluido boolean
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select c.id, c.senha_hash, c.google_sub, c.email_verificado_em is not null, c.bloqueado_em is not null, false
    from contas c
   where c.email = p_email or (p_google_sub is not null and c.google_sub = p_google_sub)
   order by (p_google_sub is not null and c.google_sub = p_google_sub) desc
   limit 1
$$;

-- O link de e-mail, pelo hash (256 bits): de quem é, para quê e se ainda vale
create function app.token_de_email(p_hash text)
  returns table (
    id uuid, finalidade text, usuario_id uuid, conta_id uuid, expira_em timestamptz, usado_em timestamptz
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select t.id, t.finalidade, t.usuario_id, t.conta_id, t.expira_em, t.usado_em
    from tokens_uso_unico t
   where t.hash = p_hash
$$;

-- O acesso da conta a uma clínica: o vínculo, o papel e a ficha nela, e se
-- a clínica está no ar. Sem p_clinica, a clínica padrão (se o vínculo
-- existe e a clínica está ativa; senão, o vínculo ativo mais antigo, que
-- passa a ser a padrão). A sessão de impersonação do contexto vale como
-- gestor da clínica dela, e de nenhuma outra. Os planos chegam com a P2 e a
-- P5 (aqui, sempre false). Só para a própria conta, ou na plataforma.
create function app.acesso_a_clinica(p_usuario uuid, p_clinica uuid)
  returns table (
    clinica_id uuid, papel text, fisio_id uuid, clinica_nome text, ativa boolean, excluida boolean,
    ficha_excluida boolean, impersonacao boolean, plano_social boolean, plano_cursos boolean
  )
  language plpgsql volatile security definer set search_path = public, pg_temp
  as $$
declare
  v_impersonada uuid;
  v_padrao uuid;
  v_escolhida uuid;
  v_no_ar boolean;
begin
  if p_usuario is distinct from app.usuario_staff_atual() and not app.na_plataforma() then
    raise exception 'app.acesso_a_clinica: só para a própria conta' using errcode = '42501';
  end if;

  select s.impersonacao_clinica_id into v_impersonada
    from sessoes s
    join usuarios u on u.id = s.usuario_id
   where s.id = app.sessao_atual()
     and s.usuario_id = p_usuario
     and s.impersonacao_clinica_id is not null
     and s.revogada_em is null
     and u.superadmin;
  if v_impersonada is not null then
    if p_clinica is not null and p_clinica <> v_impersonada then
      return;
    end if;
    return query
      select c.id, 'gestor'::text, null::uuid, c.nome, c.ativa, c.excluida_em is not null, false, true, false, false
        from clinicas c
       where c.id = v_impersonada;
    return;
  end if;

  if p_clinica is null then
    select u.clinica_padrao_id into v_padrao from usuarios u where u.id = p_usuario;
    select m.clinica_id,
           c.ativa and c.excluida_em is null and not (m.papel = 'fisio' and f.excluido_em is not null)
      into v_escolhida, v_no_ar
      from membros_clinica m
      join clinicas c on c.id = m.clinica_id
      left join fisios f on f.clinica_id = m.clinica_id and f.id = m.fisio_id
     where m.usuario_id = p_usuario
     order by (c.ativa and c.excluida_em is null and not (m.papel = 'fisio' and f.excluido_em is not null)) desc,
              (m.clinica_id = v_padrao) desc nulls last,
              m.criado_em, m.id
     limit 1;
    if v_escolhida is null then
      return;
    end if;
    if v_no_ar and v_escolhida is distinct from v_padrao then
      update usuarios set clinica_padrao_id = v_escolhida where id = p_usuario;
    end if;
  else
    v_escolhida := p_clinica;
  end if;

  return query
    select m.clinica_id, m.papel, m.fisio_id, c.nome, c.ativa, c.excluida_em is not null,
           f.excluido_em is not null, false, false, false
      from membros_clinica m
      join clinicas c on c.id = m.clinica_id
      left join fisios f on f.clinica_id = m.clinica_id and f.id = m.fisio_id
     where m.usuario_id = p_usuario and m.clinica_id = v_escolhida;
end
$$;

-- Revoga todas as sessões de uma conta da equipe que outra pessoa tirou do
-- ar: a plataforma (bloqueio, remoção, redefinição de senha); ou o gestor da
-- clínica ativa, quando o alvo ficou sem vínculo nenhum (o acesso removido)
-- e é alguém desta clínica (uma ficha aqui, ou a conta que ela criou).
-- Nunca na impersonação, nunca num superadmin pela clínica.
create function app.revogar_sessoes_de(p_usuario uuid, p_motivo text)
  returns integer
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_revogadas integer;
begin
  if p_motivo is null or p_motivo not in (
    'senha_redefinida', 'acesso_removido', 'usuario_removido', 'clinica_desativada', 'clinica_excluida',
    'superadmin_revogou', 'conta_bloqueada'
  ) then
    raise exception 'app.revogar_sessoes_de: motivo inválido' using errcode = '22023';
  end if;
  if not app.na_plataforma() then
    if app.papel_atual() is distinct from 'gestor' or app.clinica_atual() is null or app.impersonando()
       or app.usuario_staff_atual() is null then
      raise exception 'app.revogar_sessoes_de: só a plataforma ou o gestor da clínica' using errcode = '42501';
    end if;
    if exists (select 1 from membros_clinica m where m.usuario_id = p_usuario)
       or exists (select 1 from usuarios u where u.id = p_usuario and u.superadmin)
       or not (
         exists (select 1 from fisios f where f.usuario_id = p_usuario and f.clinica_id = app.clinica_atual())
         or exists (select 1 from usuarios u where u.id = p_usuario and u.criado_por_clinica_id = app.clinica_atual())
       ) then
      raise exception 'app.revogar_sessoes_de: o alvo ainda tem vínculo ou não é desta clínica' using errcode = '42501';
    end if;
  end if;
  update sessoes
     set revogada_em = now(), motivo_revogacao = p_motivo
   where usuario_id = p_usuario and revogada_em is null;
  get diagnostics v_revogadas = row_count;
  return v_revogadas;
end
$$;

revoke all on function app.sessao_do_token(text) from public;
revoke all on function app.tocar_sessao(uuid, timestamptz, integer) from public;
revoke all on function app.credenciais_staff(citext, text) from public;
revoke all on function app.credenciais_conta(citext, text) from public;
revoke all on function app.token_de_email(text) from public;
revoke all on function app.acesso_a_clinica(uuid, uuid) from public;
revoke all on function app.revogar_sessoes_de(uuid, text) from public;
grant execute on function app.sessao_do_token(text) to pf_app;
grant execute on function app.tocar_sessao(uuid, timestamptz, integer) to pf_app;
grant execute on function app.credenciais_staff(citext, text) to pf_app;
grant execute on function app.credenciais_conta(citext, text) to pf_app;
grant execute on function app.token_de_email(text) to pf_app;
grant execute on function app.acesso_a_clinica(uuid, uuid) to pf_app;
grant execute on function app.revogar_sessoes_de(uuid, text) to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table clinicas is 'As clínicas (o tenant). Nunca se apagam: desativada (ativa = false) ou excluída (excluida_em).';
comment on table usuarios is 'As contas da equipe das clínicas e o superadmin. O papel de cada uma está no vínculo com a clínica (membros_clinica).';
comment on table membros_clinica is 'O vínculo de uma conta da equipe com uma clínica e o papel nela (gestor, recepcao, fisio). Remover o acesso apaga a linha.';
comment on table fisios is 'A ficha do profissional numa clínica. Nunca se apaga (excluido_em).';
comment on table contas is 'As contas de paciente, aluno e candidato, separadas da equipe.';
comment on table sessoes is 'As sessões de login (o Bearer opaco, só o SHA-256). Conferidas a cada requisição; a revogação vale na seguinte.';
comment on table tokens_uso_unico is 'Os links de e-mail de uso único (confirmar e-mail, redefinir e criar a senha), só em hash.';
comment on function app.sessao_do_token(text) is 'A sessão do Bearer pelo SHA-256 do token, com o estado da conta. Antes de haver contexto (o guard).';
comment on function app.acesso_a_clinica(uuid, uuid) is 'O vínculo da conta com a clínica (ou a padrão) e o estado da clínica. O guard chama a cada requisição.';
comment on function app.revogar_sessoes_de(uuid, text) is 'Revoga as sessões de outra conta: a plataforma, ou o gestor quando o alvo ficou sem vínculo.';
