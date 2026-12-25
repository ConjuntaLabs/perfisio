-- ============================================================
-- 0040 — CRM e pacotes (docs/desenho.md, P4)
--
-- - `pacotes`: o catálogo da clínica (avulsa, pacote, mensal). O nome é
--   único na clínica, sem diferença de maiúsculas: é por ele que a tela
--   escolhe o pacote do paciente (R16). A 0030 deixou `pacientes.pacote_id`
--   sem FK; aqui ela nasce, composta com a clínica, e apagar o pacote só
--   solta o paciente (set null do pacote_id, nunca da clínica);
-- - `fisio_pacotes`: os pacotes que cada profissional mostra no perfil
--   público (sem linha, vale o padrão: pacote e mensal ligados, avulsa
--   desligada, S:1646). Apagar o pacote apaga as escolhas dele;
-- - `leads`: o funil do CRM. A conversão grava o paciente criado
--   (`paciente_id`, único na clínica): converter duas vezes devolve o mesmo
--   paciente em vez de criar outro (R15);
-- - os 5 pacotes de exemplo (S:530–536) das clínicas que já existem sem
--   pacote nenhum; as novas os ganham no cadastro (o gancho clinica-criada).
--
-- Toda FK para outra tabela de clínica é composta com `clinica_id` (R6).
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Pacotes
-- ------------------------------------------------------------
create table pacotes (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  nome          text not null,
  descricao     text,
  valor         numeric(12, 2) not null default 0,
  sessoes       integer not null default 1,
  tipo          text not null default 'pacote',
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint pacotes_clinica_id_id_key unique (clinica_id, id),
  -- o perfil público mostra o nome e a descrição: sem < e > (R5)
  constraint pacotes_nome_check check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint pacotes_descricao_check check (char_length(descricao) <= 300 and descricao !~ '[<>[:cntrl:]]'),
  constraint pacotes_valor_check check (valor between 0 and 9999999.99),
  constraint pacotes_sessoes_check check (sessoes between 1 and 1000),
  constraint pacotes_tipo_check check (tipo in ('pacote', 'avulsa', 'mensal'))
);
select app.instalar_triggers('pacotes');
-- O nome identifica o pacote do paciente (R16): um só por clínica, em qualquer caixa
create unique index pacotes_nome_por_clinica on pacotes (clinica_id, lower(nome));
create index idx_pacotes_lista on pacotes (clinica_id, criado_em, id);

-- O pacote do paciente, por id (a coluna é da 0030). Apagar o pacote solta o
-- paciente; a clínica do paciente nunca muda por isso.
alter table pacientes
  add constraint pacientes_pacote_da_clinica_fkey foreign key (clinica_id, pacote_id)
    references pacotes (clinica_id, id) on delete set null (pacote_id);
create index idx_pacientes_pacote on pacientes (clinica_id, pacote_id) where pacote_id is not null;

-- ------------------------------------------------------------
-- Os pacotes no perfil de cada profissional
-- ------------------------------------------------------------
create table fisio_pacotes (
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  fisio_id      uuid not null,
  pacote_id     uuid not null,
  ativo         boolean not null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint fisio_pacotes_pkey primary key (fisio_id, pacote_id),
  constraint fisio_pacotes_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id) references fisios (clinica_id, id),
  -- só o pacote apaga em cascata: a escolha não existe sem ele
  constraint fisio_pacotes_pacote_da_clinica_fkey foreign key (clinica_id, pacote_id)
    references pacotes (clinica_id, id) on delete cascade
);
select app.instalar_triggers('fisio_pacotes');
create index idx_fisio_pacotes_pacote on fisio_pacotes (clinica_id, pacote_id);

-- ------------------------------------------------------------
-- Leads (o funil do CRM)
-- ------------------------------------------------------------
create table leads (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  nome          text not null,
  telefone      text,
  origem        text,
  interesse     text,
  obs           text,
  valor         numeric(12, 2) not null default 0,
  -- o profissional do contato (o lead do perfil público já nasce com ele)
  fisio_id      uuid,
  col           text not null default 'novo',
  -- o paciente criado na conversão
  paciente_id   uuid,
  convertido_em timestamptz,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint leads_clinica_id_id_key unique (clinica_id, id),
  constraint leads_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id)
    references fisios (clinica_id, id) on delete set null (fisio_id),
  constraint leads_paciente_da_clinica_fkey foreign key (clinica_id, paciente_id) references pacientes (clinica_id, id),
  -- o nome vem também de formulário anônimo (P7): sem < e > (R5)
  constraint leads_nome_check check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint leads_telefone_check check (
    telefone ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(telefone, '[^0-9]', '', 'g')) between 10 and 13
  ),
  constraint leads_origem_check check (char_length(origem) <= 60 and origem !~ '[<>[:cntrl:]]'),
  constraint leads_interesse_check check (char_length(interesse) <= 200 and interesse !~ '[<>[:cntrl:]]'),
  constraint leads_obs_check check (char_length(obs) <= 1000),
  constraint leads_valor_check check (valor between 0 and 9999999.99),
  constraint leads_col_check check (col in ('novo', 'contato', 'avaliacao', 'proposta', 'convertido'))
);
select app.instalar_triggers('leads');
-- Converter duas vezes não duplica o paciente (R15)
create unique index leads_um_por_paciente on leads (clinica_id, paciente_id) where paciente_id is not null;
create index idx_leads_lista on leads (clinica_id, criado_em desc, id);
create index idx_leads_ficha on leads (clinica_id, fisio_id) where fisio_id is not null;

-- ------------------------------------------------------------
-- RLS e GRANT
-- ------------------------------------------------------------
alter table pacotes enable row level security;
create policy fronteira on pacotes using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert, update, delete on pacotes to pf_app;

alter table fisio_pacotes enable row level security;
create policy fronteira on fisio_pacotes
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert, update, delete on fisio_pacotes to pf_app;

alter table leads enable row level security;
create policy fronteira on leads using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert, update, delete on leads to pf_app;

-- ------------------------------------------------------------
-- Os pacotes de exemplo das clínicas que já existem sem pacote (S:530–536).
-- As que nascerem daqui em diante ganham os mesmos no cadastro (o gancho
-- clinica-criada da P4, src/modulos/comercial/ganchos.ts).
-- ------------------------------------------------------------
insert into pacotes (clinica_id, nome, descricao, valor, sessoes, tipo, criado_em)
select c.id, e.nome, e.descricao, e.valor, e.sessoes, e.tipo, now() + make_interval(secs => e.ordem / 1000.0)
  from clinicas c
 cross join (values
   (1, 'Sessão avulsa', 'Fisioterapia ortopédica / esportiva', 160, 1, 'avulsa'),
   (2, 'Pacote 10 sessões', 'R$ 140/sessão · validade 3 meses', 1400, 10, 'pacote'),
   (3, 'Pacote 20 sessões', 'R$ 130/sessão · validade 5 meses', 2600, 20, 'pacote'),
   (4, 'Mensal Pilates · 2x/semana', 'Turmas de até 5 alunos', 680, 8, 'mensal'),
   (5, 'Atendimento domiciliar', 'Por sessão · deslocamento incluso', 240, 1, 'avulsa')
 ) as e (ordem, nome, descricao, valor, sessoes, tipo)
 where not exists (select 1 from pacotes p where p.clinica_id = c.id);

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table pacotes is 'O catálogo de pacotes da clínica. O nome é único na clínica (o pacote do paciente é guardado por id).';
comment on table fisio_pacotes is 'Os pacotes que cada profissional liga ou desliga no perfil público. Sem linha: pacote e mensal ligados, avulsa desligada.';
comment on table leads is 'O funil do CRM. A conversão cria o paciente uma vez só (paciente_id único na clínica).';
