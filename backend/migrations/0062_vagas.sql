-- ============================================================
-- 0062 — Vagas (docs/desenho.md, P6)
--
-- A clínica publica a oportunidade (dela ou de um parceiro) e recebe as
-- candidaturas no painel. Quem se candidata não precisa de conta: acompanha
-- pelo código (VAG-…, 130 bits, em hash e cifrado).
--
-- - `vagas`: os enums do antigo (S:3304) viram CHECK; o link externo só
--   https e o contato num formato válido (L2-8). O quadro público mostra a
--   vaga publicada, de clínica no ar e dentro do prazo, pelo dia de hoje em
--   São Paulo: é a única regra de data feita no banco, e só filtra linha
--   pública (docs/desenho.md, 2.3);
-- - `candidaturas`: a ficha do candidato não é mais FK (seria de outra
--   clínica: L2-12); fica o link que ele disse (`perfil_url`) e, só quando o
--   link é de um host nosso e aponta um perfil público, o username
--   (`perfil_slug`). Uma candidatura por e-mail por vaga, para sempre.
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Vagas
-- ------------------------------------------------------------
create table vagas (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null references clinicas (id) on delete restrict,
  slug             citext not null,
  titulo           text not null,
  tipo             text not null default 'clt',
  resumo           text,
  descricao        text,
  requisitos       text,
  beneficios       text,
  especialidade    text,
  modalidade       text not null default 'presencial',
  local            text,
  cidade           text,
  bairro           text,
  jornada          text,
  salario_min      numeric(10, 2),
  salario_max      numeric(10, 2),
  salario_periodo  text not null default 'mes',
  salario_combinar boolean not null default false,
  posicoes         integer not null default 1,
  empresa          text,
  contato_email    citext,
  contato_whatsapp text,
  link_externo     text,
  expira_em        date,
  publicado        boolean not null default false,
  aberta           boolean not null default true,
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now(),
  constraint vagas_clinica_id_id_key unique (clinica_id, id),
  constraint vagas_slug_key unique (slug),
  constraint vagas_slug_check check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  -- o título e os campos curtos aparecem no quadro público: sem < e > (R5)
  constraint vagas_titulo_check check (char_length(btrim(titulo)) between 4 and 140 and titulo !~ '[<>[:cntrl:]]'),
  constraint vagas_tipo_check check (tipo in ('clt', 'pj', 'freela', 'plantao', 'estagio', 'temporario', 'voluntario')),
  constraint vagas_resumo_check check (char_length(resumo) <= 300),
  constraint vagas_descricao_check check (char_length(descricao) <= 10000),
  constraint vagas_requisitos_check check (char_length(requisitos) <= 5000),
  constraint vagas_beneficios_check check (char_length(beneficios) <= 5000),
  constraint vagas_especialidade_check check (char_length(especialidade) <= 120 and especialidade !~ '[<>[:cntrl:]]'),
  constraint vagas_modalidade_check check (modalidade in ('presencial', 'domiciliar', 'hibrido', 'online')),
  constraint vagas_local_check check (char_length(local) <= 120 and local !~ '[<>[:cntrl:]]'),
  constraint vagas_cidade_check check (char_length(cidade) <= 120 and cidade !~ '[<>[:cntrl:]]'),
  constraint vagas_bairro_check check (char_length(bairro) <= 120 and bairro !~ '[<>[:cntrl:]]'),
  constraint vagas_jornada_check check (char_length(jornada) <= 120 and jornada !~ '[<>[:cntrl:]]'),
  constraint vagas_salario_check check (
    (salario_min is null or salario_min between 0 and 9999999.99)
    and (salario_max is null or salario_max between 0 and 9999999.99)
    and (salario_max is null or salario_min is null or salario_max >= salario_min)
  ),
  constraint vagas_salario_periodo_check check (salario_periodo in ('hora', 'plantao', 'dia', 'mes', 'atendimento')),
  constraint vagas_posicoes_check check (posicoes between 1 and 1000),
  constraint vagas_empresa_check check (char_length(empresa) <= 120 and empresa !~ '[<>[:cntrl:]]'),
  constraint vagas_contato_email_check
    check (char_length(contato_email) <= 254 and contato_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint vagas_contato_whatsapp_check check (
    contato_whatsapp ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(contato_whatsapp, '[^0-9]', '', 'g')) between 10 and 13
  ),
  -- só https (L2-8): javascript: e data: nunca chegam ao href
  constraint vagas_link_externo_check check (link_externo ~ '^https://[^[:space:]<>"]+$' and char_length(link_externo) <= 500)
);
select app.instalar_triggers('vagas');
create index idx_vagas_clinica on vagas (clinica_id, criado_em desc);
create index idx_vagas_publicadas on vagas (criado_em desc) where publicado;

-- ------------------------------------------------------------
-- Candidaturas
-- ------------------------------------------------------------
create table candidaturas (
  id             uuid primary key default gen_random_uuid(),
  clinica_id     uuid not null,
  vaga_id        uuid not null,
  -- o candidato logado na conta do PerFisio (opcional)
  conta_id       uuid references contas (id) on delete set null,
  -- VAG-<26 base32>: o hash para a busca, o cifrado para o painel
  codigo_hash    text not null,
  codigo_cifrado text not null,
  nome           text not null,
  email          citext not null,
  telefone       text not null,
  crefito        text,
  cidade         text,
  -- o link que o candidato disse (http ou https)
  perfil_url     text,
  -- o username do perfil público, só quando o link é de um host nosso (no JSON: fisio_slug)
  perfil_slug    citext,
  mensagem       text,
  status         text not null default 'nova',
  visto_em       timestamptz,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now(),
  constraint candidaturas_clinica_id_id_key unique (clinica_id, id),
  constraint candidaturas_codigo_hash_key unique (codigo_hash),
  -- uma candidatura por e-mail por vaga, para sempre (a recusada também)
  constraint candidaturas_vaga_id_email_key unique (vaga_id, email),
  constraint candidaturas_vaga_da_clinica_fkey foreign key (clinica_id, vaga_id) references vagas (clinica_id, id),
  constraint candidaturas_codigo_hash_check check (codigo_hash ~ '^[0-9a-f]{64}$'),
  constraint candidaturas_codigo_cifrado_check check (char_length(codigo_cifrado) between 10 and 300),
  -- vem de formulário anônimo e aparece no painel: sem < e > (R5)
  constraint candidaturas_nome_check check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint candidaturas_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint candidaturas_telefone_check check (
    telefone ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(telefone, '[^0-9]', '', 'g')) between 10 and 13
  ),
  constraint candidaturas_crefito_check check (char_length(crefito) <= 30 and crefito !~ '[<>[:cntrl:]]'),
  constraint candidaturas_cidade_check check (char_length(cidade) <= 120 and cidade !~ '[<>[:cntrl:]]'),
  -- só http e https (L2-8): javascript: e data: nunca chegam ao href do painel
  constraint candidaturas_perfil_url_check check (perfil_url ~ '^https?://[^[:space:]<>"]+$' and char_length(perfil_url) <= 500),
  constraint candidaturas_perfil_slug_check check (perfil_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(perfil_slug) <= 40),
  constraint candidaturas_mensagem_check check (char_length(mensagem) <= 2000),
  constraint candidaturas_status_check check (status in ('nova', 'triagem', 'entrevista', 'aprovada', 'recusada'))
);
select app.instalar_triggers('candidaturas');
create index idx_candidaturas_vaga on candidaturas (vaga_id, criado_em desc);
create index idx_candidaturas_clinica on candidaturas (clinica_id, vaga_id, status);
create index idx_candidaturas_conta on candidaturas (conta_id) where conta_id is not null;
create index idx_candidaturas_email on candidaturas (email);

-- ------------------------------------------------------------
-- Funções
-- ------------------------------------------------------------

-- A candidatura pelo código (a página /candidatura/<código>): o que a tela
-- lê (= antigo, L2 §2.3). Qualquer um com o código (o hash é a prova).
create function app.candidatura_do_codigo(p_hash text)
  returns table (
    nome text, email text, telefone text, crefito text, cidade text, mensagem text, status text,
    criado_em timestamptz, titulo text, slug text, tipo text, modalidade text, vaga_cidade text, local text,
    empresa text, aberta boolean, publicado boolean, clinica_nome text
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select k.nome, k.email::text, k.telefone, k.crefito, k.cidade, k.mensagem, k.status, k.criado_em,
         v.titulo, v.slug::text, v.tipo, v.modalidade, v.cidade, v.local, v.empresa, v.aberta, v.publicado, c.nome
    from candidaturas k
    join vagas v on v.id = k.vaga_id
    join clinicas c on c.id = v.clinica_id
   where k.codigo_hash = p_hash
$$;

-- As candidaturas da conta que chama (GET /api/conta/candidaturas): as
-- ligadas à conta e, só com o e-mail dela verificado, as feitas com aquele
-- e-mail (L2-6).
create function app.candidaturas_da_conta()
  returns table (
    codigo_cifrado text, status text, criado_em timestamptz, titulo text, slug text, tipo text, cidade text,
    empresa text, clinica_nome text
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select k.codigo_cifrado, k.status, k.criado_em, v.titulo, v.slug::text, v.tipo, v.cidade, v.empresa, c.nome
    from candidaturas k
    join vagas v on v.id = k.vaga_id
    join clinicas c on c.id = v.clinica_id
    join contas a on a.id = app.conta_atual()
   where k.conta_id = a.id or (a.email_verificado_em is not null and k.email = a.email)
   order by k.criado_em desc
   limit 500
$$;

revoke all on function app.candidatura_do_codigo(text) from public;
revoke all on function app.candidaturas_da_conta() from public;
grant execute on function app.candidatura_do_codigo(text) to pf_app;
grant execute on function app.candidaturas_da_conta() to pf_app;

-- ------------------------------------------------------------
-- RLS e GRANT
-- ------------------------------------------------------------
alter table vagas enable row level security;
create policy fronteira on vagas using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
-- O quadro público: publicada, de clínica no ar, dentro do prazo pelo dia de São Paulo
create policy publico on vagas for select
  using (
    app.no_publico() and publicado and app.clinica_no_ar(clinica_id)
    and (expira_em is null or expira_em >= (now() at time zone 'America/Sao_Paulo')::date)
  );
grant select, insert, update, delete on vagas to pf_app;

-- A candidatura pública grava sob a fronteira da clínica da vaga (o serviço a
-- põe no contexto). Não se apaga: a vaga com candidatura não se exclui.
alter table candidaturas enable row level security;
create policy fronteira on candidaturas
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert on candidaturas to pf_app;
grant update (status, visto_em) on candidaturas to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table vagas is 'As vagas da clínica. O quadro público mostra a publicada, de clínica no ar, dentro do prazo (dia de São Paulo).';
comment on table candidaturas is 'As candidaturas às vagas. O código público fica só em hash e cifrado; perfil_slug só de link de host nosso.';
comment on function app.candidatura_do_codigo(text) is 'A candidatura pelo hash do código público (a página /candidatura/<código>).';
comment on function app.candidaturas_da_conta() is 'As candidaturas da conta que chama (pelo e-mail só com ele verificado).';
