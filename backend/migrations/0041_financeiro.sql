-- ============================================================
-- 0041 — Financeiro (docs/desenho.md, P4)
--
-- As contas a receber (`pagamentos`), os convênios (`convenios`) e as contas
-- a pagar (`despesas`). Os relatórios continuam calculados no navegador a
-- partir dessas listas (L1 §4.6); as comissões são calculadas pela API a
-- partir das sessões realizadas, sem tabela própria.
--
-- - `pagamentos.pacote_id`: o pacote vendido (opcional). Com ele e o
--   `creditar`, a API credita as sessões no paciente na mesma transação (a
--   venda atômica do R15);
-- - `despesas.origem`: 'comissao_gerada' é a despesa que a geração das
--   comissões criou; uma por profissional e competência, pelo índice único
--   (gerar duas vezes ao mesmo tempo cria uma vez só: R15, R16).
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Pagamentos (contas a receber)
-- ------------------------------------------------------------
create table pagamentos (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  paciente_id   uuid,
  descricao     text,
  forma         text,
  vencimento    date,
  valor         numeric(12, 2) not null default 0,
  status        text not null default 'aberto',
  -- o pacote vendido; apagar o pacote não apaga a cobrança
  pacote_id     uuid,
  criado_por    uuid default app.usuario_staff_atual() references usuarios (id) on delete set null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint pagamentos_clinica_id_id_key unique (clinica_id, id),
  constraint pagamentos_paciente_da_clinica_fkey foreign key (clinica_id, paciente_id)
    references pacientes (clinica_id, id),
  constraint pagamentos_pacote_da_clinica_fkey foreign key (clinica_id, pacote_id)
    references pacotes (clinica_id, id) on delete set null (pacote_id),
  constraint pagamentos_descricao_check check (char_length(descricao) <= 200 and descricao !~ '[[:cntrl:]]'),
  constraint pagamentos_forma_check check (forma in (
    'Pix', 'Cartão de crédito', 'Cartão de débito', 'Dinheiro', 'Boleto', 'Repasse convênio'
  )),
  constraint pagamentos_valor_check check (valor between 0 and 9999999.99),
  constraint pagamentos_status_check check (status in ('aberto', 'pago', 'agendado'))
);
select app.instalar_triggers('pagamentos');
create index idx_pagamentos_vencimento on pagamentos (clinica_id, vencimento);
create index idx_pagamentos_paciente on pagamentos (clinica_id, paciente_id) where paciente_id is not null;
create index idx_pagamentos_pacote on pagamentos (clinica_id, pacote_id) where pacote_id is not null;

-- ------------------------------------------------------------
-- Convênios
-- ------------------------------------------------------------
create table convenios (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  nome          text not null,
  -- informativo: nenhum cálculo usa (L1 §4.6)
  valor_sessao  numeric(12, 2) not null default 0,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint convenios_clinica_id_id_key unique (clinica_id, id),
  constraint convenios_nome_check check (char_length(btrim(nome)) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  constraint convenios_valor_sessao_check check (valor_sessao between 0 and 9999999.99)
);
select app.instalar_triggers('convenios');
create unique index convenios_nome_por_clinica on convenios (clinica_id, lower(nome));
create index idx_convenios_lista on convenios (clinica_id, criado_em, id);

-- ------------------------------------------------------------
-- Despesas (contas a pagar)
-- ------------------------------------------------------------
create table despesas (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  descricao     text not null,
  categoria     text not null default 'operacional',
  -- o repasse a um profissional (a comissão)
  fisio_id      uuid,
  -- o mês a que a despesa se refere, AAAA-MM
  competencia   text,
  valor         numeric(12, 2) not null default 0,
  vencimento    date,
  status        text not null default 'aberto',
  obs           text,
  -- manual (a tela) ou comissao_gerada (POST /api/financeiro/comissoes/gerar)
  origem        text not null default 'manual',
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint despesas_clinica_id_id_key unique (clinica_id, id),
  constraint despesas_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id) references fisios (clinica_id, id),
  constraint despesas_descricao_check
    check (char_length(btrim(descricao)) between 2 and 200 and descricao !~ '[[:cntrl:]]'),
  constraint despesas_categoria_check check (categoria in (
    'comissao', 'aluguel', 'material', 'equipamento', 'salario', 'imposto', 'marketing', 'operacional', 'outro'
  )),
  constraint despesas_competencia_check check (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  constraint despesas_valor_check check (valor between 0 and 9999999.99),
  constraint despesas_status_check check (status in ('aberto', 'pago')),
  constraint despesas_obs_check check (char_length(obs) <= 1000),
  constraint despesas_origem_check check (origem in ('manual', 'comissao_gerada')),
  -- a comissão gerada tem profissional e competência
  constraint despesas_comissao_gerada_check
    check (origem <> 'comissao_gerada' or (fisio_id is not null and competencia is not null))
);
select app.instalar_triggers('despesas');
-- Uma comissão gerada por profissional e mês (R15, R16)
create unique index despesas_uma_comissao_gerada on despesas (clinica_id, fisio_id, competencia)
  where origem = 'comissao_gerada';
create index idx_despesas_lista on despesas (clinica_id, criado_em, id);
-- A comissão já lançada (gerada ou à mão) do profissional no mês
create index idx_despesas_comissao on despesas (clinica_id, fisio_id, competencia) where categoria = 'comissao';

-- ------------------------------------------------------------
-- RLS e GRANT
-- ------------------------------------------------------------
alter table pagamentos enable row level security;
create policy fronteira on pagamentos using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert, update, delete on pagamentos to pf_app;

alter table convenios enable row level security;
create policy fronteira on convenios using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert, update, delete on convenios to pf_app;

alter table despesas enable row level security;
create policy fronteira on despesas using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert, update, delete on despesas to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table pagamentos is 'As contas a receber. Com pacote_id, a cobrança é a venda de um pacote.';
comment on table convenios is 'Os convênios atendidos. O nome é único na clínica; o valor da sessão é informativo.';
comment on table despesas is 'As contas a pagar. origem = comissao_gerada: uma por profissional e competência.';
