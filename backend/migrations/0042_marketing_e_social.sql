-- ============================================================
-- 0042 — Marketing e redes sociais (docs/desenho.md, P4)
--
-- - `campanhas` e `campanha_envios`: a campanha de e-mail vai para uma fila
--   (R27). A requisição grava a campanha e um envio por e-mail de paciente;
--   a rotina `campanhas` manda em lotes, depois do commit, e grava cada
--   resultado. `tentado_em` reserva o envio na rodada: outra rodada (ou outra
--   instância) não o pega de novo enquanto a primeira manda;
-- - `descadastros`: o pedido de não receber mais campanha daquela clínica
--   (R18), gravado pela página do link do rodapé (a rota pública confere o
--   HMAC do link). O descadastrado não entra em campanha nova e sai das que
--   estão na fila;
-- - `posts_sociais`: os posts que a plataforma prepara para a clínica
--   aprovar. A imagem fica no balde PRIVADO (social/<clínica>/<id>.<ext>):
--   é conteúdo ainda não publicado, lido só por URL assinada e curta (R10);
-- - o modelo de e-mail `campanha`: a moldura com o rodapé de descadastro.
--
-- Roda como pf_dono.
-- ============================================================

-- ------------------------------------------------------------
-- Campanhas
-- ------------------------------------------------------------
create table campanhas (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  assunto       text not null,
  corpo         text not null,
  filtro        text not null default 'todos',
  total         integer not null default 0,
  enviados      integer not null default 0,
  falhas        integer not null default 0,
  -- 'simulada' fica por compatibilidade (o antigo, sem SMTP) e nunca é gravada
  status        text not null default 'enviando',
  criado_por    uuid default app.usuario_staff_atual() references usuarios (id) on delete set null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint campanhas_clinica_id_id_key unique (clinica_id, id),
  -- o assunto é uma linha só (quebra de linha em header de e-mail é injeção)
  constraint campanhas_assunto_check check (char_length(btrim(assunto)) between 2 and 200 and assunto !~ '[[:cntrl:]]'),
  constraint campanhas_corpo_check check (char_length(btrim(corpo)) between 1 and 20000),
  constraint campanhas_filtro_check check (filtro in ('todos', 'avaliacao', 'tratamento', 'alta', 'inativo')),
  constraint campanhas_contagens_check check (total >= 0 and enviados >= 0 and falhas >= 0),
  constraint campanhas_status_check check (status in ('simulada', 'enviando', 'enviada'))
);
select app.instalar_triggers('campanhas');
create index idx_campanhas_lista on campanhas (clinica_id, criado_em desc, id);
create index idx_campanhas_enviando on campanhas (criado_em) where status = 'enviando';

-- ------------------------------------------------------------
-- A fila da campanha: um envio por e-mail
-- ------------------------------------------------------------
create table campanha_envios (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  campanha_id   uuid not null,
  paciente_id   uuid not null,
  email         citext not null,
  status        text not null default 'pendente',
  tentativas    integer not null default 0,
  -- a rodada que reservou o envio (o e-mail sai depois do commit dela)
  tentado_em    timestamptz,
  enviado_em    timestamptz,
  erro          text,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint campanha_envios_campanha_da_clinica_fkey foreign key (clinica_id, campanha_id)
    references campanhas (clinica_id, id),
  constraint campanha_envios_paciente_da_clinica_fkey foreign key (clinica_id, paciente_id)
    references pacientes (clinica_id, id),
  -- dois pacientes com o mesmo e-mail recebem uma vez
  constraint campanha_envios_campanha_id_email_key unique (campanha_id, email),
  constraint campanha_envios_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint campanha_envios_status_check check (status in ('pendente', 'enviado', 'falhou', 'descadastrado')),
  constraint campanha_envios_tentativas_check check (tentativas >= 0),
  constraint campanha_envios_erro_check check (char_length(erro) <= 300)
);
select app.instalar_triggers('campanha_envios');
-- A rotina pega os mais antigos da fila; a campanha fecha quando a dela esvazia
create index idx_campanha_envios_fila on campanha_envios (status, criado_em) where status = 'pendente';
create index idx_campanha_envios_pendentes on campanha_envios (campanha_id) where status = 'pendente';
create index idx_campanha_envios_email on campanha_envios (clinica_id, email) where status = 'pendente';

-- ------------------------------------------------------------
-- Descadastros (R18)
-- ------------------------------------------------------------
create table descadastros (
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  email         citext not null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint descadastros_pkey primary key (clinica_id, email),
  constraint descadastros_email_check check (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$')
);
select app.instalar_triggers('descadastros');

-- ------------------------------------------------------------
-- Posts das redes sociais (para a clínica aprovar)
-- ------------------------------------------------------------
create table posts_sociais (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references clinicas (id) on delete restrict,
  titulo        text,
  legenda       text not null,
  plataforma    text not null default 'instagram',
  data_prevista date,
  -- balde privado: social/<clínica>/<id>.<ext>
  imagem_chave  text unique,
  imagem_tipo   text,
  cor           text not null default '#0DA189',
  status        text not null default 'pendente',
  comentario    text,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint posts_sociais_clinica_id_id_key unique (clinica_id, id),
  constraint posts_sociais_titulo_check check (char_length(titulo) <= 120 and titulo !~ '[[:cntrl:]]'),
  constraint posts_sociais_legenda_check check (char_length(btrim(legenda)) between 1 and 2200),
  constraint posts_sociais_plataforma_check check (plataforma in ('instagram', 'facebook', 'linkedin', 'tiktok')),
  constraint posts_sociais_cor_check check (cor ~ '^#[0-9A-Fa-f]{6}$'),
  constraint posts_sociais_status_check check (status in ('pendente', 'aprovado', 'ajustes')),
  constraint posts_sociais_comentario_check check (char_length(comentario) <= 1000),
  constraint posts_sociais_imagem_tipo_check check (imagem_tipo in ('image/jpeg', 'image/png', 'image/webp')),
  -- A chave presa à clínica, ao id e ao tipo da linha; a chave e o tipo andam juntos
  constraint posts_sociais_imagem_chave_check check (
    (imagem_chave is null and imagem_tipo is null)
    or imagem_chave = format(
      'social/%s/%s.%s', clinica_id, id,
      case imagem_tipo when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'image/webp' then 'webp' end
    )
  )
);
select app.instalar_triggers('posts_sociais');
create index idx_posts_sociais_lista on posts_sociais (clinica_id, criado_em desc, id);
create index idx_posts_sociais_todos on posts_sociais (criado_em desc, id);

-- ------------------------------------------------------------
-- RLS e GRANT
--
-- A rotina das campanhas roda no escopo da plataforma (a fronteira deixa); o
-- superadmin chega aos posts pelo mesmo escopo. A campanha não se apaga
-- (é o histórico do que foi mandado): só os contadores e o estado mudam. O
-- descadastro não se desfaz pela API.
-- ------------------------------------------------------------
alter table campanhas enable row level security;
create policy fronteira on campanhas using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert on campanhas to pf_app;
grant update (enviados, falhas, status) on campanhas to pf_app;

alter table campanha_envios enable row level security;
create policy fronteira on campanha_envios
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert on campanha_envios to pf_app;
grant update (status, tentativas, tentado_em, enviado_em, erro) on campanha_envios to pf_app;

alter table descadastros enable row level security;
create policy fronteira on descadastros
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert on descadastros to pf_app;

alter table posts_sociais enable row level security;
create policy fronteira on posts_sociais
  using (app.na_fronteira(clinica_id)) with check (app.na_fronteira(clinica_id));
grant select, insert, update, delete on posts_sociais to pf_app;

-- ------------------------------------------------------------
-- O modelo de e-mail da campanha: a moldura com o rodapé de descadastro.
-- `Corpo` é o texto da clínica já escapado pelo servidor, com <br> no lugar
-- das quebras de linha (o único valor que entra sem escapar); o resto é
-- escapado na hora de montar (src/infra/email/modelos.ts).
-- ------------------------------------------------------------
insert into modelos_email (chave, nome, descricao, variaveis, assunto, corpo, assunto_padrao, corpo_padrao, ordem)
select chave, nome, descricao, variaveis, assunto, corpo, assunto, corpo, ordem
  from (values
    (
      'campanha',
      'Campanha de e-mail da clínica',
      'A moldura das campanhas que a clínica manda aos pacientes (Marketing). Assunto e Corpo são os da campanha, com {{nome}} e {{clinica}} já trocados; o rodapé leva o link de descadastro, que precisa ficar.',
      'Assunto, Corpo, Clinica, Nome, DescadastroURL',
      '{{ .Assunto }}',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <div style="font-size:15px;line-height:1.6;">{{ .Corpo }}</div>
  <hr style="border:none;border-top:1px solid #E3EAE9;margin:28px 0 14px;">
  <p style="font-size:12px;color:#93A5A3;line-height:1.6;">Você recebeu este e-mail porque é paciente de {{ .Clinica }}. Não quer mais receber estas mensagens? <a href="{{ .DescadastroURL }}" style="color:#64737A;">Descadastre-se</a>.</p>
  <p style="font-size:12px;color:#93A5A3;">Enviado pelo PerFisio em nome de {{ .Clinica }}.</p>
</div>$html$,
      60
    )
  ) as m (chave, nome, descricao, variaveis, assunto, corpo, ordem);

-- ------------------------------------------------------------
-- Documentação
-- ------------------------------------------------------------
comment on table campanhas is 'As campanhas de e-mail da clínica. A requisição só põe na fila (campanha_envios); a rotina campanhas manda.';
comment on table campanha_envios is 'A fila de cada campanha: um envio por e-mail, com o resultado.';
comment on table descadastros is 'Os e-mails que pediram para não receber campanha da clínica (R18).';
comment on table posts_sociais is 'Os posts que a plataforma prepara para a clínica aprovar. A imagem fica no balde privado.';
