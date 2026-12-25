-- ============================================================
-- 0075 — O diretório de clínicas, o claim e o CRM (o `main` do antigo)
--
-- Depois do levantamento, o `main` ganhou (3e19717, bae5ae8, d84a0bf, e35e05a,
-- 937f503) um diretório das clínicas, estúdios e fisioterapeutas do Brasil
-- que ainda não usam o PerFisio, tirado de uma listagem pública do Google
-- Maps (23 mil fichas, importadas pelo comando `npm run
-- importar:clinicas-mapa`). A clínica se acha em /clinicas, pede o claim ("é a
-- minha clínica") e entra no cadastro com os dados preenchidos; ou marca uma
-- apresentação com quem ela escolher. O superadmin acompanha num funil (CRM).
--
-- O que muda em relação ao `main`:
-- - a ficha pública (`clinicas_mapa`) só tem o que a página mostra; o funil
--   e a anotação da equipe ficam em `clinicas_mapa_funil`, e os pedidos de
--   claim (o nome, o e-mail e o telefone de quem pediu) em
--   `clinicas_mapa_claims`, as duas só da plataforma: a RLS escolhe linhas,
--   não colunas, e o escopo público nunca alcança esses dados;
-- - cada pedido de claim tem o código dele (CLI-<26 base32>, 130 bits, em
--   hash e cifrado, como os códigos da P6), usado uma vez só: o segundo
--   pedido da mesma ficha não sobrescreve o primeiro nem recebe o código
--   dele, e o código usado (ou o de uma ficha já assumida) não abre mais nada;
-- - a ficha assumida tem a clínica (e só ela tem: a CHECK);
-- - a conversa marcada pela ficha fica ligada a ela (`demos.clinica_mapa_id`).
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- As fichas do diretório
-- ------------------------------------------------------------
create table clinicas_mapa (
  id            uuid primary key default gen_random_uuid(),
  -- a chave do Google: reimportar atualiza, não duplica
  place_id      text not null,
  -- /clinicas/<slug>: do nome e da cidade, único com -2, -3...; não muda na reimportação
  slug          citext not null,
  nome          text not null,
  tipo          text not null default 'clinica',
  categoria     text,
  endereco      text,
  rua           text,
  bairro        text,
  -- "Cidade/UF", como a listagem traz
  cidade        text,
  uf            text,
  -- só os 8 dígitos (o que veio torto fica nulo)
  cep           text,
  -- só os dígitos
  telefone      text,
  site          text,
  lat           numeric(10, 7),
  lng           numeric(10, 7),
  -- nova | claim_pendente (alguém pediu) | claimada (virou conta) | oculta (fora do diretório)
  status        text not null default 'nova',
  -- a clínica que assumiu a ficha (só a assumida tem)
  clinica_id    uuid references clinicas (id) on delete restrict,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint clinicas_mapa_place_id_key unique (place_id),
  constraint clinicas_mapa_slug_key unique (slug),
  constraint clinicas_mapa_place_id_check check (place_id ~ '^[A-Za-z0-9_-]{6,200}$'),
  constraint clinicas_mapa_slug_check check (slug::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  -- o nome e o resto do que a página mostra: sem < e > (R5), mesmo vindo da importação
  constraint clinicas_mapa_nome_check check (char_length(btrim(nome)) between 1 and 300 and nome !~ '[<>[:cntrl:]]'),
  constraint clinicas_mapa_tipo_check
    check (tipo in ('clinica', 'profissional', 'pilates', 'quiropraxia', 'osteopatia', 'outro')),
  constraint clinicas_mapa_categoria_check check (char_length(categoria) <= 120 and categoria !~ '[<>[:cntrl:]]'),
  constraint clinicas_mapa_endereco_check check (char_length(endereco) <= 400 and endereco !~ '[<>[:cntrl:]]'),
  constraint clinicas_mapa_rua_check check (char_length(rua) <= 300 and rua !~ '[<>[:cntrl:]]'),
  constraint clinicas_mapa_bairro_check check (char_length(bairro) <= 120 and bairro !~ '[<>[:cntrl:]]'),
  constraint clinicas_mapa_cidade_check
    check (cidade ~ '^[^/]+/[A-Z]{2}$' and char_length(cidade) <= 120 and cidade !~ '[<>[:cntrl:]]'),
  constraint clinicas_mapa_uf_check check (uf ~ '^[A-Z]{2}$'),
  constraint clinicas_mapa_cep_check check (cep ~ '^[0-9]{8}$'),
  constraint clinicas_mapa_telefone_check check (telefone ~ '^[0-9]{8,13}$'),
  -- vai para um href: só http e https, sem espaço nem o que fecha o atributo
  constraint clinicas_mapa_site_check
    check (site ~* '^https?://[^[:space:]<>"''`]+$' and char_length(site) <= 600),
  constraint clinicas_mapa_lat_check check (lat between -90 and 90),
  constraint clinicas_mapa_lng_check check (lng between -180 and 180),
  constraint clinicas_mapa_status_check check (status in ('nova', 'claim_pendente', 'claimada', 'oculta')),
  constraint clinicas_mapa_claimada_coerente check ((status = 'claimada') = (clinica_id is not null))
);
select app.instalar_triggers('clinicas_mapa');
-- O quadro público: a ordem (as assumidas por último, depois o nome) e os filtros
create index idx_clinicas_mapa_quadro on clinicas_mapa ((status = 'claimada'), nome) where status <> 'oculta';
create index idx_clinicas_mapa_cidade on clinicas_mapa (uf, cidade, nome) where status <> 'oculta';
create index idx_clinicas_mapa_status on clinicas_mapa (status, nome);
create index idx_clinicas_mapa_clinica on clinicas_mapa (clinica_id) where clinica_id is not null;

-- ------------------------------------------------------------
-- O funil do comercial (o CRM do superadmin)
--
-- Uma linha por ficha que saiu de "nova": o que a clínica faz sozinha a move
-- (o claim vai para contato, a conversa marcada para apresentação, o
-- cadastro para cliente); o resto, a equipe move e anota. Sem linha = nova.
-- ------------------------------------------------------------
create table clinicas_mapa_funil (
  clinica_mapa_id uuid primary key references clinicas_mapa (id) on delete restrict,
  funil           text not null default 'nova',
  -- quem do comercial cuida (a primeira conversa marcada já o põe)
  responsavel_id  uuid references apresentadores (id) on delete set null,
  obs             text,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now(),
  constraint clinicas_mapa_funil_funil_check
    check (funil in ('nova', 'contato', 'apresentacao', 'proposta', 'cliente', 'perdida')),
  constraint clinicas_mapa_funil_obs_check check (char_length(obs) <= 2000)
);
select app.instalar_triggers('clinicas_mapa_funil');
create index idx_clinicas_mapa_funil on clinicas_mapa_funil (funil, atualizado_em desc);
create index idx_clinicas_mapa_funil_responsavel on clinicas_mapa_funil (responsavel_id) where responsavel_id is not null;

-- ------------------------------------------------------------
-- Os pedidos de claim ("é a minha clínica")
-- ------------------------------------------------------------
create table clinicas_mapa_claims (
  id              uuid primary key default gen_random_uuid(),
  clinica_mapa_id uuid not null references clinicas_mapa (id) on delete restrict,
  -- CLI-<26 base32>: o SHA-256 do código canônico (a busca) e o cifrado (o superadmin decifra)
  codigo_hash     text not null,
  codigo_cifrado  text not null,
  -- quem pediu (vem de formulário anônimo e aparece no admin e no e-mail: sem < e >, R5)
  nome            text not null,
  email           citext not null,
  telefone        text not null,
  cargo           text,
  obs             text,
  -- o cadastro que usou o código, e a clínica que nasceu dele (uma vez só)
  usado_em        timestamptz,
  clinica_id      uuid references clinicas (id) on delete restrict,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now(),
  constraint clinicas_mapa_claims_codigo_hash_key unique (codigo_hash),
  constraint clinicas_mapa_claims_codigo_hash_check check (codigo_hash ~ '^[0-9a-f]{64}$'),
  constraint clinicas_mapa_claims_codigo_cifrado_check check (char_length(codigo_cifrado) between 10 and 300),
  constraint clinicas_mapa_claims_nome_check
    check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint clinicas_mapa_claims_email_check
    check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint clinicas_mapa_claims_telefone_check check (
    telefone ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(telefone, '[^0-9]', '', 'g')) between 10 and 13
  ),
  constraint clinicas_mapa_claims_cargo_check check (char_length(cargo) <= 120 and cargo !~ '[<>[:cntrl:]]'),
  constraint clinicas_mapa_claims_obs_check check (char_length(obs) <= 1000),
  constraint clinicas_mapa_claims_uso_coerente check ((usado_em is null) = (clinica_id is null))
);
select app.instalar_triggers('clinicas_mapa_claims');
create index idx_clinicas_mapa_claims_ficha on clinicas_mapa_claims (clinica_mapa_id, criado_em desc);

-- ------------------------------------------------------------
-- A conversa marcada a partir da ficha (e35e05a: a clínica escolhe com quem falar)
-- ------------------------------------------------------------
alter table demos add column clinica_mapa_id uuid references clinicas_mapa (id) on delete restrict;
create index idx_demos_clinica_mapa on demos (clinica_mapa_id, data desc, hora desc) where clinica_mapa_id is not null;

-- ------------------------------------------------------------
-- Funções
-- ------------------------------------------------------------

-- O pedido de claim pelo hash do código (GET /api/public/claim/:codigo, que
-- preenche o cadastro): só o pedido ainda não usado, de uma ficha que não foi
-- assumida nem saiu do diretório. Quem tem o código (130 bits) é quem pediu.
create function app.claim_do_codigo(p_hash text)
  returns table (
    claim_id uuid, clinica_mapa_id uuid, nome text, cidade text, telefone text, endereco text, site text,
    claim_nome text, claim_email text, claim_telefone text, status text
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select k.id, m.id, m.nome, m.cidade, m.telefone, m.endereco, m.site, k.nome, k.email::text, k.telefone, m.status
    from clinicas_mapa_claims k
    join clinicas_mapa m on m.id = k.clinica_mapa_id
   where k.codigo_hash = p_hash and k.usado_em is null and m.status in ('nova', 'claim_pendente')
$$;

-- O pedido de claim entrou (a rota pública): a ficha fica "claim pedido" e o
-- funil anda para contato (de nova ou perdida; o que já está adiante fica).
-- Só o escopo público (o pedido) e a plataforma.
create function app.registrar_claim(p_ficha uuid) returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if not coalesce(app.no_publico() or app.na_plataforma(), false) then
    raise exception 'app.registrar_claim: só o pedido público ou a plataforma' using errcode = '42501';
  end if;
  update clinicas_mapa set status = 'claim_pendente' where id = p_ficha and status = 'nova';
  insert into clinicas_mapa_funil (clinica_mapa_id, funil) values (p_ficha, 'contato')
    on conflict (clinica_mapa_id) do update set funil = 'contato'
     where clinicas_mapa_funil.funil in ('nova', 'perdida');
end
$$;

-- A conversa marcada a partir da ficha: o funil anda para apresentação (de
-- nova ou contato; cliente e perdida ficam, como no `main`) e a ficha ganha
-- quem vai apresentar, se ainda não tinha responsável.
create function app.registrar_conversa_da_ficha(p_ficha uuid, p_apresentador uuid) returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if not coalesce(app.no_publico() or app.na_plataforma(), false) then
    raise exception 'app.registrar_conversa_da_ficha: só o pedido público ou a plataforma' using errcode = '42501';
  end if;
  insert into clinicas_mapa_funil (clinica_mapa_id, funil, responsavel_id) values (p_ficha, 'apresentacao', p_apresentador)
    on conflict (clinica_mapa_id) do update
      set funil = case when clinicas_mapa_funil.funil in ('nova', 'contato') then 'apresentacao'
                       else clinicas_mapa_funil.funil end,
          responsavel_id = coalesce(clinicas_mapa_funil.responsavel_id, excluded.responsavel_id);
end
$$;

revoke all on function app.claim_do_codigo(text) from public;
revoke all on function app.registrar_claim(uuid) from public;
revoke all on function app.registrar_conversa_da_ficha(uuid, uuid) from public;
grant execute on function app.claim_do_codigo(text) to pf_app;
grant execute on function app.registrar_claim(uuid) to pf_app;
grant execute on function app.registrar_conversa_da_ficha(uuid, uuid) to pf_app;

-- ------------------------------------------------------------
-- RLS e GRANT
-- ------------------------------------------------------------

-- A ficha: o público lê as que não estão ocultas (todas as colunas são as da
-- página); só a plataforma (a importação, o admin, o cadastro) escreve
alter table clinicas_mapa enable row level security;
create policy publico on clinicas_mapa for select using (app.no_publico() and status <> 'oculta');
create policy plataforma on clinicas_mapa using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert on clinicas_mapa to pf_app;
grant update (
  nome, tipo, categoria, endereco, rua, bairro, cidade, uf, cep, telefone, site, lat, lng, status, clinica_id
) on clinicas_mapa to pf_app;

-- O funil: só a plataforma (o público anda nele pelas funções acima)
alter table clinicas_mapa_funil enable row level security;
create policy so_plataforma on clinicas_mapa_funil using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert on clinicas_mapa_funil to pf_app;
grant update (funil, responsavel_id, obs) on clinicas_mapa_funil to pf_app;

-- Os pedidos de claim: o público só insere o pedido novo (sem RETURNING); a
-- plataforma lê (o admin) e marca o uso (o cadastro)
alter table clinicas_mapa_claims enable row level security;
create policy insercao_publica on clinicas_mapa_claims for insert
  with check (app.no_publico() and usado_em is null and clinica_id is null);
create policy plataforma on clinicas_mapa_claims using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert on clinicas_mapa_claims to pf_app;
grant update (usado_em, clinica_id) on clinicas_mapa_claims to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table clinicas_mapa is 'O diretório das clínicas que ainda não usam o PerFisio (listagem pública do Google Maps), em /clinicas.';
comment on table clinicas_mapa_funil is 'O funil do comercial (o CRM do superadmin), uma linha por ficha que saiu de "nova".';
comment on table clinicas_mapa_claims is 'Os pedidos de claim ("é a minha clínica"), cada um com o próprio código, usado uma vez no cadastro.';
comment on column demos.clinica_mapa_id is 'A ficha do diretório de onde a conversa foi marcada (o CRM mostra).';
comment on function app.claim_do_codigo(text) is 'O pedido de claim ainda não usado, de ficha não assumida, pelo hash do código.';
comment on function app.registrar_claim(uuid) is 'O pedido de claim entrou: a ficha fica pendente e o funil anda para contato.';
comment on function app.registrar_conversa_da_ficha(uuid, uuid) is 'A conversa marcada pela ficha: o funil anda para apresentação, com o responsável.';
