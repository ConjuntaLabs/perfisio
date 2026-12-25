-- ============================================================
-- 0063 — A apresentação ao vivo: a Mari e os apresentadores (P6)
--
-- O desenho previa a agenda única da Mari (`demos`). No `main` do antigo
-- (4c6e479, 06/12), a página da Mari virou molde: cada pessoa do comercial
-- (fisioterapeuta ou não) tem a sua página (/fale-com/<slug>), a sua agenda,
-- o seu link de indicação e a sua comissão. Esta migration segue o `main`:
--
-- - `apresentadores`: quem apresenta, com a agenda (dias, horas,
--   antecedência, janela), a fala da página e a comissão (percentual e por
--   quantos meses). O painel da pessoa abre por um link privado sem senha
--   (/meus-resultados/<chave>): a chave tem 256 bits e fica só em hash (a
--   busca) e cifrada (o superadmin a vê para mandar). O público lê o
--   apresentador ativo; só a plataforma escreve;
-- - `demos`: as conversas marcadas, agora de um apresentador. O mesmo
--   horário é livre com outra pessoa: um horário por apresentador entre as
--   não canceladas. O público só insere (a conversa nova, `marcada`); os
--   horários tomados saem por `app.horarios_ocupados`;
-- - a indicação: `clinicas.apresentador_id` e `indicada_em` (o prazo da
--   comissão conta daqui). Só a plataforma muda (o cadastro roda nela; o
--   gatilho `indicacao_da_plataforma` recusa o resto, como os planos);
-- - `comissoes_indicacao`: uma por fatura paga na Stripe
--   (`invoice.payment_succeeded`) da clínica indicada, dentro do prazo. A
--   referência é o id da fatura, única: a mesma fatura nunca paga duas vezes.
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Apresentadores
-- ------------------------------------------------------------
create table apresentadores (
  id             uuid primary key default gen_random_uuid(),
  -- /fale-com/<slug>; também o ?ref=<slug> da indicação
  slug           citext not null,
  nome           text not null,
  -- "a Mari", "o Thiago": muda o texto da página inteira
  artigo         text not null default 'a',
  -- "fisioterapeuta", "consultor comercial"
  papel          text,
  fisioterapeuta boolean not null default false,
  -- o que a página diz; em branco, o texto padrão
  chamada        text,
  lead           text,
  frase          text,
  -- recebe o aviso de cada conversa marcada
  email          citext not null,
  -- só os dígitos
  whatsapp       text,
  foto_url       text,
  -- o id do vídeo no YouTube
  video_youtube  text,
  duracao        integer not null default 30,
  -- os dias da semana (0 = domingo) e os horários de início
  dias           integer[] not null default '{1,2,3,4,5}',
  horas          text[] not null
                 default '{09:00,09:30,10:00,10:30,11:00,11:30,14:00,14:30,15:00,15:30,16:00,16:30,17:00,17:30}',
  -- horas mínimas entre agora e a conversa; dias de agenda abertos à frente
  antecedencia   integer not null default 3,
  janela         integer not null default 60,
  -- % do que a clínica indicada paga por mês, por quantos meses (0 = enquanto durar)
  comissao       numeric(5, 2) not null default 20,
  comissao_meses integer not null default 12,
  -- o link privado do painel: a chave (256 bits) só em hash e cifrada
  chave_hash     text not null,
  chave_cifrada  text not null,
  ativo          boolean not null default true,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now(),
  constraint apresentadores_slug_key unique (slug),
  constraint apresentadores_chave_hash_key unique (chave_hash),
  constraint apresentadores_slug_check check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 2 and 40),
  constraint apresentadores_nome_check check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint apresentadores_artigo_check check (artigo in ('a', 'o')),
  constraint apresentadores_papel_check check (char_length(papel) <= 60 and papel !~ '[<>[:cntrl:]]'),
  constraint apresentadores_chamada_check check (char_length(chamada) <= 200),
  constraint apresentadores_lead_check check (char_length(lead) <= 600),
  constraint apresentadores_frase_check check (char_length(frase) <= 600),
  constraint apresentadores_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint apresentadores_whatsapp_check check (whatsapp ~ '^[0-9]{10,13}$'),
  -- https, ou um caminho do próprio site (/assets/img/…): vai para um src
  constraint apresentadores_foto_url_check check (
    foto_url ~ '^(https://[^[:space:]<>"]+|/[^/[:space:]<>"][^[:space:]<>"]*)$' and char_length(foto_url) <= 500
  ),
  constraint apresentadores_video_youtube_check check (video_youtube ~ '^[A-Za-z0-9_-]{6,20}$'),
  constraint apresentadores_duracao_check check (duracao between 10 and 180),
  constraint apresentadores_dias_check check (dias <@ '{0,1,2,3,4,5,6}'::integer[] and cardinality(dias) <= 7),
  constraint apresentadores_horas_check check (
    cardinality(horas) <= 48
    and array_to_string(horas, ',') ~ '^((([01][0-9]|2[0-3]):[0-5][0-9])(,|$))*$'
  ),
  constraint apresentadores_antecedencia_check check (antecedencia between 0 and 720),
  constraint apresentadores_janela_check check (janela between 1 and 365),
  constraint apresentadores_comissao_check check (comissao between 0 and 100),
  constraint apresentadores_comissao_meses_check check (comissao_meses between 0 and 600),
  constraint apresentadores_chave_hash_check check (chave_hash ~ '^[0-9a-f]{64}$'),
  constraint apresentadores_chave_cifrada_check check (char_length(chave_cifrada) between 10 and 300)
);
select app.instalar_triggers('apresentadores');
create index idx_apresentadores_ativos on apresentadores (criado_em) where ativo;

-- ------------------------------------------------------------
-- As conversas marcadas (a agenda de cada apresentador)
-- ------------------------------------------------------------
create table demos (
  id              uuid primary key default gen_random_uuid(),
  apresentador_id uuid not null references apresentadores (id) on delete restrict,
  -- referência curta (8 caracteres, aleatório criptográfico): não abre nada
  codigo          text not null,
  nome            text not null,
  email           citext not null,
  whatsapp        text not null,
  crefito         text,
  cidade          text,
  interesse       text,
  obs             text,
  data            date not null,
  hora            time not null,
  -- a página de onde veio (/fale-com/mari)
  origem          text,
  status          text not null default 'marcada',
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now(),
  constraint demos_codigo_key unique (codigo),
  constraint demos_codigo_check check (codigo ~ '^DEMO-[0-9A-HJKMNP-TV-Z]{8}$'),
  -- vem de formulário anônimo e aparece no painel e no e-mail: sem < e > (R5)
  constraint demos_nome_check check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint demos_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint demos_whatsapp_check check (
    whatsapp ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(whatsapp, '[^0-9]', '', 'g')) between 10 and 13
  ),
  constraint demos_crefito_check check (char_length(crefito) <= 30 and crefito !~ '[<>[:cntrl:]]'),
  constraint demos_cidade_check check (char_length(cidade) <= 120 and cidade !~ '[<>[:cntrl:]]'),
  constraint demos_interesse_check check (char_length(interesse) <= 200 and interesse !~ '[<>[:cntrl:]]'),
  constraint demos_obs_check check (char_length(obs) <= 500),
  constraint demos_origem_check check (char_length(origem) <= 60 and origem !~ '[<>[:cntrl:]]'),
  constraint demos_status_check check (status in ('marcada', 'confirmada', 'feita', 'faltou', 'cancelada'))
);
select app.instalar_triggers('demos');
-- Um horário por apresentador (dois cliques no mesmo minuto não viram duas conversas); cancelar libera
create unique index demos_horario_por_apresentador on demos (apresentador_id, data, hora) where status <> 'cancelada';
create index idx_demos_lista on demos (data desc, hora desc);
create index idx_demos_email on demos (apresentador_id, email, data) where status = 'marcada';
create index idx_demos_email_todas on demos (email, criado_em desc);

-- ------------------------------------------------------------
-- A indicação da clínica: de quem veio, e desde quando
-- ------------------------------------------------------------
alter table clinicas
  add column apresentador_id uuid,
  add column indicada_em timestamptz,
  add constraint clinicas_apresentador_fkey foreign key (apresentador_id) references apresentadores (id),
  add constraint clinicas_indicacao_coerente check ((apresentador_id is null) = (indicada_em is null));
create index idx_clinicas_apresentador on clinicas (apresentador_id, indicada_em desc) where apresentador_id is not null;

-- A comissão sai da indicação: só a plataforma a muda (o cadastro roda nela),
-- nem o gestor nem a impersonação. O mesmo gatilho dos planos (0050).
create trigger indicacao_da_plataforma before update on clinicas
  for each row
  when (old.apresentador_id is distinct from new.apresentador_id or old.indicada_em is distinct from new.indicada_em)
  execute function app.so_a_plataforma_muda('a indicação');
grant update (apresentador_id, indicada_em) on clinicas to pf_app;

-- ------------------------------------------------------------
-- As comissões da indicação (uma por fatura paga)
-- ------------------------------------------------------------
create table comissoes_indicacao (
  id              uuid primary key default gen_random_uuid(),
  apresentador_id uuid not null references apresentadores (id) on delete restrict,
  clinica_id      uuid not null references clinicas (id) on delete restrict,
  -- o id da fatura na Stripe (in_…): a mesma fatura nunca paga duas vezes
  referencia      text not null,
  descricao       text,
  -- quanto a clínica pagou
  base            numeric(10, 2) not null default 0,
  percentual      numeric(5, 2) not null default 0,
  valor           numeric(10, 2) not null default 0,
  -- o dia de São Paulo em que a fatura foi paga
  competencia     date not null,
  status          text not null default 'a_pagar',
  pago_em         timestamptz,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now(),
  constraint comissoes_indicacao_referencia_key unique (referencia),
  constraint comissoes_indicacao_referencia_check check (referencia ~ '^in_[A-Za-z0-9_]+$' and char_length(referencia) <= 255),
  constraint comissoes_indicacao_descricao_check check (char_length(descricao) <= 200),
  constraint comissoes_indicacao_valores_check check (
    base between 0 and 99999999.99 and percentual between 0 and 100 and valor between 0 and base
  ),
  constraint comissoes_indicacao_status_check check (status in ('a_pagar', 'paga', 'cancelada')),
  constraint comissoes_indicacao_pago_em_check check ((pago_em is not null) = (status = 'paga'))
);
select app.instalar_triggers('comissoes_indicacao');
create index idx_comissoes_indicacao_apresentador on comissoes_indicacao (apresentador_id, criado_em desc);
create index idx_comissoes_indicacao_lista on comissoes_indicacao (criado_em desc);
create index idx_comissoes_indicacao_clinica on comissoes_indicacao (clinica_id);

-- ------------------------------------------------------------
-- Funções
-- ------------------------------------------------------------

-- Os horários tomados da agenda de um apresentador ativo (a página pública
-- monta os livres): só data e hora, nunca quem marcou. Janela de até 366 dias.
create function app.horarios_ocupados(p_apresentador uuid, p_de date, p_ate date)
  returns table (data date, hora time)
  language plpgsql stable security definer set search_path = public, pg_temp
  as $$
begin
  if p_de is null or p_ate is null or p_ate < p_de or p_ate - p_de > 366 then
    raise exception 'app.horarios_ocupados: intervalo inválido' using errcode = '22023';
  end if;
  return query
    select d.data, d.hora
      from demos d
      join apresentadores a on a.id = d.apresentador_id
     where d.apresentador_id = p_apresentador and a.ativo and d.status <> 'cancelada'
       and d.data between p_de and p_ate
     order by d.data, d.hora;
end
$$;

-- A próxima conversa `marcada` deste e-mail com este apresentador, a partir
-- do momento dado (o "agora" de São Paulo, da API): o 409 JA_TEM_CONVERSA.
create function app.conversa_marcada(p_apresentador uuid, p_email citext, p_data date, p_hora time)
  returns table (data date, hora time)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select d.data, d.hora
    from demos d
   where d.apresentador_id = p_apresentador and d.email = p_email and d.status = 'marcada'
     and (d.data, d.hora) >= (p_data, p_hora)
   order by d.data, d.hora
   limit 1
$$;

-- O painel de quem apresenta (/meus-resultados/<chave>), pelo hash da chave:
-- as conversas, as clínicas indicadas e as comissões dele, e de mais ninguém.
create function app.painel_do_apresentador(p_hash text) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'apresentador', jsonb_build_object(
      'nome', a.nome, 'artigo', a.artigo, 'slug', a.slug::text, 'papel', a.papel,
      'comissao', a.comissao::float8, 'comissao_meses', a.comissao_meses, 'ativo', a.ativo),
    'demos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'codigo', d.codigo, 'nome', d.nome, 'email', d.email::text, 'whatsapp', d.whatsapp,
               'cidade', d.cidade, 'interesse', d.interesse, 'status', d.status,
               'data', to_char(d.data, 'YYYY-MM-DD'), 'hora', to_char(d.hora, 'HH24:MI'), 'criado_em', d.criado_em)
             order by d.data desc, d.hora desc)
        from (select * from demos x where x.apresentador_id = a.id order by x.data desc, x.hora desc limit 200) d
    ), '[]'::jsonb),
    'clinicas', coalesce((
      select jsonb_agg(jsonb_build_object(
               'nome', c.nome, 'indicada_em', c.indicada_em, 'assinatura_status', c.assinatura_status,
               'licencas', c.licencas,
               'profissionais', (select count(*) from fisios f
                                  where f.clinica_id = c.id and f.ativo and f.excluido_em is null))
             order by c.indicada_em desc)
        from (select * from clinicas y where y.apresentador_id = a.id and y.excluida_em is null
               order by y.indicada_em desc limit 200) c
    ), '[]'::jsonb),
    'comissoes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'descricao', k.descricao, 'base', k.base::float8, 'percentual', k.percentual::float8,
               'valor', k.valor::float8, 'status', k.status, 'competencia', to_char(k.competencia, 'YYYY-MM-DD'),
               'pago_em', k.pago_em, 'criado_em', k.criado_em, 'clinica_nome', cl.nome)
             order by k.criado_em desc)
        from (select * from comissoes_indicacao z where z.apresentador_id = a.id order by z.criado_em desc limit 300) k
        left join clinicas cl on cl.id = k.clinica_id
    ), '[]'::jsonb),
    'totais', jsonb_build_object(
      'a_pagar', coalesce((select sum(z.valor) from comissoes_indicacao z
                            where z.apresentador_id = a.id and z.status = 'a_pagar'), 0)::float8,
      'pago', coalesce((select sum(z.valor) from comissoes_indicacao z
                         where z.apresentador_id = a.id and z.status = 'paga'), 0)::float8)
  )
    from apresentadores a
   where a.chave_hash = p_hash
$$;

revoke all on function app.horarios_ocupados(uuid, date, date) from public;
revoke all on function app.conversa_marcada(uuid, citext, date, time) from public;
revoke all on function app.painel_do_apresentador(text) from public;
grant execute on function app.horarios_ocupados(uuid, date, date) to pf_app;
grant execute on function app.conversa_marcada(uuid, citext, date, time) to pf_app;
grant execute on function app.painel_do_apresentador(text) to pf_app;

-- ------------------------------------------------------------
-- RLS e GRANT
-- ------------------------------------------------------------
alter table apresentadores enable row level security;
-- A página pública lê o apresentador ativo (o serviço escolhe as colunas: nunca a chave nem a comissão)
create policy publico on apresentadores for select using (app.no_publico() and ativo);
create policy plataforma on apresentadores using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert, update, delete on apresentadores to pf_app;

alter table demos enable row level security;
create policy insercao_publica on demos for insert with check (app.no_publico() and status = 'marcada');
create policy plataforma on demos using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert on demos to pf_app;
grant update (status) on demos to pf_app;

alter table comissoes_indicacao enable row level security;
create policy so_plataforma on comissoes_indicacao using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert on comissoes_indicacao to pf_app;
grant update (status, pago_em) on comissoes_indicacao to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table apresentadores is 'Quem apresenta o PerFisio ao vivo (/fale-com/<slug>): a agenda, a fala, a comissão e o link privado do painel.';
comment on table demos is 'As conversas marcadas na agenda de cada apresentador. Um horário por apresentador entre as não canceladas.';
comment on table comissoes_indicacao is 'A comissão de quem indicou, uma por fatura paga (a referência é o id da fatura na Stripe).';
comment on column clinicas.apresentador_id is 'Quem indicou a clínica (o ?ref do cadastro, ou a conversa que ela marcou). Só a plataforma muda.';
comment on column clinicas.indicada_em is 'Desde quando a clínica é indicada: o prazo da comissão conta daqui.';
comment on function app.horarios_ocupados(uuid, date, date) is 'Os horários tomados de um apresentador ativo, sem dizer quem marcou.';
comment on function app.conversa_marcada(uuid, citext, date, time) is 'A próxima conversa marcada de um e-mail com um apresentador (o 409 JA_TEM_CONVERSA).';
comment on function app.painel_do_apresentador(text) is 'O painel de quem apresenta, pelo hash da chave do link privado.';
