-- ============================================================
-- 0030 — Pacientes e agenda (docs/desenho.md, P3)
--
-- O cadastro dos pacientes e a agenda da clínica:
--
-- - `pacientes`, com exclusão lógica (o histórico nunca some, R9), o CPF em
--   dígitos e único por clínica, e o contador de sessões do pacote, que só o
--   servidor ajusta (R15, R16). O pacote é guardado por id (`pacote_id`); a
--   FK composta para `pacotes` chega com a P4, que cria a tabela;
-- - `agendamentos`: as sessões da agenda, servidas em /api/sessoes (na
--   tabela, `sessoes` é o login, da P1). `hora` é time e `duracao_min` é
--   inteiro; o `reserva_id` do agendamento online chega com a P7;
-- - `app.paciente_do_fisio_atual`, que diz se o paciente é do fisio da
--   requisição (a ficha dele, ou já teve sessão com ele): a base da política
--   restritiva `alcance_do_fisio`, a segunda barreira embaixo do serviço;
-- - `app.ocupacao_da_pessoa`, a única leitura de agenda que cruza clínicas:
--   só data, hora, duração e clínica, nunca o paciente (2.6).
--
-- Toda FK para outra tabela de clínica é composta com `clinica_id`: um id de
-- outra clínica não entra nem por bug do serviço (R6). Nenhuma tabela daqui
-- tem DELETE no GRANT, e nenhuma FK do prontuário apaga em cascata.
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Pacientes
-- ------------------------------------------------------------
create table pacientes (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null references clinicas (id) on delete restrict,
  nome             text not null,
  nascimento       date,
  -- só os dígitos (o DTO aceita com máscara)
  cpf              text,
  telefone         text,
  telefone_digitos text generated always as (regexp_replace(telefone, '[^0-9]', '', 'g')) stored,
  email            citext,
  endereco         text,
  sexo             text,
  -- nome livre, como hoje (nenhum cálculo usa)
  convenio         text not null default 'Particular',
  queixa           text,
  obs              text,
  -- o profissional responsável
  fisio_id         uuid,
  status           text not null default 'avaliacao',
  -- o pacote do paciente; a FK composta para pacotes chega com a P4
  pacote_id        uuid,
  -- o saldo do pacote: o servidor ajusta sessoes_feitas a cada sessão realizada
  sessoes_total    integer not null default 0,
  sessoes_feitas   integer not null default 0,
  -- a conta de paciente do site, ligada só pela regra da P7 (nunca pelo telefone, R8)
  conta_id         uuid references contas (id) on delete set null,
  criado_por       uuid default app.usuario_staff_atual() references usuarios (id) on delete set null,
  -- exclusão lógica: o paciente some das listas, e nada do histórico some com ele
  excluido_em      timestamptz,
  excluido_por     uuid references usuarios (id) on delete set null,
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now(),
  constraint pacientes_clinica_id_id_key unique (clinica_id, id),
  constraint pacientes_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id) references fisios (clinica_id, id),
  constraint pacientes_nome_check
    check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint pacientes_cpf_check check (cpf ~ '^[0-9]{11}$'),
  constraint pacientes_telefone_check check (
    telefone ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(telefone, '[^0-9]', '', 'g')) between 10 and 13
  ),
  constraint pacientes_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint pacientes_endereco_check check (char_length(endereco) <= 300 and endereco !~ '[[:cntrl:]]'),
  constraint pacientes_sexo_check check (sexo in ('Feminino', 'Masculino', 'Outro')),
  constraint pacientes_convenio_check
    check (char_length(btrim(convenio)) between 1 and 120 and convenio !~ '[<>[:cntrl:]]'),
  constraint pacientes_queixa_check check (char_length(queixa) <= 2000),
  constraint pacientes_obs_check check (char_length(obs) <= 2000),
  constraint pacientes_status_check check (status in ('avaliacao', 'tratamento', 'alta', 'inativo')),
  constraint pacientes_sessoes_total_check check (sessoes_total between 0 and 100000),
  constraint pacientes_sessoes_feitas_check check (sessoes_feitas between 0 and 100000)
);
select app.instalar_triggers('pacientes');
-- Um CPF por clínica, entre os pacientes vivos
create unique index pacientes_cpf_por_clinica on pacientes (clinica_id, cpf)
  where cpf is not null and excluido_em is null;
-- A lista (ordem de cadastro) e as buscas
create index idx_pacientes_lista on pacientes (clinica_id, criado_em, id) where excluido_em is null;
create index idx_pacientes_nome on pacientes (clinica_id, nome) where excluido_em is null;
create index idx_pacientes_ficha on pacientes (clinica_id, fisio_id);
create index idx_pacientes_conta on pacientes (conta_id) where conta_id is not null;
create index idx_pacientes_telefone on pacientes (clinica_id, telefone_digitos);

-- ------------------------------------------------------------
-- Agendamentos (as sessões da agenda; /api/sessoes)
-- ------------------------------------------------------------
create table agendamentos (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  -- nulo = bloqueio de horário ou turma
  paciente_id   uuid,
  -- todo agendamento tem profissional, inclusive o bloqueio de horário
  fisio_id      uuid not null,
  -- a ocorrência do mesmo paciente (a FK tripla nasce com a tabela, na 0031)
  tratamento_id uuid,
  titulo        text,
  tipo          text not null default 'Sessão de tratamento',
  data          date not null,
  hora          time not null,
  duracao_min   integer not null default 50,
  obs           text,
  status        text not null default 'agendada',
  -- painel (a clínica marcou) ou site (o agendamento online da P7)
  origem        text not null default 'painel',
  -- a reserva do agendamento online; a FK composta chega com a P7
  reserva_id    uuid,
  criado_por    uuid default app.usuario_staff_atual() references usuarios (id) on delete set null,
  excluido_em   timestamptz,
  excluido_por  uuid references usuarios (id) on delete set null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint agendamentos_clinica_id_id_key unique (clinica_id, id),
  -- o alvo da FK tripla da evolução: a sessão citada é do mesmo paciente (R13)
  constraint agendamentos_clinica_id_paciente_id_id_key unique (clinica_id, paciente_id, id),
  constraint agendamentos_paciente_da_clinica_fkey foreign key (clinica_id, paciente_id)
    references pacientes (clinica_id, id),
  constraint agendamentos_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id) references fisios (clinica_id, id),
  constraint agendamentos_tratamento_com_paciente check (tratamento_id is null or paciente_id is not null),
  constraint agendamentos_titulo_check check (char_length(titulo) <= 120 and titulo !~ '[[:cntrl:]]'),
  constraint agendamentos_tipo_check check (tipo in (
    'Sessão de tratamento', 'Avaliação inicial', 'Reavaliação', 'Pilates (turma)', 'Domiciliar'
  )),
  constraint agendamentos_duracao_check check (duracao_min between 5 and 480),
  constraint agendamentos_obs_check check (char_length(obs) <= 500),
  constraint agendamentos_status_check check (status in ('agendada', 'realizada', 'falta', 'cancelada')),
  constraint agendamentos_origem_check check (origem in ('painel', 'site'))
);
select app.instalar_triggers('agendamentos');
create index idx_agendamentos_dia on agendamentos (clinica_id, data, hora) where excluido_em is null;
create index idx_agendamentos_ficha on agendamentos (clinica_id, fisio_id, data) where excluido_em is null;
create index idx_agendamentos_paciente on agendamentos (clinica_id, paciente_id, data);
create index idx_agendamentos_tratamento on agendamentos (clinica_id, tratamento_id) where tratamento_id is not null;

-- ------------------------------------------------------------
-- O alcance do fisio: os pacientes dele
--
-- "Paciente dele" é o que está no nome da ficha dele (pacientes.fisio_id) ou
-- que já teve sessão (não excluída) com ele, na clínica ativa. SECURITY
-- DEFINER para a política restritiva de `pacientes` consultar a própria
-- tabela e a agenda sem cair na RLS delas (e sem recursão). Fora da clínica
-- ativa, ou sem ficha no contexto, é sempre false.
-- ------------------------------------------------------------
create function app.paciente_do_fisio_atual(p_clinica uuid, p_paciente uuid) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(
    app.fisio_atual() is not null
    and p_clinica = app.clinica_atual()
    and (
      exists (
        select 1 from pacientes p
         where p.clinica_id = p_clinica and p.id = p_paciente and p.fisio_id = app.fisio_atual()
      )
      or exists (
        select 1 from agendamentos a
         where a.clinica_id = p_clinica and a.paciente_id = p_paciente
           and a.fisio_id = app.fisio_atual() and a.excluido_em is null
      )
    ),
    false
  )
$$;
revoke all on function app.paciente_do_fisio_atual(uuid, uuid) from public;
grant execute on function app.paciente_do_fisio_atual(uuid, uuid) to pf_app;

-- ------------------------------------------------------------
-- A ocupação da pessoa em todas as clínicas (2.2, 2.6)
--
-- As sessões não canceladas nem excluídas de todas as fichas vivas da
-- pessoa (p_usuario), ou só da ficha (p_ficha) quando ela não tem login:
-- data, hora, duração e clínica, nunca o paciente, o título ou a obs. O nome
-- da clínica só sai para a própria pessoa. Quem pode perguntar: a plataforma;
-- a própria pessoa; uma clínica (a ativa) onde a pessoa tem ficha viva. O
-- escopo público (a agenda do perfil, P7) entra com a P7, quando a ficha
-- pública (fisios.publico, da P2) existir. Janela de até 62 dias.
-- ------------------------------------------------------------
create function app.ocupacao_da_pessoa(p_usuario uuid, p_ficha uuid, p_de date, p_ate date)
  returns table (data date, hora time, duracao_min integer, clinica_id uuid, clinica_nome text)
  language plpgsql stable security definer set search_path = public, pg_temp
  as $$
begin
  if p_de is null or p_ate is null or p_ate < p_de or p_ate - p_de > 62 then
    raise exception 'app.ocupacao_da_pessoa: intervalo inválido (até 62 dias)' using errcode = '22023';
  end if;
  if p_usuario is null and p_ficha is null then
    raise exception 'app.ocupacao_da_pessoa: informe a pessoa ou a ficha' using errcode = '22023';
  end if;
  -- coalesce: sem usuário no contexto, a comparação dá NULL, e NULL não pode valer como "pode"
  if not coalesce(
    app.na_plataforma()
    or (p_usuario is not null and p_usuario = app.usuario_staff_atual())
    or (
      app.clinica_atual() is not null and app.usuario_staff_atual() is not null
      and exists (
        select 1 from fisios f
         where f.clinica_id = app.clinica_atual() and f.excluido_em is null
           and (case when p_usuario is null then f.id = p_ficha else f.usuario_id = p_usuario end)
      )
    ),
    false
  ) then
    raise exception 'app.ocupacao_da_pessoa: sem acesso à agenda desta pessoa' using errcode = '42501';
  end if;
  return query
    select a.data, a.hora, a.duracao_min, a.clinica_id,
           case when p_usuario is not null and p_usuario = app.usuario_staff_atual() then c.nome end
      from fisios f
      join clinicas c on c.id = f.clinica_id
      join agendamentos a on a.clinica_id = f.clinica_id and a.fisio_id = f.id
     where (case when p_usuario is null then f.id = p_ficha else f.usuario_id = p_usuario end)
       and f.excluido_em is null
       and c.excluida_em is null
       and a.excluido_em is null
       and a.status <> 'cancelada'
       and a.data between p_de and p_ate
     order by a.data, a.hora;
end
$$;
revoke all on function app.ocupacao_da_pessoa(uuid, uuid, date, date) from public;
grant execute on function app.ocupacao_da_pessoa(uuid, uuid, date, date) to pf_app;

-- ------------------------------------------------------------
-- RLS e GRANT
--
-- `fronteira`: a linha é da clínica ativa (ou da plataforma).
-- `alcance_do_fisio` (restritiva): o papel fisio só alcança os pacientes
-- dele e as sessões dele, mesmo que um serviço esqueça o filtro (R0, R13).
-- Na plataforma, o papel é nulo e a restritiva não corta nada.
-- Sem DELETE: excluir é excluido_em (R9).
-- ------------------------------------------------------------
alter table pacientes enable row level security;
create policy fronteira on pacientes using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
-- No insert a linha ainda não está na tabela: a ficha dela é conferida na própria linha
create policy alcance_do_fisio on pacientes as restrictive
  using (
    app.papel_atual() is distinct from 'fisio'
    or fisio_id = app.fisio_atual()
    or app.paciente_do_fisio_atual(clinica_id, id)
  )
  with check (
    app.papel_atual() is distinct from 'fisio'
    or fisio_id = app.fisio_atual()
    or app.paciente_do_fisio_atual(clinica_id, id)
  );
grant select, insert, update on pacientes to pf_app;

alter table agendamentos enable row level security;
create policy fronteira on agendamentos
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy alcance_do_fisio on agendamentos as restrictive
  using (app.papel_atual() is distinct from 'fisio' or fisio_id = app.fisio_atual())
  with check (app.papel_atual() is distinct from 'fisio' or fisio_id = app.fisio_atual());
grant select, insert, update on agendamentos to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table pacientes is 'Os pacientes da clínica. Exclusão lógica (excluido_em): nada do histórico some.';
comment on table agendamentos is 'As sessões da agenda (servidas em /api/sessoes). Exclusão lógica.';
comment on column pacientes.sessoes_feitas is 'O contador do pacote: o servidor soma 1 quando uma sessão entra em realizada e tira 1 quando sai (nunca abaixo de 0).';
comment on function app.paciente_do_fisio_atual(uuid, uuid) is 'O paciente é do fisio da requisição: a ficha dele ou já teve sessão com ele. Base da política alcance_do_fisio.';
comment on function app.ocupacao_da_pessoa(uuid, uuid, date, date) is 'Os horários ocupados da pessoa em todas as clínicas (só data, hora, duração e clínica). O nome da clínica só para a própria pessoa.';
