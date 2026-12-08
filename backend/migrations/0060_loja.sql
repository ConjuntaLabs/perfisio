-- ============================================================
-- 0060 — A loja (docs/desenho.md, P6)
--
-- - `produtos`: o catálogo único da plataforma (não é por clínica). Só a
--   plataforma (o superadmin) escreve; qualquer escopo vê o produto ativo (a
--   política `vitrine`): a vitrine pública, o pedido do visitante e o da
--   clínica leem o preço do banco, nunca do navegador. Os produtos de teste
--   não nascem aqui: `npm run seed:loja` (fora da produção);
-- - `pedidos`: o pedido do visitante (sem clínica) ou de quem usa o sistema
--   (na clínica de quem compra, com o desconto de quem usa o PerFisio). O
--   código público (PED-…, 130 bits) fica só em hash e cifrado: a busca é
--   pelo hash (`app.pedido_do_codigo`), e o painel decifra. `valor_centavos`
--   é o que a Stripe tem de cobrar, conferido no webhook com a moeda e a
--   sessão (L2-4, L2-11);
-- - `pedido_itens`: o nome e o preço (já com o desconto) ficam na linha, e
--   apagar o produto só solta a referência.
--
-- O estoque continua só informativo: nada o baixa (decisão de negócio
-- pendente, docs/desenho.md, 10, item 19).
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Produtos
-- ------------------------------------------------------------
create table produtos (
  id             uuid primary key default gen_random_uuid(),
  slug           citext not null,
  nome           text not null,
  categoria      text not null default 'Geral',
  marca          text,
  resumo         text,
  descricao      text,
  -- as linhas da ficha técnica, em texto
  especificacoes jsonb not null default '[]',
  preco          numeric(10, 2) not null default 0,
  -- o "de" riscado da vitrine
  preco_de       numeric(10, 2),
  -- informativo: nada baixa o estoque (10, item 19)
  estoque        integer not null default 0,
  icone          text not null default 'caixa',
  cor            text not null default '#0DA189',
  destaque       boolean not null default false,
  ativo          boolean not null default true,
  -- os 34 de exemplo do `npm run seed:loja`
  teste          boolean not null default false,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now(),
  constraint produtos_slug_key unique (slug),
  constraint produtos_slug_check check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  constraint produtos_nome_check check (char_length(btrim(nome)) between 2 and 160 and nome !~ '[<>[:cntrl:]]'),
  constraint produtos_categoria_check
    check (char_length(btrim(categoria)) between 1 and 60 and categoria !~ '[<>[:cntrl:]]'),
  constraint produtos_marca_check check (char_length(marca) <= 80 and marca !~ '[<>[:cntrl:]]'),
  constraint produtos_resumo_check check (char_length(resumo) <= 300),
  constraint produtos_descricao_check check (char_length(descricao) <= 5000),
  constraint produtos_especificacoes_check
    check (jsonb_typeof(especificacoes) = 'array' and jsonb_array_length(especificacoes) <= 30),
  constraint produtos_preco_check check (preco between 0 and 9999999.99),
  constraint produtos_preco_de_check check (preco_de between 0 and 9999999.99),
  constraint produtos_estoque_check check (estoque between 0 and 1000000),
  -- o nome de um ícone de assets/img/icones.svg: vai para um href (#icone), nunca outra coisa
  constraint produtos_icone_check check (icone ~ '^[a-z0-9-]{1,40}$'),
  constraint produtos_cor_check check (cor ~ '^#[0-9A-Fa-f]{6}$')
);
select app.instalar_triggers('produtos');
create index idx_produtos_vitrine on produtos (categoria, nome) where ativo;

-- ------------------------------------------------------------
-- Pedidos
-- ------------------------------------------------------------
create table pedidos (
  id             uuid primary key default gen_random_uuid(),
  -- PED-<26 base32>: o hash para a busca, o cifrado para o painel
  codigo_hash    text not null,
  codigo_cifrado text not null,
  -- nulo = visitante
  clinica_id     uuid references clinicas (id) on delete restrict,
  usuario_id     uuid references usuarios (id) on delete set null,
  nome           text not null,
  email          citext not null,
  telefone       text not null,
  cep            text,
  endereco       text not null,
  cidade         text not null,
  obs            text,
  profissional   boolean not null default false,
  desconto_pct   numeric(5, 2) not null default 0,
  subtotal       numeric(10, 2) not null default 0,
  desconto       numeric(10, 2) not null default 0,
  frete          numeric(10, 2) not null default 0,
  total          numeric(10, 2) not null default 0,
  status         text not null default 'novo',
  -- o texto que o admin vê: 'stripe:cs_…', 'aguardando boleto/pix', 'não concluído'
  pagamento      text,
  stripe_sessao_id text,
  -- o que a Stripe deve cobrar: o total em centavos (conferido no webhook)
  valor_centavos integer not null,
  pago_em        timestamptz,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now(),
  constraint pedidos_codigo_hash_key unique (codigo_hash),
  constraint pedidos_id_clinica_id_key unique (id, clinica_id),
  constraint pedidos_stripe_sessao_id_key unique (stripe_sessao_id),
  constraint pedidos_codigo_hash_check check (codigo_hash ~ '^[0-9a-f]{64}$'),
  constraint pedidos_codigo_cifrado_check check (char_length(codigo_cifrado) between 10 and 300),
  -- o comprador vem de formulário anônimo e aparece no painel do admin: sem < e > (R5)
  constraint pedidos_nome_check check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint pedidos_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint pedidos_telefone_check check (
    telefone ~ '^[0-9 ()+.-]+$'
    and char_length(regexp_replace(telefone, '[^0-9]', '', 'g')) between 10 and 13
  ),
  constraint pedidos_cep_check check (cep ~ '^[0-9]{8}$'),
  constraint pedidos_endereco_check check (char_length(btrim(endereco)) between 8 and 300 and endereco !~ '[<>[:cntrl:]]'),
  constraint pedidos_cidade_check check (char_length(btrim(cidade)) between 2 and 120 and cidade !~ '[<>[:cntrl:]]'),
  constraint pedidos_obs_check check (char_length(obs) <= 500),
  constraint pedidos_desconto_pct_check check (desconto_pct between 0 and 100),
  constraint pedidos_valores_check check (
    subtotal between 0 and 99999999.99 and desconto between 0 and subtotal
    and frete between 0 and 99999999.99 and total between 0 and 99999999.99
  ),
  -- a Stripe cobra exatamente o total (o desconto por unidade já está nele)
  constraint pedidos_valor_centavos_check check (valor_centavos >= 0 and valor_centavos = round(total * 100)),
  constraint pedidos_status_check check (status in ('novo', 'pago', 'enviado', 'entregue', 'cancelado')),
  constraint pedidos_pagamento_check check (char_length(pagamento) <= 200),
  constraint pedidos_stripe_sessao_id_check
    check (stripe_sessao_id ~ '^cs_[A-Za-z0-9_]+$' and char_length(stripe_sessao_id) <= 255),
  -- o visitante não tem desconto nem conta
  constraint pedidos_visitante_check check (clinica_id is not null or (usuario_id is null and not profissional))
);
select app.instalar_triggers('pedidos');
create index idx_pedidos_clinica on pedidos (clinica_id, criado_em desc) where clinica_id is not null;
create index idx_pedidos_todos on pedidos (criado_em desc);

-- ------------------------------------------------------------
-- Itens do pedido
-- ------------------------------------------------------------
create table pedido_itens (
  id            uuid primary key default gen_random_uuid(),
  pedido_id     uuid not null references pedidos (id) on delete cascade,
  -- a mesma do pedido (a RLS da linha)
  clinica_id    uuid,
  produto_id    uuid references produtos (id) on delete set null,
  nome          text not null,
  qtd           integer not null,
  -- o preço da unidade, já com o desconto
  preco         numeric(10, 2) not null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  -- o item de um pedido de clínica é da mesma clínica (o visitante: os dois nulos)
  constraint pedido_itens_clinica_do_pedido_fkey foreign key (pedido_id, clinica_id)
    references pedidos (id, clinica_id) on delete cascade,
  constraint pedido_itens_nome_check check (char_length(btrim(nome)) between 2 and 160),
  constraint pedido_itens_qtd_check check (qtd between 1 and 99),
  constraint pedido_itens_preco_check check (preco between 0 and 9999999.99)
);
select app.instalar_triggers('pedido_itens');
create index idx_pedido_itens_pedido on pedido_itens (pedido_id);
create index idx_pedido_itens_produto on pedido_itens (produto_id) where produto_id is not null;

-- ------------------------------------------------------------
-- O pedido pelo código (a página /loja?pedido=): o que a tela lê, sem o id
-- nem o contato. Qualquer um com o código (130 bits, o hash é a prova).
-- ------------------------------------------------------------
create function app.pedido_do_codigo(p_hash text)
  returns table (
    nome text, cidade text, status text, profissional boolean, desconto_pct numeric, subtotal numeric,
    desconto numeric, frete numeric, total numeric, criado_em timestamptz, itens jsonb
  )
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select p.nome, p.cidade, p.status, p.profissional, p.desconto_pct, p.subtotal, p.desconto, p.frete, p.total,
         p.criado_em,
         coalesce((
           select jsonb_agg(jsonb_build_object('nome', i.nome, 'qtd', i.qtd, 'preco', i.preco::float8)
                            order by i.nome, i.id)
             from pedido_itens i where i.pedido_id = p.id
         ), '[]'::jsonb)
    from pedidos p
   where p.codigo_hash = p_hash
$$;
revoke all on function app.pedido_do_codigo(text) from public;
grant execute on function app.pedido_do_codigo(text) to pf_app;

-- ------------------------------------------------------------
-- RLS e GRANT
-- ------------------------------------------------------------
alter table produtos enable row level security;
-- a vitrine: o produto ativo, em qualquer escopo (a tela, o pedido)
create policy vitrine on produtos for select using (ativo);
create policy plataforma on produtos using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert, update, delete on produtos to pf_app;

-- O pedido de quem está logado grava na clínica de quem compra (a fronteira);
-- o do visitante, no escopo público, sem clínica, sem conta e novo (e sem
-- RETURNING: o público não lê pedido nenhum, nem o que acabou de gravar).
alter table pedidos enable row level security;
create policy fronteira on pedidos using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy insercao_publica on pedidos for insert
  with check (app.no_publico() and clinica_id is null and usuario_id is null and status = 'novo');
create policy plataforma on pedidos using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert on pedidos to pf_app;
grant update (status, pagamento, stripe_sessao_id, pago_em) on pedidos to pf_app;

alter table pedido_itens enable row level security;
create policy fronteira on pedido_itens
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
create policy insercao_publica on pedido_itens for insert with check (app.no_publico() and clinica_id is null);
create policy plataforma on pedido_itens using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert on pedido_itens to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table produtos is 'O catálogo da loja (global). Só a plataforma escreve; o produto ativo aparece em qualquer escopo.';
comment on table pedidos is 'Os pedidos da loja: do visitante (sem clínica) ou da clínica de quem compra. O código fica só em hash e cifrado.';
comment on table pedido_itens is 'Os itens do pedido, com o nome e o preço (já com o desconto) do momento da compra.';
comment on function app.pedido_do_codigo(text) is 'O pedido pelo hash do código público (a página /loja?pedido=).';
