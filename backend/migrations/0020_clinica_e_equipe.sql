-- ============================================================
-- 0020 — Clínica e equipe (docs/desenho.md, P2)
--
-- O cadastro da clínica e a equipe:
--
-- - as colunas de cadastro, do perfil público, do logo, do slug, dos planos
--   e do domínio próprio em `clinicas`;
-- - o perfil público do profissional em `fisios` (username, foto, cidade,
--   bio...), com a regra de que só a ficha que carrega o perfil fica pública;
-- - os usernames antigos (`fisio_slugs_antigos`), que redirecionam para o
--   atual e nunca passam para outra pessoa;
-- - a galeria (`fisio_fotos`), no balde público, com no máximo 12 fotos;
-- - a fila dos objetos do S3 que saíram de uso (`arquivos_a_remover`);
-- - as leituras que cruzam clínicas de propósito: os vínculos da própria
--   conta (app.meus_vinculos), as colunas da Equipe (app.vinculos_das_fichas)
--   e a passagem do perfil público para a ficha herdeira
--   (app.transferir_perfil);
-- - as políticas `publico` de `clinicas`, `fisios`, `fisio_fotos` e
--   `fisio_slugs_antigos`, que as rotas sem login leem no escopo público.
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Clínicas: cadastro, perfil público, logo, slug, planos e domínio
-- ------------------------------------------------------------

-- O perfil público da clínica: só as chaves conhecidas, cada uma no tipo e no
-- tamanho dela (o serviço descarta o resto antes de gravar)
create function app.conferir_perfil_da_clinica(p jsonb) returns boolean
  language sql immutable parallel safe
  as $$
  select jsonb_typeof(p) = 'object'
     and not exists (
       select 1 from jsonb_object_keys(p) k
        where k not in ('titulo', 'bio', 'especialidades', 'faixa_preco', 'visivel', 'agenda_online')
     )
     and (not p ? 'titulo' or (jsonb_typeof(p -> 'titulo') = 'string' and char_length(p ->> 'titulo') <= 120))
     and (not p ? 'bio' or (jsonb_typeof(p -> 'bio') = 'string' and char_length(p ->> 'bio') <= 2000))
     and (not p ? 'especialidades'
          or (jsonb_typeof(p -> 'especialidades') = 'string' and char_length(p ->> 'especialidades') <= 500))
     and (not p ? 'faixa_preco'
          or (jsonb_typeof(p -> 'faixa_preco') = 'string' and char_length(p ->> 'faixa_preco') <= 60))
     and (not p ? 'visivel' or jsonb_typeof(p -> 'visivel') = 'boolean')
     and (not p ? 'agenda_online' or jsonb_typeof(p -> 'agenda_online') = 'boolean')
$$;

alter table clinicas
  -- os 14 dígitos (o DTO aceita com máscara)
  add column cnpj text,
  add column telefone text,
  add column endereco text,
  add column horario text,
  add column resp_tecnico text,
  add column perfil jsonb not null default '{}',
  -- a página pública da clínica (/clinica/<slug>): feito no cadastro, único
  add column slug citext,
  -- o logo no balde público: clinicas/<clínica>/<uuid>.<ext>
  add column logo_chave text,
  add column logo_tipo text,
  -- os add-ons: só a plataforma muda (a Stripe e o superadmin, na P5)
  add column plano_social boolean not null default false,
  add column plano_cursos boolean not null default false,
  -- o domínio próprio, sempre em minúsculas, sem esquema, porta nem caminho
  add column dominio citext,
  add column dominio_status text not null default 'nenhum',
  add column dominio_verificado_em timestamptz,
  add constraint clinicas_cnpj_check check (cnpj ~ '^[0-9]{14}$'),
  add constraint clinicas_telefone_check check (
    telefone ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(telefone, '[^0-9]', '', 'g')) between 10 and 13
  ),
  add constraint clinicas_endereco_check check (char_length(endereco) <= 300 and endereco !~ '[[:cntrl:]]'),
  add constraint clinicas_horario_check check (char_length(horario) <= 300),
  add constraint clinicas_resp_tecnico_check
    check (char_length(resp_tecnico) <= 120 and resp_tecnico !~ '[<>[:cntrl:]]'),
  add constraint clinicas_perfil_check check (app.conferir_perfil_da_clinica(perfil)),
  add constraint clinicas_slug_key unique (slug),
  add constraint clinicas_slug_check
    check (slug::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 70),
  add constraint clinicas_logo_chave_key unique (logo_chave),
  add constraint clinicas_logo_check check (
    (logo_chave is null) = (logo_tipo is null)
    and (logo_chave is null or logo_chave ~ ('^clinicas/' || id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$'))
    and (logo_tipo is null or logo_tipo in ('image/jpeg', 'image/png', 'image/webp'))
  ),
  add constraint clinicas_dominio_key unique (dominio),
  add constraint clinicas_dominio_check
    check (dominio::text ~ '^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$' and char_length(dominio) <= 253),
  add constraint clinicas_dominio_status_check check (dominio_status in ('nenhum', 'pendente', 'ativo')),
  add constraint clinicas_dominio_coerente check (
    (dominio is null) = (dominio_status = 'nenhum')
    and (dominio_verificado_em is null or dominio_status = 'ativo')
  );

-- ------------------------------------------------------------
-- Fichas: o perfil público do profissional
-- ------------------------------------------------------------
alter table fisios
  -- o username do link curto (perfis.io/<slug>); o anterior vai para fisio_slugs_antigos
  add column slug citext,
  add column publico boolean not null default false,
  -- CSV, como hoje
  add column especialidades text,
  add column domiciliar boolean not null default false,
  add column bairro text,
  -- "Cidade/UF", conferida contra municipios pelo serviço
  add column cidade text,
  add column lat numeric(9, 6),
  add column lng numeric(9, 6),
  add column bio text,
  add column whatsapp text,
  -- CSV
  add column tratamentos text,
  add column regioes text,
  -- só o usuário, sem @ nem URL
  add column instagram text,
  add column valor_consulta numeric(12, 2),
  -- a foto no balde público: perfil/<ficha de origem>/<uuid>.<ext> (vai junto com o perfil)
  add column foto_chave text,
  add column foto_tipo text,
  add constraint fisios_slug_key unique (slug),
  add constraint fisios_slug_check
    check (slug::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 3 and 40),
  add constraint fisios_especialidades_check check (char_length(especialidades) <= 500 and especialidades !~ '[<>]'),
  add constraint fisios_bairro_check check (char_length(bairro) <= 120 and bairro !~ '[<>[:cntrl:]]'),
  add constraint fisios_cidade_check
    check (cidade ~ '^[^/]+/[A-Z]{2}$' and char_length(cidade) <= 120 and cidade !~ '[<>[:cntrl:]]'),
  add constraint fisios_lat_check check (lat between -90 and 90),
  add constraint fisios_lng_check check (lng between -180 and 180),
  add constraint fisios_bio_check check (char_length(bio) <= 2000),
  add constraint fisios_whatsapp_check check (
    whatsapp ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(whatsapp, '[^0-9]', '', 'g')) between 10 and 13
  ),
  add constraint fisios_tratamentos_check check (char_length(tratamentos) <= 1000),
  add constraint fisios_regioes_check check (char_length(regioes) <= 300),
  add constraint fisios_instagram_check check (instagram ~ '^[A-Za-z0-9._]{1,30}$'),
  add constraint fisios_valor_consulta_check check (valor_consulta between 0 and 9999999.99),
  add constraint fisios_foto_chave_key unique (foto_chave),
  add constraint fisios_foto_check check (
    (foto_chave is null) = (foto_tipo is null)
    and (foto_chave is null or foto_chave ~ '^perfil/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$')
    and (foto_tipo is null or foto_tipo in ('image/jpeg', 'image/png', 'image/webp'))
  ),
  -- A ficha que não carrega o perfil não fica pública (S:3779)
  add constraint fisios_publico_so_no_perfil check (not publico or carrega_perfil);
create index idx_fisios_usuario on fisios (usuario_id) where usuario_id is not null;

-- ------------------------------------------------------------
-- Os usernames antigos: redirecionam para o atual e nunca vão para outra pessoa
-- ------------------------------------------------------------
create table fisio_slugs_antigos (
  slug          citext primary key,
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  fisio_id      uuid not null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint fisio_slugs_antigos_ficha_fkey foreign key (clinica_id, fisio_id)
    references fisios (clinica_id, id) on delete restrict,
  constraint fisio_slugs_antigos_slug_check
    check (slug::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 3 and 70)
);
select app.instalar_triggers('fisio_slugs_antigos');
create index idx_fisio_slugs_antigos_ficha on fisio_slugs_antigos (fisio_id);

-- ------------------------------------------------------------
-- A galeria do perfil, no balde público
-- ------------------------------------------------------------
create table fisio_fotos (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  fisio_id      uuid not null,
  nome          text,
  -- perfil/<ficha de origem>/<id desta foto>.<ext>
  chave         text not null,
  tipo          text not null,
  tamanho       integer not null,
  largura       integer,
  altura        integer,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint fisio_fotos_clinica_id_id_key unique (clinica_id, id),
  constraint fisio_fotos_chave_key unique (chave),
  constraint fisio_fotos_ficha_fkey foreign key (clinica_id, fisio_id)
    references fisios (clinica_id, id) on delete restrict,
  constraint fisio_fotos_nome_check check (char_length(nome) <= 120 and nome !~ '[<>[:cntrl:]]'),
  constraint fisio_fotos_chave_check
    check (chave ~ ('^perfil/[0-9a-f-]{36}/' || id::text || '\.(jpg|png|webp)$')),
  constraint fisio_fotos_tipo_check check (tipo in ('image/jpeg', 'image/png', 'image/webp')),
  constraint fisio_fotos_tamanho_check check (tamanho between 1 and 4194304),
  constraint fisio_fotos_dimensoes_check check (largura > 0 and altura > 0)
);
select app.instalar_triggers('fisio_fotos');
create index idx_fisio_fotos_ficha on fisio_fotos (fisio_id, criado_em);

-- No máximo 12 fotos por ficha (R15). A trava na ficha enfileira dois envios
-- simultâneos: o segundo conta de novo depois que o primeiro terminou.
-- SECURITY DEFINER para contar todas as fotos da ficha, seja qual for o
-- contexto de quem envia.
create function app.limite_da_galeria() returns trigger
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  perform 1 from fisios f where f.id = new.fisio_id for update;
  if (select count(*) from fisio_fotos g where g.fisio_id = new.fisio_id) >= 12 then
    raise exception 'A galeria já tem 12 fotos. Apague uma para enviar outra.'
      using errcode = 'P0001', constraint = 'galeria_cheia';
  end if;
  return new;
end
$$;
revoke all on function app.limite_da_galeria() from public;
create trigger trg_limite_da_galeria before insert on fisio_fotos
  for each row execute function app.limite_da_galeria();

-- ------------------------------------------------------------
-- A fila dos objetos do S3 que saíram de uso
--
-- A foto trocada, o logo apagado, a foto da galeria: a chave entra aqui na
-- transação que a tirou de uso, e o objeto sai do balde depois do commit. O
-- que a remoção depois do commit não tirou, a rotina arquivos-a-remover tira.
-- ------------------------------------------------------------
create table arquivos_a_remover (
  id            uuid primary key default gen_random_uuid(),
  balde         text not null,
  chave         text not null,
  motivo        text not null,
  tentativas    integer not null default 0,
  removido_em   timestamptz,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint arquivos_a_remover_balde_chave_key unique (balde, chave),
  constraint arquivos_a_remover_balde_check check (balde in ('privado', 'publico')),
  -- O prontuário fica: anexo de paciente nunca entra na fila
  constraint arquivos_a_remover_sem_anexo check (not (balde = 'privado' and chave like 'anexos/%')),
  constraint arquivos_a_remover_chave_check check (char_length(chave) between 1 and 500 and chave !~ '\.\.'),
  constraint arquivos_a_remover_motivo_check check (char_length(motivo) between 1 and 60),
  constraint arquivos_a_remover_tentativas_check check (tentativas >= 0)
);
select app.instalar_triggers('arquivos_a_remover');
create index idx_arquivos_a_remover_pendentes on arquivos_a_remover (criado_em) where removido_em is null;

-- ------------------------------------------------------------
-- Funções
-- ------------------------------------------------------------

-- A clínica está no ar (ativa e não excluída). Comum, sem definer: lê a
-- clínica pela RLS de quem chama (no escopo público, a política `publico`).
create function app.clinica_no_ar(p_clinica uuid) returns boolean
  language sql stable parallel safe
  as $$ select coalesce((select c.ativa and c.excluida_em is null from clinicas c where c.id = p_clinica), false) $$;

-- Os vínculos da conta da equipe que chama, nas clínicas no ar, na ordem em
-- que entrou: o nome da clínica e a cor e o estado da ficha dela ali (a troca
-- de clínica na barra lateral). Só da própria conta: sem ninguém no
-- contexto, nada.
create function app.meus_vinculos()
  returns table (clinica_id uuid, clinica_nome text, fisio_id uuid, cor text, ativo boolean, papel text)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select m.clinica_id, c.nome, m.fisio_id, f.cor, f.ativo, m.papel
    from membros_clinica m
    join clinicas c on c.id = m.clinica_id
    left join fisios f on f.clinica_id = m.clinica_id and f.id = m.fisio_id
   where m.usuario_id = app.usuario_staff_atual()
     and c.ativa and c.excluida_em is null
     and (f.id is null or f.excluido_em is null)
   order by m.criado_em, m.id
$$;

-- As colunas da Equipe, por ficha viva da clínica ativa: em quantas outras
-- clínicas a mesma pessoa atende, se esta ficha carrega o perfil público e,
-- senão, em que clínica ele está, e o login de quem veio de outra clínica
-- por convite (só para o gestor e a recepção). Nada de uma clínica em que a
-- pessoa não tem ficha.
create function app.vinculos_das_fichas()
  returns table (
    fisio_id uuid, outras_clinicas integer, ficha_do_perfil boolean, clinica_do_perfil text, login_de_fora text
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select f.id,
         (select count(*)::int
            from fisios o
            join clinicas oc on oc.id = o.clinica_id
           where o.usuario_id = f.usuario_id and o.id <> f.id
             and o.excluido_em is null and oc.excluida_em is null),
         f.carrega_perfil,
         case when f.carrega_perfil then c.nome
              else (select pc.nome
                      from fisios p
                      join clinicas pc on pc.id = p.clinica_id
                     where p.usuario_id = f.usuario_id and p.carrega_perfil and p.excluido_em is null)
         end,
         case when app.papel_atual() in ('gestor', 'recepcao') then
           (select u.email::text
              from membros_clinica m
              join usuarios u on u.id = m.usuario_id
             where m.clinica_id = f.clinica_id and m.usuario_id = f.usuario_id and m.origem = 'convite')
         end
    from fisios f
    join clinicas c on c.id = f.clinica_id
   where f.clinica_id = app.clinica_atual()
     and app.papel_atual() is not null
     and f.excluido_em is null
$$;

-- Passa o perfil público da ficha que o carrega (p_de) para outra ficha viva
-- da mesma pessoa (p_para), que pode estar em outra clínica: o username, os
-- campos públicos, a foto, os usernames antigos, a galeria e a marca
-- carrega_perfil. (As avaliações entram na P7.) O username que a herdeira
-- tinha fica livre; a foto dela, se tinha, entra na fila de remoção. Só o
-- gestor da clínica de p_de, fora da impersonação, ou a plataforma.
create function app.transferir_perfil(p_de uuid, p_para uuid) returns void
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

  -- A clínica herdeira fica sabendo, na trilha dela
  insert into auditoria (acao, recurso, recurso_id, clinica_id, papel, detalhes)
  values ('ficha.perfil_recebido', 'ficha', v_para.id::text, v_para.clinica_id, null,
          jsonb_build_object('de_ficha', v_de.id, 'de_clinica', v_de.clinica_id));
end
$$;

-- O acesso à clínica, agora com os planos (a P1 devolvia false nos dois). A
-- mesma assinatura e a mesma regra da 0010.
create or replace function app.acesso_a_clinica(p_usuario uuid, p_clinica uuid)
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
      select c.id, 'gestor'::text, null::uuid, c.nome, c.ativa, c.excluida_em is not null, false, true,
             c.plano_social, c.plano_cursos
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
           f.excluido_em is not null, false, c.plano_social, c.plano_cursos
      from membros_clinica m
      join clinicas c on c.id = m.clinica_id
      left join fisios f on f.clinica_id = m.clinica_id and f.id = m.fisio_id
     where m.usuario_id = p_usuario and m.clinica_id = v_escolhida;
end
$$;

revoke all on function app.meus_vinculos() from public;
revoke all on function app.vinculos_das_fichas() from public;
revoke all on function app.transferir_perfil(uuid, uuid) from public;
grant execute on function app.meus_vinculos() to pf_app;
grant execute on function app.vinculos_das_fichas() to pf_app;
grant execute on function app.transferir_perfil(uuid, uuid) to pf_app;

-- ------------------------------------------------------------
-- RLS e GRANT
-- ------------------------------------------------------------

-- clinicas: a página pública lê as clínicas no ar (o DTO de saída escolhe as colunas)
create policy publico on clinicas for select using (app.no_publico() and ativa and excluida_em is null);
-- O cadastro, o perfil, o logo, o domínio e o slug (o gancho do cadastro). Os
-- planos ficam sem GRANT: só a plataforma os muda (a P5)
grant update (
  cnpj, telefone, endereco, horario, resp_tecnico, perfil, slug, logo_chave, logo_tipo, dominio, dominio_status,
  dominio_verificado_em
) on clinicas to pf_app;

-- fisios: o perfil publicado de uma clínica no ar
create policy publico on fisios for select
  using (app.no_publico() and publico and ativo and excluido_em is null and app.clinica_no_ar(clinica_id));

-- fisio_slugs_antigos
alter table fisio_slugs_antigos enable row level security;
create policy fronteira on fisio_slugs_antigos
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy publico on fisio_slugs_antigos for select
  using (app.no_publico() and exists (
    select 1 from fisios f
     where f.clinica_id = fisio_slugs_antigos.clinica_id and f.id = fisio_slugs_antigos.fisio_id
       and f.publico and f.ativo and f.excluido_em is null and app.clinica_no_ar(f.clinica_id)
  ));
-- O delete só quando a pessoa retoma o próprio username (S:1599–1623)
grant select, insert, delete on fisio_slugs_antigos to pf_app;
grant update (clinica_id, fisio_id) on fisio_slugs_antigos to pf_app;

-- fisio_fotos
alter table fisio_fotos enable row level security;
create policy fronteira on fisio_fotos using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy publico on fisio_fotos for select
  using (app.no_publico() and exists (
    select 1 from fisios f
     where f.clinica_id = fisio_fotos.clinica_id and f.id = fisio_fotos.fisio_id
       and f.publico and f.ativo and f.excluido_em is null and app.clinica_no_ar(f.clinica_id)
  ));
grant select, insert, delete on fisio_fotos to pf_app;
grant update (clinica_id, fisio_id) on fisio_fotos to pf_app;

-- arquivos_a_remover: qualquer clínica põe na fila; só a plataforma (a rotina) lê e tira
alter table arquivos_a_remover enable row level security;
create policy enfileirar on arquivos_a_remover for insert with check (true);
create policy so_plataforma on arquivos_a_remover using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert, update, delete on arquivos_a_remover to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table fisio_slugs_antigos is 'Os usernames antigos de um perfil: redirecionam para o atual e nunca passam para outra pessoa.';
comment on table fisio_fotos is 'A galeria do perfil público (até 12 fotos), no balde público.';
comment on table arquivos_a_remover is 'Os objetos do S3 que saíram de uso, até a rotina confirmar que saíram do balde.';
comment on function app.meus_vinculos() is 'Os vínculos da própria conta da equipe nas clínicas no ar (a troca de clínica).';
comment on function app.vinculos_das_fichas() is 'As colunas da Equipe que cruzam clínicas, por ficha viva da clínica ativa.';
comment on function app.transferir_perfil(uuid, uuid) is 'Passa o perfil público para outra ficha da mesma pessoa (a exclusão da ficha que o carrega).';
comment on function app.clinica_no_ar(uuid) is 'A clínica está ativa e não excluída (pela RLS de quem chama).';
