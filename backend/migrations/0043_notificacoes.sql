-- ============================================================
-- 0043 — Notificações, o sino do painel (docs/desenho.md, P4)
--
-- O que chegou enquanto ninguém olhava: o agendamento pelo site, a
-- remarcação, o cancelamento, o lead, a avaliação (P7), o pedido da loja, a
-- inscrição e a candidatura (P6). Quem grava é o NotificacoesService, na
-- transação de quem dispara: a notificação que falha desfaz a ação (o
-- antigo engolia o erro). `fisio_id` nulo é aviso da clínica; preenchido, só
-- aquele profissional (e a gestão e a recepção) vê.
--
-- O `link` é só caminho do próprio site (começa com uma barra, e não duas):
-- nunca um endereço de fora, que o sino abriria.
--
-- Roda como pf_dono.
-- ============================================================

create table notificacoes (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  fisio_id      uuid,
  tipo          text not null default 'info',
  titulo        text not null,
  texto         text,
  link          text,
  lida          boolean not null default false,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint notificacoes_clinica_id_id_key unique (clinica_id, id),
  constraint notificacoes_ficha_da_clinica_fkey foreign key (clinica_id, fisio_id) references fisios (clinica_id, id),
  constraint notificacoes_tipo_check check (tipo in (
    'info', 'agenda', 'cancelamento', 'lead', 'avaliacao', 'pedido', 'inscricao', 'candidatura'
  )),
  constraint notificacoes_titulo_check check (char_length(btrim(titulo)) between 1 and 140),
  constraint notificacoes_texto_check check (char_length(texto) <= 400),
  constraint notificacoes_link_check check (char_length(link) <= 160 and link ~ '^/($|[^/\\])')
);
select app.instalar_triggers('notificacoes');
create index idx_notificacoes_clinica on notificacoes (clinica_id, criado_em desc);
create index idx_notificacoes_ficha on notificacoes (clinica_id, fisio_id, lida);
-- A rotina das antigas
create index idx_notificacoes_antigas on notificacoes (criado_em);

alter table notificacoes enable row level security;
create policy fronteira on notificacoes
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
-- A rotina notificacoes-antigas apaga (no escopo da plataforma)
grant select, insert, delete on notificacoes to pf_app;
grant update (lida) on notificacoes to pf_app;

comment on table notificacoes is 'O sino do painel. fisio_id nulo = aviso da clínica; preenchido, só aquele profissional (e a gestão e a recepção).';
