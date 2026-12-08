-- ============================================================
-- 0050 — Assinatura e Stripe (docs/desenho.md, P5)
--
-- A assinatura da clínica e o webhook da Stripe:
--
-- - as colunas da assinatura em `clinicas`, o espelho do que está na
--   Stripe: o cliente, a assinatura viva, o status, as licenças, o fim do
--   período e a marca do cancelamento que ainda não confirmou (a clínica
--   excluída tem a assinatura cancelada depois do commit; se a Stripe falha,
--   a rotina `assinaturas` tenta de novo, R24);
-- - `stripe_eventos`: a idempotência do webhook. Cada evento entra uma vez
--   (o id da Stripe é a chave), na mesma transação em que é tratado: um
--   erro desfaz o evento junto, e a Stripe reenvia (R3, R24). Só o escopo da
--   plataforma lê e grava;
-- - o que só a plataforma muda na clínica (o webhook, a rotina, o
--   superadmin): os planos, a assinatura e o estado (ativa, excluída). A RLS
--   escolhe linhas, não colunas: quem guarda as colunas é um gatilho por
--   grupo (`planos_da_plataforma`, `assinatura_da_plataforma`,
--   `estado_da_plataforma`), que recusa a mudança fora do escopo da
--   plataforma. O GRANT por coluna dá o UPDATE ao pf_app; o gatilho decide
--   quem.
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Clínicas: a assinatura
-- ------------------------------------------------------------
alter table clinicas
  -- o cliente na Stripe (cus_…), criado no primeiro checkout ou portal
  add column stripe_customer_id text,
  -- a assinatura viva (sub_…); nula quando não há (gratuito ou cancelado)
  add column stripe_subscription_id text,
  add column assinatura_status text not null default 'gratuito',
  -- a quantidade do item por profissional da assinatura viva
  add column licencas integer not null default 0,
  -- o fim do período atual (a próxima cobrança)
  add column assinatura_fim timestamptz,
  -- a clínica foi excluída e o cancelamento na Stripe ainda não confirmou (R24)
  add column cancelamento_pendente_em timestamptz,
  add constraint clinicas_stripe_customer_id_key unique (stripe_customer_id),
  add constraint clinicas_stripe_subscription_id_key unique (stripe_subscription_id),
  add constraint clinicas_stripe_customer_id_check
    check (stripe_customer_id ~ '^cus_[A-Za-z0-9]+$' and char_length(stripe_customer_id) <= 255),
  add constraint clinicas_stripe_subscription_id_check
    check (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$' and char_length(stripe_subscription_id) <= 255),
  add constraint clinicas_assinatura_status_check
    check (assinatura_status in ('gratuito', 'active', 'trialing', 'past_due', 'cancelado')),
  add constraint clinicas_licencas_check check (licencas between 0 and 100000),
  -- A assinatura viva é a que tem id; sem ela, a clínica é gratuita ou cancelada e não tem licença
  add constraint clinicas_assinatura_coerente check (
    (stripe_subscription_id is not null) = (assinatura_status in ('active', 'trialing', 'past_due'))
    and (stripe_subscription_id is null or stripe_customer_id is not null)
    and (licencas = 0 or stripe_subscription_id is not null)
  ),
  -- Só a clínica excluída espera o cancelamento (restaurar tira a marca)
  add constraint clinicas_cancelamento_so_excluida check (cancelamento_pendente_em is null or excluida_em is not null);

-- A rotina `assinaturas`: as clínicas com assinatura viva e as que esperam o cancelamento
create index idx_clinicas_assinatura_viva on clinicas (id) where stripe_subscription_id is not null;
create index idx_clinicas_cancelamento_pendente on clinicas (cancelamento_pendente_em)
  where cancelamento_pendente_em is not null;

-- ------------------------------------------------------------
-- As colunas que só a plataforma muda
--
-- Um gatilho por grupo, com o mesmo corpo: a mudança fora do escopo da
-- plataforma é recusada com 42501 (a API responde 403 e o log acusa: o guard
-- e o serviço deviam ter barrado antes). O gestor, a recepção e a
-- impersonação não mudam os planos, a assinatura nem o estado da clínica,
-- nem por um serviço que esqueça a regra. Como a RLS, a regra prende a
-- aplicação (pf_app), não o dono das tabelas (as migrations, o comando de
-- bootstrap, a manutenção pelo psql).
-- ------------------------------------------------------------
create function app.so_a_plataforma_muda() returns trigger
  language plpgsql
  as $$
begin
  if not app.na_plataforma()
     and not pg_has_role(current_user, (select c.relowner from pg_class c where c.oid = tg_relid), 'usage') then
    raise exception 'Só a plataforma muda % da clínica.', tg_argv[0]
      using errcode = '42501', constraint = tg_name;
  end if;
  return new;
end
$$;
revoke all on function app.so_a_plataforma_muda() from public;

create trigger planos_da_plataforma before update on clinicas
  for each row
  when (old.plano_social is distinct from new.plano_social or old.plano_cursos is distinct from new.plano_cursos)
  execute function app.so_a_plataforma_muda('os planos');

create trigger assinatura_da_plataforma before update on clinicas
  for each row
  when (
    old.stripe_customer_id is distinct from new.stripe_customer_id
    or old.stripe_subscription_id is distinct from new.stripe_subscription_id
    or old.assinatura_status is distinct from new.assinatura_status
    or old.licencas is distinct from new.licencas
    or old.assinatura_fim is distinct from new.assinatura_fim
    or old.cancelamento_pendente_em is distinct from new.cancelamento_pendente_em
  )
  execute function app.so_a_plataforma_muda('a assinatura');

create trigger estado_da_plataforma before update on clinicas
  for each row
  when (old.ativa is distinct from new.ativa or old.excluida_em is distinct from new.excluida_em)
  execute function app.so_a_plataforma_muda('o estado');

-- O UPDATE por coluna: os planos (P2 deixou sem GRANT), a assinatura e o
-- estado. Quem pode é o gatilho acima que decide.
grant update (
  ativa, excluida_em, plano_social, plano_cursos, stripe_customer_id, stripe_subscription_id, assinatura_status,
  licencas, assinatura_fim, cancelamento_pendente_em
) on clinicas to pf_app;

-- ------------------------------------------------------------
-- Os eventos do webhook da Stripe (a idempotência, decisão 7)
-- ------------------------------------------------------------
create table stripe_eventos (
  -- o id do evento na Stripe (evt_…)
  id               text primary key,
  tipo             text not null,
  criado_na_stripe timestamptz not null,
  recebido_em      timestamptz not null default now(),
  processado_em    timestamptz,
  resultado        text,
  -- os ids envolvidos e o motivo de 'divergente' ou 'ignorado'; nunca o payload
  detalhes         jsonb not null default '{}',
  -- a convenção das tabelas que mudam (a linha ganha o resultado depois de gravada)
  atualizado_em    timestamptz not null default now(),
  constraint stripe_eventos_id_check check (id ~ '^evt_[A-Za-z0-9_]+$' and char_length(id) <= 255),
  constraint stripe_eventos_tipo_check check (tipo ~ '^[a-z0-9_.]+$' and char_length(tipo) between 1 and 100),
  constraint stripe_eventos_resultado_check check (resultado in ('processado', 'ignorado', 'divergente')),
  constraint stripe_eventos_detalhes_check check (jsonb_typeof(detalhes) = 'object'),
  -- O evento é gravado já tratado, na mesma transação: sem resultado, não há processado_em
  constraint stripe_eventos_tratado_coerente check ((processado_em is null) = (resultado is null))
);
select app.instalar_triggers('stripe_eventos');
create index idx_stripe_eventos_recebido on stripe_eventos (recebido_em desc);

alter table stripe_eventos enable row level security;
create policy so_plataforma on stripe_eventos using (app.na_plataforma()) with check (app.na_plataforma());
grant select, insert on stripe_eventos to pf_app;
grant update (processado_em, resultado, detalhes) on stripe_eventos to pf_app;

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table stripe_eventos is
  'Os eventos do webhook da Stripe, um por id: a idempotência (cada evento é tratado uma vez) e o resultado.';
comment on column clinicas.cancelamento_pendente_em is
  'A clínica foi excluída e o cancelamento da assinatura na Stripe ainda não confirmou: a rotina assinaturas tenta de novo.';
comment on function app.so_a_plataforma_muda() is
  'Gatilho: os planos, a assinatura e o estado da clínica só mudam no escopo da plataforma (o webhook, a rotina, o superadmin).';
