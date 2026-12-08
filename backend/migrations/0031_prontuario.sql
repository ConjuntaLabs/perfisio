-- ============================================================
-- 0031 — Prontuário (docs/desenho.md, P3)
--
-- O prontuário do paciente:
--
-- - `tratamentos`: as "ocorrências", com a avaliação (anamnese e conduta);
-- - `evolucoes`: o SOAP de cada atendimento;
-- - `anexos`: fotos e exames, no balde privado do S3 (só a chave aqui; o
--   arquivo abre por URL assinada e curta);
-- - `prontuario_historico`: a versão anterior de cada linha, a cada
--   alteração e na exclusão lógica (só inserção).
--
-- O prontuário nunca se apaga de verdade (R9): sem DELETE no GRANT, sem
-- cascata, exclusão lógica com quem excluiu, e o histórico de cada versão.
-- As ligações do prontuário são FKs triplas (clinica_id, paciente_id, x_id):
-- o tratamento, a sessão e o anexo citados são do mesmo paciente (R13), e o
-- paciente de uma linha não muda depois de criada (gatilho).
--
-- Quem lê: as políticas restritivas cortam a recepção e a impersonação do
-- superadmin de todo conteúdo clínico (evoluções, anexos, histórico), e o
-- fisio dos pacientes que não são dele. A `avaliacao` do tratamento sai
-- vazia para a recepção e a impersonação pelo serviço.
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- A avaliação do tratamento: só as chaves da tela, todas texto
-- ------------------------------------------------------------
create function app.avaliacao_valida(p_avaliacao jsonb) returns boolean
  language sql immutable parallel safe
  as $$
  select jsonb_typeof(p_avaliacao) = 'object'
     and not exists (
       select 1
         from jsonb_each(p_avaliacao) e
        where e.key not in (
                'diag_clinico', 'diag_fisio', 'queixa', 'hma', 'hmp', 'exame', 'sinais_vitais', 'observacoes', 'conduta'
              )
           or jsonb_typeof(e.value) <> 'string'
           or char_length(e.value #>> '{}') > 10000
     )
$$;
revoke all on function app.avaliacao_valida(jsonb) from public;
grant execute on function app.avaliacao_valida(jsonb) to pf_app;

-- ------------------------------------------------------------
-- Tratamentos (as ocorrências)
-- ------------------------------------------------------------
create table tratamentos (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  paciente_id   uuid not null,
  titulo        text not null,
  regiao        text,
  descricao     text,
  fisio_id      uuid,
  status        text not null default 'ativo',
  -- o serviço preenche com o hoje de São Paulo (nunca current_date)
  inicio        date not null,
  alta          date,
  avaliacao     jsonb not null default '{}',
  criado_por    uuid default app.usuario_staff_atual() references usuarios (id) on delete set null,
  excluido_em   timestamptz,
  excluido_por  uuid references usuarios (id) on delete set null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint tratamentos_clinica_id_id_key unique (clinica_id, id),
  -- o alvo das FKs triplas (sessão, evolução, anexo): o tratamento é do mesmo paciente
  constraint tratamentos_clinica_id_paciente_id_id_key unique (clinica_id, paciente_id, id),
  constraint tratamentos_paciente_da_clinica_fkey foreign key (clinica_id, paciente_id)
    references pacientes (clinica_id, id),
  constraint tratamentos_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id) references fisios (clinica_id, id),
  constraint tratamentos_titulo_check check (char_length(btrim(titulo)) between 2 and 120 and titulo !~ '[[:cntrl:]]'),
  constraint tratamentos_regiao_check check (regiao in (
    'cervical', 'ombro', 'cotovelo', 'punho', 'coluna', 'lombar', 'quadril', 'joelho', 'tornozelo', 'neuro',
    'respiratorio', 'outro'
  )),
  constraint tratamentos_descricao_check check (char_length(descricao) <= 2000),
  constraint tratamentos_status_check check (status in ('ativo', 'concluido')),
  constraint tratamentos_alta_check check (alta is null or alta >= inicio),
  constraint tratamentos_avaliacao_check check (app.avaliacao_valida(avaliacao))
);
select app.instalar_triggers('tratamentos');
create index idx_tratamentos_paciente on tratamentos (clinica_id, paciente_id) where excluido_em is null;
create index idx_tratamentos_lista on tratamentos (clinica_id, criado_em, id) where excluido_em is null;

-- A sessão da agenda cita a ocorrência do mesmo paciente
alter table agendamentos
  add constraint agendamentos_tratamento_do_paciente_fkey foreign key (clinica_id, paciente_id, tratamento_id)
    references tratamentos (clinica_id, paciente_id, id);

-- ------------------------------------------------------------
-- Evoluções (o SOAP)
-- ------------------------------------------------------------
create table evolucoes (
  id              uuid primary key default gen_random_uuid(),
  clinica_id      uuid not null references clinicas (id) on delete restrict,
  paciente_id     uuid not null,
  tratamento_id   uuid,
  -- a sessão da agenda (no JSON: sessao_id)
  agendamento_id  uuid,
  fisio_id        uuid,
  data            date not null,
  s               text,
  o               text,
  a               text,
  p               text,
  eva             integer,
  -- o autor: só ele (ou o gestor) altera ou exclui
  criado_por      uuid not null default app.usuario_staff_atual() references usuarios (id),
  excluido_em     timestamptz,
  excluido_por    uuid references usuarios (id) on delete set null,
  motivo_exclusao text,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now(),
  constraint evolucoes_clinica_id_id_key unique (clinica_id, id),
  constraint evolucoes_paciente_da_clinica_fkey foreign key (clinica_id, paciente_id)
    references pacientes (clinica_id, id),
  constraint evolucoes_tratamento_do_paciente_fkey foreign key (clinica_id, paciente_id, tratamento_id)
    references tratamentos (clinica_id, paciente_id, id),
  constraint evolucoes_sessao_do_paciente_fkey foreign key (clinica_id, paciente_id, agendamento_id)
    references agendamentos (clinica_id, paciente_id, id),
  constraint evolucoes_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id) references fisios (clinica_id, id),
  constraint evolucoes_soap_check check (
    char_length(s) <= 10000 and char_length(o) <= 10000 and char_length(a) <= 10000 and char_length(p) <= 10000
  ),
  constraint evolucoes_eva_check check (eva between 0 and 10),
  constraint evolucoes_motivo_exclusao_check check (char_length(motivo_exclusao) <= 300)
);
select app.instalar_triggers('evolucoes');
create index idx_evolucoes_paciente on evolucoes (clinica_id, paciente_id, data desc) where excluido_em is null;
create index idx_evolucoes_tratamento on evolucoes (clinica_id, tratamento_id) where tratamento_id is not null;
create index idx_evolucoes_sessao on evolucoes (clinica_id, agendamento_id) where agendamento_id is not null;

-- ------------------------------------------------------------
-- Anexos (o arquivo no balde privado; aqui, só a chave)
-- ------------------------------------------------------------
create table anexos (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  paciente_id   uuid not null,
  tratamento_id uuid,
  nome          text not null,
  -- conferido pelo conteúdo, nunca pelo que o navegador declarou (no JSON: mime)
  tipo          text not null,
  tamanho       integer not null,
  -- anexos/<clinica>/<paciente>/<id>.<ext>: montada pelo servidor
  chave         text not null,
  criado_por    uuid not null default app.usuario_staff_atual() references usuarios (id),
  -- a exclusão é lógica: o arquivo fica no balde (guarda do prontuário)
  excluido_em   timestamptz,
  excluido_por  uuid references usuarios (id) on delete set null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint anexos_chave_key unique (chave),
  constraint anexos_clinica_id_id_key unique (clinica_id, id),
  constraint anexos_paciente_da_clinica_fkey foreign key (clinica_id, paciente_id)
    references pacientes (clinica_id, id),
  constraint anexos_tratamento_do_paciente_fkey foreign key (clinica_id, paciente_id, tratamento_id)
    references tratamentos (clinica_id, paciente_id, id),
  constraint anexos_nome_check check (char_length(btrim(nome)) between 1 and 200 and nome !~ '[[:cntrl:]]'),
  constraint anexos_tipo_check
    check (tipo in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf')),
  constraint anexos_tamanho_check check (tamanho between 1 and 8388608),
  -- A chave presa à clínica, ao paciente, ao id e ao tipo da linha
  constraint anexos_chave_check check (
    chave = format(
      'anexos/%s/%s/%s.%s', clinica_id, paciente_id, id,
      case tipo
        when 'image/jpeg' then 'jpg'
        when 'image/png' then 'png'
        when 'image/webp' then 'webp'
        when 'image/heic' then 'heic'
        when 'application/pdf' then 'pdf'
      end
    )
  )
);
select app.instalar_triggers('anexos');
create index idx_anexos_paciente on anexos (clinica_id, paciente_id) where excluido_em is null;

-- ------------------------------------------------------------
-- O histórico do prontuário: a versão anterior, só inserção
-- ------------------------------------------------------------
create table prontuario_historico (
  id           uuid primary key default gen_random_uuid(),
  clinica_id   uuid not null references clinicas (id) on delete restrict,
  recurso      text not null,
  recurso_id   uuid not null,
  paciente_id  uuid not null,
  acao         text not null,
  -- a linha antiga inteira
  versao       jsonb not null,
  alterado_por uuid default app.usuario_staff_atual() references usuarios (id) on delete set null,
  alterado_em  timestamptz not null default now(),
  constraint prontuario_historico_paciente_da_clinica_fkey foreign key (clinica_id, paciente_id)
    references pacientes (clinica_id, id),
  constraint prontuario_historico_recurso_check check (recurso in ('evolucao', 'tratamento', 'anexo')),
  constraint prontuario_historico_acao_check check (acao in ('alteracao', 'exclusao')),
  constraint prontuario_historico_versao_check check (jsonb_typeof(versao) = 'object')
);
create index idx_prontuario_historico_recurso
  on prontuario_historico (clinica_id, recurso, recurso_id, alterado_em desc);

-- ------------------------------------------------------------
-- Gatilhos do prontuário
-- ------------------------------------------------------------

-- O paciente de uma linha do prontuário não muda depois de criada (R13): a
-- evolução de um paciente nunca passa a ser de outro
create function app.paciente_imutavel() returns trigger
  language plpgsql
  as $$
begin
  if new.paciente_id is distinct from old.paciente_id then
    raise exception 'O paciente de um registro do prontuário não muda depois de criado.'
      using errcode = 'P0001', constraint = 'paciente_imutavel';
  end if;
  return new;
end
$$;
revoke all on function app.paciente_imutavel() from public;

-- A versão anterior vai para o histórico a cada alteração, inclusive a
-- exclusão lógica. Roda como quem alterou (pf_app): a gravação passa pela
-- RLS do histórico, e quem não pode ler o prontuário também não grava nele.
create function app.guardar_versao_do_prontuario() returns trigger
  language plpgsql
  as $$
begin
  insert into prontuario_historico (clinica_id, recurso, recurso_id, paciente_id, acao, versao)
  values (
    old.clinica_id,
    tg_argv[0],
    old.id,
    old.paciente_id,
    case when old.excluido_em is null and new.excluido_em is not null then 'exclusao' else 'alteracao' end,
    to_jsonb(old)
  );
  return null;
end
$$;
revoke all on function app.guardar_versao_do_prontuario() from public;

create trigger trg_paciente_imutavel before update on tratamentos
  for each row execute function app.paciente_imutavel();
create trigger trg_paciente_imutavel before update on evolucoes
  for each row execute function app.paciente_imutavel();
create trigger trg_paciente_imutavel before update on anexos
  for each row execute function app.paciente_imutavel();
create trigger trg_guardar_versao after update on tratamentos
  for each row execute function app.guardar_versao_do_prontuario('tratamento');
create trigger trg_guardar_versao after update on evolucoes
  for each row execute function app.guardar_versao_do_prontuario('evolucao');
create trigger trg_guardar_versao after update on anexos
  for each row execute function app.guardar_versao_do_prontuario('anexo');

-- ------------------------------------------------------------
-- RLS e GRANT
--
-- `fronteira` em todas. Restritivas (cortam de todas as permissivas):
-- - `alcance_do_fisio`: o fisio só alcança o prontuário dos pacientes dele;
-- - `sem_recepcao`: a recepção não lê nem grava conteúdo clínico;
-- - `sem_impersonacao`: o superadmin vendo como a clínica também não.
-- Nada disso vale na plataforma (o papel é nulo ali). Sem DELETE em nenhuma.
-- ------------------------------------------------------------
alter table tratamentos enable row level security;
create policy fronteira on tratamentos
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy alcance_do_fisio on tratamentos as restrictive
  using (app.papel_atual() is distinct from 'fisio' or app.paciente_do_fisio_atual(clinica_id, paciente_id))
  with check (app.papel_atual() is distinct from 'fisio' or app.paciente_do_fisio_atual(clinica_id, paciente_id));
grant select, insert, update on tratamentos to pf_app;

alter table evolucoes enable row level security;
create policy fronteira on evolucoes
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy alcance_do_fisio on evolucoes as restrictive
  using (app.papel_atual() is distinct from 'fisio' or app.paciente_do_fisio_atual(clinica_id, paciente_id))
  with check (app.papel_atual() is distinct from 'fisio' or app.paciente_do_fisio_atual(clinica_id, paciente_id));
create policy sem_recepcao on evolucoes as restrictive
  using (app.papel_atual() is distinct from 'recepcao') with check (app.papel_atual() is distinct from 'recepcao');
create policy sem_impersonacao on evolucoes as restrictive
  using (not app.impersonando()) with check (not app.impersonando());
grant select, insert, update on evolucoes to pf_app;

alter table anexos enable row level security;
create policy fronteira on anexos using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy alcance_do_fisio on anexos as restrictive
  using (app.papel_atual() is distinct from 'fisio' or app.paciente_do_fisio_atual(clinica_id, paciente_id))
  with check (app.papel_atual() is distinct from 'fisio' or app.paciente_do_fisio_atual(clinica_id, paciente_id));
create policy sem_recepcao on anexos as restrictive
  using (app.papel_atual() is distinct from 'recepcao') with check (app.papel_atual() is distinct from 'recepcao');
create policy sem_impersonacao on anexos as restrictive
  using (not app.impersonando()) with check (not app.impersonando());
grant select, insert on anexos to pf_app;
-- O arquivo nunca muda (nem o paciente, nem o tipo, nem a chave): só o nome, o
-- tratamento e a exclusão lógica
grant update (tratamento_id, nome, excluido_em, excluido_por) on anexos to pf_app;

alter table prontuario_historico enable row level security;
create policy fronteira on prontuario_historico
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy sem_recepcao on prontuario_historico as restrictive
  using (app.papel_atual() is distinct from 'recepcao') with check (app.papel_atual() is distinct from 'recepcao');
create policy sem_impersonacao on prontuario_historico as restrictive
  using (not app.impersonando()) with check (not app.impersonando());
-- Só inserção (pelo gatilho) e leitura
grant select, insert on prontuario_historico to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table tratamentos is 'As ocorrências do paciente, com a avaliação. Exclusão lógica; cada alteração guarda a versão anterior.';
comment on table evolucoes is 'As evoluções (SOAP). Exclusão lógica, só pelo autor ou pelo gestor; cada alteração guarda a versão anterior.';
comment on table anexos is 'Fotos e exames do paciente: a chave do balde privado. O arquivo fica no balde mesmo depois da exclusão lógica.';
comment on table prontuario_historico is 'A versão anterior de cada linha do prontuário, a cada alteração e na exclusão lógica. Só inserção.';
comment on function app.avaliacao_valida(jsonb) is 'A avaliação do tratamento tem só as chaves da tela, todas texto de até 10.000 caracteres.';
comment on function app.paciente_imutavel() is 'Recusa trocar o paciente de uma linha do prontuário (R13).';
comment on function app.guardar_versao_do_prontuario() is 'Grava a versão anterior da linha em prontuario_historico a cada UPDATE.';
