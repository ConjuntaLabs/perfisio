-- ============================================================
-- 0061 — Cursos (docs/desenho.md, P6)
--
-- O add-on de cursos da clínica (clinicas.plano_cursos): ela cria o curso com
-- os encontros, publica no diretório, vende online e faz a chamada; o aluno se
-- inscreve, paga e diz se vai a cada encontro pelo código da inscrição.
--
-- - `cursos`: o instrutor é uma ficha da mesma clínica (FK composta, L2-12).
--   O público lê o curso publicado de clínica no ar com o plano (`publico`);
-- - `curso_links`: o link da aula online, numa tabela sem política pública:
--   nenhuma leitura pública o alcança (L2-3). O aluno o recebe só pela
--   inscrição confirmada (`app.inscricao_do_codigo`);
-- - `curso_encontros`: as datas; apagar o encontro apaga as presenças dele;
-- - `inscricoes`: o código público (CUR-…, 130 bits) em hash e cifrado. A
--   vaga do curso conta as confirmadas e as pendentes com a vaga ainda segura
--   (`segura_vaga_ate`: 1 h do Checkout; com boleto ou Pix emitido, até o
--   vencimento + 1 dia). A pendente vencida é cancelada pela rotina
--   `inscricoes-pendentes` e libera a vaga (L2-9, L2-10). Um e-mail por curso
--   entre as não canceladas;
-- - `presencas`: as FKs prendem o encontro e a inscrição ao mesmo curso (a
--   chamada não aceita inscrição de outro curso: L2-12).
--
-- Toda FK para outra tabela de clínica é composta com `clinica_id` (R6).
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Cursos
-- ------------------------------------------------------------
create table cursos (
  id                 uuid primary key default gen_random_uuid(),
  clinica_id         uuid not null references clinicas (id) on delete restrict,
  -- o instrutor: uma ficha desta clínica
  fisio_id           uuid,
  slug               citext not null,
  titulo             text not null,
  resumo             text,
  descricao          text,
  -- para quem é
  publico            text,
  carga_horaria      text,
  modalidade         text not null default 'presencial',
  local              text,
  cidade             text,
  preco              numeric(10, 2) not null default 0,
  -- 0 = sem limite
  vagas              integer not null default 0,
  cor                text not null default '#0DA189',
  icone              text not null default 'ideia',
  publicado          boolean not null default false,
  inscricoes_abertas boolean not null default true,
  criado_em          timestamptz not null default now(),
  atualizado_em      timestamptz not null default now(),
  constraint cursos_clinica_id_id_key unique (clinica_id, id),
  constraint cursos_slug_key unique (slug),
  constraint cursos_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id) references fisios (clinica_id, id),
  constraint cursos_slug_check check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  -- o título aparece no diretório e nas páginas públicas: sem < e > (R5)
  constraint cursos_titulo_check check (char_length(btrim(titulo)) between 4 and 140 and titulo !~ '[<>[:cntrl:]]'),
  constraint cursos_resumo_check check (char_length(resumo) <= 300),
  constraint cursos_descricao_check check (char_length(descricao) <= 10000),
  constraint cursos_publico_check check (char_length(publico) <= 300),
  constraint cursos_carga_horaria_check check (char_length(carga_horaria) <= 60 and carga_horaria !~ '[<>[:cntrl:]]'),
  constraint cursos_modalidade_check check (modalidade in ('online', 'presencial')),
  constraint cursos_local_check check (char_length(local) <= 200 and local !~ '[<>[:cntrl:]]'),
  constraint cursos_cidade_check check (char_length(cidade) <= 120 and cidade !~ '[<>[:cntrl:]]'),
  constraint cursos_preco_check check (preco between 0 and 9999999.99),
  constraint cursos_vagas_check check (vagas between 0 and 100000),
  constraint cursos_cor_check check (cor ~ '^#[0-9A-Fa-f]{6}$'),
  -- o nome de um ícone de assets/img/icones.svg: vai para um href (#icone), nunca outra coisa
  constraint cursos_icone_check check (icone ~ '^[a-z0-9-]{1,40}$')
);
select app.instalar_triggers('cursos');
create index idx_cursos_clinica on cursos (clinica_id, criado_em desc);
create index idx_cursos_publicados on cursos (criado_em desc) where publicado;
create index idx_cursos_ficha on cursos (clinica_id, fisio_id) where fisio_id is not null;

-- ------------------------------------------------------------
-- O link da aula online, longe de toda leitura pública (L2-3)
-- ------------------------------------------------------------
create table curso_links (
  curso_id      uuid primary key,
  clinica_id    uuid not null,
  link_online   text not null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint curso_links_curso_da_clinica_fkey foreign key (clinica_id, curso_id)
    references cursos (clinica_id, id) on delete cascade,
  -- só https (L2-8): javascript: e data: nunca chegam ao href
  constraint curso_links_link_online_check check (link_online ~ '^https://[^[:space:]<>"]+$' and char_length(link_online) <= 500)
);
select app.instalar_triggers('curso_links');

-- ------------------------------------------------------------
-- Encontros
-- ------------------------------------------------------------
create table curso_encontros (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null,
  curso_id      uuid not null,
  titulo        text,
  data          date not null,
  inicio        time,
  fim           time,
  ordem         integer not null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  -- o alvo da FK de presencas (o encontro do mesmo curso)
  constraint curso_encontros_curso_id_id_key unique (curso_id, id),
  constraint curso_encontros_curso_da_clinica_fkey foreign key (clinica_id, curso_id)
    references cursos (clinica_id, id) on delete cascade,
  constraint curso_encontros_titulo_check check (char_length(titulo) <= 120 and titulo !~ '[<>[:cntrl:]]'),
  constraint curso_encontros_horario_check check (fim is null or inicio is null or fim > inicio),
  constraint curso_encontros_ordem_check check (ordem between 1 and 60)
);
select app.instalar_triggers('curso_encontros');
create index idx_curso_encontros_curso on curso_encontros (curso_id, data, ordem);
create index idx_curso_encontros_clinica on curso_encontros (clinica_id, curso_id);

-- ------------------------------------------------------------
-- Inscrições
-- ------------------------------------------------------------
create table inscricoes (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null,
  curso_id         uuid not null,
  -- o aluno logado na conta do PerFisio (opcional)
  conta_id         uuid references contas (id) on delete set null,
  -- CUR-<26 base32>: o hash para a busca, o cifrado para o painel
  codigo_hash      text not null,
  codigo_cifrado   text not null,
  nome             text not null,
  email            citext not null,
  telefone         text not null,
  crefito          text,
  obs              text,
  -- o preço do curso no momento da inscrição
  valor            numeric(10, 2) not null default 0,
  status           text not null default 'pendente',
  pagamento        text,
  stripe_sessao_id text,
  -- o que a Stripe deve cobrar (conferido no webhook, L2-4)
  valor_centavos   integer,
  -- a pendente paga segura a vaga até aqui; sem isto (sem Checkout), espera a clínica confirmar sem ocupar vaga
  segura_vaga_ate  timestamptz,
  confirmada_em    timestamptz,
  cancelada_em     timestamptz,
  cancelada_motivo text,
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now(),
  constraint inscricoes_clinica_id_id_key unique (clinica_id, id),
  -- o alvo da FK de presencas (a inscrição do mesmo curso)
  constraint inscricoes_curso_id_id_key unique (curso_id, id),
  constraint inscricoes_codigo_hash_key unique (codigo_hash),
  constraint inscricoes_stripe_sessao_id_key unique (stripe_sessao_id),
  constraint inscricoes_curso_da_clinica_fkey foreign key (clinica_id, curso_id) references cursos (clinica_id, id),
  constraint inscricoes_codigo_hash_check check (codigo_hash ~ '^[0-9a-f]{64}$'),
  constraint inscricoes_codigo_cifrado_check check (char_length(codigo_cifrado) between 10 and 300),
  -- vem de formulário anônimo e aparece no painel: sem < e > (R5)
  constraint inscricoes_nome_check check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint inscricoes_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint inscricoes_telefone_check check (
    telefone ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(telefone, '[^0-9]', '', 'g')) between 10 and 13
  ),
  constraint inscricoes_crefito_check check (char_length(crefito) <= 30 and crefito !~ '[<>[:cntrl:]]'),
  constraint inscricoes_obs_check check (char_length(obs) <= 500),
  constraint inscricoes_valor_check check (valor between 0 and 9999999.99),
  constraint inscricoes_status_check check (status in ('pendente', 'confirmada', 'cancelada')),
  constraint inscricoes_pagamento_check check (char_length(pagamento) <= 200),
  constraint inscricoes_stripe_sessao_id_check
    check (stripe_sessao_id ~ '^cs_[A-Za-z0-9_]+$' and char_length(stripe_sessao_id) <= 255),
  constraint inscricoes_valor_centavos_check check (valor_centavos >= 0),
  -- só a pendente segura vaga; só a cancelada tem motivo
  constraint inscricoes_vaga_segura_check check (segura_vaga_ate is null or status = 'pendente'),
  constraint inscricoes_cancelada_motivo_check check (
    cancelada_motivo is null
    or (cancelada_motivo in ('clinica', 'pagamento_nao_concluido', 'pagamento_expirado', 'aluno')
        and status = 'cancelada')
  )
);
select app.instalar_triggers('inscricoes');
-- Um e-mail por curso entre as não canceladas (a corrida que o serviço não pegou dá 409 JA_INSCRITO)
create unique index inscricoes_um_email_por_curso on inscricoes (curso_id, email) where status <> 'cancelada';
create index idx_inscricoes_curso on inscricoes (clinica_id, curso_id, status);
create index idx_inscricoes_vencendo on inscricoes (segura_vaga_ate) where status = 'pendente';
create index idx_inscricoes_conta on inscricoes (conta_id) where conta_id is not null;
create index idx_inscricoes_email on inscricoes (email);

-- ------------------------------------------------------------
-- Presenças: o aluno diz se vai (confirmada); a clínica faz a chamada (presente)
-- ------------------------------------------------------------
create table presencas (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null,
  curso_id      uuid not null,
  encontro_id   uuid not null,
  inscricao_id  uuid not null,
  confirmada    boolean,
  presente      boolean,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint presencas_encontro_id_inscricao_id_key unique (encontro_id, inscricao_id),
  constraint presencas_curso_da_clinica_fkey foreign key (clinica_id, curso_id)
    references cursos (clinica_id, id) on delete cascade,
  -- o encontro e a inscrição são do mesmo curso (L2-12)
  constraint presencas_encontro_do_curso_fkey foreign key (curso_id, encontro_id)
    references curso_encontros (curso_id, id) on delete cascade,
  constraint presencas_inscricao_do_curso_fkey foreign key (curso_id, inscricao_id)
    references inscricoes (curso_id, id) on delete cascade
);
select app.instalar_triggers('presencas');
create index idx_presencas_inscricao on presencas (inscricao_id);
create index idx_presencas_curso on presencas (clinica_id, curso_id);

-- ------------------------------------------------------------
-- Funções
-- ------------------------------------------------------------

-- O curso está no diretório: publicado, de clínica no ar e com o plano de
-- cursos. Comum, sem definer: lê pelas políticas de quem chama.
create function app.curso_no_diretorio(p_publicado boolean, p_clinica uuid) returns boolean
  language sql stable parallel safe
  as $$
  select coalesce(p_publicado and exists (
    select 1 from clinicas c where c.id = p_clinica and c.ativa and c.excluida_em is null and c.plano_cursos
  ), false)
$$;

-- As vagas ocupadas de um curso: as confirmadas e as pendentes com a vaga
-- ainda segura em `p_agora` (o relógio da API). Do curso do diretório para
-- qualquer um (a página pública mostra as vagas restantes), e da clínica
-- ativa ou da plataforma para os outros; senão, nulo. Nunca quem são.
create function app.vagas_ocupadas(p_curso uuid, p_agora timestamptz) returns integer
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select case
    when exists (
      select 1 from cursos c join clinicas cl on cl.id = c.clinica_id
       where c.id = p_curso
         and (app.na_fronteira(c.clinica_id)
              or (c.publicado and cl.ativa and cl.excluida_em is null and cl.plano_cursos))
    )
    then (
      select count(*)::integer from inscricoes i
       where i.curso_id = p_curso
         and (i.status = 'confirmada' or (i.status = 'pendente' and i.segura_vaga_ate > p_agora))
    )
  end
$$;

-- O instrutor do curso do diretório: o nome e a especialidade sempre (a
-- clínica o escolheu para a página do curso); o username e a foto só quando
-- o perfil dele é público (senão o link e a foto não abririam). Fora do
-- diretório, nada.
create function app.instrutor_do_curso(p_curso uuid)
  returns table (fisio_id uuid, nome text, esp text, slug text, tem_foto boolean)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select f.id, f.nome, f.esp,
         case when f.publico and f.ativo and f.excluido_em is null then f.slug end,
         (f.publico and f.ativo and f.excluido_em is null and f.foto_chave is not null)
    from cursos c
    join clinicas cl on cl.id = c.clinica_id
    join fisios f on f.clinica_id = c.clinica_id and f.id = c.fisio_id
   where c.id = p_curso and c.publicado and cl.ativa and cl.excluida_em is null and cl.plano_cursos
$$;

-- A inscrição pelo código (a página /inscricao/<código>): o que a tela lê,
-- e os ids que a presença usa por dentro (o serviço não os devolve). O link
-- da aula online só com a inscrição confirmada de curso online (L2-3).
create function app.inscricao_do_codigo(p_hash text)
  returns table (
    id uuid, clinica_id uuid, curso_id uuid, nome text, email text, status text, valor numeric,
    criado_em timestamptz, titulo text, slug text, resumo text, modalidade text, local text, cidade text,
    link_online text, cor text, icone text, carga_horaria text, clinica_nome text, fisio_nome text,
    encontros jsonb, presencas jsonb
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select i.id, i.clinica_id, i.curso_id, i.nome, i.email::text, i.status, i.valor, i.criado_em,
         c.titulo, c.slug::text, c.resumo, c.modalidade, c.local, c.cidade,
         case when i.status = 'confirmada' and c.modalidade = 'online' then l.link_online end,
         c.cor, c.icone, c.carga_horaria, cl.nome, f.nome,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'id', e.id, 'titulo', e.titulo, 'data', to_char(e.data, 'YYYY-MM-DD'),
                    'inicio', to_char(e.inicio, 'HH24:MI'), 'fim', to_char(e.fim, 'HH24:MI'), 'ordem', e.ordem)
                  order by e.data, e.ordem)
             from curso_encontros e where e.curso_id = c.id
         ), '[]'::jsonb),
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'encontro_id', p.encontro_id, 'confirmada', p.confirmada, 'presente', p.presente)
                  order by p.encontro_id)
             from presencas p where p.inscricao_id = i.id
         ), '[]'::jsonb)
    from inscricoes i
    join cursos c on c.id = i.curso_id
    join clinicas cl on cl.id = c.clinica_id
    left join curso_links l on l.curso_id = c.id
    left join fisios f on f.clinica_id = c.clinica_id and f.id = c.fisio_id
   where i.codigo_hash = p_hash
$$;

-- Os cursos da conta que chama (GET /api/conta/cursos): as inscrições ligadas
-- à conta e, só com o e-mail dela verificado, as feitas com aquele e-mail
-- (L2-6: a conta sem verificação não alcança a inscrição de outra pessoa).
create function app.cursos_da_conta()
  returns table (
    codigo_cifrado text, status text, valor numeric, criado_em timestamptz, titulo text, slug text,
    modalidade text, cidade text, cor text, icone text, clinica_nome text, comeca date
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select i.codigo_cifrado, i.status, i.valor, i.criado_em, c.titulo, c.slug::text, c.modalidade, c.cidade,
         c.cor, c.icone, cl.nome,
         (select min(e.data) from curso_encontros e where e.curso_id = c.id)
    from inscricoes i
    join cursos c on c.id = i.curso_id
    join clinicas cl on cl.id = c.clinica_id
    join contas k on k.id = app.conta_atual()
   where i.conta_id = k.id or (k.email_verificado_em is not null and i.email = k.email)
   order by i.criado_em desc
   limit 500
$$;

revoke all on function app.vagas_ocupadas(uuid, timestamptz) from public;
revoke all on function app.instrutor_do_curso(uuid) from public;
revoke all on function app.inscricao_do_codigo(text) from public;
revoke all on function app.cursos_da_conta() from public;
grant execute on function app.curso_no_diretorio(boolean, uuid) to pf_app;
grant execute on function app.vagas_ocupadas(uuid, timestamptz) to pf_app;
grant execute on function app.instrutor_do_curso(uuid) to pf_app;
grant execute on function app.inscricao_do_codigo(text) to pf_app;
grant execute on function app.cursos_da_conta() to pf_app;

-- ------------------------------------------------------------
-- RLS e GRANT
-- ------------------------------------------------------------
alter table cursos enable row level security;
create policy fronteira on cursos using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy publico on cursos for select using (app.no_publico() and app.curso_no_diretorio(publicado, clinica_id));
grant select, insert, update, delete on cursos to pf_app;

-- Sem política pública (L2-3)
alter table curso_links enable row level security;
create policy fronteira on curso_links
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert, update, delete on curso_links to pf_app;

alter table curso_encontros enable row level security;
create policy fronteira on curso_encontros
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy publico on curso_encontros for select
  using (app.no_publico() and exists (
    select 1 from cursos c
     where c.clinica_id = curso_encontros.clinica_id and c.id = curso_encontros.curso_id
       and app.curso_no_diretorio(c.publicado, c.clinica_id)
  ));
grant select, insert, update, delete on curso_encontros to pf_app;

-- A inscrição pública grava sob a fronteira da clínica do curso (o serviço a
-- põe no contexto). Não se apaga: o curso com inscrição não se exclui.
alter table inscricoes enable row level security;
create policy fronteira on inscricoes
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert on inscricoes to pf_app;
grant update (
  status, pagamento, stripe_sessao_id, valor_centavos, segura_vaga_ate, confirmada_em, cancelada_em, cancelada_motivo
) on inscricoes to pf_app;

alter table presencas enable row level security;
create policy fronteira on presencas
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert on presencas to pf_app;
grant update (confirmada, presente) on presencas to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table cursos is 'Os cursos da clínica (add-on de cursos). O link da aula online fica em curso_links.';
comment on table curso_links is 'O link da aula online, sem política pública: só a inscrição confirmada o recebe (L2-3).';
comment on table curso_encontros is 'Os encontros (datas) de cada curso.';
comment on table inscricoes is 'As inscrições nos cursos. O código público fica só em hash e cifrado; a pendente paga segura a vaga até segura_vaga_ate.';
comment on table presencas is 'A presença por encontro: o aluno diz se vai (confirmada) e a clínica faz a chamada (presente).';
comment on function app.vagas_ocupadas(uuid, timestamptz) is 'As vagas ocupadas do curso (confirmadas e pendentes com a vaga segura), sem dizer quem.';
comment on function app.instrutor_do_curso(uuid) is 'O instrutor do curso do diretório; o username e a foto só do perfil público.';
comment on function app.inscricao_do_codigo(text) is 'A inscrição pelo hash do código público; o link online só da confirmada.';
comment on function app.cursos_da_conta() is 'As inscrições da conta que chama (pelo e-mail só com ele verificado).';
