-- ============================================================
-- 0022 — Os convites entre clínicas (docs/desenho.md, P2)
--
-- Uma clínica convida, pelo e-mail, um profissional que atende em outra.
-- O convite não diz se o e-mail tem conta (R18): com conta verificada, ele
-- já nasce ligado a ela (usuario_id); sem conta, espera até alguém criar e
-- verificar uma conta com aquele e-mail (o gancho conta-staff-verificada).
-- O convidado lê o convite de outra clínica e o aceita só pelas funções
-- daqui, que conferem o dono, o prazo e o estado. Aceitar cria a ficha e o
-- vínculo `fisio` na clínica que convidou.
--
-- Roda como pf_dono.
-- ============================================================

create table convites_clinica (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  -- como foi digitado (em minúsculas)
  email         citext not null,
  -- nulo enquanto ninguém com esse e-mail verificado existe (R18)
  usuario_id    uuid references usuarios (id) on delete cascade,
  convidado_por uuid default app.usuario_staff_atual() references usuarios (id) on delete set null,
  status        text not null default 'pendente',
  respondido_em timestamptz,
  -- criado_em + 30 dias, pelo relógio da API
  expira_em     timestamptz not null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint convites_clinica_clinica_id_id_key unique (clinica_id, id),
  constraint convites_clinica_email_check
    check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint convites_clinica_status_check
    check (status in ('pendente', 'aceito', 'recusado', 'cancelado', 'vencido'))
);
select app.instalar_triggers('convites_clinica');
-- Um convite pendente por clínica e e-mail (o citext já ignora as maiúsculas)
create unique index convites_um_pendente on convites_clinica (clinica_id, email) where status = 'pendente';
create index idx_convites_usuario on convites_clinica (usuario_id) where status = 'pendente';
create index idx_convites_esperando_conta on convites_clinica (email) where status = 'pendente' and usuario_id is null;
create index idx_convites_clinica on convites_clinica (clinica_id, criado_em desc);

alter table convites_clinica enable row level security;
create policy fronteira on convites_clinica
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy para_mim on convites_clinica for select using (usuario_id = app.usuario_staff_atual());
grant select, insert on convites_clinica to pf_app;
grant update (status, respondido_em, usuario_id) on convites_clinica to pf_app;

-- ------------------------------------------------------------
-- O lado do convidado (cruza clínicas: só por aqui)
-- ------------------------------------------------------------

-- O convite vale para quem chama: é dele (o e-mail da conta, verificado, é o
-- do convite), está pendente, no prazo, e a clínica que convidou está no ar.
-- A conta bloqueada, excluída ou de superadmin não recebe convite.
create function app.convite_para_mim(p_convite uuid, p_agora timestamptz)
  returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select exists (
    select 1
      from convites_clinica cv
      join usuarios u on u.id = cv.usuario_id
      join clinicas c on c.id = cv.clinica_id
     where cv.id = p_convite
       and cv.usuario_id = app.usuario_staff_atual()
       and cv.status = 'pendente'
       and cv.expira_em > p_agora
       and u.email = cv.email and u.email_verificado_em is not null
       and u.bloqueado_em is null and u.excluido_em is null and not u.superadmin
       and c.ativa and c.excluida_em is null
  )
$$;

-- Os convites pendentes para a conta que chama, com o nome e o endereço da
-- clínica e quem convidou (= antigo, S:1822). Não lista a clínica em que a
-- pessoa já está.
create function app.convites_para_mim(p_agora timestamptz)
  returns table (id uuid, criado_em timestamptz, clinica_nome text, clinica_endereco text, convidado_por text)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select cv.id, cv.criado_em, c.nome, c.endereco, quem.nome
    from convites_clinica cv
    join clinicas c on c.id = cv.clinica_id
    left join usuarios quem on quem.id = cv.convidado_por
   where cv.usuario_id = app.usuario_staff_atual()
     and app.convite_para_mim(cv.id, p_agora)
     and not exists (
       select 1 from membros_clinica m where m.clinica_id = cv.clinica_id and m.usuario_id = cv.usuario_id
     )
   order by cv.criado_em, cv.id
$$;

-- Aceita o convite: com a trava no convite, confere o dono, o prazo e o
-- estado; na clínica que convidou, cria a ficha (copiando nome, crefito,
-- esp, cor, especialidades, cidade, bairro e domiciliar da ficha do perfil
-- da pessoa; nunca pública, e sem o perfil, que fica onde está) e o vínculo
-- `fisio` (origem convite). Se a pessoa já tem ficha viva ou vínculo ali,
-- usa o que existe. Grava a auditoria na clínica que convidou. Nada (sem
-- linha) = o convite não é de quem chama ou não está pendente.
create function app.aceitar_convite(p_convite uuid, p_agora timestamptz)
  returns table (clinica_id uuid, clinica_nome text, fisio_id uuid)
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_usuario uuid := app.usuario_staff_atual();
  v_cv convites_clinica%rowtype;
  v_perfil fisios%rowtype;
  v_nome text;
  v_ficha uuid;
  v_membro membros_clinica%rowtype;
begin
  if v_usuario is null or app.impersonando() then
    raise exception 'app.aceitar_convite: só a própria conta' using errcode = '42501';
  end if;
  select * into v_cv from convites_clinica cv where cv.id = p_convite for update;
  if v_cv.id is null or v_cv.usuario_id is distinct from v_usuario or v_cv.status <> 'pendente' then
    return;
  end if;
  if v_cv.expira_em <= p_agora then
    raise exception 'Este convite venceu. Peça à clínica um convite novo.'
      using errcode = 'P0001', constraint = 'convite_vencido';
  end if;
  if not app.convite_para_mim(p_convite, p_agora) then
    return;
  end if;

  select * into v_membro from membros_clinica m where m.clinica_id = v_cv.clinica_id and m.usuario_id = v_usuario;
  if v_membro.id is not null then
    v_ficha := v_membro.fisio_id;
  else
    select f.id into v_ficha
      from fisios f
     where f.clinica_id = v_cv.clinica_id and f.usuario_id = v_usuario and f.excluido_em is null;
    if v_ficha is null then
      select * into v_perfil from fisios f where f.usuario_id = v_usuario and f.carrega_perfil and f.excluido_em is null;
      select u.nome into v_nome from usuarios u where u.id = v_usuario;
      insert into fisios (
        clinica_id, usuario_id, nome, crefito, esp, cor, especialidades, cidade, bairro, domiciliar, publico,
        carrega_perfil
      )
      values (
        v_cv.clinica_id, v_usuario, coalesce(v_perfil.nome, v_nome), v_perfil.crefito, v_perfil.esp,
        coalesce(v_perfil.cor, '#0DA189'), v_perfil.especialidades, v_perfil.cidade, v_perfil.bairro,
        coalesce(v_perfil.domiciliar, false), false,
        -- quem ainda não tem perfil em lugar nenhum passa a tê-lo nesta ficha
        v_perfil.id is null
      )
      returning id into v_ficha;
    end if;
    insert into membros_clinica (clinica_id, usuario_id, papel, fisio_id, origem)
    values (v_cv.clinica_id, v_usuario, 'fisio', v_ficha, 'convite');
  end if;

  update convites_clinica set status = 'aceito', respondido_em = now() where id = v_cv.id;
  insert into auditoria (acao, recurso, recurso_id, clinica_id, papel, detalhes)
  values ('convite.aceitar', 'convite', v_cv.id::text, v_cv.clinica_id, null,
          jsonb_build_object('fisio_id', v_ficha, 'usuario_id', v_usuario));

  return query select c.id, c.nome, v_ficha from clinicas c where c.id = v_cv.clinica_id;
end
$$;

-- Recusa o convite (pendente e de quem chama, mesmo vencido). Grava a
-- auditoria na clínica que convidou. Nada = não é de quem chama.
create function app.recusar_convite(p_convite uuid)
  returns table (clinica_id uuid, clinica_nome text)
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_usuario uuid := app.usuario_staff_atual();
  v_cv convites_clinica%rowtype;
begin
  if v_usuario is null or app.impersonando() then
    raise exception 'app.recusar_convite: só a própria conta' using errcode = '42501';
  end if;
  select * into v_cv from convites_clinica cv where cv.id = p_convite for update;
  if v_cv.id is null or v_cv.usuario_id is distinct from v_usuario or v_cv.status <> 'pendente' then
    return;
  end if;
  update convites_clinica set status = 'recusado', respondido_em = now() where id = v_cv.id;
  insert into auditoria (acao, recurso, recurso_id, clinica_id, papel, detalhes)
  values ('convite.recusar', 'convite', v_cv.id::text, v_cv.clinica_id, null,
          jsonb_build_object('usuario_id', v_usuario));
  return query select c.id, c.nome from clinicas c where c.id = v_cv.clinica_id;
end
$$;

revoke all on function app.convite_para_mim(uuid, timestamptz) from public;
revoke all on function app.convites_para_mim(timestamptz) from public;
revoke all on function app.aceitar_convite(uuid, timestamptz) from public;
revoke all on function app.recusar_convite(uuid) from public;
grant execute on function app.convite_para_mim(uuid, timestamptz) to pf_app;
grant execute on function app.convites_para_mim(timestamptz) to pf_app;
grant execute on function app.aceitar_convite(uuid, timestamptz) to pf_app;
grant execute on function app.recusar_convite(uuid) to pf_app;

-- ------------------------------------------------------------
-- Os modelos de e-mail do convite
-- ------------------------------------------------------------
insert into modelos_email (chave, nome, descricao, variaveis, assunto, corpo, assunto_padrao, corpo_padrao, ordem)
select chave, nome, descricao, variaveis, assunto, corpo, assunto, corpo, ordem
  from (values
    (
      'convite_clinica',
      'Convite de clínica (quem já tem conta)',
      'Enviado quando uma clínica convida, pelo e-mail, um profissional que já tem conta verificada no PerFisio. O convite vale 30 dias.',
      'Clinica, Convidou, LoginURL',
      '{{ .Clinica }} convidou você para a equipe no PerFisio',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Você foi convidado para uma equipe</h1>
  <p style="font-size:15px;line-height:1.6;"><b>{{ .Clinica }}</b> quer ter você na equipe pelo PerFisio (convite de {{ .Convidou }}).</p>
  <p style="font-size:15px;line-height:1.6;">Sua agenda continua uma só: você vê os atendimentos de todas as clínicas juntos, e cada clínica enxerga apenas os próprios pacientes; dos outros horários, só que estão ocupados.</p>
  <p style="margin:24px 0;"><a href="{{ .LoginURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Entrar para aceitar ou recusar</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">O convite vale por 30 dias. Se você não conhece essa clínica, pode ignorar esta mensagem.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · gestão e captação para fisioterapeutas</p>
</div>$html$,
      50
    ),
    (
      'convite_clinica_sem_conta',
      'Convite de clínica (quem ainda não tem conta)',
      'Enviado quando uma clínica convida um e-mail que ainda não tem conta verificada no PerFisio: o convite espera a conta ser criada e o e-mail confirmado. Vale 30 dias.',
      'Clinica, Convidou, LoginURL',
      '{{ .Clinica }} convidou você para a equipe no PerFisio',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Você foi convidado para uma equipe</h1>
  <p style="font-size:15px;line-height:1.6;"><b>{{ .Clinica }}</b> quer ter você na equipe pelo PerFisio (convite de {{ .Convidou }}).</p>
  <p style="font-size:15px;line-height:1.6;">Para aceitar, entre no PerFisio com este e-mail (ou crie sua conta com ele) e confirme o e-mail: o convite aparece no topo do painel.</p>
  <p style="margin:24px 0;"><a href="{{ .LoginURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Abrir o PerFisio</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">O convite vale por 30 dias. Se você não conhece essa clínica, pode ignorar esta mensagem.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · gestão e captação para fisioterapeutas</p>
</div>$html$,
      51
    )
  ) as m (chave, nome, descricao, variaveis, assunto, corpo, ordem);

comment on table convites_clinica is 'O convite de uma clínica a um profissional, pelo e-mail. Ligado à conta só quando o e-mail é de uma conta verificada (R18).';
comment on function app.aceitar_convite(uuid, timestamptz) is 'O convidado aceita: a ficha e o vínculo fisio na clínica que convidou.';
comment on function app.convites_para_mim(timestamptz) is 'Os convites pendentes da conta que chama, com a clínica e quem convidou.';
