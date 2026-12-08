-- ============================================================
-- 0070 — O público: agendamento online, avaliações e o perfil (P7)
--
-- O que o site (o diretório, o perfil do profissional, a página da clínica)
-- lê e grava sem ser da equipe (docs/desenho.md, 2.3, P7):
--
-- - `reservas`: o agendamento online da conta de paciente, com o código que
--   abre a reserva sem login (PF-<26 base32>, 130 bits: R11). No banco, só o
--   SHA-256 (a busca) e o cifrado (o painel decifra). A sessão da agenda
--   ganha a FK composta `reserva_id` e o `lembrete_enviado_em` da rotina
--   `lembretes-de-sessao`;
-- - `avaliacoes`: a avaliação de um perfil público por uma conta (uma por
--   conta e perfil). É da pessoa, não da clínica: sem `clinica_id`, e vai com
--   o perfil quando ele passa a outra ficha (app.transferir_perfil);
-- - as funções que o público usa sem abrir mais que isso: os locais em que a
--   pessoa atende (app.locais_da_pessoa), a equipe pública de uma clínica
--   (app.equipe_publica), as avaliações com o selo de paciente
--   (app.avaliacoes_do_perfil), a reserva pelo código (app.reserva_do_codigo)
--   e a agenda da pessoa de uma reserva (app.ocupacao_da_reserva);
-- - app.ocupacao_da_pessoa passa a responder ao escopo público, só para a
--   ficha pública (a agenda do perfil);
-- - as políticas `publico` de `pacotes` e `fisio_pacotes` (os pacotes do
--   perfil).
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Reservas (o agendamento online)
-- ------------------------------------------------------------
create table reservas (
  id             uuid primary key default gen_random_uuid(),
  clinica_id     uuid not null references clinicas (id) on delete restrict,
  -- a conta de paciente que agendou (o e-mail da confirmação e do lembrete)
  conta_id       uuid not null references contas (id) on delete restrict,
  paciente_id    uuid not null,
  -- a ficha da clínica escolhida (o "local" do perfil)
  fisio_id       uuid not null,
  -- PF-<26 base32>: o SHA-256 do código canônico (a busca) e o código cifrado com a CHAVE_CIFRAGEM
  codigo_hash    text not null,
  codigo_cifrado text not null,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now(),
  constraint reservas_clinica_id_id_key unique (clinica_id, id),
  constraint reservas_codigo_hash_key unique (codigo_hash),
  constraint reservas_paciente_da_clinica_fkey foreign key (clinica_id, paciente_id)
    references pacientes (clinica_id, id),
  constraint reservas_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id) references fisios (clinica_id, id),
  constraint reservas_codigo_hash_check check (codigo_hash ~ '^[0-9a-f]{64}$'),
  constraint reservas_codigo_cifrado_check check (char_length(codigo_cifrado) between 10 and 300)
);
select app.instalar_triggers('reservas');
create index idx_reservas_conta on reservas (conta_id, criado_em desc);
create index idx_reservas_paciente on reservas (clinica_id, paciente_id);

-- A sessão da agenda que veio do site aponta a reserva (a FK composta: a
-- reserva é da mesma clínica). Só o agendamento online grava a reserva.
alter table agendamentos
  add column lembrete_enviado_em timestamptz,
  add constraint agendamentos_reserva_da_clinica_fkey foreign key (clinica_id, reserva_id)
    references reservas (clinica_id, id),
  add constraint agendamentos_reserva_so_do_site check (reserva_id is null or origem = 'site');
create index idx_agendamentos_reserva on agendamentos (clinica_id, reserva_id) where reserva_id is not null;
-- A rotina dos lembretes: as sessões do site ainda agendadas e sem lembrete
create index idx_agendamentos_lembrete on agendamentos (data, hora)
  where origem = 'site' and status = 'agendada' and lembrete_enviado_em is null and excluido_em is null;

-- ------------------------------------------------------------
-- Avaliações (do perfil público, por uma conta)
-- ------------------------------------------------------------
create table avaliacoes (
  id            uuid primary key default gen_random_uuid(),
  -- a ficha que carrega o perfil (vai com o perfil: app.transferir_perfil)
  fisio_id      uuid not null references fisios (id) on delete restrict,
  conta_id      uuid not null references contas (id) on delete cascade,
  nota          integer not null,
  comentario    text,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint avaliacoes_fisio_id_conta_id_key unique (fisio_id, conta_id),
  constraint avaliacoes_nota_check check (nota between 1 and 5),
  constraint avaliacoes_comentario_check check (char_length(comentario) <= 600)
);
select app.instalar_triggers('avaliacoes');
create index idx_avaliacoes_perfil on avaliacoes (fisio_id, criado_em desc);
create index idx_avaliacoes_conta on avaliacoes (conta_id);

-- ------------------------------------------------------------
-- Funções
-- ------------------------------------------------------------

-- A ficha é o perfil público (publicado, ativo, vivo) de uma clínica no ar,
-- seja qual for o contexto de quem pergunta: só o sim ou o não
create function app.perfil_publico(p_ficha uuid) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce((
    select f.publico and f.ativo and f.excluido_em is null and c.ativa and c.excluida_em is null
      from fisios f join clinicas c on c.id = f.clinica_id
     where f.id = p_ficha
  ), false)
$$;

-- A ocupação da pessoa (a 0030), agora também para o escopo público: a agenda
-- do perfil (GET /api/public/agenda/:fisio) e a conferência do agendamento
-- online, só com a ficha pública e a pessoa dela. O resto é igual à 0030.
create or replace function app.ocupacao_da_pessoa(p_usuario uuid, p_ficha uuid, p_de date, p_ate date)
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
    )
    or (
      app.no_publico() and p_ficha is not null and app.perfil_publico(p_ficha)
      and exists (select 1 from fisios f where f.id = p_ficha and f.usuario_id is not distinct from p_usuario)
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

-- Os locais em que a pessoa do perfil público atende (o `locais` do perfil e
-- a escolha do agendamento online): as fichas vivas e ativas da mesma pessoa
-- em clínica no ar, a do perfil primeiro. Só para a ficha pública.
create function app.locais_da_pessoa(p_ficha uuid)
  returns table (
    fisio_id uuid, valor_consulta numeric, clinica_id uuid, nome text, slug text, endereco text, telefone text,
    horario text, agenda_online boolean
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select f.id, f.valor_consulta, c.id, c.nome, c.slug::text, c.endereco, c.telefone, c.horario,
         coalesce((c.perfil ->> 'agenda_online')::boolean, false)
    from fisios eu
    join fisios f on (f.id = eu.id or (eu.usuario_id is not null and f.usuario_id = eu.usuario_id))
    join clinicas c on c.id = f.clinica_id
   where eu.id = p_ficha
     and app.perfil_publico(p_ficha)
     and f.ativo and f.excluido_em is null
     and c.ativa and c.excluida_em is null
   order by (f.id = p_ficha) desc, c.nome, f.id
$$;

-- A equipe pública de uma clínica no ar (GET /api/public/clinicas/:id): para
-- cada ficha viva e ativa da clínica, o perfil público da mesma pessoa (que é
-- um só, e pode estar noutra clínica), com o valor da consulta daqui. Só os
-- ids: o serviço lê os perfis pela política pública.
create function app.equipe_publica(p_clinica uuid)
  returns table (perfil_id uuid, valor_consulta numeric)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select distinct on (p.id) p.id, coalesce(aqui.valor_consulta, p.valor_consulta)
    from fisios aqui
    join clinicas c on c.id = aqui.clinica_id
    join fisios p on (p.id = aqui.id or (aqui.usuario_id is not null and p.usuario_id = aqui.usuario_id))
   where aqui.clinica_id = p_clinica
     and c.ativa and c.excluida_em is null
     and aqui.ativo and aqui.excluido_em is null
     and app.perfil_publico(p.id)
   order by p.id, (p.id = aqui.id) desc
$$;

-- As avaliações de um perfil público (GET /api/public/avaliacoes/:fisio):
-- só o primeiro nome de quem avaliou (R18), e o selo "paciente": a conta é
-- paciente com sessão (agendada ou realizada, até hoje, no dia de São Paulo
-- que a API manda) com a mesma pessoa, em qualquer clínica.
create function app.avaliacoes_do_perfil(p_ficha uuid, p_hoje date)
  returns table (id uuid, nota integer, comentario text, criado_em timestamptz, primeiro_nome text, paciente boolean)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select a.id, a.nota, a.comentario, a.criado_em,
         split_part(btrim(c.nome), ' ', 1),
         exists (
           select 1
             from pacientes p
             join agendamentos s on s.clinica_id = p.clinica_id and s.paciente_id = p.id
             join fisios sf on sf.clinica_id = s.clinica_id and sf.id = s.fisio_id
            where p.conta_id = a.conta_id
              and p.excluido_em is null and s.excluido_em is null
              and s.status in ('agendada', 'realizada') and s.data <= p_hoje
              and (sf.id = f.id or (f.usuario_id is not null and sf.usuario_id = f.usuario_id))
         )
    from avaliacoes a
    join fisios f on f.id = a.fisio_id
    join contas c on c.id = a.conta_id
   where a.fisio_id = p_ficha
     and app.perfil_publico(p_ficha)
   order by a.criado_em desc, a.id
$$;

-- A reserva pelo hash do código (GET /api/public/reserva/:codigo, remarcar e
-- cancelar): as sessões agendadas dela, de hoje em diante (o dia de São Paulo
-- que a API manda), com a ficha de cada uma e a pessoa da ficha (a conta da
-- equipe, ou a ficha sem login: a chave da trava da agenda). Quem tem o
-- código (130 bits) é quem agendou.
create function app.reserva_do_codigo(p_hash text, p_hoje date)
  returns table (
    clinica_id uuid, reserva_id uuid, sessao_id uuid, data date, hora time, duracao_min integer, tipo text,
    fisio_id uuid, fisio_nome text, pessoa uuid, paciente_nome text
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select r.clinica_id, r.id, s.id, s.data, s.hora, s.duracao_min, s.tipo, f.id, f.nome, coalesce(f.usuario_id, f.id),
         p.nome
    from reservas r
    join agendamentos s on s.clinica_id = r.clinica_id and s.reserva_id = r.id
    join fisios f on f.clinica_id = s.clinica_id and f.id = s.fisio_id
    left join pacientes p on p.clinica_id = s.clinica_id and p.id = s.paciente_id
   where r.codigo_hash = p_hash
     and s.status = 'agendada' and s.excluido_em is null and s.data >= p_hoje
   order by s.data, s.hora
$$;

-- A agenda da pessoa de uma sessão da reserva, num dia, em todas as clínicas
-- (o remarcar pelo código confere o choque): só a hora e a duração, sem a
-- própria sessão. Vale só com o hash da reserva e uma sessão dela.
create function app.ocupacao_da_reserva(p_hash text, p_sessao uuid, p_data date)
  returns table (hora time, duracao_min integer)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with sessao as (
    select f.id as ficha, f.usuario_id
      from reservas r
      join agendamentos s on s.clinica_id = r.clinica_id and s.reserva_id = r.id
      join fisios f on f.clinica_id = s.clinica_id and f.id = s.fisio_id
     where r.codigo_hash = p_hash and s.id = p_sessao
  )
  select a.hora, a.duracao_min
    from sessao x
    join fisios f on (f.id = x.ficha or (x.usuario_id is not null and f.usuario_id = x.usuario_id))
    join clinicas c on c.id = f.clinica_id
    join agendamentos a on a.clinica_id = f.clinica_id and a.fisio_id = f.id
   where f.excluido_em is null and c.excluida_em is null
     and a.excluido_em is null and a.status <> 'cancelada'
     and a.data = p_data and a.id <> p_sessao
   order by a.hora
$$;

-- O perfil passa a outra ficha da mesma pessoa (a 0020), agora com as
-- avaliações. A mesma assinatura e a mesma regra; o resto é igual à 0020.
create or replace function app.transferir_perfil(p_de uuid, p_para uuid) returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_de fisios%rowtype;
  v_para fisios%rowtype;
begin
  select * into v_de from fisios where id = p_de for update;
  select * into v_para from fisios where id = p_para for update;
  if v_de.id is null or v_para.id is null then
    raise exception 'app.transferir_perfil: ficha inexistente' using errcode = '22023';
  end if;
  if not app.na_plataforma()
     and (app.papel_atual() is distinct from 'gestor' or app.impersonando()
          or v_de.clinica_id is distinct from app.clinica_atual()) then
    raise exception 'app.transferir_perfil: só o gestor da clínica da ficha' using errcode = '42501';
  end if;
  if v_de.usuario_id is null or v_de.usuario_id is distinct from v_para.usuario_id or v_de.id = v_para.id
     or v_para.excluido_em is not null or not v_de.carrega_perfil then
    raise exception 'app.transferir_perfil: as fichas não são da mesma pessoa' using errcode = '22023';
  end if;

  if v_para.foto_chave is not null then
    insert into arquivos_a_remover (balde, chave, motivo) values ('publico', v_para.foto_chave, 'perfil_transferido')
      on conflict (balde, chave) do nothing;
  end if;
  -- Primeiro solta o que é único (o username, a foto, a marca do perfil), depois passa
  update fisios
     set slug = null, foto_chave = null, foto_tipo = null, publico = false, carrega_perfil = false
   where id = v_de.id;
  update fisios
     set slug = v_de.slug, publico = v_de.publico, especialidades = v_de.especialidades,
         domiciliar = v_de.domiciliar, bairro = v_de.bairro, cidade = v_de.cidade, lat = v_de.lat,
         lng = v_de.lng, bio = v_de.bio, whatsapp = v_de.whatsapp, tratamentos = v_de.tratamentos,
         regioes = v_de.regioes, instagram = v_de.instagram, foto_chave = v_de.foto_chave,
         foto_tipo = v_de.foto_tipo, carrega_perfil = true
   where id = v_para.id;
  update fisio_slugs_antigos set clinica_id = v_para.clinica_id, fisio_id = v_para.id where fisio_id = v_de.id;
  update fisio_fotos set clinica_id = v_para.clinica_id, fisio_id = v_para.id where fisio_id = v_de.id;
  -- As avaliações vão com o perfil. A herdeira não carregava o perfil e não
  -- tem avaliação; se tivesse, a da mesma conta no perfil que passa fica
  -- (uma por conta e perfil)
  delete from avaliacoes h
   where h.fisio_id = v_para.id
     and exists (select 1 from avaliacoes a where a.fisio_id = v_de.id and a.conta_id = h.conta_id);
  update avaliacoes set fisio_id = v_para.id where fisio_id = v_de.id;

  -- A clínica herdeira fica sabendo, na trilha dela
  insert into auditoria (acao, recurso, recurso_id, clinica_id, papel, detalhes)
  values ('ficha.perfil_recebido', 'ficha', v_para.id::text, v_para.clinica_id, null,
          jsonb_build_object('de_ficha', v_de.id, 'de_clinica', v_de.clinica_id));
end
$$;

revoke all on function app.perfil_publico(uuid) from public;
revoke all on function app.locais_da_pessoa(uuid) from public;
revoke all on function app.equipe_publica(uuid) from public;
revoke all on function app.avaliacoes_do_perfil(uuid, date) from public;
revoke all on function app.reserva_do_codigo(text, date) from public;
revoke all on function app.ocupacao_da_reserva(text, uuid, date) from public;
grant execute on function app.perfil_publico(uuid) to pf_app;
grant execute on function app.locais_da_pessoa(uuid) to pf_app;
grant execute on function app.equipe_publica(uuid) to pf_app;
grant execute on function app.avaliacoes_do_perfil(uuid, date) to pf_app;
grant execute on function app.reserva_do_codigo(text, date) to pf_app;
grant execute on function app.ocupacao_da_reserva(text, uuid, date) to pf_app;

-- ------------------------------------------------------------
-- RLS e GRANT
-- ------------------------------------------------------------

-- reservas: da clínica (o painel lê o código); a conta lê as dela. Sem
-- UPDATE nem DELETE: a reserva não muda (as sessões, sim)
alter table reservas enable row level security;
create policy fronteira on reservas using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy da_conta on reservas for select using (conta_id = app.conta_atual());
grant select, insert on reservas to pf_app;

-- avaliacoes: a conta mexe só nas dela; a plataforma lê. A lista pública sai
-- só por app.avaliacoes_do_perfil (o primeiro nome, nunca a conta)
alter table avaliacoes enable row level security;
create policy da_conta on avaliacoes using (conta_id = app.conta_atual()) with check (conta_id = app.conta_atual());
create policy plataforma on avaliacoes for select using (app.na_plataforma());
grant select, insert, delete on avaliacoes to pf_app;
grant update (nota, comentario) on avaliacoes to pf_app;

-- Os pacotes do perfil público: os da clínica de uma ficha pública (o valor e
-- a descrição que o perfil mostra) e as escolhas de cada ficha pública
create policy publico on pacotes for select
  using (app.no_publico() and exists (
    select 1 from fisios f
     where f.clinica_id = pacotes.clinica_id
       and f.publico and f.ativo and f.excluido_em is null and app.clinica_no_ar(f.clinica_id)
  ));
create policy publico on fisio_pacotes for select
  using (app.no_publico() and exists (
    select 1 from fisios f
     where f.clinica_id = fisio_pacotes.clinica_id and f.id = fisio_pacotes.fisio_id
       and f.publico and f.ativo and f.excluido_em is null and app.clinica_no_ar(f.clinica_id)
  ));

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table reservas is 'O agendamento online da conta de paciente: o código (em hash e cifrado) abre a reserva sem login.';
comment on table avaliacoes is 'A avaliação de um perfil público por uma conta (uma por conta e perfil); vai com o perfil.';
comment on column agendamentos.lembrete_enviado_em is 'Quando o lembrete do dia anterior saiu para a conta da reserva (rotina lembretes-de-sessao).';
comment on function app.perfil_publico(uuid) is 'A ficha é um perfil público (publicado, ativo, vivo) de uma clínica no ar.';
comment on function app.locais_da_pessoa(uuid) is 'As fichas vivas da pessoa de um perfil público em clínicas no ar (onde ela atende).';
comment on function app.equipe_publica(uuid) is 'O perfil público de cada pessoa com ficha viva numa clínica no ar.';
comment on function app.avaliacoes_do_perfil(uuid, date) is 'As avaliações de um perfil público, com o primeiro nome e o selo de paciente.';
comment on function app.reserva_do_codigo(text, date) is 'As sessões agendadas de hoje em diante da reserva, pelo hash do código.';
comment on function app.ocupacao_da_reserva(text, uuid, date) is 'A agenda do dia da pessoa de uma sessão da reserva (sem a própria sessão), pelo hash do código.';
