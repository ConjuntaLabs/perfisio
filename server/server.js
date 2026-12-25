/* PERFISIO — Backend (Express + PostgreSQL)
   Multi-tenant por clínica · Auth JWT · API REST em /api · serve o frontend estático */
const express = require('express');
const path = require('path');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'perfisio-dev-secret';
if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production')
  console.warn('⚠️  JWT_SECRET não definido: usando o segredo de desenvolvimento. Defina JWT_SECRET.');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // TLS só quando pedido (DATABASE_SSL=true, ex.: Postgres gerenciado). O Postgres interno do
  // Dokploy não fala TLS; sslmode=... na própria URL também continua valendo.
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
});

/* ============ MIGRATIONS ============ */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS clinicas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome text NOT NULL,
  cnpj text, telefone text, email text, endereco text, horario text, resp_tecnico text,
  perfil jsonb NOT NULL DEFAULT '{}'::jsonb,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS usuarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  nome text NOT NULL, email text NOT NULL UNIQUE, senha_hash text NOT NULL,
  perfil text NOT NULL DEFAULT 'gestor',
  fisio_id uuid,
  ultimo_acesso timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fisios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  nome text NOT NULL, crefito text, esp text, cor text NOT NULL DEFAULT '#0DA189',
  comissao numeric NOT NULL DEFAULT 40, ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pacientes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  nome text NOT NULL, nascimento date, cpf text, telefone text, email text,
  convenio text DEFAULT 'Particular', queixa text, obs text,
  fisio_id uuid REFERENCES fisios(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'avaliacao',
  pacote_nome text, sessoes_total int NOT NULL DEFAULT 0, sessoes_feitas int NOT NULL DEFAULT 0,
  avaliacao jsonb NOT NULL DEFAULT '{}'::jsonb,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  nome text NOT NULL, telefone text, origem text, interesse text, obs text,
  valor numeric NOT NULL DEFAULT 0,
  fisio_id uuid REFERENCES fisios(id) ON DELETE SET NULL,
  col text NOT NULL DEFAULT 'novo',
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  paciente_id uuid REFERENCES pacientes(id) ON DELETE CASCADE,
  fisio_id uuid REFERENCES fisios(id) ON DELETE SET NULL,
  titulo text, tipo text NOT NULL DEFAULT 'Sessão de tratamento',
  data date NOT NULL, hora text NOT NULL, duracao text DEFAULT '50 min', obs text,
  status text NOT NULL DEFAULT 'agendada',
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS evolucoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  paciente_id uuid NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
  fisio_id uuid REFERENCES fisios(id) ON DELETE SET NULL,
  data date NOT NULL DEFAULT CURRENT_DATE,
  s text, o text, a text, p text, eva int,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pacotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  nome text NOT NULL, descricao text, valor numeric NOT NULL DEFAULT 0,
  sessoes int NOT NULL DEFAULT 1, tipo text DEFAULT 'pacote',
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pagamentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  paciente_id uuid REFERENCES pacientes(id) ON DELETE SET NULL,
  descricao text, forma text, vencimento date, valor numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'aberto',
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS convenios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  nome text NOT NULL, valor_sessao numeric NOT NULL DEFAULT 0, ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS anexos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  paciente_id uuid NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
  nome text NOT NULL, mime text NOT NULL, tamanho int NOT NULL DEFAULT 0,
  dados bytea NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS campanhas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  assunto text NOT NULL, corpo text NOT NULL, filtro text DEFAULT 'todos',
  total int NOT NULL DEFAULT 0, enviados int NOT NULL DEFAULT 0, falhas int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'simulada',
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  titulo text NOT NULL,
  resumo text,
  conteudo text NOT NULL,
  categoria text NOT NULL DEFAULT 'Gestão',
  emoji text DEFAULT '📄',
  autor text DEFAULT 'Equipe PerFisio',
  publicado boolean NOT NULL DEFAULT true,
  publicado_em date NOT NULL DEFAULT CURRENT_DATE,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS despesas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  descricao text NOT NULL,
  categoria text NOT NULL DEFAULT 'operacional',
  fisio_id uuid REFERENCES fisios(id) ON DELETE SET NULL,
  competencia text,
  valor numeric NOT NULL DEFAULT 0,
  vencimento date,
  status text NOT NULL DEFAULT 'aberto',
  obs text,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tratamentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  paciente_id uuid NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
  titulo text NOT NULL,
  regiao text,
  fisio_id uuid REFERENCES fisios(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'ativo',
  inicio date NOT NULL DEFAULT CURRENT_DATE,
  alta date,
  avaliacao jsonb NOT NULL DEFAULT '{}'::jsonb,
  criado_em timestamptz NOT NULL DEFAULT now()
);
-- evoluções de schema (idempotentes)
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS superadmin boolean NOT NULL DEFAULT false;
ALTER TABLE usuarios ALTER COLUMN clinica_id DROP NOT NULL;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS ativa boolean NOT NULL DEFAULT true;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS plano_social boolean NOT NULL DEFAULT false;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS stripe_customer_id text;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS stripe_subscription_id text;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS assinatura_status text NOT NULL DEFAULT 'gratuito';
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS licencas int NOT NULL DEFAULT 0;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS assinatura_fim timestamptz;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS dominio text;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS dominio_status text NOT NULL DEFAULT 'nenhum';
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS dominio_verificado_em timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS clinicas_dominio_uk ON clinicas (lower(dominio)) WHERE dominio IS NOT NULL;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS email_verificado boolean NOT NULL DEFAULT false;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS token_verificacao text;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS token_expira timestamptz;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS verificado_em timestamptz;
CREATE INDEX IF NOT EXISTS usuarios_token_idx ON usuarios (token_verificacao) WHERE token_verificacao IS NOT NULL;
-- contas de PACIENTE (globais, não pertencem a uma clínica)
CREATE TABLE IF NOT EXISTS contas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome text NOT NULL,
  email text NOT NULL UNIQUE,
  senha_hash text NOT NULL,
  telefone text,
  ultimo_acesso timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS conta_id uuid REFERENCES contas(id) ON DELETE SET NULL;
-- conta criada pelo Google não tem senha
ALTER TABLE contas ALTER COLUMN senha_hash DROP NOT NULL;
ALTER TABLE contas ADD COLUMN IF NOT EXISTS google_id text;
ALTER TABLE contas ADD COLUMN IF NOT EXISTS foto_url text;
CREATE UNIQUE INDEX IF NOT EXISTS contas_google_uk ON contas (google_id) WHERE google_id IS NOT NULL;

-- avaliações dos pacientes sobre o profissional
CREATE TABLE IF NOT EXISTS avaliacoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fisio_id uuid NOT NULL REFERENCES fisios(id) ON DELETE CASCADE,
  conta_id uuid NOT NULL REFERENCES contas(id) ON DELETE CASCADE,
  nota int NOT NULL CHECK (nota BETWEEN 1 AND 5),
  comentario text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS avaliacoes_fisio_conta_uk ON avaliacoes (fisio_id, conta_id);
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS slug text;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS endereco text;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS sexo text;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS logo bytea;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS logo_mime text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS slug text;
CREATE UNIQUE INDEX IF NOT EXISTS clinicas_slug_uk ON clinicas (slug) WHERE slug IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS fisios_slug_uk ON fisios (slug) WHERE slug IS NOT NULL;
ALTER TABLE evolucoes ADD COLUMN IF NOT EXISTS tratamento_id uuid REFERENCES tratamentos(id) ON DELETE SET NULL;
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS tratamento_id uuid REFERENCES tratamentos(id) ON DELETE SET NULL;
ALTER TABLE tratamentos ADD COLUMN IF NOT EXISTS descricao text;
ALTER TABLE anexos ADD COLUMN IF NOT EXISTS tratamento_id uuid REFERENCES tratamentos(id) ON DELETE SET NULL;
ALTER TABLE evolucoes ADD COLUMN IF NOT EXISTS sessao_id uuid REFERENCES sessoes(id) ON DELETE SET NULL;
-- perfil público do profissional (diretório)
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS publico boolean NOT NULL DEFAULT false;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS especialidades text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS domiciliar boolean NOT NULL DEFAULT false;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS bairro text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS cidade text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS lat numeric;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS lng numeric;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS preco text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS bio text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS whatsapp text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS tratamentos text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS regioes text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS instagram text;
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS reserva text;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS foto bytea;
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS foto_mime text;
-- exclusão pelo superadmin é lógica: some de tudo, mas fica em "Excluídos" e pode voltar
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS excluido_em timestamptz;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS excluida_em timestamptz;
-- endereços antigos de quem trocou o username: redirecionam e nunca vão para outra pessoa
CREATE TABLE IF NOT EXISTS fisio_slugs_antigos (
  slug text PRIMARY KEY,
  fisio_id uuid NOT NULL REFERENCES fisios(id) ON DELETE CASCADE,
  criado_em timestamptz NOT NULL DEFAULT now()
);
-- valor da consulta é de cada profissional (não da clínica)
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS valor_consulta numeric;
-- pacotes/planos da clínica ligados ou desligados no perfil de cada profissional
-- (sem linha = padrão: pacotes e planos aparecem, avulsas não)
CREATE TABLE IF NOT EXISTS fisio_pacotes (
  fisio_id uuid NOT NULL REFERENCES fisios(id) ON DELETE CASCADE,
  pacote_id uuid NOT NULL REFERENCES pacotes(id) ON DELETE CASCADE,
  ativo boolean NOT NULL,
  PRIMARY KEY (fisio_id, pacote_id)
);
-- aproveita o "preço exibido" antigo (texto) como valor da consulta, uma vez
DO $$ BEGIN
  UPDATE fisios SET valor_consulta =
    replace(replace(substring(preco from '[0-9]+(?:[.][0-9]{3})*(?:,[0-9]{1,2})?'), '.', ''), ',', '.')::numeric
  WHERE valor_consulta IS NULL AND preco ~ '[0-9]';
EXCEPTION WHEN others THEN RAISE NOTICE 'migração de valor_consulta ignorada: %', SQLERRM;
END $$;
-- profissional em mais de uma clínica: cada clínica tem a sua ficha (comissão, cor, pacientes)
-- e as fichas da mesma pessoa compartilham pessoa_id — a agenda dela é a soma de todas
ALTER TABLE fisios ADD COLUMN IF NOT EXISTS pessoa_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE INDEX IF NOT EXISTS fisios_pessoa_idx ON fisios (pessoa_id);
CREATE UNIQUE INDEX IF NOT EXISTS fisios_pessoa_clinica_uniq ON fisios (pessoa_id, clinica_id) WHERE excluido_em IS NULL;
CREATE TABLE IF NOT EXISTS convites_clinica (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  pessoa_id uuid NOT NULL,
  email text NOT NULL,
  convidado_por uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pendente',
  criado_em timestamptz NOT NULL DEFAULT now(),
  respondido_em timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS convites_pendente_uniq ON convites_clinica (clinica_id, pessoa_id) WHERE status = 'pendente';
-- profissional que entra/cadastra com a conta Google (sem senha)
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS google_id text;
CREATE UNIQUE INDEX IF NOT EXISTS usuarios_google_uk ON usuarios (google_id) WHERE google_id IS NOT NULL;
-- avisos do sino: o que aconteceu enquanto a clínica não estava olhando
-- (fisio_id nulo = aviso da clínica; com fisio_id = só o profissional vê)
CREATE TABLE IF NOT EXISTS notificacoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  fisio_id uuid REFERENCES fisios(id) ON DELETE CASCADE,
  tipo text NOT NULL DEFAULT 'info',
  titulo text NOT NULL,
  texto text,
  link text,
  lida boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notificacoes_clinica_idx ON notificacoes (clinica_id, criado_em DESC);
CREATE TABLE IF NOT EXISTS posts_sociais (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  titulo text,
  legenda text NOT NULL,
  plataforma text NOT NULL DEFAULT 'instagram',
  data_prevista date,
  imagem bytea, imagem_mime text,
  cor text NOT NULL DEFAULT '#0DA189',
  status text NOT NULL DEFAULT 'pendente',
  comentario text,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fisio_fotos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  fisio_id uuid NOT NULL REFERENCES fisios(id) ON DELETE CASCADE,
  nome text, mime text NOT NULL, dados bytea NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
-- loja: catálogo único do PerFisio (não é por clínica). Quem usa o PerFisio
-- ganha 5% em todo o pedido; o desconto fica gravado no pedido, não no produto.
CREATE TABLE IF NOT EXISTS produtos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE,
  nome text NOT NULL,
  categoria text NOT NULL DEFAULT 'Geral',
  marca text,
  resumo text,
  descricao text,
  especificacoes jsonb NOT NULL DEFAULT '[]'::jsonb,
  preco numeric(10,2) NOT NULL DEFAULT 0,
  preco_de numeric(10,2),
  estoque int NOT NULL DEFAULT 0,
  icone text NOT NULL DEFAULT 'caixa',
  cor text NOT NULL DEFAULT '#0DA189',
  destaque boolean NOT NULL DEFAULT false,
  ativo boolean NOT NULL DEFAULT true,
  teste boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pedidos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo text NOT NULL UNIQUE,
  clinica_id uuid REFERENCES clinicas(id) ON DELETE SET NULL,
  usuario_id uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  nome text NOT NULL, email text NOT NULL, telefone text,
  cep text, endereco text, cidade text, obs text,
  profissional boolean NOT NULL DEFAULT false,
  desconto_pct numeric(5,2) NOT NULL DEFAULT 0,
  subtotal numeric(10,2) NOT NULL DEFAULT 0,
  desconto numeric(10,2) NOT NULL DEFAULT 0,
  frete numeric(10,2) NOT NULL DEFAULT 0,
  total numeric(10,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'novo',
  pagamento text,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pedidos_clinica_idx ON pedidos (clinica_id, criado_em DESC);
CREATE TABLE IF NOT EXISTS pedido_itens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pedido_id uuid NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  produto_id uuid REFERENCES produtos(id) ON DELETE SET NULL,
  nome text NOT NULL,
  qtd int NOT NULL DEFAULT 1,
  preco numeric(10,2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS pedido_itens_idx ON pedido_itens (pedido_id);
-- CURSOS: add-on contratado pela clínica (plano_cursos). O curso tem encontros,
-- os alunos se inscrevem e pagam online, confirmam presença em cada encontro e
-- a clínica faz a chamada do que aconteceu de verdade.
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS plano_cursos boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS cursos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  fisio_id uuid REFERENCES fisios(id) ON DELETE SET NULL,
  slug text UNIQUE,
  titulo text NOT NULL,
  resumo text, descricao text, publico text, carga_horaria text,
  modalidade text NOT NULL DEFAULT 'presencial',
  local text, cidade text, link_online text,
  preco numeric(10,2) NOT NULL DEFAULT 0,
  vagas int NOT NULL DEFAULT 0,                    -- 0 = sem limite
  cor text NOT NULL DEFAULT '#0DA189',
  icone text NOT NULL DEFAULT 'ideia',
  publicado boolean NOT NULL DEFAULT false,
  inscricoes_abertas boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cursos_clinica_idx ON cursos (clinica_id, criado_em DESC);
CREATE TABLE IF NOT EXISTS curso_encontros (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  curso_id uuid NOT NULL REFERENCES cursos(id) ON DELETE CASCADE,
  titulo text, data date NOT NULL, inicio text, fim text,
  ordem int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS encontros_curso_idx ON curso_encontros (curso_id, data, ordem);
CREATE TABLE IF NOT EXISTS inscricoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  curso_id uuid NOT NULL REFERENCES cursos(id) ON DELETE CASCADE,
  conta_id uuid REFERENCES contas(id) ON DELETE SET NULL,
  codigo text NOT NULL UNIQUE,
  nome text NOT NULL, email text NOT NULL, telefone text, crefito text, obs text,
  valor numeric(10,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pendente',          -- pendente | confirmada | cancelada
  pagamento text,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inscricoes_curso_email_uniq
  ON inscricoes (curso_id, lower(email)) WHERE status <> 'cancelada';
CREATE TABLE IF NOT EXISTS presencas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encontro_id uuid NOT NULL REFERENCES curso_encontros(id) ON DELETE CASCADE,
  inscricao_id uuid NOT NULL REFERENCES inscricoes(id) ON DELETE CASCADE,
  confirmada boolean,                               -- o aluno disse se vem (null = não respondeu)
  presente boolean,                                 -- a chamada da clínica (null = não marcado)
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (encontro_id, inscricao_id)
);
-- VAGAS: clínica, hospital, home care ou estúdio publica oportunidades e recebe
-- candidaturas de fisioterapeutas. Não é add-on: toda clínica ativa pode usar —
-- quanto mais vaga no quadro, mais o diretório vale para quem procura trabalho.
CREATE TABLE IF NOT EXISTS vagas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinica_id uuid NOT NULL REFERENCES clinicas(id) ON DELETE CASCADE,
  slug text UNIQUE,
  titulo text NOT NULL,
  tipo text NOT NULL DEFAULT 'clt',             -- clt | pj | freela | plantao | estagio | temporario | voluntario
  resumo text, descricao text, requisitos text, beneficios text,
  especialidade text,
  modalidade text NOT NULL DEFAULT 'presencial', -- presencial | domiciliar | hibrido | online
  local text, cidade text, bairro text,
  jornada text,                                  -- "40h semanais", "plantões 12x36"
  salario_min numeric(10,2), salario_max numeric(10,2),
  salario_periodo text NOT NULL DEFAULT 'mes',   -- hora | plantao | dia | mes | atendimento
  salario_combinar boolean NOT NULL DEFAULT false,
  posicoes int NOT NULL DEFAULT 1,
  empresa text,                                  -- quando a vaga é de outra instituição (hospital, home care)
  contato_email text, contato_whatsapp text, link_externo text,
  expira_em date,                                -- some do quadro sozinha depois desta data
  publicado boolean NOT NULL DEFAULT false,
  aberta boolean NOT NULL DEFAULT true,          -- recebendo candidaturas
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vagas_clinica_idx ON vagas (clinica_id, criado_em DESC);
CREATE TABLE IF NOT EXISTS candidaturas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vaga_id uuid NOT NULL REFERENCES vagas(id) ON DELETE CASCADE,
  fisio_id uuid REFERENCES fisios(id) ON DELETE SET NULL,
  conta_id uuid REFERENCES contas(id) ON DELETE SET NULL,
  codigo text NOT NULL UNIQUE,
  nome text NOT NULL, email text NOT NULL, telefone text, crefito text,
  cidade text, perfil_url text, mensagem text,
  status text NOT NULL DEFAULT 'nova',           -- nova | triagem | entrevista | aprovada | recusada
  visto_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS candidaturas_vaga_email_uniq ON candidaturas (vaga_id, lower(email));
CREATE INDEX IF NOT EXISTS candidaturas_vaga_idx ON candidaturas (vaga_id, criado_em DESC);
-- CLÍNICAS DO MAPA: diretório de clínicas que ainda NÃO são do PerFisio,
-- importado de uma listagem pública do Google Maps. Serve ao onboarding: a
-- clínica acha a própria ficha em /clinicas, clica em "é a minha clínica" e
-- entra no sistema com nome, telefone e endereço já preenchidos.
CREATE TABLE IF NOT EXISTS clinicas_mapa (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  place_id text NOT NULL UNIQUE,            -- chave do Google: reimportar atualiza, não duplica
  slug text NOT NULL UNIQUE,
  nome text NOT NULL,
  tipo text NOT NULL DEFAULT 'clinica',     -- clinica | profissional | pilates | quiropraxia | osteopatia | outro
  categoria text,
  endereco text, rua text, bairro text, cidade text, uf text, cep text,
  telefone text, site text,
  lat numeric, lng numeric,
  status text NOT NULL DEFAULT 'nova',      -- nova | claim_pendente | claimada | oculta
  clinica_id uuid REFERENCES clinicas(id) ON DELETE SET NULL,
  claim_codigo text UNIQUE, claim_nome text, claim_email text, claim_telefone text,
  claim_cargo text, claim_obs text, claim_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinicas_mapa_cidade_idx ON clinicas_mapa (cidade, nome);
CREATE INDEX IF NOT EXISTS clinicas_mapa_uf_idx ON clinicas_mapa (uf, cidade);
CREATE INDEX IF NOT EXISTS clinicas_mapa_status_idx ON clinicas_mapa (status, criado_em DESC);
CREATE INDEX IF NOT EXISTS clinicas_mapa_nome_idx ON clinicas_mapa (lower(nome));
-- o funil do comercial: a mesma ficha anda de "sem dono" até "cliente", e cada
-- passo é marcado sozinho pelo que a clínica faz (pediu claim, marcou conversa,
-- terminou o cadastro). O superadmin move à mão o que a vida não marcar.
ALTER TABLE clinicas_mapa ADD COLUMN IF NOT EXISTS funil text NOT NULL DEFAULT 'nova';
ALTER TABLE clinicas_mapa ADD COLUMN IF NOT EXISTS obs text;
ALTER TABLE clinicas_mapa ADD COLUMN IF NOT EXISTS atualizado_em timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS clinicas_mapa_funil_idx ON clinicas_mapa (funil, atualizado_em DESC);
-- O que amarra a ficha às tabelas demos e apresentadores fica lá embaixo,
-- depois das duas existirem. Num banco que já roda isso é indiferente, mas
-- num banco novo a ordem é o que decide se o servidor sobe.
-- apresentações do PerFisio na agenda da Mari (página /fale-com-a-mari)
CREATE TABLE IF NOT EXISTS demos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo text NOT NULL UNIQUE,
  nome text NOT NULL, email text NOT NULL, whatsapp text,
  crefito text, cidade text, interesse text, obs text,
  data date NOT NULL, hora text NOT NULL,
  origem text, status text NOT NULL DEFAULT 'marcada',
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS demos_horario_uniq ON demos (data, hora) WHERE status <> 'cancelada';
-- APRESENTADORES: a página da Mari virou molde. Cada pessoa do comercial (sendo
-- fisioterapeuta ou não) ganha a sua página, a sua agenda e o seu link — e toda
-- clínica que assina vinda daquele link gera comissão para quem apresentou.
CREATE TABLE IF NOT EXISTS apresentadores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,                -- /fale-com/<slug>
  nome text NOT NULL,
  artigo text NOT NULL DEFAULT 'a',         -- "a Mari", "o Thiago": muda o texto da página inteira
  papel text,                               -- "fisioterapeuta", "consultor comercial"
  fisioterapeuta boolean NOT NULL DEFAULT false,
  chamada text, lead text, frase text,      -- o que a página diz; em branco, cai no texto padrão
  email text NOT NULL, whatsapp text,
  foto_url text, video_youtube text,
  duracao int NOT NULL DEFAULT 30,
  dias int[] NOT NULL DEFAULT '{1,2,3,4,5}',
  horas text[] NOT NULL DEFAULT '{09:00,09:30,10:00,10:30,11:00,11:30,14:00,14:30,15:00,15:30,16:00,16:30,17:00,17:30}',
  antecedencia int NOT NULL DEFAULT 3,      -- horas mínimas entre agora e a conversa
  janela int NOT NULL DEFAULT 60,           -- dias de agenda abertos à frente
  comissao numeric(5,2) NOT NULL DEFAULT 20,    -- % do que a clínica paga por mês
  comissao_meses int NOT NULL DEFAULT 12,       -- por quantos meses recebe (0 = enquanto durar)
  chave text NOT NULL UNIQUE,               -- link privado do painel: /meus-resultados/<chave>
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE demos ADD COLUMN IF NOT EXISTS apresentador_id uuid REFERENCES apresentadores(id) ON DELETE SET NULL;
-- a agenda é de cada pessoa: o mesmo horário pode estar livre com outra
DROP INDEX IF EXISTS demos_horario_uniq;
CREATE UNIQUE INDEX IF NOT EXISTS demos_horario_uniq
  ON demos (apresentador_id, data, hora) WHERE status <> 'cancelada';
-- agora que demos e apresentadores existem, as amarrações da ficha do mapa:
-- quem é o responsável por ela no comercial, e a conversa que ela marcou
ALTER TABLE clinicas_mapa ADD COLUMN IF NOT EXISTS responsavel_id uuid REFERENCES apresentadores(id) ON DELETE SET NULL;
ALTER TABLE demos ADD COLUMN IF NOT EXISTS clinica_mapa_id uuid REFERENCES clinicas_mapa(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS demos_clinica_mapa_idx ON demos (clinica_mapa_id);
-- quem trouxe a clínica, e desde quando (o prazo da comissão conta daqui)
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS apresentador_id uuid REFERENCES apresentadores(id) ON DELETE SET NULL;
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS indicada_em timestamptz;
CREATE TABLE IF NOT EXISTS comissoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  apresentador_id uuid NOT NULL REFERENCES apresentadores(id) ON DELETE CASCADE,
  clinica_id uuid REFERENCES clinicas(id) ON DELETE SET NULL,
  referencia text NOT NULL UNIQUE,          -- id da fatura na Stripe: a mesma fatura nunca paga duas vezes
  descricao text,
  base numeric(10,2) NOT NULL DEFAULT 0,    -- quanto a clínica pagou
  percentual numeric(5,2) NOT NULL DEFAULT 0,
  valor numeric(10,2) NOT NULL DEFAULT 0,
  competencia date,
  status text NOT NULL DEFAULT 'a_pagar',   -- a_pagar | paga | cancelada
  pago_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS comissoes_apresentador_idx ON comissoes (apresentador_id, criado_em DESC);
`;

/* migração de dados: pacientes com histórico ganham um tratamento inicial */
/* ============ SLUGS (URLs amigáveis) ============ */
const slugificar = t => String(t || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/&/g, ' e ')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);

const TABELAS_SLUG = { clinicas: 1, fisios: 1 };

async function slugUnico(tabela, nome, id) {
  if (!TABELAS_SLUG[tabela]) throw new Error('tabela inválida');
  const base = slugificar(nome) || tabela;
  let slug = base, n = 1;
  // acrescenta -2, -3... até achar um livre
  // em fisios, o endereço antigo de outro profissional também está ocupado (ele redireciona para o dono)
  const ocupado = async s => (await pool.query(`SELECT 1 FROM ${tabela} WHERE slug=$1 AND id<>$2`, [s, id])).rowCount > 0
    || (tabela === 'fisios' && (await pool.query('SELECT 1 FROM fisio_slugs_antigos WHERE slug=$1', [s])).rowCount > 0);
  while (await ocupado(slug))
    slug = `${base}-${++n}`;
  return slug;
}

// gera slug para quem ainda não tem (roda no boot e depois de cada cadastro)
async function preencherSlugs() {
  for (const tabela of Object.keys(TABELAS_SLUG)) {
    const faltam = await pool.query(`SELECT id, nome FROM ${tabela} WHERE coalesce(slug,'') = ''`);
    for (const r of faltam.rows)
      await pool.query(`UPDATE ${tabela} SET slug=$2 WHERE id=$1`, [r.id, await slugUnico(tabela, r.nome, r.id)]);
  }
}

// contas anteriores à verificação entram como já verificadas (nunca receberam token)
const CORTE_VERIFICACAO = '2026-08-27'; // data em que a verificação entrou no ar
async function grandfatherVerificacao() {
  await pool.query(`UPDATE usuarios SET email_verificado = true, verificado_em = coalesce(verificado_em, criado_em)
    WHERE NOT email_verificado AND token_verificacao IS NULL AND criado_em < $1`, [CORTE_VERIFICACAO]);
}

async function migrarTratamentos() {
  await pool.query(`
    INSERT INTO tratamentos (clinica_id, paciente_id, titulo, fisio_id, avaliacao)
    SELECT p.clinica_id, p.id, COALESCE(NULLIF(p.queixa, ''), 'Tratamento inicial'), p.fisio_id, p.avaliacao
    FROM pacientes p
    WHERE NOT EXISTS (SELECT 1 FROM tratamentos t WHERE t.paciente_id = p.id)
      AND (p.avaliacao <> '{}'::jsonb
        OR EXISTS (SELECT 1 FROM evolucoes e WHERE e.paciente_id = p.id))`);
  await pool.query(`
    UPDATE evolucoes e SET tratamento_id = t.id FROM tratamentos t
    WHERE e.tratamento_id IS NULL AND t.paciente_id = e.paciente_id`);
  // sessões antigas: vincula apenas quando o paciente tem UMA ocorrência (sem ambiguidade)
  await pool.query(`
    UPDATE sessoes s SET tratamento_id = t.id FROM tratamentos t
    WHERE s.tratamento_id IS NULL AND s.paciente_id IS NOT NULL AND t.paciente_id = s.paciente_id
      AND (SELECT count(*) FROM tratamentos x WHERE x.paciente_id = s.paciente_id) = 1`);
  // quem já recebe posts hoje é porque contratou o plano de redes sociais
  await pool.query(`
    UPDATE clinicas c SET plano_social = true
    WHERE NOT c.plano_social AND EXISTS (SELECT 1 FROM posts_sociais p WHERE p.clinica_id = c.id)`);
}

/* ============ SEED (por clínica nova) ============ */
const SEED_PACOTES = [
  ['Sessão avulsa','Fisioterapia ortopédica / esportiva',160,1,'avulsa'],
  ['Pacote 10 sessões','R$ 140/sessão · validade 3 meses',1400,10,'pacote'],
  ['Pacote 20 sessões','R$ 130/sessão · validade 5 meses',2600,20,'pacote'],
  ['Mensal Pilates · 2x/semana','Turmas de até 5 alunos',680,8,'mensal'],
  ['Atendimento domiciliar','Por sessão · deslocamento incluso',240,1,'avulsa'],
];

async function seedClinica(client, cid) {
  for (const [nome, descricao, valor, sessoes, tipo] of SEED_PACOTES)
    await client.query('INSERT INTO pacotes (clinica_id,nome,descricao,valor,sessoes,tipo) VALUES ($1,$2,$3,$4,$5,$6)', [cid, nome, descricao, valor, sessoes, tipo]);
}

/* ============ DOMÍNIO PRÓPRIO DA CLÍNICA ============ */
const dns = require('node:dns').promises;
// host onde o PerFisio roda — é para cá que o CNAME da clínica deve apontar
const HOST_APP = (process.env.APP_HOST || 'app.perfisio.com.br').toLowerCase();
// site público (marketing + diretório) e sistema (login/app) em hosts separados.
// A separação só entra em ação com SITE_HOST definido — antes disso tudo roda no mesmo host.
const HOST_SITE = (process.env.SITE_HOST || '').toLowerCase();
const HOST_APEX = HOST_SITE.startsWith('www.') ? HOST_SITE.slice(4) : '';
// domínio curto do perfil do profissional (perfis.io/nome-do-fisio)
const HOST_CURTO = (process.env.SHORT_HOST || 'perfis.io').toLowerCase();
const HOSTS_SISTEMA = new Set(
  [HOST_APP, HOST_SITE, HOST_APEX, HOST_CURTO, `www.${HOST_CURTO}`,
   'localhost', '127.0.0.1', 'perfisio.com.br', 'www.perfisio.com.br'].filter(Boolean));
const ehHostCurto = h => soHost(h) === HOST_CURTO || soHost(h) === `www.${HOST_CURTO}`;
// para onde o CNAME das clínicas aponta — fica no host do app, que é o domínio cadastrado no Dokploy
// (ligar o SITE_HOST não pode mudar a instrução de DNS de quem já configurou)
const ALVO_CNAME = HOST_APP;

const soHost = h => String(h || '').split(':')[0].toLowerCase().replace(/\.$/, '');
const hostDoSistema = h => HOSTS_SISTEMA.has(soHost(h)) || soHost(h).endsWith('.traefik.me'); // *.traefik.me: domínio de teste do Dokploy

const RE_DOMINIO = /^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/;
function normalizarDominio(d) {
  const limpo = String(d || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\/.*$/, '').split(':')[0].replace(/\.$/, '');
  return RE_DOMINIO.test(limpo) && !hostDoSistema(limpo) ? limpo : null;
}

// cache host → clínica (evita ir ao banco a cada request)
const cacheHost = new Map();
const TTL_HOST = 60_000;
const limparCacheHost = () => cacheHost.clear();

async function clinicaDoHost(host) {
  const h = soHost(host);
  if (!h || hostDoSistema(h)) return null;
  const guardado = cacheHost.get(h);
  if (guardado && Date.now() - guardado.ts < TTL_HOST) return guardado.id;
  const r = await pool.query(
    "SELECT id FROM clinicas WHERE lower(dominio) = $1 AND ativa AND dominio_status = 'ativo'", [h]);
  const id = r.rowCount ? r.rows[0].id : null;
  cacheHost.set(h, { id, ts: Date.now() });
  return id;
}

// confere se o DNS do domínio já aponta para o PerFisio
async function dnsAponta(dominio) {
  try {
    const cnames = await dns.resolveCname(dominio);
    const achou = cnames.map(c => soHost(c));
    if (achou.includes(ALVO_CNAME)) return { ok: true, via: 'CNAME', valor: achou.join(', ') };
    if (achou.length) return { ok: false, via: 'CNAME', valor: achou.join(', ') };
  } catch { /* sem CNAME: tenta registro A */ }
  try {
    const [ips, nossos] = await Promise.all([dns.resolve4(dominio), dns.resolve4(ALVO_CNAME)]);
    if (ips.some(i => nossos.includes(i))) return { ok: true, via: 'A', valor: ips.join(', ') };
    return { ok: false, via: 'A', valor: ips.join(', ') };
  } catch {
    return { ok: false, via: null, valor: null, erro: 'O DNS ainda não responde para esse domínio' };
  }
}

// O certificado TLS do domínio da clínica é emitido pelo Traefik do Dokploy, e o domínio precisa ser
// adicionado ali (Application → Domains: host, porta 3000, HTTPS, Let's Encrypt). Não há integração
// por API: o aviso devolvido diz isso, e o cadastro da clínica segue normalmente.
function registrarNoProvedor(dominio) {
  const motivo = 'O domínio é adicionado à mão no Dokploy (Application → Domains)';
  console.warn(`ℹ️  domínio próprio "${dominio}" salvo: adicione-o em Dokploy → Domains para emitir o certificado`);
  return { automatico: false, motivo };
}

/* ============ PLANOS / STRIPE ============ */
const stripe = process.env.STRIPE_SECRET_KEY ? require('stripe')(process.env.STRIPE_SECRET_KEY) : null;

// catálogo — a fonte da verdade do preço; os Price da Stripe são criados sob demanda
const PLANOS = {
  fisio: {
    lookup: 'perfisio_fisio_mensal', nome: 'PerFisio · por profissional',
    descricao: 'Agenda, prontuário eletrônico, CRM, financeiro e perfil no diretório.',
    centavos: 4000, unidade: 'por fisioterapeuta/mês', tipo: 'licenca',
  },
  social: {
    lookup: 'perfisio_social_mensal', nome: 'Redes sociais',
    descricao: 'Posts prontos todo mês para o Instagram da clínica, com aprovação pelo sistema.',
    centavos: 14900, unidade: 'por clínica/mês', tipo: 'clinica',
  },
  cursos: {
    lookup: 'perfisio_cursos_mensal', nome: 'Cursos',
    descricao: 'Crie cursos e workshops, venda as vagas online, faça a chamada e acompanhe a presença.',
    centavos: 9900, unidade: 'por clínica/mês', tipo: 'clinica',
  },
};
const LIMITE_GRATIS = 10; // consultas/mês do plano "fisioterapeuta local"

// cria (uma vez) o Product + Price recorrente na Stripe e reaproveita pelo lookup_key
const cachePrecos = {};
async function precoStripe(chave) {
  if (cachePrecos[chave]) return cachePrecos[chave];
  const p = PLANOS[chave];
  const achados = await stripe.prices.list({ lookup_keys: [p.lookup], active: true, limit: 1 });
  let price = achados.data[0];
  if (!price) {
    const produto = await stripe.products.create({ name: `PerFisio — ${p.nome}`, description: p.descricao });
    price = await stripe.prices.create({
      product: produto.id, currency: 'brl', unit_amount: p.centavos,
      recurring: { interval: 'month' }, lookup_key: p.lookup,
    });
  }
  cachePrecos[chave] = price.id;
  return price.id;
}

// espelha uma assinatura da Stripe nas colunas da clínica
async function sincronizarAssinatura(sub) {
  const cid = sub.metadata?.clinica_id;
  if (!cid) return;
  const itens = sub.items?.data || [];
  const lookupDe = it => it.price?.lookup_key || '';
  const itemFisio = itens.find(it => lookupDe(it) === PLANOS.fisio.lookup);
  const temSocial = itens.some(it => lookupDe(it) === PLANOS.social.lookup);
  const temCursos = itens.some(it => lookupDe(it) === PLANOS.cursos.lookup);
  const ativa = ['active', 'trialing', 'past_due'].includes(sub.status);
  const fim = sub.items?.data?.[0]?.current_period_end || sub.current_period_end;
  await pool.query(`UPDATE clinicas SET stripe_customer_id=$2, stripe_subscription_id=$3, assinatura_status=$4,
      licencas=$5, plano_social=$6, assinatura_fim=$7, plano_cursos=$8 WHERE id=$1`,
    [cid, typeof sub.customer === 'string' ? sub.customer : sub.customer?.id,
     ativa ? sub.id : null, ativa ? sub.status : 'cancelado',
     ativa && itemFisio ? (itemFisio.quantity || 0) : 0,
     ativa && temSocial, fim ? new Date(fim * 1000) : null, ativa && temCursos]);
}

/* ============ APP ============ */
const app = express();

/* O Express 4 não captura erro de handler async: sem isso, uma consulta que
   falha (ex.: data inválida) deixa a requisição pendurada para sempre — a tela
   fica "Carregando...". Aqui todo handler async é envolvido para responder. */
function envolver(fn) {
  if (typeof fn !== 'function' || fn.length >= 4) return fn; // middleware de erro passa direto
  return function (req, res, next) {
    try {
      const r = fn.call(this, req, res, next);
      if (r && typeof r.catch === 'function') r.catch(next);
      return r;
    } catch (e) { next(e); }
  };
}
for (const metodo of ['get', 'post', 'put', 'patch', 'delete', 'use']) {
  const original = app[metodo].bind(app);
  app[metodo] = (...args) => original(...args.map(envolver));
}

// webhook ANTES do express.json: a assinatura da Stripe exige o corpo cru
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe) return res.status(503).send('Stripe não configurado');
  const segredo = process.env.STRIPE_WEBHOOK_SECRET;
  let evento;
  try {
    evento = segredo
      ? stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], segredo)
      : JSON.parse(req.body.toString());
  } catch (e) {
    console.error('webhook inválido:', e.message);
    return res.status(400).send(`Webhook Error: ${e.message}`);
  }
  try {
    const o = evento.data.object;
    if (evento.type === 'checkout.session.completed' && o.subscription) {
      const sub = await stripe.subscriptions.retrieve(o.subscription);
      if (!sub.metadata?.clinica_id && o.metadata?.clinica_id) {
        await stripe.subscriptions.update(sub.id, { metadata: { clinica_id: o.metadata.clinica_id } });
        sub.metadata = { clinica_id: o.metadata.clinica_id };
      }
      await sincronizarAssinatura(sub);
    } else if (evento.type === 'checkout.session.completed' && o.payment_status === 'paid') {
      // pagamentos avulsos: inscrição em curso e pedido da loja
      if (o.metadata?.inscricao) {
        await pool.query(
          `UPDATE inscricoes SET status='confirmada', pagamento=$2 WHERE upper(codigo)=upper($1)`,
          [o.metadata.inscricao, 'stripe:' + o.id]);
      }
      if (o.metadata?.pedido) {
        await pool.query(`UPDATE pedidos SET status='pago' WHERE upper(codigo)=upper($1)`, [o.metadata.pedido]);
      }
    } else if (evento.type === 'invoice.payment_succeeded') {
      // dinheiro que entrou de verdade: é daqui que sai a comissão de quem indicou
      await gerarComissao(o);
    } else if (evento.type.startsWith('customer.subscription.')) {
      await sincronizarAssinatura(o);
    }
  } catch (e) { console.error('erro processando webhook', evento.type, e); }
  res.json({ recebido: true });
});

app.use(express.json({ limit: '12mb' })); // fotos de prontuário sobem em base64

// respostas da API não são páginas: o Google pode buscá-las (as fotos precisam), mas não indexa o JSON
app.use('/api/', (req, res, next) => {
  if (!/foto|logo|galeria|imagem|capa/i.test(req.path)) res.setHeader('X-Robots-Tag', 'noindex');
  next();
});

const sign = u => jwt.sign({ uid: u.id, cid: u.clinica_id, sa: !!u.superadmin }, JWT_SECRET, { expiresIn: '30d' });

/* ---------- LIMITE DO PERFIL "FISIOTERAPEUTA" ----------
   Ele acessa só duas coisas: a própria agenda (somente leitura) e o prontuário
   dos pacientes dele (leitura e escrita). Todo o resto — financeiro, CRM,
   marketing, equipe, configurações — responde 403. A interface esconde os
   módulos, mas quem garante é isto aqui: o perfil vem do banco, não do token.   */
const REGRAS_FISIO = [
  { m: 'GET', re: /^\/api\/(me|clinica|fisios|pacotes|convenios)$/ },
  { m: 'GET', re: /^\/api\/sessoes$/, agenda: true },              // trava no próprio fisio
  { m: 'GET', re: /^\/api\/(pacientes|tratamentos|evolucoes)$/, escopo: true },
  { m: 'GET', re: /^\/api\/anexos$/, pacienteEm: 'query' },
  { m: 'GET', re: /^\/api\/anexos\/[\w-]+\/arquivo$/, dono: 'anexos', idNaPosicao: 3 },
  { m: 'POST', re: /^\/api\/(evolucoes|anexos|tratamentos)$/, pacienteEm: 'body' },
  // cadastra paciente e marca sessão — sempre no nome dele
  { m: 'POST', re: /^\/api\/pacientes$/, forcarFisio: true },
  { m: 'POST', re: /^\/api\/sessoes$/, forcarFisio: true, pacienteEm: 'body', pacienteOpcional: true },
  // o próprio link curto (username)
  { m: 'GET', re: /^\/api\/fisios\/slug-disponivel$/ },
  { m: 'PUT', re: /^\/api\/fisios\/[\w-]+\/slug$/, proprioFisio: true },
  { m: 'PUT', re: /^\/api\/(evolucoes|tratamentos)\/[\w-]+$/, dono: true },
  { m: 'PUT', re: /^\/api\/pacientes\/[\w-]+$/, donoPaciente: true },
  { m: 'DELETE', re: /^\/api\/(evolucoes|anexos)\/[\w-]+$/, dono: true },
  // sino de avisos: o filtro por fisio_id acontece na própria rota
  { m: 'GET', re: /^\/api\/notificacoes$/ },
  { m: 'POST', re: /^\/api\/notificacoes\/lidas$/ },
  // loja: o fisioterapeuta compra material e vê os pedidos da clínica dele
  { m: 'GET', re: /^\/api\/loja\/(resumo|pedidos)$/ },
  { m: 'POST', re: /^\/api\/loja\/pedidos$/ },
  // convites de outras clínicas e horários ocupados fora desta
  { m: 'GET', re: /^\/api\/convites$/ },
  { m: 'POST', re: /^\/api\/convites\/[\w-]+\/(aceitar|recusar)$/ },
  { m: 'GET', re: /^\/api\/sessoes\/ocupadas$/, agenda: true },
];

/* ---------- PROFISSIONAL EM MAIS DE UMA CLÍNICA ----------
   Cada clínica tem a sua ficha da pessoa; as fichas compartilham fisios.pessoa_id e o login é
   um só. Fora da clínica de origem, a pessoa entra pelo cabeçalho X-Clinica (ou ?c= nas <img>)
   e ali vale sempre o perfil fisioterapeuta, qualquer que seja o perfil dela em casa.        */
const FICHA_VIVA = alias => `${alias}.excluido_em IS NULL`;
async function vinculoNaClinica(fisioId, clinicaId) {
  if (!fisioId || !/^[0-9a-f-]{36}$/i.test(String(clinicaId || ''))) return null;
  const r = await pool.query(`
    SELECT f.id FROM fisios eu
    JOIN fisios f ON f.pessoa_id = eu.pessoa_id AND ${FICHA_VIVA('f')}
    JOIN clinicas c ON c.id = f.clinica_id AND c.ativa AND c.excluida_em IS NULL
    WHERE eu.id = $1 AND f.clinica_id = $2`, [fisioId, clinicaId]);
  return r.rowCount ? r.rows[0].id : null;
}
async function vinculosDaPessoa(fisioId) {
  if (!fisioId) return [];
  const r = await pool.query(`
    SELECT f.id AS fisio_id, f.clinica_id, c.nome AS clinica_nome, f.cor, f.ativo
    FROM fisios eu
    JOIN fisios f ON f.pessoa_id = eu.pessoa_id AND ${FICHA_VIVA('f')}
    JOIN clinicas c ON c.id = f.clinica_id AND c.ativa AND c.excluida_em IS NULL
    WHERE eu.id = $1 ORDER BY f.criado_em, f.id`, [fisioId]);
  return r.rows;
}
// clínica pedida pelo navegador → { cid, fisio_id } ou null (é a de origem ou não pediu nada)
async function contextoPedido(req, payload, fisioId) {
  const pedida = req.headers['x-clinica'] || req.query.c;
  if (!pedida || pedida === payload.cid) return null;
  const fid = await vinculoNaClinica(fisioId, pedida);
  return fid ? { cid: String(pedida), fisio_id: fid } : false;
}

// a agenda é da pessoa: a primeira sessão dela que encosta neste horário
// (só nas outras clínicas — dentro da mesma, a recepção decide — ou em todas, com todasClinicas)
const minutosDe = h => { const [a, b] = String(h || '').split(':').map(Number); return (a || 0) * 60 + (b || 0); };
const duracaoEmMin = d => {
  const s = String(d || ''); const n = parseInt((s.match(/\d+/) || [])[0], 10);
  if (!n) return 50;
  return /h/i.test(s) && !/min/i.test(s) ? n * 60 : n;
};
const diaISO = d => d instanceof Date ? d.toISOString().slice(0, 10) : String(d || '').slice(0, 10);
async function choqueNaAgenda({ fisioId, data, hora, duracao, ignorar, todasClinicas }) {
  if (!fisioId || !data || !hora) return null;
  const r = await pool.query(`
    SELECT s.hora, s.duracao FROM fisios eu
    JOIN fisios f ON f.pessoa_id = eu.pessoa_id${todasClinicas ? '' : ' AND f.clinica_id <> eu.clinica_id'}
    JOIN sessoes s ON s.fisio_id = f.id
    WHERE eu.id = $1 AND s.data = $2::date AND s.status <> 'cancelada' AND s.id <> $3`,
    [fisioId, diaISO(data), ignorar || '00000000-0000-0000-0000-000000000000']);
  const ini = minutosDe(hora), fim = ini + duracaoEmMin(duracao);
  return r.rows.find(s => { const i = minutosDe(s.hora); return i < fim && ini < i + duracaoEmMin(s.duracao); }) || null;
}
const avisoChoque = (data, hora) =>
  `O profissional já tem atendimento em outra clínica em ${diaISO(data).split('-').reverse().join('/')} perto das ${String(hora).slice(0, 5)}. Escolha outro horário.`;

// o perfil público é um só: fica na ficha mais antiga da pessoa
const FICHA_DO_PERFIL = alias =>
  `(SELECT g.id FROM fisios g WHERE g.pessoa_id = ${alias}.pessoa_id AND g.excluido_em IS NULL ORDER BY g.criado_em, g.id LIMIT 1)`;
async function ehFichaDoPerfil(fisioId) {
  const r = await pool.query(`SELECT f.id = ${FICHA_DO_PERFIL('f')} AS ok FROM fisios f WHERE f.id = $1`, [fisioId]);
  return !r.rowCount || r.rows[0].ok !== false;
}
// colunas extras da lista da Equipe: em quantas outras clínicas atende, onde está o perfil, login próprio
const vinculoFisioSQL = comLogin => `,
  (SELECT count(*)::int FROM fisios o JOIN clinicas oc ON oc.id = o.clinica_id
    WHERE o.pessoa_id = fisios.pessoa_id AND o.id <> fisios.id AND o.excluido_em IS NULL AND oc.excluida_em IS NULL) AS outras_clinicas,
  (fisios.id = ${FICHA_DO_PERFIL('fisios')}) AS ficha_do_perfil,
  (SELECT oc.nome FROM fisios o JOIN clinicas oc ON oc.id = o.clinica_id WHERE o.id = ${FICHA_DO_PERFIL('fisios')}) AS clinica_do_perfil
  ${comLogin ? `, (SELECT u.email FROM usuarios u JOIN fisios o ON o.id = u.fisio_id
      WHERE o.pessoa_id = fisios.pessoa_id AND o.clinica_id <> fisios.clinica_id LIMIT 1) AS login_de_fora` : ''}`;
const cachePerfil = new Map(); // uid → { perfil, fisio_id, ate }

async function perfilDoUsuario(uid) {
  const guardado = cachePerfil.get(uid);
  if (guardado && guardado.ate > Date.now()) return guardado;
  const r = await pool.query(
    `SELECT u.perfil, u.fisio_id, u.clinica_id, (f.excluido_em IS NOT NULL) AS excluido, (c.excluida_em IS NOT NULL) AS clinica_excluida
     FROM usuarios u LEFT JOIN fisios f ON f.id = u.fisio_id LEFT JOIN clinicas c ON c.id = u.clinica_id
     WHERE u.id=$1`, [uid]);
  const dado = {
    perfil: r.rows[0] ? r.rows[0].perfil : null,
    fisio_id: r.rows[0] ? r.rows[0].fisio_id : null,
    clinica_id: r.rows[0] ? r.rows[0].clinica_id : null,
    excluido: r.rows[0] ? r.rows[0].excluido : false,
    clinica_excluida: r.rows[0] ? r.rows[0].clinica_excluida : false,
    ate: Date.now() + 30_000,
  };
  cachePerfil.set(uid, dado);
  return dado;
}
const esquecerPerfil = uid => cachePerfil.delete(uid);

const NADA = '00000000-0000-0000-0000-000000000000'; // sem ficha na equipe → agenda vazia

/* "paciente dele" = a ficha está no nome dele ou ele já atendeu o paciente */
const filtroPacienteDoFisio = (alias, i) =>
  `(${alias}.fisio_id = $${i} OR EXISTS (SELECT 1 FROM sessoes s WHERE s.paciente_id = ${alias}.id AND s.fisio_id = $${i}))`;

async function pacienteEhDoFisio(pacienteId, cid, fisioId) {
  if (!pacienteId || !fisioId) return false;
  const r = await pool.query(
    `SELECT 1 FROM pacientes p WHERE p.id=$1 AND p.clinica_id=$2 AND ${filtroPacienteDoFisio('p', 3)}`,
    [pacienteId, cid, fisioId]);
  return r.rowCount > 0;
}

/* de qual paciente é esta linha? (evolucoes, tratamentos e anexos têm paciente_id) */
async function pacienteDaLinha(tabela, id, cid) {
  if (!['evolucoes', 'tratamentos', 'anexos'].includes(tabela)) return null;
  const r = await pool.query(`SELECT paciente_id FROM ${tabela} WHERE id=$1 AND clinica_id=$2`, [id, cid]);
  return r.rowCount ? r.rows[0].paciente_id : null;
}

app.use(async (req, res, next) => {
  const rota = req.path;
  if (!rota.startsWith('/api/')) return next();
  if (rota.startsWith('/api/public/') || rota.startsWith('/api/conta/') || rota.startsWith('/api/auth/')) return next();
  const h = req.headers.authorization || '';
  const bruto = h.startsWith('Bearer ') ? h.slice(7) : req.query.t; // ?t= é usado pelas <img> do prontuário
  if (!bruto) return next();
  let p;
  try { p = jwt.verify(bruto, JWT_SECRET); } catch { return next(); }
  if (!p.uid || p.sa) return next();
  let u = await perfilDoUsuario(p.uid);
  // o login pode ter mudado de clínica (saiu da equipe de origem e seguiu na outra): vale o banco, não o token
  if (u.clinica_id && u.clinica_id !== p.cid) { req.cidReal = u.clinica_id; p.cid = u.clinica_id; }
  const contexto = await contextoPedido(req, p, u.fisio_id);
  if (contexto === false) return res.status(403).json({ erro: 'Você não atende mais nesta clínica', codigo: 'sem_vinculo' });
  if (contexto) {
    // em outra clínica a pessoa é sempre "fisioterapeuta" dali, com a ficha dali
    req.contexto = contexto;
    p.cid = contexto.cid;
    u = { ...u, perfil: 'fisio', fisio_id: contexto.fisio_id, excluido: false, clinica_excluida: false };
  }
  // clínica excluída pelo superadmin: todo mundo dela cai fora na próxima requisição
  if (u.clinica_excluida) return res.status(401).json({ erro: 'Esta clínica foi desativada. Fale com o suporte do PerFisio.' });
  if (u.perfil !== 'fisio') return next();
  // profissional excluído pelo superadmin: a sessão que estava aberta cai na próxima requisição
  if (u.excluido) return res.status(401).json({ erro: 'Seu acesso foi desativado. Fale com a clínica.' });

  const fisio = u.fisio_id || NADA;
  req.perfilFisio = true;
  const regra = REGRAS_FISIO.find(r => r.m === req.method && r.re.test(rota));
  if (!regra) return res.status(403).json({
    erro: req.method === 'GET'
      ? 'Seu acesso é limitado à sua agenda e aos prontuários dos seus pacientes'
      : 'Seu perfil não pode fazer esta alteração',
  });

  if (regra.agenda) req.query.fisio_id = fisio; // agenda travada no próprio, filtro adulterado não passa
  if (regra.escopo) req.escopoFisio = fisio;    // o CRUD genérico filtra pelos pacientes dele
  if (regra.donoPaciente && req.body)           // pode corrigir a ficha, não remanejar nem mexer em pacote
    ['fisio_id', 'pacote_nome', 'sessoes_total', 'sessoes_feitas'].forEach(c => delete req.body[c]);

  if (regra.forcarFisio && req.body) req.body.fisio_id = fisio; // nada de agendar no nome do colega

  const negar = () => res.status(403).json({ erro: 'Este paciente não é seu' });
  if (regra.pacienteEm) {
    const pid = regra.pacienteEm === 'query' ? req.query.paciente_id : (req.body || {}).paciente_id;
    const podeSemPaciente = regra.pacienteOpcional && !pid; // bloqueio de horário / turma
    if (!podeSemPaciente && !await pacienteEhDoFisio(pid, p.cid, fisio)) return negar();
  }
  const partes = rota.split('/'); // ['', 'api', tabela, id, ...]
  if (regra.proprioFisio && partes[3] !== fisio)
    return res.status(403).json({ erro: 'Você só pode editar o seu próprio link' });
  if (regra.donoPaciente && !await pacienteEhDoFisio(partes[3], p.cid, fisio)) return negar();
  if (regra.dono) {
    const tabela = typeof regra.dono === 'string' ? regra.dono : partes[2];
    const pid = await pacienteDaLinha(tabela, partes[regra.idNaPosicao || 3], p.cid);
    if (!await pacienteEhDoFisio(pid, p.cid, fisio)) return negar();
  }
  next();
});

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ erro: 'Não autenticado' });
  try {
    const p = jwt.verify(token, JWT_SECRET);
    // conta de paciente não acessa o sistema da clínica
    if (p.tipo === 'conta') return res.status(403).json({ erro: 'Esta conta é de paciente' });
    // outra clínica da mesma pessoa, ou login que mudou de clínica depois de emitido o token
    const cid = req.contexto ? req.contexto.cid : req.cidReal;
    req.auth = cid ? { ...p, cid } : p;
    next();
  } catch { return res.status(401).json({ erro: 'Sessão expirada' }); }
}

/* ---------- CONTA DO PACIENTE (agendamento online) ---------- */
const assinarConta = c => jwt.sign({ conta: c.id, tipo: 'conta' }, JWT_SECRET, { expiresIn: '90d' });

function authConta(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ erro: 'Entre na sua conta para agendar' });
  try {
    const p = jwt.verify(token, JWT_SECRET);
    if (p.tipo !== 'conta') return res.status(403).json({ erro: 'Token inválido para esta ação' });
    req.conta = p.conta; next();
  } catch { return res.status(401).json({ erro: 'Sessão expirada — entre de novo' }); }
}

const respostaConta = (c, token) => ({ token, conta: { id: c.id, nome: c.nome, email: c.email, telefone: c.telefone } });

app.post('/api/conta/registrar', async (req, res) => {
  const { nome, email, telefone, senha } = req.body || {};
  if (!nome || !email || !senha) return res.status(400).json({ erro: 'Preencha nome, e-mail e senha' });
  if (String(senha).length < 6) return res.status(400).json({ erro: 'A senha precisa de ao menos 6 caracteres' });
  const mail = String(email).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return res.status(400).json({ erro: 'E-mail inválido' });
  try {
    const r = await pool.query(
      'INSERT INTO contas (nome, email, telefone, senha_hash) VALUES ($1,$2,$3,$4) RETURNING id, nome, email, telefone',
      [String(nome).trim(), mail, telefone || null, bcrypt.hashSync(senha, 10)]);
    const c = r.rows[0];
    res.json(respostaConta(c, assinarConta(c)));
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ erro: 'Já existe uma conta com este e-mail — faça login' });
    console.error(e); res.status(500).json({ erro: 'Erro ao criar conta' });
  }
});

app.post('/api/conta/login', async (req, res) => {
  const { email, senha } = req.body || {};
  const r = await pool.query('SELECT * FROM contas WHERE email=$1', [String(email || '').trim().toLowerCase()]);
  const c = r.rows[0];
  if (c && !c.senha_hash)
    return res.status(400).json({ erro: 'Esta conta entra com o Google — use o botão "Entrar com Google"' });
  if (!c || !bcrypt.compareSync(senha || '', c.senha_hash))
    return res.status(401).json({ erro: 'E-mail ou senha inválidos' });
  pool.query('UPDATE contas SET ultimo_acesso=now() WHERE id=$1', [c.id]).catch(() => {});
  res.json(respostaConta(c, assinarConta(c)));
});

app.get('/api/conta/me', authConta, async (req, res) => {
  const r = await pool.query('SELECT id, nome, email, telefone FROM contas WHERE id=$1', [req.conta]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Conta não encontrada' });
  res.json({ conta: r.rows[0] });
});

/* login com Google: o navegador manda o ID token e o servidor confere com o Google */
app.post('/api/conta/google', async (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return res.status(503).json({ erro: 'Login com Google não está configurado no servidor' });
  const credential = req.body?.credential;
  if (!credential) return res.status(400).json({ erro: 'Token do Google ausente' });
  try {
    const resp = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential));
    const g = await resp.json();
    if (!resp.ok || !g.email) return res.status(401).json({ erro: 'Não foi possível validar sua conta Google' });
    if (g.aud !== clientId) return res.status(401).json({ erro: 'Token do Google não pertence a este site' });
    if (g.email_verified === 'false' || g.email_verified === false)
      return res.status(401).json({ erro: 'Seu e-mail do Google não está verificado' });

    const email = String(g.email).toLowerCase();
    // acha pelo google_id ou pelo e-mail (quem já tinha conta com senha)
    const achou = await pool.query('SELECT * FROM contas WHERE google_id=$1 OR email=$2 LIMIT 1', [g.sub, email]);
    let conta;
    if (achou.rowCount) {
      conta = (await pool.query(
        `UPDATE contas SET google_id=$2, foto_url=COALESCE($3, foto_url), ultimo_acesso=now() WHERE id=$1
         RETURNING id, nome, email, telefone`, [achou.rows[0].id, g.sub, g.picture || null])).rows[0];
    } else {
      conta = (await pool.query(
        `INSERT INTO contas (nome, email, google_id, foto_url, ultimo_acesso)
         VALUES ($1,$2,$3,$4,now()) RETURNING id, nome, email, telefone`,
        [g.name || email.split('@')[0], email, g.sub, g.picture || null])).rows[0];
    }
    res.json({ token: assinarConta(conta), conta });
  } catch (e) { console.error('google login', e); res.status(500).json({ erro: 'Erro ao entrar com o Google' }); }
});

/* QR code do perfil curto — usado no cartaz A4 de avaliação */
app.get('/api/public/qrcode/:slug.svg', async (req, res) => {
  const f = await acharFisioPublico(req.params.slug);
  if (!f) return res.status(404).send('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const alvo = `https://${HOST_CURTO}/${f.slug || req.params.slug}`; // sempre o username atual
  const svg = await require('qrcode').toString(alvo, {
    type: 'svg', margin: 1, errorCorrectionLevel: 'M',
    color: { dark: '#0F2A2E', light: '#FFFFFF' },
  });
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(svg);
});

// QR da clínica: usa o domínio próprio quando ele está ativo
app.get('/api/public/qrcode-clinica/:slug.svg', async (req, res) => {
  const r = await pool.query(
    `SELECT slug, dominio, dominio_status FROM clinicas
     WHERE (slug=$1 OR ($2::boolean AND id::text=$1)) AND ativa`,
    [req.params.slug, UUID.test(req.params.slug)]);
  if (!r.rowCount) return res.status(404).send('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const c = r.rows[0];
  const alvo = c.dominio && c.dominio_status === 'ativo'
    ? `https://${c.dominio}`
    : `https://${HOST_CANONICO}/clinica/${c.slug}`;
  const svg = await require('qrcode').toString(alvo, {
    type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0F2A2E', light: '#FFFFFF' },
  });
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(svg);
});

/* ---------- AVALIAÇÕES DO PROFISSIONAL ---------- */
// públicas: média, distribuição e comentários
app.get('/api/public/avaliacoes/:fisio', async (req, res) => {
  const f = await acharFisioPublico(req.params.fisio);
  if (!f) return res.status(404).json({ erro: 'Profissional não encontrado' });
  const lista = await pool.query(`
    SELECT a.id, a.nota, a.comentario, a.criado_em, c.nome, c.foto_url,
           EXISTS (SELECT 1 FROM sessoes s JOIN pacientes p ON p.id = s.paciente_id
                   WHERE p.conta_id = a.conta_id AND s.fisio_id = a.fisio_id AND s.data <= CURRENT_DATE) AS paciente
    FROM avaliacoes a JOIN contas c ON c.id = a.conta_id
    WHERE a.fisio_id = $1 ORDER BY a.criado_em DESC LIMIT 50`, [f.id]);
  const notas = lista.rows.map(a => a.nota);
  const media = notas.length ? notas.reduce((s, n) => s + n, 0) / notas.length : null;
  const dist = [5, 4, 3, 2, 1].map(n => ({ nota: n, total: notas.filter(x => x === n).length }));
  res.json({
    total: notas.length,
    media: media === null ? null : Math.round(media * 10) / 10,
    distribuicao: dist,
    avaliacoes: lista.rows.map(a => ({
      ...a, nome: a.nome, primeiro_nome: String(a.nome).split(' ')[0],
    })),
  });
});

// minha avaliação para este profissional
app.get('/api/avaliacoes/:fisio/minha', authConta, async (req, res) => {
  const f = await acharFisioPublico(req.params.fisio);
  if (!f) return res.status(404).json({ erro: 'Profissional não encontrado' });
  const r = await pool.query('SELECT id, nota, comentario FROM avaliacoes WHERE fisio_id=$1 AND conta_id=$2',
    [f.id, req.conta]);
  res.json(r.rows[0] || null);
});

// cria ou atualiza a avaliação (uma por profissional, por conta)
app.post('/api/avaliacoes', authConta, async (req, res) => {
  const { fisio, nota, comentario } = req.body || {};
  const n = Number(nota);
  if (!(n >= 1 && n <= 5)) return res.status(400).json({ erro: 'Escolha de 1 a 5 estrelas' });
  const f = await acharFisioPublico(fisio);
  if (!f) return res.status(404).json({ erro: 'Profissional não encontrado' });
  const r = await pool.query(`
    INSERT INTO avaliacoes (fisio_id, conta_id, nota, comentario) VALUES ($1,$2,$3,$4)
    ON CONFLICT (fisio_id, conta_id) DO UPDATE
      SET nota = EXCLUDED.nota, comentario = EXCLUDED.comentario, atualizado_em = now()
    RETURNING id, nota, comentario`,
    [f.id, req.conta, n, (comentario || '').trim().slice(0, 600) || null]);
  const quem = (await pool.query('SELECT nome FROM contas WHERE id=$1', [req.conta])).rows[0];
  await notificar({
    cid: f.clinica_id, fisioId: f.id, tipo: 'avaliacao',
    titulo: `Nova avaliação: ${n} estrela${n > 1 ? 's' : ''}`,
    texto: `${(quem && quem.nome) || 'Um paciente'} avaliou ${f.nome}` +
      (comentario ? `: “${String(comentario).trim().slice(0, 120)}”` : '.'),
    link: '/app/equipe.html',
  });
  res.json(r.rows[0]);
});

app.delete('/api/avaliacoes/:fisio', authConta, async (req, res) => {
  const f = await acharFisioPublico(req.params.fisio);
  if (!f) return res.status(404).json({ erro: 'Profissional não encontrado' });
  await pool.query('DELETE FROM avaliacoes WHERE fisio_id=$1 AND conta_id=$2', [f.id, req.conta]);
  res.json({ ok: true });
});

// agendamentos da conta, em todas as clínicas
app.get('/api/conta/agendamentos', authConta, async (req, res) => {
  const r = await pool.query(`
    SELECT to_char(s.data, 'YYYY-MM-DD') AS data, s.hora, s.tipo, s.status, s.reserva,
           f.nome AS fisio_nome, f.slug AS fisio_slug, c.nome AS clinica_nome
    FROM sessoes s
    JOIN pacientes p ON p.id = s.paciente_id
    JOIN fisios f ON f.id = s.fisio_id
    JOIN clinicas c ON c.id = s.clinica_id
    WHERE p.conta_id = $1 AND s.data >= CURRENT_DATE - 30
    ORDER BY s.data DESC, s.hora`, [req.conta]);
  res.json(r.rows);
});

/* ---------- VERIFICAÇÃO DE E-MAIL ---------- */
const crypto = require('node:crypto');
const HORAS_TOKEN = 48;

function htmlVerificacao(nome, link) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;color:#0F2A2E;">
    <p style="font-size:15px;">Olá, ${esc(String(nome).split(' ')[0])}!</p>
    <p style="font-size:15px;line-height:1.6;">Sua conta no <b>PerFisio</b> foi criada. Confirme seu e-mail para
      garantir o acesso e receber os avisos da sua agenda:</p>
    <p style="margin:26px 0;">
      <a href="${link}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:bold;
        padding:13px 26px;border-radius:8px;display:inline-block;font-size:15px;">Confirmar meu e-mail</a>
    </p>
    <p style="font-size:13px;color:#64737A;line-height:1.6;">Ou copie e cole este endereço no navegador:<br>
      <span style="color:#0A8270;">${link}</span></p>
    <p style="font-size:13px;color:#64737A;line-height:1.6;">O link vale por ${HORAS_TOKEN} horas.
      Se não foi você quem criou a conta, pode ignorar esta mensagem.</p>
    <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · gestão e captação para fisioterapeutas</p>
  </div>`;
}

async function criarEnvioVerificacao(uid, email, nome, base) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(
    `UPDATE usuarios SET token_verificacao=$2, token_expira = now() + interval '${HORAS_TOKEN} hours' WHERE id=$1`,
    [uid, token]);
  const link = `${base}/verificar-email?t=${token}`;
  const r = await enviarEmail({
    para: email, assunto: 'Confirme seu e-mail no PerFisio', html: htmlVerificacao(nome, link),
  });
  if (!r.enviado) console.log('[verificação] link para', email, '→', link);
  return { ...r, link };
}

/* ---------- AUTH ---------- */
app.post('/api/auth/register', async (req, res) => {
  const { clinica, nome, email, senha } = req.body || {};
  if (!clinica || !nome || !email || !senha) return res.status(400).json({ erro: 'Preencha todos os campos' });
  if (senha.length < 6) return res.status(400).json({ erro: 'A senha precisa de ao menos 6 caracteres' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const dup = await client.query('SELECT 1 FROM usuarios WHERE email=$1', [email.toLowerCase()]);
    if (dup.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ erro: 'E-mail já cadastrado' }); }
    const c = (await client.query('INSERT INTO clinicas (nome,email) VALUES ($1,$2) RETURNING id', [clinica, email.toLowerCase()])).rows[0];
    const f = (await client.query('INSERT INTO fisios (clinica_id,nome,cor) VALUES ($1,$2,$3) RETURNING id', [c.id, nome, '#0DA189'])).rows[0];
    const hash = bcrypt.hashSync(senha, 10);
    const u = (await client.query(
      'INSERT INTO usuarios (clinica_id,nome,email,senha_hash,perfil,fisio_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, clinica_id, nome, email, perfil',
      [c.id, nome, email.toLowerCase(), hash, 'gestor', f.id])).rows[0];
    await seedClinica(client, c.id);
    await client.query('COMMIT');
    // de quem veio esta clínica: o ?ref guardado no navegador, ou a conversa que ela marcou
    await marcarIndicacao(c.id, email.toLowerCase(), (req.body || {}).ref);
    // veio de "é a minha clínica": liga a conta nova à ficha do diretório
    await fecharClaim(c.id, (req.body || {}).claim);
    await preencherSlugs();
    // manda o e-mail de confirmação (a conta já entra, mas fica pendente de verificação)
    const envio = await criarEnvioVerificacao(u.id, u.email, u.nome, urlBase(req)).catch(e => {
      console.error('falha ao enviar verificação', e); return { enviado: false };
    });
    res.json({
      token: sign(u),
      usuario: { ...u, clinica_nome: clinica, email_verificado: false },
      verificacao: { enviado: envio.enviado, para: u.email },
    });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ erro: 'Erro ao criar conta' });
  } finally { client.release(); }
});

/* cadastro e login do profissional com a conta Google: o navegador manda o ID token
   e o servidor confere com o Google. Quem já tem conta com o mesmo e-mail só entra. */
app.post('/api/auth/google', async (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return res.status(503).json({ erro: 'Entrar com o Google ainda não está configurado no servidor' });
  const credential = (req.body || {}).credential;
  if (!credential) return res.status(400).json({ erro: 'Token do Google ausente' });
  let g;
  try {
    const resp = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential));
    g = await resp.json();
    if (!resp.ok || !g.email) return res.status(401).json({ erro: 'Não foi possível validar sua conta Google' });
  } catch (e) { console.error('google auth', e); return res.status(500).json({ erro: 'Erro ao falar com o Google' }); }
  if (g.aud !== clientId) return res.status(401).json({ erro: 'Token do Google não pertence a este site' });
  if (g.email_verified === 'false' || g.email_verified === false)
    return res.status(401).json({ erro: 'Seu e-mail do Google não está verificado' });

  const email = String(g.email).toLowerCase();
  const nome = (g.name || email.split('@')[0]).trim();
  const achou = (await pool.query(
    `SELECT u.*, c.nome AS clinica_nome, c.ativa AS clinica_ativa FROM usuarios u
     LEFT JOIN clinicas c ON c.id = u.clinica_id WHERE u.google_id = $1 OR u.email = $2 LIMIT 1`,
    [g.sub, email])).rows[0];

  if (achou) { // já tem conta: só entra (e passa a aceitar o Google daqui pra frente)
    if (!achou.superadmin && achou.clinica_ativa === false)
      return res.status(403).json({ erro: 'Clínica desativada. Fale com o suporte do PerFisio.' });
    await pool.query(`UPDATE usuarios SET google_id=$2, email_verificado=true,
      verificado_em=COALESCE(verificado_em, now()), ultimo_acesso=now() WHERE id=$1`, [achou.id, g.sub]);
    esquecerPerfil(achou.id);
    return res.json({
      novo: false, token: sign(achou),
      usuario: { id: achou.id, clinica_id: achou.clinica_id, nome: achou.nome, email: achou.email, perfil: achou.perfil,
        fisio_id: achou.fisio_id, clinica_nome: achou.clinica_nome, superadmin: achou.superadmin, email_verificado: true },
    });
  }

  // conta nova: nasce verificada (o Google já confirmou o e-mail), com a clínica e a ficha do profissional
  const nomeClinica = String((req.body || {}).clinica || '').trim() || nome;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const c = (await client.query('INSERT INTO clinicas (nome,email) VALUES ($1,$2) RETURNING id', [nomeClinica, email])).rows[0];
    const f = (await client.query('INSERT INTO fisios (clinica_id,nome,cor) VALUES ($1,$2,$3) RETURNING id', [c.id, nome, '#0DA189'])).rows[0];
    const u = (await client.query(
      `INSERT INTO usuarios (clinica_id,nome,email,senha_hash,perfil,fisio_id,google_id,email_verificado,verificado_em,ultimo_acesso)
       VALUES ($1,$2,$3,$4,'gestor',$5,$6,true,now(),now()) RETURNING id, clinica_id, nome, email, perfil, fisio_id`,
      [c.id, nome, email, bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10), f.id, g.sub])).rows[0];
    await seedClinica(client, c.id);
    await client.query('COMMIT');
    // de quem veio esta clínica: o ?ref guardado no navegador, ou a conversa que ela marcou
    await marcarIndicacao(c.id, u.email, (req.body || {}).ref);
    await fecharClaim(c.id, (req.body || {}).claim);
    await preencherSlugs();
    res.json({ novo: true, token: sign(u), usuario: { ...u, clinica_nome: nomeClinica, email_verificado: true } });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('cadastro com google', e);
    res.status(500).json({ erro: 'Erro ao criar a conta com o Google' });
  } finally { client.release(); }
});

// confirma o e-mail pelo link recebido
app.get('/verificar-email', async (req, res, next) => {
  const token = String(req.query.t || '');
  let estado = 'invalido';
  if (token) {
    const r = await pool.query(
      `UPDATE usuarios SET email_verificado = true, verificado_em = now(), token_verificacao = NULL, token_expira = NULL
       WHERE token_verificacao = $1 AND token_expira > now() RETURNING nome, email`, [token]);
    if (r.rowCount) estado = 'ok';
    else {
      const expirado = await pool.query('SELECT 1 FROM usuarios WHERE token_verificacao = $1', [token]);
      estado = expirado.rowCount ? 'expirado' : 'invalido';
      // já verificado antes: o token some, então tratamos como sucesso silencioso
    }
  }
  try {
    await servirSeo(res, 'verificar-email.html', {
      titulo: estado === 'ok' ? 'E-mail confirmado — PerFisio' : 'Confirmação de e-mail — PerFisio',
      descricao: 'Confirmação de e-mail da sua conta PerFisio.',
      url: urlPublica(req, '/verificar-email'),
      dados: { estado },
    });
  } catch (e) { next(e); }
});

// estado da verificação + reenvio do link
app.get('/api/auth/verificacao', auth, async (req, res) => {
  const r = await pool.query('SELECT email, email_verificado, verificado_em FROM usuarios WHERE id=$1', [req.auth.uid]);
  res.json({ ...r.rows[0], smtp: smtpConfigurado() });
});

const reenvios = new Map(); // uid → timestamp do último envio
app.post('/api/auth/reenviar-verificacao', auth, async (req, res) => {
  const r = await pool.query('SELECT nome, email, email_verificado FROM usuarios WHERE id=$1', [req.auth.uid]);
  const u = r.rows[0];
  if (!u) return res.status(404).json({ erro: 'Usuário não encontrado' });
  if (u.email_verificado) return res.json({ ok: true, jaVerificado: true });
  const ultimo = reenvios.get(req.auth.uid) || 0;
  if (Date.now() - ultimo < 60_000)
    return res.status(429).json({ erro: 'Aguarde um minuto para pedir outro e-mail' });
  reenvios.set(req.auth.uid, Date.now());
  const envio = await criarEnvioVerificacao(req.auth.uid, u.email, u.nome, urlBase(req));
  res.json({ ok: true, enviado: envio.enviado, para: u.email });
});

app.post('/api/auth/login', async (req, res) => {
  const { email, senha } = req.body || {};
  const r = await pool.query(
    `SELECT u.*, c.nome AS clinica_nome, c.ativa AS clinica_ativa FROM usuarios u LEFT JOIN clinicas c ON c.id = u.clinica_id WHERE u.email=$1`,
    [(email || '').toLowerCase()]);
  const u = r.rows[0];
  if (!u || !bcrypt.compareSync(senha || '', u.senha_hash)) return res.status(401).json({ erro: 'E-mail ou senha inválidos' });
  if (!u.superadmin && u.clinica_ativa === false) return res.status(403).json({ erro: 'Clínica desativada. Fale com o suporte do PerFisio.' });
  if (u.perfil === 'fisio' && u.fisio_id) {
    const f = await pool.query('SELECT excluido_em FROM fisios WHERE id=$1', [u.fisio_id]);
    if (f.rowCount && f.rows[0].excluido_em) return res.status(403).json({ erro: 'Seu acesso foi desativado. Fale com a clínica.' });
  }
  pool.query('UPDATE usuarios SET ultimo_acesso=now() WHERE id=$1', [u.id]).catch(() => {});
  res.json({ token: sign(u), usuario: { id: u.id, clinica_id: u.clinica_id, nome: u.nome, email: u.email, perfil: u.perfil, fisio_id: u.fisio_id, clinica_nome: u.clinica_nome, superadmin: u.superadmin, email_verificado: u.email_verificado } });
});

app.get('/api/me', auth, async (req, res) => {
  const r = await pool.query(
    `SELECT u.id, u.clinica_id, u.nome, u.email, u.perfil, u.fisio_id, u.superadmin, u.email_verificado, c.nome AS clinica_nome FROM usuarios u LEFT JOIN clinicas c ON c.id=u.clinica_id WHERE u.id=$1`,
    [req.auth.uid]);
  if (!r.rowCount) return res.status(401).json({ erro: 'Usuário não encontrado' });
  const eu = { ...r.rows[0], clinica_origem: r.rows[0].clinica_id };
  eu.vinculos = await vinculosDaPessoa(eu.fisio_id);
  if (req.contexto) { // visto de outra clínica: dados de lá, perfil fisioterapeuta
    const v = eu.vinculos.find(x => x.clinica_id === req.contexto.cid);
    Object.assign(eu, { clinica_id: v.clinica_id, clinica_nome: v.clinica_nome, perfil: 'fisio', fisio_id: v.fisio_id });
  }
  res.json(eu);
});

/* ---------- CLÍNICA (config + perfil público) ---------- */
app.get('/api/clinica', auth, async (req, res) => {
  // nunca devolver o bytea do logo no JSON
  const r = await pool.query(`SELECT id, nome, slug, cnpj, telefone, email, endereco, horario, resp_tecnico, perfil, ativa,
     plano_social, dominio, dominio_status, assinatura_status, licencas, criado_em,
     (logo IS NOT NULL) AS tem_logo FROM clinicas WHERE id=$1`, [req.auth.cid]);
  res.json(r.rows[0]);
});
app.put('/api/clinica', auth, async (req, res) => {
  const { nome, cnpj, telefone, email, endereco, horario, resp_tecnico, perfil } = req.body || {};
  const r = await pool.query(
    `UPDATE clinicas SET nome=COALESCE($2,nome), cnpj=COALESCE($3,cnpj), telefone=COALESCE($4,telefone),
     email=COALESCE($5,email), endereco=COALESCE($6,endereco), horario=COALESCE($7,horario),
     resp_tecnico=COALESCE($8,resp_tecnico), perfil=COALESCE($9,perfil) WHERE id=$1
     RETURNING id, nome, slug, cnpj, telefone, email, endereco, horario, resp_tecnico, perfil, ativa,
     plano_social, dominio, dominio_status, assinatura_status, licencas, criado_em,
     (logo IS NOT NULL) AS tem_logo`,
    [req.auth.cid, nome, cnpj, telefone, email, endereco, horario, resp_tecnico, perfil ? JSON.stringify(perfil) : null]);
  res.json(r.rows[0]);
});

/* ---------- USUÁRIOS ---------- */
app.get('/api/usuarios', auth, async (req, res) => {
  const r = await pool.query(
    `SELECT u.id, u.nome, u.email, u.perfil, u.fisio_id, f.nome AS fisio_nome, u.ultimo_acesso, u.criado_em
     FROM usuarios u LEFT JOIN fisios f ON f.id = u.fisio_id AND f.clinica_id = u.clinica_id
     WHERE u.clinica_id=$1 ORDER BY u.criado_em`, [req.auth.cid]);
  res.json(r.rows);
});
app.post('/api/usuarios', auth, async (req, res) => {
  const { nome, email, senha, perfil, fisio_id } = req.body || {};
  if (!nome || !email || !senha) return res.status(400).json({ erro: 'Preencha nome, e-mail e senha' });
  let fid = null;
  if (fisio_id) {
    const f = await pool.query('SELECT id FROM fisios WHERE id=$1 AND clinica_id=$2', [fisio_id, req.auth.cid]);
    if (!f.rowCount) return res.status(400).json({ erro: 'Profissional não encontrado' });
    const ja = await pool.query('SELECT 1 FROM usuarios WHERE fisio_id=$1', [fisio_id]);
    if (ja.rowCount) return res.status(409).json({ erro: 'Este profissional já tem um acesso vinculado' });
    fid = fisio_id;
  }
  const papel = perfil || 'fisio';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      // criado pelo gestor da clínica: já entra verificado, sem o aviso de confirmar e-mail
      `INSERT INTO usuarios (clinica_id,nome,email,senha_hash,perfil,fisio_id,email_verificado,verificado_em)
       VALUES ($1,$2,$3,$4,$5,$6,true,now()) RETURNING id, nome, email, perfil, fisio_id`,
      [req.auth.cid, nome, email.toLowerCase(), bcrypt.hashSync(senha, 10), papel, fid]);
    const u = r.rows[0];
    /* usuário com perfil de fisioterapeuta também entra na Equipe — senão ele
       teria login mas nenhuma ficha, agenda ou comissão                        */
    if (papel === 'fisio' && !fid) {
      u.fisio_id = await criarFichaFisio(client, req.auth.cid, u.id, nome);
      u.fisio_criado = true;
    }
    await client.query('COMMIT');
    if (u.fisio_criado) await preencherSlugs();
    res.json(u);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(409).json({ erro: 'E-mail já cadastrado' });
  } finally { client.release(); }
});

const CORES_FISIO = ['#0DA189', '#2D7DD2', '#7C5CBF', '#D9820B', '#C2456B'];
/* cria a ficha do profissional na Equipe e amarra ao usuário que acabou de nascer */
async function criarFichaFisio(exec, cid, usuarioId, nome) {
  const f = await exec.query(
    'INSERT INTO fisios (clinica_id, nome, cor, ativo) VALUES ($1,$2,$3,true) RETURNING id',
    [cid, nome, CORES_FISIO[Math.floor(Math.random() * CORES_FISIO.length)]]);
  await exec.query('UPDATE usuarios SET fisio_id=$2 WHERE id=$1', [usuarioId, f.rows[0].id]);
  esquecerPerfil(usuarioId);
  return f.rows[0].id;
}

/* ---------- ACESSO DO PROFISSIONAL (usuários & permissões) ----------
   Todo fisioterapeuta cadastrado com e-mail vira também um usuário do sistema,
   com perfil "fisio" e vinculado ao seu registro na equipe — assim ele entra
   no app e cai direto na própria agenda.                                      */
const ALFABETO_SENHA = 'abcdefghjkmnpqrstuvwxyz23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const senhaProvisoria = (n = 8) =>
  [...crypto.randomBytes(n)].map(b => ALFABETO_SENHA[b % ALFABETO_SENHA.length]).join('');

const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function erroHttp(status, msg) { const e = new Error(msg); e.status = status; return e; }

/* cria (ou atualiza) o login do profissional. `exec` é o pool ou um client de transação */
async function darAcessoAoFisio(exec, { cid, fisioId, nome, email, senha }) {
  const mail = String(email || '').trim().toLowerCase();
  if (!EMAIL_OK.test(mail)) throw erroHttp(400, 'Informe um e-mail de acesso válido');
  if (senha && String(senha).length < 6) throw erroHttp(400, 'A senha provisória precisa de pelo menos 6 caracteres');

  const atual = (await exec.query(
    'SELECT id, email, perfil FROM usuarios WHERE fisio_id=$1 AND clinica_id=$2 LIMIT 1', [fisioId, cid])).rows[0];
  const emUso = (await exec.query('SELECT id FROM usuarios WHERE email=$1', [mail])).rows[0];
  if (emUso && (!atual || emUso.id !== atual.id))
    throw erroHttp(409, 'Este e-mail já está em uso por outro usuário do sistema');

  const nova = senha || (atual ? null : senhaProvisoria());

  if (atual) {
    await exec.query(
      `UPDATE usuarios SET email=$2, nome=COALESCE($3, nome),
       senha_hash=COALESCE($4, senha_hash), email_verificado=true, verificado_em=COALESCE(verificado_em, now())
       WHERE id=$1`,
      [atual.id, mail, nome || null, nova ? bcrypt.hashSync(nova, 10) : null]);
    esquecerPerfil(atual.id);
    return { criado: false, usuario_id: atual.id, email: mail, senha: nova, perfil: atual.perfil };
  }

  const r = await exec.query(
    `INSERT INTO usuarios (clinica_id, nome, email, senha_hash, perfil, fisio_id, email_verificado, verificado_em)
     VALUES ($1,$2,$3,$4,'fisio',$5,true,now()) RETURNING id`,
    [cid, nome || mail, mail, bcrypt.hashSync(nova, 10), fisioId]);
  return { criado: true, usuario_id: r.rows[0].id, email: mail, senha: nova, perfil: 'fisio' };
}

/* rota específica: precisa vir ANTES do CRUD genérico /api/:table */
// cidade do profissional só entra se for um município do IBGE, gravada como "Cidade/UF"
// (é dela que saem os endereços /fisioterapeuta-{cidade}/{username})
const MUNICIPIOS = (() => {
  const lista = JSON.parse(require('fs').readFileSync(path.join(__dirname, '..', 'assets', 'data', 'municipios-br.json'), 'utf8'));
  const chave = s => String(s || '').normalize('NFD').replace(new RegExp("[" + String.fromCharCode(0x300) + "-" + String.fromCharCode(0x36f) + "]", "g"), '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const mapa = new Map();
  for (const uf in lista) for (const nome of lista[uf]) mapa.set(`${chave(nome)}|${uf}`, `${nome}/${uf}`);
  return { chave, mapa };
})();
function normalizarCidade(bruto) {
  const txt = String(bruto == null ? '' : bruto).trim();
  if (!txt) return null;
  const m = txt.match(/^(.*?)\s*[\/,\-–]\s*([A-Za-z]{2})$/);
  const achada = m && MUNICIPIOS.mapa.get(`${MUNICIPIOS.chave(m[1])}|${m[2].toUpperCase()}`);
  if (!achada) throw new Error('Escolha o estado e a cidade na lista');
  return achada;
}
app.use((req, res, next) => {
  if (!['POST', 'PUT'].includes(req.method) || !/^\/api\/(admin\/)?fisios(\/[\w-]+)?$/.test(req.path)) return next();
  if (!req.body || req.body.cidade === undefined) return next();
  try { req.body.cidade = normalizarCidade(req.body.cidade); next(); }
  catch (e) { res.status(400).json({ erro: e.message }); }
});

app.post('/api/fisios', auth, async (req, res) => {
  if (!req.body || !String(req.body.nome || '').trim())
    return res.status(400).json({ erro: 'Informe o nome do profissional' });
  const cols = TABLES.fisios.filter(c => req.body[c] !== undefined);
  const vals = cols.map(c => req.body[c] === '' ? null : req.body[c]);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const novo = await client.query(
      `INSERT INTO fisios (clinica_id, ${cols.join(',')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(',')}) RETURNING id`,
      [req.auth.cid, ...vals]);
    const id = novo.rows[0].id;
    let acesso = null;
    if (String(req.body.email || '').trim())
      acesso = await darAcessoAoFisio(client, {
        cid: req.auth.cid, fisioId: id, nome: req.body.nome, email: req.body.email, senha: req.body.senha,
      });
    await client.query('COMMIT');
    await preencherSlugs();
    const f = await pool.query(`SELECT ${SELECT_COLS.fisios} FROM fisios WHERE id=$1`, [id]);
    res.json({ ...f.rows[0], acesso });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (!e.status) console.error(e);
    res.status(e.status || 400).json({ erro: e.status ? e.message : 'Dados inválidos' });
  } finally { client.release(); }
});

app.post('/api/fisios/:id/acesso', auth, async (req, res) => {
  const f = (await pool.query('SELECT id, nome FROM fisios WHERE id=$1 AND clinica_id=$2',
    [req.params.id, req.auth.cid])).rows[0];
  if (!f) return res.status(404).json({ erro: 'Profissional não encontrado' });
  // quem atende em mais de uma clínica tem um login só, cuidado pela clínica de onde ele veio
  const deFora = await pool.query(`
    SELECT 1 FROM fisios eu JOIN fisios o ON o.pessoa_id = eu.pessoa_id AND o.id <> eu.id
    JOIN usuarios u ON u.fisio_id = o.id WHERE eu.id = $1 LIMIT 1`, [f.id]);
  if (deFora.rowCount) return res.status(400).json({ erro: 'Este profissional já tem login próprio no PerFisio — ele usa o mesmo acesso em todas as clínicas' });
  try {
    const acesso = await darAcessoAoFisio(pool, {
      cid: req.auth.cid, fisioId: f.id, nome: f.nome,
      email: (req.body || {}).email, senha: (req.body || {}).senha,
    });
    res.json(acesso);
  } catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 400).json({ erro: e.status ? e.message : 'Não foi possível criar o acesso' });
  }
});

app.delete('/api/fisios/:id/acesso', auth, async (req, res) => {
  const u = (await pool.query('SELECT id, perfil FROM usuarios WHERE fisio_id=$1 AND clinica_id=$2',
    [req.params.id, req.auth.cid])).rows[0];
  if (!u) return res.json({ ok: true, removido: false });
  if (u.id === req.auth.uid) return res.status(400).json({ erro: 'Você não pode remover o seu próprio acesso' });
  if (u.perfil === 'gestor') return res.status(400).json({ erro: 'Este acesso é de um gestor — remova em Configurações → Usuários' });
  const outras = await pool.query(`
    SELECT 1 FROM fisios eu JOIN fisios o ON o.pessoa_id = eu.pessoa_id AND o.id <> eu.id AND o.excluido_em IS NULL
    WHERE eu.id = $1 LIMIT 1`, [req.params.id]);
  if (outras.rowCount) return res.status(400).json({
    erro: 'Este profissional também atende em outra clínica com este login. Para desligá-lo daqui, exclua-o da equipe — o acesso às outras clínicas continua.',
  });
  await pool.query('DELETE FROM usuarios WHERE id=$1 AND clinica_id=$2', [u.id, req.auth.cid]);
  res.json({ ok: true, removido: true });
});

/* ---------- USERNAME DO PROFISSIONAL (perfis.io/username) ----------
   O próprio profissional, a clínica ou o superadmin podem trocar o endereço. O antigo
   nunca é liberado para outra pessoa: vira apelido e redireciona para o novo — assim
   cartão de visita e cartaz com QR code já impressos continuam levando ao lugar certo. */
const SLUGS_RESERVADOS = new Set(['api', 'assets', 'admin', 'app', 'www', 'login', 'entrar', 'sair', 'cadastro', 'registro',
  'conta', 'contas', 'perfisio', 'perfis', 'perfil', 'perfil-curto', 'fisioterapeuta', 'fisioterapeutas', 'fisio', 'clinica',
  'clinicas', 'blog', 'planos', 'precos', 'agenda', 'agendar', 'reserva', 'reservas', 'suporte', 'ajuda', 'contato', 'sobre',
  'termos', 'privacidade', 'sitemap', 'robots', 'favicon', 'verificar-email', 'cidade', 'cidades', 'busca', 'buscar', 'site',
  'novo', 'nova', 'editar', 'config', 'configuracoes', 'dashboard',
  'vaga', 'vagas', 'candidatura', 'candidaturas', 'curso', 'cursos', 'inscricao', 'loja']);

function validarUsername(bruto) {
  const s = String(bruto || '').trim().toLowerCase();
  if (s.length < 3 || s.length > 40) return { erro: 'Use de 3 a 40 caracteres' };
  if (!/^[a-z0-9-]+$/.test(s)) return { erro: 'Use só letras sem acento, números e hífen' };
  if (s.startsWith('-') || s.endsWith('-') || s.includes('--')) return { erro: 'O hífen não pode ficar no começo, no fim nem repetido' };
  if (SLUGS_RESERVADOS.has(s)) return { erro: 'Este endereço é reservado pelo PerFisio' };
  return { slug: s };
}

// por que este endereço não pode ser deste profissional (null = pode)
async function slugIndisponivel(bruto, fisioId) {
  const v = validarUsername(bruto);
  if (v.erro) return v.erro;
  if ((await pool.query('SELECT 1 FROM fisios WHERE slug=$1 AND id<>$2', [v.slug, fisioId])).rowCount)
    return 'Este endereço já está em uso';
  const apelido = (await pool.query('SELECT fisio_id FROM fisio_slugs_antigos WHERE slug=$1', [v.slug])).rows[0];
  if (apelido && apelido.fisio_id !== fisioId) return 'Este endereço já está em uso';
  return null;
}

async function trocarSlugFisio(fisioId, bruto, cid) {
  const v = validarUsername(bruto);
  if (v.erro) throw erroHttp(400, v.erro);
  const f = (await pool.query(
    `SELECT id, slug FROM fisios WHERE id=$1 AND excluido_em IS NULL${cid ? ' AND clinica_id=$2' : ''}`,
    cid ? [fisioId, cid] : [fisioId])).rows[0];
  if (!f) throw erroHttp(404, 'Profissional não encontrado');
  if (f.slug === v.slug) return { slug: v.slug, mudou: false };
  const motivo = await slugIndisponivel(v.slug, f.id);
  if (motivo) throw erroHttp(409, motivo);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM fisio_slugs_antigos WHERE slug=$1 AND fisio_id=$2', [v.slug, f.id]); // retomou um antigo
    if (f.slug) await client.query(
      'INSERT INTO fisio_slugs_antigos (slug, fisio_id) VALUES ($1,$2) ON CONFLICT (slug) DO NOTHING', [f.slug, f.id]);
    await client.query('UPDATE fisios SET slug=$2 WHERE id=$1', [f.id, v.slug]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.code === '23505') throw erroHttp(409, 'Este endereço já está em uso');
    throw e;
  } finally { client.release(); }
  return { slug: v.slug, mudou: true, anterior: f.slug };
}

// endereço antigo → endereço atual do mesmo profissional
async function slugAtualPorApelido(slug) {
  const r = await pool.query(
    'SELECT f.slug FROM fisio_slugs_antigos a JOIN fisios f ON f.id = a.fisio_id WHERE a.slug=$1', [String(slug || '')]);
  return r.rowCount ? r.rows[0].slug : null;
}

app.get('/api/fisios/slug-disponivel', auth, async (req, res) => {
  const motivo = await slugIndisponivel(req.query.slug, req.query.id || NADA);
  res.json({ disponivel: !motivo, motivo, slug: String(req.query.slug || '').trim().toLowerCase() });
});

app.put('/api/fisios/:id/slug', auth, async (req, res) => {
  try { res.json(await trocarSlugFisio(req.params.id, (req.body || {}).slug, req.auth.cid)); }
  catch (e) { if (!e.status) throw e; res.status(e.status).json({ erro: e.message }); }
});

/* ---------- PACOTES DA CLÍNICA NO PERFIL DO PROFISSIONAL ----------
   A clínica cria pacotes e planos (Financeiro → Pacotes & Planos); cada profissional liga ou
   desliga os que oferece. Sem escolha salva vale o padrão: pacotes e planos aparecem, avulsas
   não — a consulta individual do perfil usa o valor da consulta do próprio profissional. */
const PACOTE_ATIVO_SQL = `COALESCE(fp.ativo, p.tipo <> 'avulsa')`;

app.get('/api/fisios/:id/pacotes', auth, async (req, res) => {
  const f = await pool.query('SELECT id FROM fisios WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  if (!f.rowCount) return res.status(404).json({ erro: 'Profissional não encontrado' });
  const r = await pool.query(`
    SELECT p.id, p.nome, p.descricao, p.valor, p.sessoes, p.tipo, ${PACOTE_ATIVO_SQL} AS ativo
    FROM pacotes p LEFT JOIN fisio_pacotes fp ON fp.pacote_id = p.id AND fp.fisio_id = $2
    WHERE p.clinica_id = $1 ORDER BY p.valor`, [req.auth.cid, req.params.id]);
  res.json(r.rows.map(x => ({ ...x, valor: Number(x.valor) })));
});

app.put('/api/fisios/:id/pacotes', auth, async (req, res) => {
  const ativos = new Set(Array.isArray((req.body || {}).ativos) ? req.body.ativos.map(String) : []);
  const f = await pool.query('SELECT id FROM fisios WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  if (!f.rowCount) return res.status(404).json({ erro: 'Profissional não encontrado' });
  const pacs = await pool.query('SELECT id FROM pacotes WHERE clinica_id=$1', [req.auth.cid]);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const p of pacs.rows)
      await client.query(
        `INSERT INTO fisio_pacotes (fisio_id, pacote_id, ativo) VALUES ($1,$2,$3)
         ON CONFLICT (fisio_id, pacote_id) DO UPDATE SET ativo = EXCLUDED.ativo`,
        [req.params.id, p.id, ativos.has(p.id)]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
  res.json({ ok: true, ativos: pacs.rows.filter(p => ativos.has(p.id)).length, total: pacs.rowCount });
});

/* exclusão do profissional: solta o vínculo do login antes de apagar.
   Se a pessoa atende em outras clínicas, sai só desta: o login passa a apontar para a ficha de
   outra clínica e, se esta ficha era a do perfil público, endereço, foto e textos vão junto.   */
const CAMPOS_PERFIL = ['publico', 'especialidades', 'domiciliar', 'bairro', 'cidade', 'lat', 'lng', 'bio',
  'whatsapp', 'tratamentos', 'regioes', 'instagram', 'foto', 'foto_mime'];
app.delete('/api/fisios/:id', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const f = (await client.query('SELECT * FROM fisios WHERE id=$1 AND clinica_id=$2 FOR UPDATE',
      [req.params.id, req.auth.cid])).rows[0];
    if (!f) { await client.query('ROLLBACK'); return res.json({ ok: false }); }
    const vivas = (await client.query(
      'SELECT id, clinica_id FROM fisios WHERE pessoa_id=$1 AND excluido_em IS NULL ORDER BY criado_em, id', [f.pessoa_id])).rows;
    const outras = vivas.filter(x => x.id !== f.id);
    if (outras.length) {
      const herdeira = outras[0];
      if (vivas[0].id === f.id) {
        await client.query('UPDATE fisios SET slug=NULL WHERE id=$1', [f.id]);
        await client.query(
          `UPDATE fisios SET slug=$2, ${CAMPOS_PERFIL.map((c, i) => `${c}=$${i + 3}`).join(', ')} WHERE id=$1`,
          [herdeira.id, f.slug, ...CAMPOS_PERFIL.map(c => f[c])]);
        await client.query('UPDATE fisio_slugs_antigos SET fisio_id=$2 WHERE fisio_id=$1', [f.id, herdeira.id]);
        await client.query('UPDATE fisio_fotos SET fisio_id=$2 WHERE fisio_id=$1', [f.id, herdeira.id]);
      }
      const logins = (await client.query('SELECT id, perfil FROM usuarios WHERE fisio_id=$1', [f.id])).rows;
      for (const u of logins) {
        if (u.perfil === 'fisio') // o login do fisioterapeuta muda de casa
          await client.query('UPDATE usuarios SET fisio_id=$2, clinica_id=$3 WHERE id=$1', [u.id, herdeira.id, herdeira.clinica_id]);
        else // gestor/recepção continua na clínica dele, ligado à ficha que sobrou
          await client.query('UPDATE usuarios SET fisio_id=$2 WHERE id=$1', [u.id, herdeira.id]);
        esquecerPerfil(u.id);
      }
    } else {
      const soltos = await client.query(
        'UPDATE usuarios SET fisio_id=NULL WHERE fisio_id=$1 AND clinica_id=$2 RETURNING id', [f.id, req.auth.cid]);
      soltos.rows.forEach(u => esquecerPerfil(u.id));
    }
    const r = await client.query('DELETE FROM fisios WHERE id=$1 AND clinica_id=$2', [f.id, req.auth.cid]);
    await client.query('COMMIT');
    res.json({ ok: r.rowCount > 0, continua_em: outras.length });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});

/* ---------- SINO DE NOTIFICAÇÕES ----------
   O que chegou enquanto ninguém olhava: agendamento pelo site, remarcação,
   cancelamento, contato novo e avaliação de paciente. Quem tem perfil de
   fisioterapeuta vê só os avisos dele; gestão e recepção veem os da clínica. */
async function notificar({ cid, fisioId = null, tipo = 'info', titulo, texto, link }) {
  if (!cid || !titulo) return;
  try {
    await pool.query(
      `INSERT INTO notificacoes (clinica_id, fisio_id, tipo, titulo, texto, link) VALUES ($1,$2,$3,$4,$5,$6)`,
      [cid, fisioId, tipo, String(titulo).slice(0, 140),
       texto ? String(texto).slice(0, 400) : null, link ? String(link).slice(0, 160) : null]);
  } catch (e) { console.error('aviso não gravado:', e.message); } // notificação nunca derruba o fluxo
}

// a ficha do profissional quando quem pede é um perfil fisioterapeuta (senão, null = clínica toda)
async function fisioDoPedido(req) {
  if (!req.perfilFisio) return null;
  if (req.contexto) return req.contexto.fisio_id;
  const u = await perfilDoUsuario(req.auth.uid);
  return u.fisio_id || NADA;
}

app.get('/api/notificacoes', auth, async (req, res) => {
  const meu = await fisioDoPedido(req);
  const r = await pool.query(
    `SELECT id, tipo, titulo, texto, link, lida, criado_em FROM notificacoes
     WHERE clinica_id = $1 ${meu ? 'AND fisio_id = $2' : ''}
     ORDER BY criado_em DESC LIMIT 30`,
    meu ? [req.auth.cid, meu] : [req.auth.cid]);
  res.json({ naoLidas: r.rows.filter(n => !n.lida).length, itens: r.rows });
});

app.post('/api/notificacoes/lidas', auth, async (req, res) => {
  const meu = await fisioDoPedido(req);
  await pool.query(
    `UPDATE notificacoes SET lida = true WHERE clinica_id = $1 AND NOT lida ${meu ? 'AND fisio_id = $2' : ''}`,
    meu ? [req.auth.cid, meu] : [req.auth.cid]);
  res.json({ ok: true });
});

/* ---------- CONVITE: profissional que já atende em outra clínica ----------
   A clínica convida pelo e-mail de login; a pessoa aceita no app dela. Ao aceitar nasce a
   ficha desta clínica (sem perfil público próprio) ligada às outras pelo pessoa_id.          */
app.get('/api/fisios/convites', auth, async (req, res) => {
  const r = await pool.query(`
    SELECT cv.id, cv.email, cv.status, cv.criado_em, cv.respondido_em,
      (SELECT f.nome FROM fisios f WHERE f.pessoa_id = cv.pessoa_id ORDER BY f.criado_em LIMIT 1) AS nome
    FROM convites_clinica cv
    WHERE cv.clinica_id = $1 AND (cv.status = 'pendente' OR cv.respondido_em > now() - interval '15 days')
    ORDER BY cv.criado_em DESC`, [req.auth.cid]);
  res.json(r.rows);
});

app.post('/api/fisios/convites', auth, async (req, res) => {
  const mail = String((req.body || {}).email || '').trim().toLowerCase();
  if (!EMAIL_OK.test(mail)) return res.status(400).json({ erro: 'Informe o e-mail que o profissional usa para entrar no PerFisio' });
  const alvo = (await pool.query(`
    SELECT f.pessoa_id, f.nome FROM usuarios u
    JOIN fisios f ON f.id = u.fisio_id AND f.excluido_em IS NULL
    WHERE u.email = $1 AND NOT u.superadmin`, [mail])).rows[0];
  if (!alvo) return res.status(404).json({
    erro: 'Nenhum fisioterapeuta com login no PerFisio usa este e-mail. Se ele ainda não tem conta, cadastre em "+ Novo profissional".',
  });
  const ja = await pool.query('SELECT 1 FROM fisios WHERE pessoa_id=$1 AND clinica_id=$2 AND excluido_em IS NULL',
    [alvo.pessoa_id, req.auth.cid]);
  if (ja.rowCount) return res.status(409).json({ erro: `${alvo.nome} já faz parte da sua equipe` });
  const r = await pool.query(
    `INSERT INTO convites_clinica (clinica_id, pessoa_id, email, convidado_por) VALUES ($1,$2,$3,$4)
     ON CONFLICT (clinica_id, pessoa_id) WHERE status = 'pendente' DO NOTHING RETURNING id`,
    [req.auth.cid, alvo.pessoa_id, mail, req.auth.uid]);
  if (!r.rowCount) return res.status(409).json({ erro: `Já existe um convite esperando a resposta de ${alvo.nome}` });
  const clinica = (await pool.query('SELECT nome FROM clinicas WHERE id=$1', [req.auth.cid])).rows[0];
  let email_enviado = false;
  try {
    const envio = await enviarEmail({
      para: mail,
      assunto: `${clinica.nome} convidou você para a equipe no PerFisio`,
      html: `<p>Olá, ${esc(alvo.nome.split(' ')[0])}!</p>
        <p><b>${esc(clinica.nome)}</b> quer ter você na equipe pelo PerFisio.</p>
        <p>Sua agenda continua uma só: você vê os atendimentos de todas as clínicas juntos, e cada clínica
        enxerga apenas os próprios pacientes — dos outros horários, só que estão ocupados.</p>
        <p><a href="${urlBase(req)}/login.html">Entre no PerFisio</a> para aceitar ou recusar o convite.</p>`,
    });
    email_enviado = !!(envio && envio.enviado !== false);
  } catch (e) { console.error('convite: e-mail não enviado —', e.message); }
  res.json({ ok: true, id: r.rows[0].id, nome: alvo.nome, email_enviado });
});

app.delete('/api/fisios/convites/:id', auth, async (req, res) => {
  const r = await pool.query(
    `UPDATE convites_clinica SET status='cancelado', respondido_em=now() WHERE id=$1 AND clinica_id=$2 AND status='pendente'`,
    [req.params.id, req.auth.cid]);
  res.json({ ok: r.rowCount > 0 });
});

// lado do profissional: convites pendentes para a pessoa deste login
app.get('/api/convites', auth, async (req, res) => {
  const r = await pool.query(`
    SELECT cv.id, cv.criado_em, c.nome AS clinica_nome, c.endereco AS clinica_endereco, quem.nome AS convidado_por
    FROM convites_clinica cv
    JOIN clinicas c ON c.id = cv.clinica_id AND c.ativa AND c.excluida_em IS NULL
    JOIN usuarios u ON u.id = $1
    JOIN fisios eu ON eu.id = u.fisio_id AND eu.pessoa_id = cv.pessoa_id
    LEFT JOIN usuarios quem ON quem.id = cv.convidado_por
    WHERE cv.status = 'pendente' ORDER BY cv.criado_em`, [req.auth.uid]);
  res.json(r.rows);
});

app.post('/api/convites/:id/:acao', auth, async (req, res) => {
  const { id, acao } = req.params;
  if (!['aceitar', 'recusar'].includes(acao)) return res.status(404).json({ erro: 'Ação inválida' });
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(404).json({ erro: 'Convite não encontrado' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cv = (await client.query(`
      SELECT cv.id, cv.clinica_id, cv.pessoa_id, c.nome AS clinica_nome, eu.id AS eu_id
      FROM convites_clinica cv
      JOIN clinicas c ON c.id = cv.clinica_id AND c.ativa AND c.excluida_em IS NULL
      JOIN usuarios u ON u.id = $2
      JOIN fisios eu ON eu.id = u.fisio_id AND eu.pessoa_id = cv.pessoa_id
      WHERE cv.id = $1 AND cv.status = 'pendente' FOR UPDATE OF cv`, [id, req.auth.uid])).rows[0];
    if (!cv) { await client.query('ROLLBACK'); return res.status(404).json({ erro: 'Convite não encontrado ou já respondido' }); }
    let ficha = null;
    if (acao === 'aceitar') {
      const existente = (await client.query(
        'SELECT id FROM fisios WHERE pessoa_id=$1 AND clinica_id=$2 AND excluido_em IS NULL', [cv.pessoa_id, cv.clinica_id])).rows[0];
      ficha = existente ? existente.id : (await client.query(`
        INSERT INTO fisios (clinica_id, pessoa_id, nome, crefito, esp, cor, especialidades, cidade, bairro, domiciliar, ativo, publico)
        SELECT $1, pessoa_id, nome, crefito, esp, cor, especialidades, cidade, bairro, domiciliar, true, false
        FROM fisios WHERE id = $2 RETURNING id`, [cv.clinica_id, cv.eu_id])).rows[0].id;
    }
    await client.query('UPDATE convites_clinica SET status=$2, respondido_em=now() WHERE id=$1',
      [cv.id, acao === 'aceitar' ? 'aceito' : 'recusado']);
    await client.query('COMMIT');
    if (ficha) await preencherSlugs();
    esquecerPerfil(req.auth.uid);
    res.json({ ok: true, clinica_id: cv.clinica_id, clinica_nome: cv.clinica_nome, fisio_id: ficha });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});

/* ---------- ANEXOS (fotos/arquivos do prontuário, bytea no Postgres) ---------- */
const MAX_ANEXO = 8 * 1024 * 1024; // 8 MB
const MIMES_OK = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'];

app.get('/api/anexos', auth, async (req, res) => {
  if (!req.query.paciente_id) return res.status(400).json({ erro: 'Informe paciente_id' });
  const r = await pool.query(
    'SELECT id, paciente_id, tratamento_id, nome, mime, tamanho, criado_em FROM anexos WHERE clinica_id=$1 AND paciente_id=$2 ORDER BY criado_em DESC',
    [req.auth.cid, req.query.paciente_id]);
  res.json(r.rows);
});

app.post('/api/anexos', auth, async (req, res) => {
  const { paciente_id, tratamento_id, nome, mime, dados } = req.body || {};
  if (!paciente_id || !nome || !mime || !dados) return res.status(400).json({ erro: 'Dados incompletos' });
  if (!MIMES_OK.includes(mime)) return res.status(400).json({ erro: 'Formato não suportado (use JPG, PNG, WebP ou PDF)' });
  const buf = Buffer.from(dados, 'base64');
  if (!buf.length || buf.length > MAX_ANEXO) return res.status(400).json({ erro: 'Arquivo vazio ou maior que 8 MB' });
  const pac = await pool.query('SELECT 1 FROM pacientes WHERE id=$1 AND clinica_id=$2', [paciente_id, req.auth.cid]);
  if (!pac.rowCount) return res.status(404).json({ erro: 'Paciente não encontrado' });
  const r = await pool.query(
    'INSERT INTO anexos (clinica_id, paciente_id, tratamento_id, nome, mime, tamanho, dados) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, nome, mime, tamanho, criado_em',
    [req.auth.cid, paciente_id, tratamento_id || null, nome, mime, buf.length, buf]);
  res.json(r.rows[0]);
});

// arquivo em si — aceita token no header OU em ?t= (para <img src>)
app.get('/api/anexos/:id/arquivo', async (req, res) => {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.t;
  let payload;
  try { payload = jwt.verify(token || '', JWT_SECRET); }
  catch { return res.status(401).json({ erro: 'Não autenticado' }); }
  // ?c= : anexo de paciente de outra clínica onde a mesma pessoa atende (validado no middleware)
  const cid = req.contexto ? req.contexto.cid : (req.cidReal || payload.cid);
  const r = await pool.query('SELECT nome, mime, dados FROM anexos WHERE id=$1 AND clinica_id=$2', [req.params.id, cid]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Anexo não encontrado' });
  const a = r.rows[0];
  res.set('Content-Type', a.mime);
  res.set('Content-Disposition', `inline; filename="${encodeURIComponent(a.nome)}"`);
  res.set('Cache-Control', 'private, max-age=3600');
  res.send(a.dados);
});

app.delete('/api/anexos/:id', auth, async (req, res) => {
  const r = await pool.query('DELETE FROM anexos WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  res.json({ ok: r.rowCount > 0 });
});

/* ---------- FOTOS DO PROFISSIONAL ---------- */
const MIMES_IMG = ['image/jpeg', 'image/png', 'image/webp'];

app.post('/api/fisios/:id/foto', auth, async (req, res) => {
  const { dados, mime } = req.body || {};
  if (!dados || !MIMES_IMG.includes(mime)) return res.status(400).json({ erro: 'Envie uma imagem JPG, PNG ou WebP' });
  const buf = Buffer.from(dados, 'base64');
  if (!buf.length || buf.length > 4 * 1024 * 1024) return res.status(400).json({ erro: 'Imagem vazia ou maior que 4 MB' });
  const r = await pool.query('UPDATE fisios SET foto=$3, foto_mime=$4 WHERE id=$1 AND clinica_id=$2 RETURNING id',
    [req.params.id, req.auth.cid, buf, mime]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Profissional não encontrado' });
  res.json({ ok: true });
});

/* logo da clínica — usado nos cartões de visita e no cartaz */
app.post('/api/clinica/logo', auth, async (req, res) => {
  const { dados, mime } = req.body || {};
  if (!dados || !MIMES_IMG.includes(mime)) return res.status(400).json({ erro: 'Envie uma imagem JPG, PNG ou WebP' });
  const buf = Buffer.from(dados, 'base64');
  if (!buf.length || buf.length > 4 * 1024 * 1024) return res.status(400).json({ erro: 'Imagem vazia ou maior que 4 MB' });
  await pool.query('UPDATE clinicas SET logo=$2, logo_mime=$3 WHERE id=$1', [req.auth.cid, buf, mime]);
  res.json({ ok: true });
});

app.delete('/api/clinica/logo', auth, async (req, res) => {
  await pool.query('UPDATE clinicas SET logo=NULL, logo_mime=NULL WHERE id=$1', [req.auth.cid]);
  res.json({ ok: true });
});

app.get('/api/public/clinica-logo/:id', async (req, res) => {
  const chave = req.params.id;
  const r = await pool.query(
    `SELECT logo, logo_mime FROM clinicas
     WHERE (slug=$1 OR ($2::boolean AND id::text=$1)) AND ativa AND logo IS NOT NULL`,
    [chave, UUID.test(chave)]);
  if (!r.rowCount) return res.status(404).end();
  res.set('Content-Type', r.rows[0].logo_mime);
  res.set('Cache-Control', 'public, max-age=3600');
  res.send(r.rows[0].logo);
});

app.delete('/api/fisios/:id/foto', auth, async (req, res) => {
  await pool.query('UPDATE fisios SET foto=NULL, foto_mime=NULL WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  res.json({ ok: true });
});

app.get('/api/fisios/:id/galeria', auth, async (req, res) => {
  const r = await pool.query(
    'SELECT id, nome, criado_em FROM fisio_fotos WHERE fisio_id=$1 AND clinica_id=$2 ORDER BY criado_em',
    [req.params.id, req.auth.cid]);
  res.json(r.rows);
});

app.post('/api/fisios/:id/galeria', auth, async (req, res) => {
  const { nome, mime, dados } = req.body || {};
  if (!dados || !MIMES_IMG.includes(mime)) return res.status(400).json({ erro: 'Envie uma imagem JPG, PNG ou WebP' });
  const buf = Buffer.from(dados, 'base64');
  if (!buf.length || buf.length > 4 * 1024 * 1024) return res.status(400).json({ erro: 'Imagem vazia ou maior que 4 MB' });
  const total = await pool.query('SELECT count(*)::int AS n FROM fisio_fotos WHERE fisio_id=$1', [req.params.id]);
  if (total.rows[0].n >= 12) return res.status(400).json({ erro: 'Limite de 12 fotos na galeria' });
  const dono = await pool.query('SELECT 1 FROM fisios WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  if (!dono.rowCount) return res.status(404).json({ erro: 'Profissional não encontrado' });
  const r = await pool.query(
    'INSERT INTO fisio_fotos (clinica_id, fisio_id, nome, mime, dados) VALUES ($1,$2,$3,$4,$5) RETURNING id, nome',
    [req.auth.cid, req.params.id, nome || null, mime, buf]);
  res.json(r.rows[0]);
});

app.delete('/api/fisio-galeria/:id', auth, async (req, res) => {
  const r = await pool.query('DELETE FROM fisio_fotos WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  res.json({ ok: r.rowCount > 0 });
});

// públicas: foto de perfil e galeria (somente de perfis públicos)
app.get('/api/public/fisio-foto/:id', async (req, res) => {
  const r = await pool.query('SELECT foto, foto_mime FROM fisios WHERE id=$1 AND publico AND foto IS NOT NULL', [req.params.id]);
  if (!r.rowCount) return res.status(404).end();
  res.set('Content-Type', r.rows[0].foto_mime);
  res.set('Cache-Control', 'public, max-age=3600');
  res.send(r.rows[0].foto);
});

app.get('/api/public/galeria/:fisioId', async (req, res) => {
  const r = await pool.query(`
    SELECT g.id, g.nome FROM fisio_fotos g JOIN fisios f ON f.id = g.fisio_id
    WHERE g.fisio_id=$1 AND f.publico ORDER BY g.criado_em`, [req.params.fisioId]);
  res.json(r.rows);
});

app.get('/api/public/galeria-foto/:id', async (req, res) => {
  const r = await pool.query(`
    SELECT g.dados, g.mime FROM fisio_fotos g JOIN fisios f ON f.id = g.fisio_id
    WHERE g.id=$1 AND f.publico`, [req.params.id]);
  if (!r.rowCount) return res.status(404).end();
  res.set('Content-Type', r.rows[0].mime);
  res.set('Cache-Control', 'public, max-age=3600');
  res.send(r.rows[0].dados);
});

/* ---------- FINANCEIRO: comissões dos fisioterapeutas ---------- */
// base de cálculo = sessões realizadas no mês × valor da sessão (do pacote do paciente, ou avulsa)
app.get('/api/financeiro/comissoes', auth, async (req, res) => {
  const mes = (req.query.mes || new Date().toISOString().slice(0, 7)).slice(0, 7);
  const r = await pool.query(`
    SELECT f.id, f.nome, f.cor, f.comissao,
      count(s.id)::int AS sessoes,
      COALESCE(SUM(
        CASE WHEN s.id IS NULL THEN 0 WHEN pac.sessoes > 0 THEN pac.valor / pac.sessoes ELSE COALESCE(f.valor_consulta, av.valor, 0) END
      ), 0)::numeric AS base,
      (SELECT d.id FROM despesas d
        WHERE d.clinica_id = f.clinica_id AND d.categoria = 'comissao'
          AND d.fisio_id = f.id AND d.competencia = $2 LIMIT 1) AS despesa_id
    FROM fisios f
    LEFT JOIN sessoes s ON s.fisio_id = f.id AND s.clinica_id = f.clinica_id
      AND s.status = 'realizada' AND to_char(s.data, 'YYYY-MM') = $2
    LEFT JOIN pacientes p ON p.id = s.paciente_id
    LEFT JOIN pacotes pac ON pac.clinica_id = f.clinica_id AND pac.nome = p.pacote_nome
    LEFT JOIN LATERAL (
      SELECT valor FROM pacotes WHERE clinica_id = f.clinica_id AND tipo = 'avulsa' ORDER BY criado_em LIMIT 1
    ) av ON true
    WHERE f.clinica_id = $1 AND f.ativo
    GROUP BY f.id, f.nome, f.cor, f.comissao, f.clinica_id
    ORDER BY f.nome`, [req.auth.cid, mes]);
  const linhas = r.rows.map(x => ({
    ...x, base: Number(x.base), comissao: Number(x.comissao),
    valor: Number((Number(x.base) * Number(x.comissao) / 100).toFixed(2)),
  }));
  res.json({ mes, linhas, total: Number(linhas.reduce((a, l) => a + l.valor, 0).toFixed(2)) });
});

// gera contas a pagar (categoria comissao) para o mês, sem duplicar
app.post('/api/financeiro/comissoes/gerar', auth, async (req, res) => {
  const { mes, vencimento } = req.body || {};
  if (!mes) return res.status(400).json({ erro: 'Informe a competência (YYYY-MM)' });
  const base = await pool.query(`
    SELECT f.id, f.nome, f.comissao,
      COALESCE(SUM(CASE WHEN s.id IS NULL THEN 0 WHEN pac.sessoes > 0 THEN pac.valor / pac.sessoes ELSE COALESCE(f.valor_consulta, av.valor, 0) END), 0)::numeric AS base,
      count(s.id)::int AS sessoes
    FROM fisios f
    LEFT JOIN sessoes s ON s.fisio_id = f.id AND s.clinica_id = f.clinica_id
      AND s.status = 'realizada' AND to_char(s.data, 'YYYY-MM') = $2
    LEFT JOIN pacientes p ON p.id = s.paciente_id
    LEFT JOIN pacotes pac ON pac.clinica_id = f.clinica_id AND pac.nome = p.pacote_nome
    LEFT JOIN LATERAL (
      SELECT valor FROM pacotes WHERE clinica_id = f.clinica_id AND tipo = 'avulsa' ORDER BY criado_em LIMIT 1
    ) av ON true
    WHERE f.clinica_id = $1 AND f.ativo
    GROUP BY f.id, f.nome, f.comissao, f.clinica_id`, [req.auth.cid, mes]);

  let criadas = 0;
  for (const f of base.rows) {
    const valor = Number(f.base) * Number(f.comissao) / 100;
    if (valor <= 0) continue;
    const existe = await pool.query(
      `SELECT 1 FROM despesas WHERE clinica_id=$1 AND categoria='comissao' AND fisio_id=$2 AND competencia=$3`,
      [req.auth.cid, f.id, mes]);
    if (existe.rowCount) continue;
    await pool.query(
      `INSERT INTO despesas (clinica_id, descricao, categoria, fisio_id, competencia, valor, vencimento, status)
       VALUES ($1,$2,'comissao',$3,$4,$5,$6,'aberto')`,
      [req.auth.cid, `Comissão ${f.nome} · ${mes} (${f.sessoes} sessões · ${Number(f.comissao)}%)`,
       f.id, mes, valor.toFixed(2), vencimento || null]);
    criadas++;
  }
  res.json({ ok: true, criadas });
});

/* ---------- MARKETING (campanhas de e-mail) ---------- */
const smtpConfigurado = () => !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);

// envio avulso do próprio PerFisio (verificação de conta, avisos)
async function enviarEmail({ para, assunto, html }) {
  if (!smtpConfigurado()) {
    console.log(`[e-mail simulado] para=${para} assunto="${assunto}"`);
    return { enviado: false, motivo: 'SMTP não configurado' };
  }
  const nodemailer = require('nodemailer');
  const porta = Number(process.env.SMTP_PORT || 587);
  const transporte = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: porta, secure: porta === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  await transporte.sendMail({
    from: process.env.SMTP_FROM || `"PerFisio" <${process.env.SMTP_USER}>`,
    to: para, subject: assunto, html,
  });
  return { enviado: true };
}

app.get('/api/marketing/status', auth, (req, res) => {
  res.json({ smtp: smtpConfigurado(), from: process.env.SMTP_FROM || process.env.SMTP_USER || null });
});

app.get('/api/campanhas', auth, async (req, res) => {
  const r = await pool.query('SELECT * FROM campanhas WHERE clinica_id=$1 ORDER BY criado_em DESC', [req.auth.cid]);
  res.json(r.rows);
});

app.post('/api/campanhas/enviar', auth, async (req, res) => {
  const { assunto, corpo, filtro } = req.body || {};
  if (!assunto || !corpo) return res.status(400).json({ erro: 'Preencha assunto e mensagem' });
  const where = ['clinica_id=$1', "email IS NOT NULL", "email <> ''"];
  const vals = [req.auth.cid];
  if (filtro && filtro !== 'todos') { vals.push(filtro); where.push(`status=$${vals.length}`); }
  const pacs = (await pool.query(`SELECT nome, email FROM pacientes WHERE ${where.join(' AND ')}`, vals)).rows;
  if (!pacs.length) return res.status(400).json({ erro: 'Nenhum paciente com e-mail cadastrado nesse filtro' });

  const clinica = (await pool.query('SELECT nome FROM clinicas WHERE id=$1', [req.auth.cid])).rows[0];
  const render = (txt, p) => txt
    .replace(/{{\s*nome\s*}}/gi, p.nome.split(' ')[0])
    .replace(/{{\s*clinica\s*}}/gi, clinica.nome);

  let enviados = 0, falhas = 0, status = 'simulada';
  if (smtpConfigurado()) {
    const nodemailer = require('nodemailer');
    const porta = Number(process.env.SMTP_PORT || 587);
    const transporte = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port: porta, secure: porta === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
    for (const p of pacs) {
      try {
        await transporte.sendMail({
          from: process.env.SMTP_FROM || `"${clinica.nome}" <${process.env.SMTP_USER}>`,
          to: p.email,
          subject: render(assunto, p),
          html: render(corpo, p).replace(/\n/g, '<br>'),
        });
        enviados++;
      } catch (e) { console.error('e-mail falhou:', p.email, e.message); falhas++; }
    }
    status = 'enviada';
  }

  const camp = await pool.query(
    'INSERT INTO campanhas (clinica_id, assunto, corpo, filtro, total, enviados, falhas, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
    [req.auth.cid, assunto, corpo, filtro || 'todos', pacs.length, enviados, falhas, status]);
  res.json(camp.rows[0]);
});

/* ---------- APROVAÇÕES (posts de redes sociais) ---------- */
// clínica: lista os próprios posts
app.get('/api/social', auth, async (req, res) => {
  const r = await pool.query(`
    SELECT id, titulo, legenda, plataforma, data_prevista, cor, status, comentario, criado_em,
           (imagem IS NOT NULL) AS tem_imagem
    FROM posts_sociais WHERE clinica_id=$1 ORDER BY criado_em DESC`, [req.auth.cid]);
  res.json(r.rows);
});

app.get('/api/social/:id/imagem', async (req, res) => {
  // aceita token no header OU em ?t= (para <img src>)
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.t;
  let payload;
  try { payload = jwt.verify(token || '', JWT_SECRET); }
  catch { return res.status(401).end(); }
  const r = await pool.query('SELECT imagem, imagem_mime FROM posts_sociais WHERE id=$1 AND clinica_id=$2 AND imagem IS NOT NULL',
    [req.params.id, payload.cid]);
  if (!r.rowCount) return res.status(404).end();
  res.set('Content-Type', r.rows[0].imagem_mime);
  res.set('Cache-Control', 'private, max-age=3600');
  res.send(r.rows[0].imagem);
});

app.post('/api/social/:id/aprovar', auth, async (req, res) => {
  const r = await pool.query(
    `UPDATE posts_sociais SET status='aprovado', comentario=NULL WHERE id=$1 AND clinica_id=$2 RETURNING id`,
    [req.params.id, req.auth.cid]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Post não encontrado' });
  res.json({ ok: true });
});

app.post('/api/social/:id/ajustes', auth, async (req, res) => {
  const { comentario } = req.body || {};
  if (!comentario || !comentario.trim()) return res.status(400).json({ erro: 'Descreva o ajuste desejado' });
  const r = await pool.query(
    `UPDATE posts_sociais SET status='ajustes', comentario=$3 WHERE id=$1 AND clinica_id=$2 RETURNING id`,
    [req.params.id, req.auth.cid, comentario.trim()]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Post não encontrado' });
  res.json({ ok: true });
});

// superadmin: cria e gerencia os posts das clínicas
app.get('/api/admin/social', superauth, async (req, res) => {
  const r = await pool.query(`
    SELECT p.id, p.clinica_id, p.titulo, p.legenda, p.plataforma, p.data_prevista, p.cor,
           p.status, p.comentario, p.criado_em, (p.imagem IS NOT NULL) AS tem_imagem, c.nome AS clinica_nome
    FROM posts_sociais p JOIN clinicas c ON c.id = p.clinica_id ORDER BY p.criado_em DESC`);
  res.json(r.rows);
});

app.post('/api/admin/social', superauth, async (req, res) => {
  const { clinica_id, titulo, legenda, plataforma, data_prevista, cor, imagem, imagem_mime } = req.body || {};
  if (!clinica_id || !legenda) return res.status(400).json({ erro: 'Informe a clínica e a legenda' });
  // só clínicas com o plano de redes sociais contratado recebem posts
  const cl = await pool.query('SELECT nome, plano_social, ativa FROM clinicas WHERE id=$1', [clinica_id]);
  if (!cl.rowCount) return res.status(404).json({ erro: 'Clínica não encontrada' });
  if (!cl.rows[0].plano_social)
    return res.status(400).json({ erro: `${cl.rows[0].nome} não tem o plano de redes sociais contratado` });
  if (!cl.rows[0].ativa) return res.status(400).json({ erro: `${cl.rows[0].nome} está desativada` });
  let buf = null;
  if (imagem) {
    buf = Buffer.from(imagem, 'base64');
    if (buf.length > 4 * 1024 * 1024) return res.status(400).json({ erro: 'Imagem maior que 4 MB' });
  }
  const r = await pool.query(`
    INSERT INTO posts_sociais (clinica_id, titulo, legenda, plataforma, data_prevista, cor, imagem, imagem_mime)
    VALUES ($1,$2,$3,COALESCE($4,'instagram'),$5,COALESCE($6,'#0DA189'),$7,$8)
    RETURNING id, titulo, status`,
    [clinica_id, titulo || null, legenda, plataforma, data_prevista || null, cor, buf, buf ? imagem_mime : null]);
  res.json(r.rows[0]);
});

app.put('/api/admin/social/:id', superauth, async (req, res) => {
  const cols = ['titulo', 'legenda', 'plataforma', 'data_prevista', 'cor', 'status', 'comentario']
    .filter(c => req.body[c] !== undefined);
  if (!cols.length) return res.status(400).json({ erro: 'Nada a atualizar' });
  const sets = cols.map((c, i) => `${c}=$${i + 2}`).join(',');
  const r = await pool.query(`UPDATE posts_sociais SET ${sets} WHERE id=$1 RETURNING id`,
    [req.params.id, ...cols.map(c => req.body[c])]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Post não encontrado' });
  res.json({ ok: true });
});

app.delete('/api/admin/social/:id', superauth, async (req, res) => {
  const r = await pool.query('DELETE FROM posts_sociais WHERE id=$1', [req.params.id]);
  res.json({ ok: r.rowCount > 0 });
});

/* ---------- DOMÍNIO PRÓPRIO ---------- */
app.get('/api/dominio', auth, async (req, res) => {
  const c = (await pool.query(
    'SELECT nome, dominio, dominio_status, dominio_verificado_em FROM clinicas WHERE id=$1', [req.auth.cid])).rows[0];
  res.json({ ...c, alvo: ALVO_CNAME, automatico: false });
});

app.put('/api/dominio', auth, async (req, res) => {
  const u = await gestor(req, res); if (!u) return;
  const dominio = normalizarDominio(req.body?.dominio);
  if (!dominio) return res.status(400).json({ erro: 'Domínio inválido. Use algo como clinicamovimente.com.br' });
  const dup = await pool.query('SELECT 1 FROM clinicas WHERE lower(dominio)=$1 AND id<>$2', [dominio, req.auth.cid]);
  if (dup.rowCount) return res.status(409).json({ erro: 'Este domínio já está em uso por outra clínica' });

  const registro = registrarNoProvedor(dominio);
  await pool.query("UPDATE clinicas SET dominio=$2, dominio_status='pendente', dominio_verificado_em=NULL WHERE id=$1",
    [req.auth.cid, dominio]);
  limparCacheHost();
  res.json({ ok: true, dominio, alvo: ALVO_CNAME, status: 'pendente', registro });
});

app.delete('/api/dominio', auth, async (req, res) => {
  const u = await gestor(req, res); if (!u) return;
  await pool.query("UPDATE clinicas SET dominio=NULL, dominio_status='nenhum', dominio_verificado_em=NULL WHERE id=$1",
    [req.auth.cid]);
  limparCacheHost();
  res.json({ ok: true });
});

// checa o DNS e, se já apontar para o PerFisio, ativa o domínio
app.post('/api/dominio/verificar', auth, async (req, res) => {
  const c = (await pool.query('SELECT dominio FROM clinicas WHERE id=$1', [req.auth.cid])).rows[0];
  if (!c?.dominio) return res.status(400).json({ erro: 'Nenhum domínio configurado' });
  const dnsOk = await dnsAponta(c.dominio);
  if (dnsOk.ok) {
    await pool.query("UPDATE clinicas SET dominio_status='ativo', dominio_verificado_em=now() WHERE id=$1", [req.auth.cid]);
    limparCacheHost();
  }
  res.json({ ...dnsOk, dominio: c.dominio, alvo: ALVO_CNAME, status: dnsOk.ok ? 'ativo' : 'pendente' });
});

// a página da clínica descobre quem ela é pelo próprio host acessado
app.get('/api/public/clinica-do-host', async (req, res) => {
  const id = await clinicaDoHost(req.headers.host);
  if (!id) return res.status(404).json({ erro: 'Domínio não vinculado a nenhuma clínica' });
  res.json({ id });
});

/* ---------- ASSINATURA (Stripe) ---------- */
const urlBase = req => process.env.APP_URL
  || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;

const catalogo = () => Object.entries(PLANOS).map(([chave, p]) =>
  ({ chave, nome: p.nome, descricao: p.descricao, centavos: p.centavos, unidade: p.unidade, tipo: p.tipo }));

// catálogo público — alimenta a página de planos sem exigir login
app.get('/api/public/planos', (req, res) => {
  res.json({ pagamento: !!stripe, limite_gratis: LIMITE_GRATIS, planos: catalogo() });
});

async function contexto(cid) {
  const c = (await pool.query(`SELECT nome, email, assinatura_status, licencas, plano_social, plano_cursos,
      assinatura_fim, stripe_customer_id, stripe_subscription_id FROM clinicas WHERE id=$1`, [cid])).rows[0];
  const fisios = (await pool.query('SELECT count(*)::int n FROM fisios WHERE clinica_id=$1 AND ativo', [cid])).rows[0].n;
  const consultas = (await pool.query(`SELECT count(*)::int n FROM sessoes WHERE clinica_id=$1
      AND date_trunc('month', data) = date_trunc('month', CURRENT_DATE) AND status <> 'cancelada'`, [cid])).rows[0].n;
  return { ...c, fisios_ativos: fisios, consultas_mes: consultas };
}

app.get('/api/billing', auth, async (req, res) => {
  const c = await contexto(req.auth.cid);
  res.json({
    pagamento: !!stripe, limite_gratis: LIMITE_GRATIS, planos: catalogo(),
    nome: c.nome, status: c.assinatura_status, licencas: c.licencas, plano_social: c.plano_social,
    plano_cursos: c.plano_cursos,
    assinatura_fim: c.assinatura_fim, assinante: !!c.stripe_subscription_id,
    fisios_ativos: c.fisios_ativos, consultas_mes: c.consultas_mes,
    mensal: c.stripe_subscription_id
      ? (c.licencas * PLANOS.fisio.centavos + (c.plano_social ? PLANOS.social.centavos : 0)
         + (c.plano_cursos ? PLANOS.cursos.centavos : 0)) / 100 : 0,
  });
});

async function gestor(req, res) {
  const u = (await pool.query('SELECT perfil, nome, email FROM usuarios WHERE id=$1', [req.auth.uid])).rows[0];
  if (!u || u.perfil !== 'gestor') { res.status(403).json({ erro: 'Só o gestor da clínica pode mexer na assinatura' }); return null; }
  return u;
}

async function clienteStripe(cid, email) {
  const c = (await pool.query('SELECT nome, email, stripe_customer_id FROM clinicas WHERE id=$1', [cid])).rows[0];
  if (c.stripe_customer_id) return c.stripe_customer_id;
  const cliente = await stripe.customers.create({
    name: c.nome, email: c.email || email || undefined, metadata: { clinica_id: cid },
  });
  await pool.query('UPDATE clinicas SET stripe_customer_id=$2 WHERE id=$1', [cid, cliente.id]);
  return cliente.id;
}

// inicia o checkout: 1 licença por fisioterapeuta ativo (+ add-on de redes sociais, se pedido)
app.post('/api/billing/checkout', auth, async (req, res) => {
  if (!stripe) return res.status(503).json({ erro: 'Pagamento ainda não está configurado no servidor' });
  const u = await gestor(req, res); if (!u) return;
  try {
    const c = await contexto(req.auth.cid);
    if (c.stripe_subscription_id)
      return res.status(400).json({ erro: 'Esta clínica já tem assinatura — use "Gerenciar assinatura"' });
    const itens = [{ price: await precoStripe('fisio'), quantity: Math.max(c.fisios_ativos, 1) }];
    if (req.body?.social) itens.push({ price: await precoStripe('social'), quantity: 1 });
    const base = urlBase(req);
    const sessao = await stripe.checkout.sessions.create({
      mode: 'subscription', locale: 'pt-BR', allow_promotion_codes: true,
      customer: await clienteStripe(req.auth.cid, u.email),
      line_items: itens,
      metadata: { clinica_id: req.auth.cid },
      subscription_data: { metadata: { clinica_id: req.auth.cid } },
      success_url: `${base}/app/assinatura.html?ok=1`,
      cancel_url: `${base}/app/assinatura.html?cancelado=1`,
    });
    res.json({ url: sessao.url });
  } catch (e) { console.error(e); res.status(500).json({ erro: e.message || 'Erro ao abrir o checkout' }); }
});

// portal da Stripe: trocar cartão, ver faturas, cancelar
app.post('/api/billing/portal', auth, async (req, res) => {
  if (!stripe) return res.status(503).json({ erro: 'Pagamento ainda não está configurado no servidor' });
  const u = await gestor(req, res); if (!u) return;
  try {
    const sessao = await stripe.billingPortal.sessions.create({
      customer: await clienteStripe(req.auth.cid, u.email),
      return_url: `${urlBase(req)}/app/assinatura.html`,
    });
    res.json({ url: sessao.url });
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: /configuration/i.test(e.message || '')
      ? 'Ative o Customer Portal no painel da Stripe (Settings → Billing → Customer portal)' : e.message });
  }
});

// ajusta as licenças ao número de fisioterapeutas ativos (cobrança proporcional)
app.post('/api/billing/licencas', auth, async (req, res) => {
  if (!stripe) return res.status(503).json({ erro: 'Pagamento ainda não está configurado no servidor' });
  const u = await gestor(req, res); if (!u) return;
  try {
    const c = await contexto(req.auth.cid);
    if (!c.stripe_subscription_id) return res.status(400).json({ erro: 'Esta clínica ainda não tem assinatura' });
    const sub = await stripe.subscriptions.retrieve(c.stripe_subscription_id);
    const item = sub.items.data.find(i => i.price.lookup_key === PLANOS.fisio.lookup);
    if (!item) return res.status(400).json({ erro: 'Assinatura sem item de licenças' });
    const qtd = Math.max(c.fisios_ativos, 1);
    if (item.quantity === qtd) return res.json({ ok: true, licencas: qtd, mudou: false });
    const novo = await stripe.subscriptions.update(sub.id, {
      items: [{ id: item.id, quantity: qtd }], proration_behavior: 'create_prorations',
    });
    await sincronizarAssinatura(novo);
    res.json({ ok: true, licencas: qtd, mudou: true });
  } catch (e) { console.error(e); res.status(500).json({ erro: e.message }); }
});

// contrata/cancela o add-on de redes sociais dentro da assinatura existente
app.post('/api/billing/social', auth, async (req, res) => {
  if (!stripe) return res.status(503).json({ erro: 'Pagamento ainda não está configurado no servidor' });
  const u = await gestor(req, res); if (!u) return;
  try {
    const ligar = req.body?.ativo !== false;
    const c = await contexto(req.auth.cid);
    if (!c.stripe_subscription_id) return res.status(400).json({ erro: 'Assine o PerFisio antes de contratar o add-on' });
    const sub = await stripe.subscriptions.retrieve(c.stripe_subscription_id);
    const item = sub.items.data.find(i => i.price.lookup_key === PLANOS.social.lookup);
    if (ligar && item) return res.json({ ok: true, plano_social: true });
    if (!ligar && !item) return res.json({ ok: true, plano_social: false });
    const novo = await stripe.subscriptions.update(sub.id, {
      items: ligar
        ? [{ price: await precoStripe('social'), quantity: 1 }]
        : [{ id: item.id, deleted: true }],
      proration_behavior: 'create_prorations',
    });
    await sincronizarAssinatura(novo);
    res.json({ ok: true, plano_social: ligar });
  } catch (e) { console.error(e); res.status(500).json({ erro: e.message }); }
});

app.post('/api/billing/cursos', auth, async (req, res) => {
  if (!stripe) return res.status(503).json({ erro: 'Pagamento ainda não está configurado no servidor' });
  const u = await gestor(req, res); if (!u) return;
  try {
    const ligar = req.body?.ativo !== false;
    const c = await contexto(req.auth.cid);
    if (!c.stripe_subscription_id) return res.status(400).json({ erro: 'Assine o PerFisio antes de contratar o add-on' });
    const sub = await stripe.subscriptions.retrieve(c.stripe_subscription_id);
    const item = sub.items.data.find(i => i.price.lookup_key === PLANOS.cursos.lookup);
    if (ligar && item) return res.json({ ok: true, plano_cursos: true });
    if (!ligar && !item) return res.json({ ok: true, plano_cursos: false });
    const novo = await stripe.subscriptions.update(sub.id, {
      items: ligar
        ? [{ price: await precoStripe('cursos'), quantity: 1 }]
        : [{ id: item.id, deleted: true }],
      proration_behavior: 'create_prorations',
    });
    await sincronizarAssinatura(novo);
    res.json({ ok: true, plano_cursos: ligar });
  } catch (e) { console.error(e); res.status(500).json({ erro: e.message }); }
});

// relê a assinatura na Stripe (usado ao voltar do checkout e quando não há webhook)
app.post('/api/billing/sincronizar', auth, async (req, res) => {
  if (!stripe) return res.status(503).json({ erro: 'Pagamento ainda não está configurado no servidor' });
  try {
    const c = (await pool.query('SELECT stripe_customer_id FROM clinicas WHERE id=$1', [req.auth.cid])).rows[0];
    if (!c.stripe_customer_id) return res.json({ ok: true, encontrada: false });
    const subs = await stripe.subscriptions.list({ customer: c.stripe_customer_id, status: 'all', limit: 5 });
    const viva = subs.data.find(s => ['active', 'trialing', 'past_due'].includes(s.status)) || subs.data[0];
    if (!viva) return res.json({ ok: true, encontrada: false });
    if (!viva.metadata?.clinica_id) {
      await stripe.subscriptions.update(viva.id, { metadata: { clinica_id: req.auth.cid } });
      viva.metadata = { clinica_id: req.auth.cid };
    }
    await sincronizarAssinatura(viva);
    res.json({ ok: true, encontrada: true, status: viva.status });
  } catch (e) { console.error(e); res.status(500).json({ erro: e.message }); }
});

/* ---------- CRUD GENÉRICO (escopado por clínica) ---------- */
/* ============ LOJA ============
   Catálogo único do PerFisio (não é por clínica). Quem usa o sistema tem 5% em
   todo o pedido: o desconto é calculado aqui, a partir do login — nunca no
   navegador — e fica gravado no pedido. */
const LOJA = {
  desconto: Number(process.env.LOJA_DESCONTO_FISIO || 5), // % para quem usa o PerFisio
  frete: 29.9,
  freteGratis: 399,
};
const centavos = v => Math.round(Number(v) * 100) / 100;
const PRODUTO_COLS = `id, slug, nome, categoria, marca, resumo, descricao, especificacoes,
  preco::float8 AS preco, preco_de::float8 AS preco_de, estoque, icone, cor, destaque, ativo`;

/* 34 produtos de teste — o superadmin edita, desativa ou apaga em /admin.
   Entram uma única vez, quando a tabela está vazia, marcados como teste. */
const PRODUTOS_TESTE = [
  { nome: 'Eletroestimulador TENS/FES 4 canais', categoria: 'Eletroterapia', marca: 'Movetec', preco: 1290, preco_de: 1490, estoque: 12, icone: 'batimento', cor: '#2D7DD2', destaque: true,
    resumo: 'Quatro canais independentes, 24 programas e bateria para o dia inteiro de atendimento.',
    descricao: 'Aparelho de eletroestimulação para analgesia (TENS) e estimulação motora (FES) com quatro canais independentes, o que permite atender duas regiões ao mesmo tempo. Tela com os parâmetros de cada canal, 24 programas prontos e modo manual para montar o protocolo da sua avaliação.',
    especificacoes: ['4 canais independentes', '24 programas + modo manual', 'Bateria de lítio, 10h de uso', 'Acompanha 8 eletrodos e maleta', '1 ano de garantia'] },
  { nome: 'Ultrassom terapêutico 1 e 3 MHz', categoria: 'Eletroterapia', marca: 'Movetec', preco: 2390, preco_de: null, estoque: 8, icone: 'medidor', cor: '#2D7DD2', destaque: true,
    resumo: 'Duas frequências no mesmo cabeçote, contínuo e pulsado, para lesões superficiais e profundas.',
    descricao: 'Ultrassom de uso clínico com cabeçote de 5 cm² e duas frequências: 3 MHz para tecidos superficiais e 1 MHz para estruturas profundas. Emissão contínua ou pulsada, temporizador e aviso sonoro de fim de sessão.',
    especificacoes: ['1 MHz e 3 MHz', 'Contínuo e pulsado (10%, 20%, 50%)', 'Cabeçote de 5 cm² à prova de respingo', 'Suporte de bancada incluso', 'Registro de uso por sessão'] },
  { nome: 'Laser terapêutico 808 nm', categoria: 'Eletroterapia', marca: 'Fotonic', preco: 3890, preco_de: 4290, estoque: 5, icone: 'brilho', cor: '#7C5CBF', destaque: false,
    resumo: 'Laser de baixa potência para dor e reparo tecidual, com dose por ponto em joules.',
    descricao: 'Equipamento de laserterapia de baixa intensidade com emissão em 808 nm. A dose é definida em joules por ponto e o aparelho avisa quando a aplicação termina, o que torna o protocolo repetível entre sessões e entre profissionais da clínica.',
    especificacoes: ['808 nm · 100 mW', 'Dose em joules por ponto', 'Caneta com ponteira autoclavável', 'Óculos de proteção (2 pares)', 'Calibração anual recomendada'] },
  { nome: 'Infravermelho de pedestal 250W', categoria: 'Eletroterapia', marca: 'Movetec', preco: 740, preco_de: null, estoque: 15, icone: 'brilho', cor: '#D9820B', destaque: false,
    resumo: 'Aquecimento superficial antes da terapia manual, com haste regulável e timer.',
    descricao: 'Pedestal de infravermelho com haste e cabeçote reguláveis para posicionar o calor exatamente sobre a região a ser tratada. Timer mecânico de 60 minutos e base com rodízios para circular entre as macas.',
    especificacoes: ['Lâmpada de 250W (sobressalente inclusa)', 'Altura de 90 a 180 cm', 'Timer de até 60 min', 'Base com 5 rodízios', 'Bivolt'] },
  { nome: 'Eletrodos autoadesivos 5x5 cm (kit 20)', categoria: 'Eletroterapia', marca: 'Movetec', preco: 89, preco_de: null, estoque: 60, icone: 'caixa', cor: '#2D7DD2', destaque: false,
    resumo: 'Vinte eletrodos de silicone-carbono com gel aderente, para 30 a 40 aplicações cada.',
    descricao: 'Eletrodos autoadesivos para TENS e FES, com gel condutivo já aplicado. Cada peça rende de 30 a 40 aplicações se guardada no filme plástico original e na geladeira.',
    especificacoes: ['20 unidades de 5 x 5 cm', 'Conector pino 2 mm', 'Gel hipoalergênico', 'Validade de 24 meses'] },
  { nome: 'Gel condutor 1L (caixa com 6)', categoria: 'Eletroterapia', marca: 'Vita Clinic', preco: 119, preco_de: 139, estoque: 40, icone: 'caixa', cor: '#1E9E6A', destaque: false,
    resumo: 'Gel neutro para ultrassom e eletroterapia, sem corante e sem perfume.',
    descricao: 'Gel de contato de alta condutividade, transparente, sem corantes e sem fragrância — pensado para pele sensível. A caixa com seis litros costuma cobrer um mês de clínica com duas macas em uso.',
    especificacoes: ['6 frascos de 1 litro', 'pH neutro', 'Não mancha roupa de cama', 'Compatível com ultrassom e TENS'] },

  { nome: 'Maca elétrica 2 motores', categoria: 'Terapia manual', marca: 'Ortolinha', preco: 4790, preco_de: 5290, estoque: 4, icone: 'spa', cor: '#0DA189', destaque: true,
    resumo: 'Altura e dorso elétricos no pedal: o paciente sobe e desce sem esforço de ninguém.',
    descricao: 'Maca de atendimento com dois motores — altura e elevação de dorso — acionados por pedal, o que libera as suas mãos durante a mobilização. Estrutura em aço com pintura epóxi, estofado em courvin de 40 mm e orifício facial com tampa.',
    especificacoes: ['Altura de 50 a 90 cm', 'Capacidade de 180 kg', 'Estofado 40 mm em courvin', 'Orifício facial com tampa', 'Pedal de acionamento'] },
  { nome: 'Maca fixa estofada 3 seções', categoria: 'Terapia manual', marca: 'Ortolinha', preco: 1690, preco_de: null, estoque: 9, icone: 'spa', cor: '#0DA189', destaque: false,
    resumo: 'A maca de sempre: três seções reguláveis, estrutura reforçada e porta-rolo de papel.',
    descricao: 'Maca fixa de três seções com dorso e pernas reguláveis por cremalheira. Vem com porta-rolo de papel na cabeceira e pés com ponteiras antiderrapantes.',
    especificacoes: ['1,85 x 0,60 m', 'Capacidade de 150 kg', 'Dorso e pernas reguláveis', 'Porta-rolo de papel incluso'] },
  { nome: 'Óleo de massagem neutro 1L', categoria: 'Terapia manual', marca: 'Vita Clinic', preco: 64, preco_de: null, estoque: 50, icone: 'spa', cor: '#1E9E6A', destaque: false,
    resumo: 'Deslizamento longo, sem cheiro e sem resíduo pegajoso ao fim do atendimento.',
    descricao: 'Óleo vegetal de massagem com toque seco: mantém o deslizamento pelos 20 minutos da manobra sem precisar reaplicar e sai da pele sem película.',
    especificacoes: ['1 litro com válvula pump', 'Sem perfume e sem corante', 'Vegano', 'Não mancha tecido'] },
  { nome: 'Kit ventosas de silicone (12 peças)', categoria: 'Terapia manual', marca: 'Fisiomax', preco: 149, preco_de: 179, estoque: 25, icone: 'caixa', cor: '#7C5CBF', destaque: false,
    resumo: 'Doze ventosas de silicone em quatro diâmetros, para sucção manual e deslizante.',
    descricao: 'Ventosas de silicone médico com paredes flexíveis: a sucção é feita pela própria mão, o que dá controle fino da intensidade e permite a técnica deslizante com óleo.',
    especificacoes: ['12 peças · 4 diâmetros', 'Silicone médico autoclavável', 'Estojo rígido incluso', 'Guia de pontos impresso'] },
  { nome: 'Martelo neurológico de Buck', categoria: 'Terapia manual', marca: 'Fisiomax', preco: 79, preco_de: null, estoque: 35, icone: 'mao', cor: '#D9820B', destaque: false,
    resumo: 'Cabeça de borracha dupla com agulha e pincel para exame de sensibilidade.',
    descricao: 'Martelo de reflexos com cabeça de borracha de duas durezas, cabo em aço inoxidável e, na extremidade, agulha e pincel para o exame de sensibilidade.',
    especificacoes: ['Cabo em aço inox', 'Cabeça de borracha dupla', 'Agulha e pincel no cabo', 'Comprimento de 23 cm'] },
  { nome: 'Pistola de massagem 5 níveis', categoria: 'Terapia manual', marca: 'Fisiomax', preco: 699, preco_de: 899, estoque: 18, icone: 'musculo', cor: '#0F2A2E', destaque: true,
    resumo: 'Percussão profunda e silenciosa, com quatro ponteiras e bateria de 6 horas.',
    descricao: 'Massageador de percussão para liberação miofascial e preparação do tecido antes do exercício. Cinco níveis de intensidade, motor silencioso (abaixo de 45 dB) e bateria que atravessa um dia de atendimentos.',
    especificacoes: ['5 níveis · até 3.200 rpm', '4 ponteiras intercambiáveis', 'Bateria de 6 horas', 'Menos de 45 dB', 'Estojo de transporte'] },

  { nome: 'Reformer de madeira com torre', categoria: 'Pilates e Studio', marca: 'Studio Linha', preco: 7490, preco_de: 7990, estoque: 3, icone: 'pilates', cor: '#0DA189', destaque: true,
    resumo: 'Reformer completo com torre, cinco molas e carrinho sobre rolamentos silenciosos.',
    descricao: 'Reformer em madeira maciça com torre acoplada, cinco molas de carga progressiva, carrinho sobre rolamentos de precisão e apoios de ombro ajustáveis. Vem com alças, barra de pés de três alturas e caixa de extensão.',
    especificacoes: ['2,40 x 0,75 m', '5 molas progressivas', 'Carrinho sobre rolamentos', 'Torre com barras e molas', 'Entrega e montagem orçadas à parte'] },
  { nome: 'Cadillac compacto', categoria: 'Pilates e Studio', marca: 'Studio Linha', preco: 8900, preco_de: null, estoque: 2, icone: 'pilates', cor: '#7C5CBF', destaque: false,
    resumo: 'Trapézio completo em formato reduzido, para studios de até 20 m².',
    descricao: 'Cadillac de dimensões reduzidas que mantém todos os acessórios do trapézio tradicional: barra push-through, trapézio, alças, molas de braço e perna. Pensado para quem precisa do aparelho completo em uma sala pequena.',
    especificacoes: ['2,10 x 0,90 x 2,00 m', 'Barra push-through', 'Trapézio e alças', '8 molas', 'Madeira maciça com verniz PU'] },
  { nome: 'Ladder barrel (barril)', categoria: 'Pilates e Studio', marca: 'Studio Linha', preco: 2290, preco_de: null, estoque: 6, icone: 'pilates', cor: '#D9820B', destaque: false,
    resumo: 'Extensão de coluna e alongamento de cadeia anterior com distância regulável.',
    descricao: 'Barril com escada de distância regulável, para trabalho de extensão de coluna, alongamento da cadeia anterior e mobilidade de ombro. Estofado firme em courvin e madeira maciça.',
    especificacoes: ['Distância escada-barril regulável', 'Estofado firme em courvin', 'Madeira maciça', 'Capacidade de 150 kg'] },
  { nome: 'Step chair com molas', categoria: 'Pilates e Studio', marca: 'Studio Linha', preco: 3190, preco_de: 3490, estoque: 5, icone: 'pilates', cor: '#2D7DD2', destaque: false,
    resumo: 'Pedal duplo, quatro molas e degrau: força de membros inferiores com pouco espaço.',
    descricao: 'Chair com pedal dividido, quatro molas de carga diferente e degrau para subida. Ocupa menos de um metro quadrado e cobre a maior parte do repertório de fortalecimento em pé e sentado.',
    especificacoes: ['Pedal duplo independente', '4 molas', 'Alças laterais', '0,60 x 0,60 m de base'] },
  { nome: 'Bola suíça 65 cm (par)', categoria: 'Pilates e Studio', marca: 'Fisiomax', preco: 189, preco_de: null, estoque: 30, icone: 'pilates', cor: '#1E9E6A', destaque: false,
    resumo: 'Par de bolas antiestouro de 65 cm, com bomba e plugues.',
    descricao: 'Bolas de PVC antiestouro: se perfuradas, esvaziam lentamente em vez de estourar. Superfície levemente texturizada para não escorregar e bomba manual inclusa.',
    especificacoes: ['2 bolas de 65 cm', 'Antiestouro até 300 kg', 'Bomba manual inclusa', 'Livre de ftalatos'] },
  { nome: 'Kit 3 overballs 25 cm', categoria: 'Pilates e Studio', marca: 'Fisiomax', preco: 97, preco_de: null, estoque: 45, icone: 'pilates', cor: '#0DA189', destaque: false,
    resumo: 'As três bolinhas que resolvem metade das aulas de solo.',
    descricao: 'Overballs de 25 cm em três cores, com válvula para ajustar a pressão conforme o exercício. Acompanha canudo para insuflar.',
    especificacoes: ['3 unidades de 25 cm', 'Válvula para ajuste de pressão', 'Canudo incluso', 'PVC sem ftalatos'] },

  { nome: 'Kit faixas elásticas 5 níveis', categoria: 'Fortalecimento', marca: 'Fisiomax', preco: 129, preco_de: 159, estoque: 55, icone: 'alongamento', cor: '#1E9E6A', destaque: true,
    resumo: 'Cinco cargas de látex em 1,5 m cada, do nível mais leve ao extraforte.',
    descricao: 'Faixas elásticas de látex em cinco resistências, 1,5 metro cada, numeradas por cor. Servem do pós-operatório recente ao fortalecimento avançado — e cabem na bolsa do atendimento domiciliar.',
    especificacoes: ['5 faixas de 1,5 m', 'Látex natural', 'Tabela de carga impressa', 'Bolsa de transporte'] },
  { nome: 'Mini bands (kit 4)', categoria: 'Fortalecimento', marca: 'Fisiomax', preco: 69, preco_de: null, estoque: 70, icone: 'alongamento', cor: '#D9820B', destaque: false,
    resumo: 'Quatro argolas de tecido que não enrolam na coxa durante o agachamento.',
    descricao: 'Mini bands em tecido com faixa interna de silicone: ficam no lugar durante agachamento, abdução e marcha lateral, sem subir nem enrolar como as de látex.',
    especificacoes: ['4 argolas de tecido', 'Faixa de silicone interna', 'Cargas leve a extraforte', 'Laváveis'] },
  { nome: 'Halteres emborrachados 1 a 5 kg (jogo)', categoria: 'Fortalecimento', marca: 'Movetec', preco: 349, preco_de: 399, estoque: 14, icone: 'halteres', cor: '#2D7DD2', destaque: false,
    resumo: 'Jogo com pares de 1, 2, 3, 4 e 5 kg, com suporte vertical.',
    descricao: 'Halteres sextavados com revestimento emborrachado — não rolam no chão e não marcam o piso. O jogo vem com suporte vertical que ocupa pouco espaço na sala.',
    especificacoes: ['Pares de 1, 2, 3, 4 e 5 kg', 'Revestimento emborrachado', 'Formato sextavado', 'Suporte vertical incluso'] },
  { nome: 'Caneleiras de peso 1 kg (par)', categoria: 'Fortalecimento', marca: 'Movetec', preco: 89, preco_de: null, estoque: 40, icone: 'perna', cor: '#7C5CBF', destaque: false,
    resumo: 'Par de caneleiras com velcro reforçado e forro que não escapa no suor.',
    descricao: 'Caneleiras de 1 kg cada com enchimento de areia fina e distribuição uniforme do peso. Velcro de 7 cm e forro interno aderente, para não girar durante o exercício.',
    especificacoes: ['2 unidades de 1 kg', 'Velcro reforçado de 7 cm', 'Forro interno aderente', 'Também em 2 kg e 3 kg sob encomenda'] },
  { nome: 'Prancha de equilíbrio proprioceptiva', categoria: 'Fortalecimento', marca: 'Fisiomax', preco: 179, preco_de: null, estoque: 22, icone: 'pe', cor: '#D9820B', destaque: false,
    resumo: 'Base de madeira com semiesfera e inclinação regulável em três níveis.',
    descricao: 'Prancha de madeira com semiesfera central removível e três alturas de inclinação, para progressão do treino proprioceptivo de tornozelo e joelho. Superfície antiderrapante.',
    especificacoes: ['40 cm de diâmetro', '3 níveis de inclinação', 'Semiesfera removível', 'Capacidade de 120 kg'] },
  { nome: 'Disco de equilíbrio inflável', categoria: 'Fortalecimento', marca: 'Fisiomax', preco: 119, preco_de: null, estoque: 33, icone: 'pe', cor: '#1E9E6A', destaque: false,
    resumo: 'Instabilidade dosada pela pressão de ar — do leve ao desafiador no mesmo disco.',
    descricao: 'Disco inflável de 33 cm cuja dificuldade você regula pela quantidade de ar. Com uma face lisa e outra texturizada, serve para treino de tornozelo em pé e para estímulo sensorial sentado.',
    especificacoes: ['33 cm de diâmetro', 'Faces lisa e texturizada', 'Bomba inclusa', 'Capacidade de 120 kg'] },
  { nome: 'Tubing com alças (3 cargas)', categoria: 'Fortalecimento', marca: 'Fisiomax', preco: 99, preco_de: null, estoque: 48, icone: 'braco', cor: '#2D7DD2', destaque: false,
    resumo: 'Três tubos com alças emborrachadas e âncora de porta para treino de membro superior.',
    descricao: 'Extensores tubulares com alças emborrachadas, mosquetão e âncora de porta — o conjunto que transforma qualquer sala, ou a casa do paciente, em ponto de ancoragem para o treino de membro superior.',
    especificacoes: ['3 tubos (leve, médio, forte)', 'Alças emborrachadas', 'Âncora de porta inclusa', 'Mosquetões de aço'] },
  { nome: 'Rolo de liberação miofascial 90 cm', categoria: 'Fortalecimento', marca: 'Fisiomax', preco: 149, preco_de: 169, estoque: 26, icone: 'musculo', cor: '#7C5CBF', destaque: false,
    resumo: 'EVA de alta densidade que não deforma depois de meses de uso diário.',
    descricao: 'Rolo de 90 cm em EVA de alta densidade, comprido o bastante para apoiar toda a coluna em decúbito dorsal e firme o suficiente para aguentar uso diário sem achatar.',
    especificacoes: ['90 x 15 cm', 'EVA de alta densidade', 'Superfície lisa', 'Capacidade de 150 kg'] },

  { nome: 'Goniômetro profissional (kit 3)', categoria: 'Avaliação', marca: 'Vita Clinic', preco: 139, preco_de: null, estoque: 38, icone: 'medidor', cor: '#2D7DD2', destaque: false,
    resumo: 'Três tamanhos em acrílico cristal, de dedos a quadril, com escala legível.',
    descricao: 'Kit com goniômetros de 14, 20 e 36 cm em acrílico cristal, escala de 360° em dois sentidos e gravação a laser que não apaga com álcool.',
    especificacoes: ['3 peças: 14, 20 e 36 cm', 'Escala 360° bidirecional', 'Acrílico cristal', 'Gravação a laser'] },
  { nome: 'Dinamômetro de preensão manual', categoria: 'Avaliação', marca: 'Vita Clinic', preco: 459, preco_de: 519, estoque: 11, icone: 'mao', cor: '#0DA189', destaque: true,
    resumo: 'Força de preensão em kgf com memória das últimas 19 medidas.',
    descricao: 'Dinamômetro digital de preensão palmar com empunhadura ajustável em cinco posições, leitura em kgf e lbs e memória das 19 últimas medições — número objetivo para acompanhar evolução e colocar no prontuário.',
    especificacoes: ['0 a 90 kgf', 'Memória de 19 medições', 'Empunhadura em 5 posições', 'Precisão de ±0,5 kgf', 'Tabela de referência por idade'] },
  { nome: 'Fita métrica clínica + adipômetro', categoria: 'Avaliação', marca: 'Vita Clinic', preco: 189, preco_de: null, estoque: 29, icone: 'medidor', cor: '#D9820B', destaque: false,
    resumo: 'Perimetria e dobras cutâneas no mesmo kit, com estojo e ficha de registro.',
    descricao: 'Fita métrica retrátil com travamento e adipômetro clínico de pressão constante, para perimetria de membro e dobras cutâneas. Acompanha fichas de registro e estojo rígido.',
    especificacoes: ['Fita de 2 m com trava', 'Adipômetro de pressão constante', 'Estojo rígido', '50 fichas de registro'] },
  { nome: 'Oxímetro de pulso de dedo', categoria: 'Avaliação', marca: 'Vita Clinic', preco: 169, preco_de: 199, estoque: 31, icone: 'coracao', cor: '#D64545', destaque: false,
    resumo: 'Saturação e frequência cardíaca em dois segundos, com curva pletismográfica.',
    descricao: 'Oxímetro de dedo com display colorido, curva pletismográfica e desligamento automático. Essencial para o atendimento cardiorrespiratório e para controlar esforço durante o exercício.',
    especificacoes: ['SpO₂ 70 a 100%', 'Curva pletismográfica', 'Desliga sozinho em 8 s', '2 pilhas AAA inclusas', 'Cordão de pescoço'] },
  { nome: 'Estetoscópio + esfigmomanômetro', categoria: 'Avaliação', marca: 'Vita Clinic', preco: 239, preco_de: null, estoque: 24, icone: 'estetoscopio', cor: '#0DA189', destaque: false,
    resumo: 'Dupla clássica da avaliação, com braçadeira adulto e estojo.',
    descricao: 'Estetoscópio de dupla campânula e esfigmomanômetro aneroide com braçadeira adulto em nylon. Vem com estojo e manual de calibração.',
    especificacoes: ['Estetoscópio duplo', 'Aneroide com braçadeira adulto', 'Estojo com zíper', 'Garantia de 2 anos'] },
  { nome: 'Balança digital 180 kg com régua', categoria: 'Avaliação', marca: 'Ortolinha', preco: 1290, preco_de: 1390, estoque: 7, icone: 'medidor', cor: '#0F2A2E', destaque: false,
    resumo: 'Peso, altura e IMC na primeira consulta, em plataforma de uso clínico.',
    descricao: 'Balança de plataforma com capacidade de 180 kg, divisão de 50 g, régua antropométrica de até 2 m e cálculo automático de IMC no display.',
    especificacoes: ['Até 180 kg · divisão de 50 g', 'Régua até 2 m', 'IMC no display', 'Bivolt com bateria interna', 'Certificada pelo Inmetro'] },

  { nome: 'Papel lençol 70 cm (fardo com 6)', categoria: 'Consumíveis', marca: 'Vita Clinic', preco: 139, preco_de: null, estoque: 52, icone: 'caixa', cor: '#1E9E6A', destaque: false,
    resumo: 'Seis rolos de 50 m, picotados, que não grudam no courvin.',
    descricao: 'Papel lençol de 70 cm de largura em bobinas de 50 metros, com picote a cada 50 cm. Celulose virgem, resistente ao óleo de massagem e sem desmanchar com o suor.',
    especificacoes: ['6 rolos de 70 cm x 50 m', 'Picote a cada 50 cm', 'Celulose virgem', '100% biodegradável'] },
  { nome: 'Kinesio tape 5 cm x 5 m (kit 6)', categoria: 'Consumíveis', marca: 'Fisiomax', preco: 169, preco_de: 199, estoque: 36, icone: 'etiqueta', cor: '#7C5CBF', destaque: true,
    resumo: 'Seis rolos em cores diferentes, com adesivo que aguenta banho por 4 dias.',
    descricao: 'Bandagem elástica de algodão com adesivo acrílico ondulado, elasticidade de 140% e boa aderência mesmo em pele úmida. Seis rolos para montar o estoque da clínica de uma vez.',
    especificacoes: ['6 rolos de 5 cm x 5 m', 'Elasticidade de 140%', 'Resiste de 3 a 5 dias com banho', 'Algodão hipoalergênico', 'Livre de látex'] },
  { nome: 'Álcool gel 70% 1L (6 unidades)', categoria: 'Consumíveis', marca: 'Vita Clinic', preco: 89, preco_de: null, estoque: 58, icone: 'protecao', cor: '#2D7DD2', destaque: false,
    resumo: 'Seis litros com válvula pump, para maca, bancada e recepção.',
    descricao: 'Álcool gel 70% com glicerina e válvula pump em cada frasco, para distribuir entre a maca, a bancada de avaliação e a recepção.',
    especificacoes: ['6 frascos de 1 litro', 'Álcool etílico 70% INPM', 'Com glicerina', 'Válvula pump inclusa', 'Registro na Anvisa'] },
  { nome: 'Lençol de maca descartável (100 un)', categoria: 'Consumíveis', marca: 'Vita Clinic', preco: 109, preco_de: 129, estoque: 44, icone: 'caixa', cor: '#1E9E6A', destaque: false,
    resumo: 'Cem lençóis em TNT com elástico, para quem não quer lavar roupa de cama.',
    descricao: 'Lençóis descartáveis em TNT de 20 g com elástico nas pontas: vestem a maca em segundos e não escorregam durante a mobilização.',
    especificacoes: ['100 unidades', '0,90 x 2,00 m com elástico', 'TNT 20 g', 'Atóxico e hipoalergênico'] },
];

async function seedLoja() {
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM produtos');
  if (rows[0].n) return;
  for (const p of PRODUTOS_TESTE) {
    await pool.query(
      `INSERT INTO produtos (slug, nome, categoria, marca, resumo, descricao, especificacoes,
         preco, preco_de, estoque, icone, cor, destaque, teste)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,true)
       ON CONFLICT (slug) DO NOTHING`,
      [slugificar(p.nome), p.nome, p.categoria, p.marca, p.resumo, p.descricao,
        JSON.stringify(p.especificacoes || []), p.preco, p.preco_de, p.estoque, p.icone, p.cor, !!p.destaque]);
  }
  console.log(`✅ Loja: ${PRODUTOS_TESTE.length} produtos de teste cadastrados`);
}

app.get('/api/public/loja/produtos', async (req, res) => {
  const where = ['ativo']; const vals = [];
  if (req.query.categoria) { vals.push(String(req.query.categoria)); where.push(`categoria = $${vals.length}`); }
  if (req.query.q) {
    vals.push('%' + String(req.query.q).trim() + '%');
    where.push(`(nome ILIKE $${vals.length} OR resumo ILIKE $${vals.length} OR categoria ILIKE $${vals.length} OR marca ILIKE $${vals.length})`);
  }
  const [produtos, categorias] = await Promise.all([
    pool.query(`SELECT ${PRODUTO_COLS} FROM produtos WHERE ${where.join(' AND ')}
                ORDER BY destaque DESC, categoria, nome`, vals),
    pool.query(`SELECT categoria, count(*)::int AS n FROM produtos WHERE ativo GROUP BY categoria ORDER BY categoria`),
  ]);
  res.json({ loja: LOJA, categorias: categorias.rows, produtos: produtos.rows });
});

app.get('/api/public/loja/produtos/:slug', async (req, res) => {
  const r = await pool.query(`SELECT ${PRODUTO_COLS} FROM produtos WHERE slug=$1 AND ativo`, [req.params.slug]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Produto não encontrado' });
  const p = r.rows[0];
  const outros = await pool.query(
    `SELECT ${PRODUTO_COLS} FROM produtos WHERE ativo AND categoria=$1 AND id <> $2 ORDER BY destaque DESC, nome LIMIT 4`,
    [p.categoria, p.id]);
  res.json({ loja: LOJA, produto: p, relacionados: outros.rows });
});

/* quem está pedindo: visitante do site (sem token) ou profissional logado no
   painel — só o segundo tem os 5%, e isso vem do banco, não do navegador */
async function quemPede(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  let p;
  try { p = jwt.verify(h.slice(7), JWT_SECRET); } catch { return null; }
  if (!p.uid || p.tipo === 'conta') return null;
  const r = await pool.query(
    `SELECT u.id, u.nome, u.email, u.clinica_id, c.nome AS clinica_nome,
            (c.id IS NOT NULL AND c.ativa AND c.excluida_em IS NULL) AS clinica_ok
     FROM usuarios u LEFT JOIN clinicas c ON c.id = u.clinica_id WHERE u.id = $1`, [p.uid]);
  if (!r.rowCount) return null;
  const u = r.rows[0];
  return {
    usuario_id: u.id, nome: u.nome, email: u.email,
    cid: u.clinica_ok ? u.clinica_id : null, clinica_nome: u.clinica_nome,
    profissional: !!u.clinica_ok,
  };
}

// quanto fica o pedido — a mesma conta serve para a tela e para o pedido gravado
function contaDoPedido(linhas, pct) {
  const subtotal = centavos(linhas.reduce((s, l) => s + l.preco * l.qtd, 0));
  const desconto = centavos(subtotal * pct / 100);
  const frete = subtotal - desconto >= LOJA.freteGratis ? 0 : LOJA.frete;
  return { subtotal, desconto, frete, total: centavos(subtotal - desconto + frete) };
}

app.get('/api/loja/resumo', async (req, res) => {
  const quem = await quemPede(req);
  res.json({
    loja: LOJA,
    profissional: !!(quem && quem.profissional),
    desconto_pct: quem && quem.profissional ? LOJA.desconto : 0,
    nome: quem ? quem.nome : null, email: quem ? quem.email : null,
    clinica_nome: quem ? quem.clinica_nome : null,
  });
});

app.post('/api/loja/pedidos', async (req, res) => {
  const b = req.body || {};
  const pedidos = Array.isArray(b.itens) ? b.itens : [];
  const ids = [...new Set(pedidos.map(i => String((i || {}).id || '')).filter(id => UUID.test(id)))];
  if (!ids.length) return res.status(400).json({ erro: 'Seu carrinho está vazio' });

  const quem = await quemPede(req);
  const nome = String(b.nome || (quem && quem.nome) || '').trim();
  const email = String(b.email || (quem && quem.email) || '').trim().toLowerCase();
  if (nome.length < 3) return res.status(400).json({ erro: 'Informe o nome de quem vai receber' });
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return res.status(400).json({ erro: 'Informe um e-mail válido' });
  if (!String(b.telefone || '').replace(/\D/g, '').match(/^\d{10,13}$/)) return res.status(400).json({ erro: 'Informe um telefone com DDD' });
  if (String(b.endereco || '').trim().length < 8) return res.status(400).json({ erro: 'Informe o endereço completo de entrega' });
  if (!String(b.cidade || '').trim()) return res.status(400).json({ erro: 'Informe a cidade de entrega' });

  const prod = await pool.query(
    `SELECT id, nome, preco::float8 AS preco FROM produtos WHERE ativo AND id = ANY($1::uuid[])`, [ids]);
  const linhas = [];
  for (const it of pedidos) {
    const p = prod.rows.find(x => x.id === String((it || {}).id));
    if (!p) continue;
    const qtd = Math.max(1, Math.min(99, parseInt((it || {}).qtd, 10) || 1));
    linhas.push({ produto_id: p.id, nome: p.nome, qtd, preco: p.preco });
  }
  if (!linhas.length) return res.status(400).json({ erro: 'Os produtos do carrinho não estão mais disponíveis' });

  const pct = quem && quem.profissional ? LOJA.desconto : 0;
  const conta = contaDoPedido(linhas, pct);

  const cliente = await pool.connect();
  let pedido;
  try {
    await cliente.query('BEGIN');
    for (let tentativa = 0; tentativa < 5 && !pedido; tentativa++) {
      const codigo = 'PF' + Math.random().toString(36).slice(2, 8).toUpperCase();
      const r = await cliente.query(
        `INSERT INTO pedidos (codigo, clinica_id, usuario_id, nome, email, telefone, cep, endereco, cidade, obs,
           profissional, desconto_pct, subtotal, desconto, frete, total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (codigo) DO NOTHING RETURNING id, codigo`,
        [codigo, quem ? quem.cid : null, quem ? quem.usuario_id : null, nome, email,
          String(b.telefone || '').trim(), String(b.cep || '').trim(), String(b.endereco || '').trim(),
          String(b.cidade || '').trim(), String(b.obs || '').trim() || null,
          pct > 0, pct, conta.subtotal, conta.desconto, conta.frete, conta.total]);
      if (r.rowCount) pedido = r.rows[0];
    }
    if (!pedido) throw new Error('não foi possível gerar o código do pedido');
    for (const l of linhas) {
      await cliente.query('INSERT INTO pedido_itens (pedido_id, produto_id, nome, qtd, preco) VALUES ($1,$2,$3,$4,$5)',
        [pedido.id, l.produto_id, l.nome, l.qtd, l.preco]);
    }
    await cliente.query('COMMIT');
  } catch (e) {
    await cliente.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { cliente.release(); }

  if (quem && quem.cid) {
    await notificar({
      cid: quem.cid, tipo: 'info', titulo: `Pedido ${pedido.codigo} registrado`,
      texto: `${linhas.reduce((s, l) => s + l.qtd, 0)} item(ns) · ${reaisBR(conta.total)}${pct ? ` (já com ${pct}% de desconto)` : ''}`,
      link: `/app/loja.html?pedido=${pedido.codigo}`,
    });
  }

  // com Stripe configurado, o pagamento sai na hora; sem ele, a equipe confirma o pedido
  let checkout = null;
  if (stripe) {
    try {
      const sessao = await stripe.checkout.sessions.create({
        mode: 'payment', customer_email: email,
        line_items: [
          ...linhas.map(l => ({
            quantity: l.qtd,
            price_data: {
              currency: 'brl', unit_amount: Math.round(l.preco * (1 - pct / 100) * 100),
              product_data: { name: l.nome + (pct ? ` (-${pct}%)` : '') },
            },
          })),
          ...(conta.frete ? [{ quantity: 1, price_data: { currency: 'brl', unit_amount: Math.round(conta.frete * 100), product_data: { name: 'Frete' } } }] : []),
        ],
        success_url: `https://${HOST_CANONICO}/loja?pedido=${pedido.codigo}&pago=1`,
        cancel_url: `https://${HOST_CANONICO}/loja?pedido=${pedido.codigo}`,
        metadata: { pedido: pedido.codigo },
      });
      checkout = sessao.url;
      await pool.query('UPDATE pedidos SET pagamento=$2 WHERE id=$1', [pedido.id, 'stripe:' + sessao.id]);
    } catch (e) { console.error('checkout da loja falhou:', e.message); }
  }

  res.status(201).json({ codigo: pedido.codigo, ...conta, desconto_pct: pct, profissional: pct > 0, checkout });
});

app.get('/api/public/loja/pedido/:codigo', async (req, res) => {
  const r = await pool.query(
    `SELECT codigo, nome, cidade, status, profissional, desconto_pct::float8 AS desconto_pct,
            subtotal::float8 AS subtotal, desconto::float8 AS desconto, frete::float8 AS frete,
            total::float8 AS total, criado_em
     FROM pedidos WHERE upper(codigo) = upper($1)`, [String(req.params.codigo || '').trim()]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Pedido não encontrado' });
  const itens = await pool.query(
    'SELECT nome, qtd, preco::float8 AS preco FROM pedido_itens WHERE pedido_id = (SELECT id FROM pedidos WHERE codigo=$1)',
    [r.rows[0].codigo]);
  res.json({ ...r.rows[0], itens: itens.rows });
});

// pedidos da clínica logada (aparecem no painel, em Loja)
app.get('/api/loja/pedidos', auth, async (req, res) => {
  const r = await pool.query(
    `SELECT p.id, p.codigo, p.status, p.profissional, p.desconto_pct::float8 AS desconto_pct,
            p.subtotal::float8 AS subtotal, p.desconto::float8 AS desconto, p.frete::float8 AS frete,
            p.total::float8 AS total, p.criado_em, p.cidade,
            coalesce(json_agg(json_build_object('nome', i.nome, 'qtd', i.qtd, 'preco', i.preco::float8))
              FILTER (WHERE i.id IS NOT NULL), '[]') AS itens
     FROM pedidos p LEFT JOIN pedido_itens i ON i.pedido_id = p.id
     WHERE p.clinica_id = $1 GROUP BY p.id ORDER BY p.criado_em DESC LIMIT 60`, [req.auth.cid]);
  res.json(r.rows);
});

/* gestão da loja: só superadmin */
app.get('/api/admin/produtos', superauth, async (req, res) => {
  const r = await pool.query(`SELECT ${PRODUTO_COLS}, teste, criado_em FROM produtos ORDER BY categoria, nome`);
  res.json({ loja: LOJA, produtos: r.rows });
});

const CAMPOS_PRODUTO = ['nome', 'categoria', 'marca', 'resumo', 'descricao', 'preco', 'preco_de',
  'estoque', 'icone', 'cor', 'destaque', 'ativo'];

app.post('/api/admin/produtos', superauth, async (req, res) => {
  const b = req.body || {};
  if (!String(b.nome || '').trim()) return res.status(400).json({ erro: 'Informe o nome do produto' });
  let slug = slugificar(b.nome);
  const dup = await pool.query('SELECT 1 FROM produtos WHERE slug=$1', [slug]);
  if (dup.rowCount) slug += '-' + Date.now().toString(36).slice(-4);
  const r = await pool.query(
    `INSERT INTO produtos (slug, nome, categoria, marca, resumo, descricao, especificacoes,
       preco, preco_de, estoque, icone, cor, destaque, ativo)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14) RETURNING ${PRODUTO_COLS}`,
    [slug, String(b.nome).trim(), b.categoria || 'Geral', b.marca || null, b.resumo || null, b.descricao || null,
      JSON.stringify(Array.isArray(b.especificacoes) ? b.especificacoes : []),
      Number(b.preco) || 0, b.preco_de ? Number(b.preco_de) : null, parseInt(b.estoque, 10) || 0,
      b.icone || 'caixa', b.cor || '#0DA189', !!b.destaque, b.ativo !== false]);
  res.status(201).json(r.rows[0]);
});

app.put('/api/admin/produtos/:id', superauth, async (req, res) => {
  const b = req.body || {};
  const sets = []; const vals = [req.params.id];
  for (const c of CAMPOS_PRODUTO) {
    if (!(c in b)) continue;
    let v = b[c];
    if (c === 'preco' || c === 'preco_de') v = v === '' || v === null ? null : Number(v);
    if (c === 'estoque') v = parseInt(v, 10) || 0;
    if (c === 'destaque' || c === 'ativo') v = !!v;
    vals.push(v); sets.push(`${c}=$${vals.length}`);
  }
  if (Array.isArray(b.especificacoes)) { vals.push(JSON.stringify(b.especificacoes)); sets.push(`especificacoes=$${vals.length}::jsonb`); }
  if (!sets.length) return res.status(400).json({ erro: 'Nada para alterar' });
  const r = await pool.query(`UPDATE produtos SET ${sets.join(', ')} WHERE id=$1 RETURNING ${PRODUTO_COLS}`, vals);
  if (!r.rowCount) return res.status(404).json({ erro: 'Produto não encontrado' });
  res.json(r.rows[0]);
});

app.delete('/api/admin/produtos/:id', superauth, async (req, res) => {
  const r = await pool.query('DELETE FROM produtos WHERE id=$1', [req.params.id]);
  res.json({ removidos: r.rowCount });
});

app.get('/api/admin/pedidos', superauth, async (req, res) => {
  const r = await pool.query(
    `SELECT p.id, p.codigo, p.status, p.nome, p.email, p.telefone, p.cep, p.endereco, p.cidade, p.obs,
            p.profissional, p.desconto_pct::float8 AS desconto_pct, p.subtotal::float8 AS subtotal,
            p.desconto::float8 AS desconto, p.frete::float8 AS frete, p.total::float8 AS total,
            p.pagamento, p.criado_em, c.nome AS clinica_nome,
            coalesce(json_agg(json_build_object('nome', i.nome, 'qtd', i.qtd, 'preco', i.preco::float8))
              FILTER (WHERE i.id IS NOT NULL), '[]') AS itens
     FROM pedidos p LEFT JOIN clinicas c ON c.id = p.clinica_id
     LEFT JOIN pedido_itens i ON i.pedido_id = p.id
     GROUP BY p.id, c.nome ORDER BY p.criado_em DESC LIMIT 200`);
  res.json(r.rows);
});

const STATUS_PEDIDO = ['novo', 'pago', 'enviado', 'entregue', 'cancelado'];
app.put('/api/admin/pedidos/:id', superauth, async (req, res) => {
  const status = String((req.body || {}).status || '');
  if (!STATUS_PEDIDO.includes(status)) return res.status(400).json({ erro: 'Status inválido' });
  const r = await pool.query('UPDATE pedidos SET status=$2 WHERE id=$1 RETURNING codigo, clinica_id, status, total::float8 AS total', [req.params.id, status]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Pedido não encontrado' });
  const p = r.rows[0];
  const aviso = { pago: 'Pagamento confirmado', enviado: 'Pedido enviado', entregue: 'Pedido entregue', cancelado: 'Pedido cancelado' }[status];
  if (p.clinica_id && aviso) {
    await notificar({
      cid: p.clinica_id, tipo: 'info', titulo: `${aviso} — ${p.codigo}`,
      texto: `Seu pedido na loja do PerFisio está como "${status}".`,
      link: `/app/loja.html?pedido=${p.codigo}`,
    });
  }
  res.json(p);
});

/* ============ CURSOS ============
   Add-on da clínica (clinicas.plano_cursos): ela cria o curso com os encontros,
   publica no diretório, vende online e faz a chamada. O aluno se inscreve, paga
   (Stripe quando configurado) e confirma presença em cada encontro pelo código
   da inscrição — sem precisar de senha. */
const CURSO_COLS = `c.id, c.clinica_id, c.fisio_id, c.slug, c.titulo, c.resumo, c.descricao, c.publico,
  c.carga_horaria, c.modalidade, c.local, c.cidade, c.link_online, c.preco::float8 AS preco, c.vagas,
  c.cor, c.icone, c.publicado, c.inscricoes_abertas, c.criado_em`;
const CURSO_PUBLICO = `c.publicado AND cl.ativa AND cl.excluida_em IS NULL AND cl.plano_cursos`;
const ENCONTRO_JSON = `coalesce((
  SELECT json_agg(json_build_object('id', e.id, 'titulo', e.titulo, 'data', to_char(e.data, 'YYYY-MM-DD'),
                                    'inicio', e.inicio, 'fim', e.fim, 'ordem', e.ordem)
                  ORDER BY e.data, e.ordem)
  FROM curso_encontros e WHERE e.curso_id = c.id), '[]')`;
// vagas já tomadas: tudo que não foi cancelado
const OCUPADAS = `(SELECT count(*)::int FROM inscricoes i WHERE i.curso_id = c.id AND i.status <> 'cancelada')`;

async function clinicaDeCursos(req, res) {
  const r = await pool.query('SELECT id, nome, plano_cursos FROM clinicas WHERE id = $1', [req.auth.cid]);
  if (!r.rowCount) { res.status(404).json({ erro: 'Clínica não encontrada' }); return null; }
  if (!r.rows[0].plano_cursos) {
    res.status(403).json({
      erro: 'O módulo de cursos não está no plano desta clínica. Ative em Assinatura.',
      codigo: 'sem_plano_cursos',
    });
    return null;
  }
  return r.rows[0];
}

async function slugDeCurso(titulo) {
  let base = slugificar(titulo).slice(0, 70) || 'curso';
  const dup = await pool.query('SELECT 1 FROM cursos WHERE slug = $1', [base]);
  return dup.rowCount ? `${base}-${Date.now().toString(36).slice(-4)}` : base;
}

const CAMPOS_CURSO = ['titulo', 'resumo', 'descricao', 'publico', 'carga_horaria', 'modalidade', 'local',
  'cidade', 'link_online', 'preco', 'vagas', 'cor', 'icone', 'publicado', 'inscricoes_abertas', 'fisio_id'];

/* ---- painel da clínica ---- */
app.get('/api/cursos', auth, async (req, res) => {
  const clinica = await clinicaDeCursos(req, res); if (!clinica) return;
  const r = await pool.query(`
    SELECT ${CURSO_COLS}, f.nome AS fisio_nome, ${ENCONTRO_JSON} AS encontros,
           ${OCUPADAS} AS inscritos,
           (SELECT count(*)::int FROM inscricoes i WHERE i.curso_id = c.id AND i.status = 'confirmada') AS confirmados,
           (SELECT coalesce(sum(i.valor), 0)::float8 FROM inscricoes i WHERE i.curso_id = c.id AND i.status = 'confirmada') AS receita
    FROM cursos c LEFT JOIN fisios f ON f.id = c.fisio_id
    WHERE c.clinica_id = $1 ORDER BY c.criado_em DESC`, [req.auth.cid]);
  res.json({ clinica: { nome: clinica.nome }, cursos: r.rows });
});

app.post('/api/cursos', auth, async (req, res) => {
  if (!await clinicaDeCursos(req, res)) return;
  const b = req.body || {};
  const titulo = String(b.titulo || '').trim();
  if (titulo.length < 4) return res.status(400).json({ erro: 'Dê um título ao curso' });
  const r = await pool.query(`
    INSERT INTO cursos (clinica_id, fisio_id, slug, titulo, resumo, descricao, publico, carga_horaria,
      modalidade, local, cidade, link_online, preco, vagas, cor, icone, publicado, inscricoes_abertas)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
    RETURNING id, slug`,
    [req.auth.cid, b.fisio_id || null, await slugDeCurso(titulo), titulo, b.resumo || null, b.descricao || null,
      b.publico || null, b.carga_horaria || null, b.modalidade === 'online' ? 'online' : 'presencial',
      b.local || null, normalizarCidadeOpcional(b.cidade), b.link_online || null,
      Number(b.preco) || 0, parseInt(b.vagas, 10) || 0, b.cor || '#0DA189', b.icone || 'ideia',
      !!b.publicado, b.inscricoes_abertas !== false]);
  await salvarEncontros(r.rows[0].id, b.encontros);
  res.status(201).json(r.rows[0]);
});

app.put('/api/cursos/:id', auth, async (req, res) => {
  if (!await clinicaDeCursos(req, res)) return;
  const b = req.body || {};
  const sets = []; const vals = [req.params.id, req.auth.cid];
  for (const campo of CAMPOS_CURSO) {
    if (!(campo in b)) continue;
    let v = b[campo];
    if (campo === 'preco') v = Number(v) || 0;
    if (campo === 'vagas') v = parseInt(v, 10) || 0;
    if (campo === 'publicado' || campo === 'inscricoes_abertas') v = !!v;
    if (campo === 'modalidade') v = v === 'online' ? 'online' : 'presencial';
    if (campo === 'cidade') v = normalizarCidadeOpcional(v);
    if (campo === 'fisio_id') v = v || null;
    vals.push(v); sets.push(`${campo}=$${vals.length}`);
  }
  if (!sets.length && !Array.isArray(b.encontros)) return res.status(400).json({ erro: 'Nada para alterar' });
  if (sets.length) {
    const r = await pool.query(`UPDATE cursos SET ${sets.join(', ')} WHERE id=$1 AND clinica_id=$2 RETURNING id`, vals);
    if (!r.rowCount) return res.status(404).json({ erro: 'Curso não encontrado' });
  }
  if (Array.isArray(b.encontros)) await salvarEncontros(req.params.id, b.encontros, req.auth.cid);
  res.json({ ok: true });
});

app.delete('/api/cursos/:id', auth, async (req, res) => {
  if (!await clinicaDeCursos(req, res)) return;
  const inscritos = await pool.query(
    `SELECT count(*)::int AS n FROM inscricoes WHERE curso_id=$1 AND status <> 'cancelada'`, [req.params.id]);
  if (inscritos.rows[0].n) {
    return res.status(409).json({
      erro: `Este curso já tem ${inscritos.rows[0].n} inscrito(s). Despublique em vez de excluir.`,
    });
  }
  const r = await pool.query('DELETE FROM cursos WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  res.json({ removidos: r.rowCount });
});

// a lista de encontros é substituída inteira: é como a tela edita
async function salvarEncontros(cursoId, encontros, cid) {
  if (!Array.isArray(encontros)) return;
  if (cid) {
    const dono = await pool.query('SELECT 1 FROM cursos WHERE id=$1 AND clinica_id=$2', [cursoId, cid]);
    if (!dono.rowCount) throw erroHttp(404, 'Curso não encontrado');
  }
  const validos = encontros
    .filter(e => e && /^\d{4}-\d{2}-\d{2}$/.test(String(e.data || '')))
    .slice(0, 60);
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    // mantém as presenças dos encontros que continuam na lista
    const ids = validos.map(e => e.id).filter(Boolean);
    await cliente.query(
      `DELETE FROM curso_encontros WHERE curso_id=$1 ${ids.length ? 'AND NOT (id = ANY($2::uuid[]))' : ''}`,
      ids.length ? [cursoId, ids] : [cursoId]);
    for (const [i, e] of validos.entries()) {
      if (e.id) {
        await cliente.query(
          `UPDATE curso_encontros SET titulo=$2, data=$3, inicio=$4, fim=$5, ordem=$6 WHERE id=$1 AND curso_id=$7`,
          [e.id, e.titulo || null, e.data, e.inicio || null, e.fim || null, i + 1, cursoId]);
      } else {
        await cliente.query(
          `INSERT INTO curso_encontros (curso_id, titulo, data, inicio, fim, ordem) VALUES ($1,$2,$3,$4,$5,$6)`,
          [cursoId, e.titulo || null, e.data, e.inicio || null, e.fim || null, i + 1]);
      }
    }
    await cliente.query('COMMIT');
  } catch (e) {
    await cliente.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { cliente.release(); }
}

// cidade é opcional no curso (online não tem), então não pode derrubar o cadastro
function normalizarCidadeOpcional(bruto) {
  const texto = String(bruto || '').trim();
  if (!texto) return null;
  try { return normalizarCidade(texto); } catch (e) { return texto; }
}

app.get('/api/cursos/:id/inscricoes', auth, async (req, res) => {
  if (!await clinicaDeCursos(req, res)) return;
  const curso = await pool.query(
    `SELECT c.id, c.titulo, ${ENCONTRO_JSON} AS encontros FROM cursos c WHERE c.id=$1 AND c.clinica_id=$2`,
    [req.params.id, req.auth.cid]);
  if (!curso.rowCount) return res.status(404).json({ erro: 'Curso não encontrado' });
  const inscritos = await pool.query(`
    SELECT i.id, i.codigo, i.nome, i.email, i.telefone, i.crefito, i.obs, i.status,
           i.valor::float8 AS valor, i.pagamento, i.criado_em,
           coalesce((SELECT json_agg(json_build_object('encontro_id', p.encontro_id,
                                                       'confirmada', p.confirmada, 'presente', p.presente))
                     FROM presencas p WHERE p.inscricao_id = i.id), '[]') AS presencas
    FROM inscricoes i WHERE i.curso_id = $1 ORDER BY i.criado_em`, [req.params.id]);
  res.json({ curso: curso.rows[0], inscricoes: inscritos.rows });
});

const STATUS_INSCRICAO = ['pendente', 'confirmada', 'cancelada'];
app.put('/api/inscricoes/:id', auth, async (req, res) => {
  if (!await clinicaDeCursos(req, res)) return;
  const status = String((req.body || {}).status || '');
  if (!STATUS_INSCRICAO.includes(status)) return res.status(400).json({ erro: 'Status inválido' });
  const r = await pool.query(`
    UPDATE inscricoes i SET status=$3, pagamento = CASE WHEN $3 = 'confirmada' AND i.pagamento IS NULL
      THEN 'confirmado pela clínica' ELSE i.pagamento END
    FROM cursos c WHERE i.id=$1 AND c.id = i.curso_id AND c.clinica_id=$2
    RETURNING i.codigo, i.status`, [req.params.id, req.auth.cid, status]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Inscrição não encontrada' });
  res.json(r.rows[0]);
});

// chamada do encontro: a clínica marca quem veio
app.post('/api/encontros/:id/chamada', auth, async (req, res) => {
  if (!await clinicaDeCursos(req, res)) return;
  const dono = await pool.query(`
    SELECT e.id FROM curso_encontros e JOIN cursos c ON c.id = e.curso_id
    WHERE e.id=$1 AND c.clinica_id=$2`, [req.params.id, req.auth.cid]);
  if (!dono.rowCount) return res.status(404).json({ erro: 'Encontro não encontrado' });
  const lista = Array.isArray((req.body || {}).presencas) ? req.body.presencas : [];
  for (const p of lista) {
    if (!p || !UUID.test(String(p.inscricao_id || ''))) continue;
    await pool.query(`
      INSERT INTO presencas (encontro_id, inscricao_id, presente, atualizado_em)
      VALUES ($1,$2,$3, now())
      ON CONFLICT (encontro_id, inscricao_id)
      DO UPDATE SET presente = EXCLUDED.presente, atualizado_em = now()`,
      [req.params.id, p.inscricao_id, p.presente === null ? null : !!p.presente]);
  }
  res.json({ ok: true, marcados: lista.length });
});

/* ---- diretório público de cursos ---- */
app.get('/api/public/cursos', async (req, res) => {
  const where = [CURSO_PUBLICO]; const vals = [];
  if (req.query.cidade) {
    // o filtro chega como slug (sao-paulo-sp): acha a cidade real antes de comparar
    const todas = await pool.query(`SELECT DISTINCT c.cidade FROM cursos c JOIN clinicas cl ON cl.id = c.clinica_id
                                    WHERE ${CURSO_PUBLICO} AND coalesce(c.cidade, '') <> ''`);
    const alvo = todas.rows.map(x => x.cidade).find(x => slugificar(x) === slugificar(req.query.cidade));
    vals.push(alvo || '\u0000'); where.push(`c.cidade = $${vals.length}`);
  }
  if (req.query.modalidade) { vals.push(String(req.query.modalidade)); where.push(`c.modalidade = $${vals.length}`); }
  if (req.query.q) {
    vals.push('%' + String(req.query.q).trim() + '%');
    where.push(`(c.titulo ILIKE $${vals.length} OR c.resumo ILIKE $${vals.length} OR c.publico ILIKE $${vals.length})`);
  }
  const r = await pool.query(`
    SELECT ${CURSO_COLS}, cl.nome AS clinica_nome, cl.slug AS clinica_slug, f.nome AS fisio_nome,
           ${ENCONTRO_JSON} AS encontros, ${OCUPADAS} AS inscritos
    FROM cursos c JOIN clinicas cl ON cl.id = c.clinica_id LEFT JOIN fisios f ON f.id = c.fisio_id
    WHERE ${where.join(' AND ')}
    ORDER BY (SELECT min(e.data) FROM curso_encontros e WHERE e.curso_id = c.id) NULLS LAST, c.criado_em DESC
    LIMIT 100`, vals);
  const cidades = await pool.query(`
    SELECT c.cidade, count(*)::int AS n FROM cursos c JOIN clinicas cl ON cl.id = c.clinica_id
    WHERE ${CURSO_PUBLICO} AND coalesce(c.cidade, '') <> '' GROUP BY c.cidade ORDER BY n DESC, c.cidade`);
  res.json({ cursos: r.rows, cidades: cidades.rows });
});

app.get('/api/public/cursos/:slug', async (req, res) => {
  const r = await pool.query(`
    SELECT ${CURSO_COLS}, cl.nome AS clinica_nome, cl.slug AS clinica_slug, cl.telefone AS clinica_telefone,
           f.nome AS fisio_nome, f.slug AS fisio_slug, f.esp AS fisio_esp, (f.foto IS NOT NULL) AS fisio_tem_foto,
           f.id AS fisio_id, ${ENCONTRO_JSON} AS encontros, ${OCUPADAS} AS inscritos
    FROM cursos c JOIN clinicas cl ON cl.id = c.clinica_id LEFT JOIN fisios f ON f.id = c.fisio_id
    WHERE c.slug = $1 AND ${CURSO_PUBLICO}`, [req.params.slug]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Curso não encontrado' });
  const curso = r.rows[0];
  curso.vagas_restantes = curso.vagas ? Math.max(curso.vagas - curso.inscritos, 0) : null;
  res.json(curso);
});

/* o aluno pode estar logado na conta do PerFisio (paciente/aluno) ou não — se
   estiver, a inscrição fica ligada à conta e aparece em "meus cursos" */
// devolve só o id da conta do aluno (é o que o token guarda), ou null para visitante
function contaDoAluno(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  try {
    const p = jwt.verify(h.slice(7), JWT_SECRET);
    return p.tipo === 'conta' && p.conta ? String(p.conta) : null;
  } catch { return null; }
}

app.post('/api/public/cursos/:slug/inscrever', async (req, res) => {
  const b = req.body || {};
  const r = await pool.query(`
    SELECT c.id, c.titulo, c.slug, c.clinica_id, c.preco::float8 AS preco, c.vagas, c.inscricoes_abertas,
           c.modalidade, ${OCUPADAS} AS inscritos, cl.nome AS clinica_nome
    FROM cursos c JOIN clinicas cl ON cl.id = c.clinica_id
    WHERE c.slug = $1 AND ${CURSO_PUBLICO}`, [req.params.slug]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Curso não encontrado' });
  const curso = r.rows[0];
  if (!curso.inscricoes_abertas) return res.status(409).json({ erro: 'As inscrições deste curso estão fechadas' });
  if (curso.vagas && curso.inscritos >= curso.vagas) return res.status(409).json({ erro: 'As vagas deste curso acabaram' });

  const nome = String(b.nome || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const telefone = String(b.telefone || '').trim();
  if (nome.length < 3) return res.status(400).json({ erro: 'Informe seu nome completo' });
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return res.status(400).json({ erro: 'Informe um e-mail válido' });
  if (!/^\d{10,13}$/.test(telefone.replace(/\D/g, ''))) return res.status(400).json({ erro: 'Informe um telefone com DDD' });

  const jaTem = await pool.query(
    `SELECT codigo, status FROM inscricoes WHERE curso_id=$1 AND lower(email)=$2 AND status <> 'cancelada'`,
    [curso.id, email]);
  if (jaTem.rowCount) {
    return res.status(409).json({
      erro: 'Este e-mail já está inscrito neste curso.',
      codigo: jaTem.rows[0].codigo, inscricao: jaTem.rows[0].codigo,
    });
  }

  const conta = contaDoAluno(req);
  const gratis = !curso.preco;
  let inscricao;
  for (let i = 0; i < 5 && !inscricao; i++) {
    const codigo = 'CUR-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const ins = await pool.query(`
      INSERT INTO inscricoes (curso_id, conta_id, codigo, nome, email, telefone, crefito, obs, valor, status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (codigo) DO NOTHING
      RETURNING id, codigo, status`,
      [curso.id, conta, codigo, nome, email, telefone,
        String(b.crefito || '').trim() || null, String(b.obs || '').trim() || null,
        curso.preco, gratis ? 'confirmada' : 'pendente']);
    if (ins.rowCount) inscricao = ins.rows[0];
  }
  if (!inscricao) return res.status(500).json({ erro: 'Não foi possível gerar o código da inscrição' });

  await notificar({
    cid: curso.clinica_id, tipo: 'info', titulo: `Inscrição no curso ${curso.titulo}`,
    texto: `${nome}${gratis ? '' : ` · ${reaisBR(curso.preco)} a confirmar`}`,
    link: `/app/cursos.html?curso=${curso.slug}`,
  });

  let checkout = null;
  if (!gratis && stripe) {
    try {
      const sessao = await stripe.checkout.sessions.create({
        mode: 'payment', customer_email: email,
        line_items: [{
          quantity: 1,
          price_data: {
            currency: 'brl', unit_amount: Math.round(curso.preco * 100),
            product_data: { name: curso.titulo, description: `Inscrição · ${curso.clinica_nome}` },
          },
        }],
        success_url: `https://${HOST_CANONICO}/inscricao/${inscricao.codigo}?pago=1`,
        cancel_url: `https://${HOST_CANONICO}/curso/${curso.slug}`,
        metadata: { inscricao: inscricao.codigo },
      });
      checkout = sessao.url;
      await pool.query('UPDATE inscricoes SET pagamento=$2 WHERE id=$1', [inscricao.id, 'stripe:' + sessao.id]);
    } catch (e) { console.error('checkout do curso falhou:', e.message); }
  }

  res.status(201).json({ codigo: inscricao.codigo, status: inscricao.status, valor: curso.preco, checkout });
});

// página do aluno: a inscrição é aberta pelo código, sem senha
async function inscricaoPorCodigo(codigo) {
  const r = await pool.query(`
    SELECT i.id, i.codigo, i.nome, i.email, i.status, i.valor::float8 AS valor, i.criado_em,
           c.titulo, c.slug, c.resumo, c.modalidade, c.local, c.cidade, c.link_online, c.cor, c.icone,
           c.carga_horaria, cl.nome AS clinica_nome, f.nome AS fisio_nome, ${ENCONTRO_JSON} AS encontros,
           coalesce((SELECT json_agg(json_build_object('encontro_id', p.encontro_id,
                                                       'confirmada', p.confirmada, 'presente', p.presente))
                     FROM presencas p WHERE p.inscricao_id = i.id), '[]') AS presencas
    FROM inscricoes i JOIN cursos c ON c.id = i.curso_id JOIN clinicas cl ON cl.id = c.clinica_id
    LEFT JOIN fisios f ON f.id = c.fisio_id
    WHERE upper(i.codigo) = upper($1)`, [String(codigo || '').trim()]);
  return r.rowCount ? r.rows[0] : null;
}

app.get('/api/public/inscricao/:codigo', async (req, res) => {
  const i = await inscricaoPorCodigo(req.params.codigo);
  if (!i) return res.status(404).json({ erro: 'Inscrição não encontrada' });
  res.json(i);
});

app.post('/api/public/inscricao/:codigo/presenca', async (req, res) => {
  const i = await inscricaoPorCodigo(req.params.codigo);
  if (!i) return res.status(404).json({ erro: 'Inscrição não encontrada' });
  if (i.status === 'cancelada') return res.status(409).json({ erro: 'Esta inscrição foi cancelada' });
  const encontro = String((req.body || {}).encontro_id || '');
  if (!UUID.test(encontro) || !i.encontros.some(e => e.id === encontro)) {
    return res.status(400).json({ erro: 'Encontro inválido' });
  }
  const vai = (req.body || {}).vai;
  await pool.query(`
    INSERT INTO presencas (encontro_id, inscricao_id, confirmada, atualizado_em) VALUES ($1,$2,$3, now())
    ON CONFLICT (encontro_id, inscricao_id)
    DO UPDATE SET confirmada = EXCLUDED.confirmada, atualizado_em = now()`,
    [encontro, i.id, vai === null ? null : !!vai]);
  res.json({ ok: true, encontro_id: encontro, confirmada: vai === null ? null : !!vai });
});

// "meus cursos" de quem entra com a conta do PerFisio
app.get('/api/conta/cursos', authConta, async (req, res) => {
  const r = await pool.query(`
    SELECT i.codigo, i.status, i.valor::float8 AS valor, i.criado_em,
           c.titulo, c.slug, c.modalidade, c.cidade, c.cor, c.icone, cl.nome AS clinica_nome,
           (SELECT min(e.data)::text FROM curso_encontros e WHERE e.curso_id = c.id) AS comeca
    FROM inscricoes i JOIN cursos c ON c.id = i.curso_id JOIN clinicas cl ON cl.id = c.clinica_id
    WHERE i.conta_id = $1 OR lower(i.email) = (SELECT lower(email) FROM contas WHERE id = $1)
    ORDER BY i.criado_em DESC`, [req.conta]);
  res.json(r.rows);
});

/* ============ VAGAS ============
   A clínica publica a oportunidade (emprego, plantão, freela, estágio — dela ou
   de um hospital parceiro) e recebe as candidaturas aqui dentro. Quem se
   candidata não precisa de conta: acompanha pelo código, como na inscrição de
   curso. Vaga com data de validade sai do quadro sozinha. */
const TIPOS_VAGA = ['clt', 'pj', 'freela', 'plantao', 'estagio', 'temporario', 'voluntario'];
const MODALIDADES_VAGA = ['presencial', 'domiciliar', 'hibrido', 'online'];
const PERIODOS_VAGA = ['hora', 'plantao', 'dia', 'mes', 'atendimento'];
const STATUS_CANDIDATURA = ['nova', 'triagem', 'entrevista', 'aprovada', 'recusada'];

const VAGA_COLS = `v.id, v.clinica_id, v.slug, v.titulo, v.tipo, v.resumo, v.descricao, v.requisitos,
  v.beneficios, v.especialidade, v.modalidade, v.local, v.cidade, v.bairro, v.jornada,
  v.salario_min::float8 AS salario_min, v.salario_max::float8 AS salario_max, v.salario_periodo,
  v.salario_combinar, v.posicoes, v.empresa, v.contato_email, v.contato_whatsapp, v.link_externo,
  to_char(v.expira_em, 'YYYY-MM-DD') AS expira_em, v.publicado, v.aberta, v.criado_em`;
// o quadro público só mostra vaga publicada, de clínica ativa e dentro do prazo
const VAGA_PUBLICA = `v.publicado AND cl.ativa AND cl.excluida_em IS NULL
  AND (v.expira_em IS NULL OR v.expira_em >= current_date)`;
const CANDIDATOS = `(SELECT count(*)::int FROM candidaturas k WHERE k.vaga_id = v.id)`;

const CAMPOS_VAGA = ['titulo', 'tipo', 'resumo', 'descricao', 'requisitos', 'beneficios', 'especialidade',
  'modalidade', 'local', 'cidade', 'bairro', 'jornada', 'salario_min', 'salario_max', 'salario_periodo',
  'salario_combinar', 'posicoes', 'empresa', 'contato_email', 'contato_whatsapp', 'link_externo',
  'expira_em', 'publicado', 'aberta'];

function valorDeVaga(campo, v) {
  if (campo === 'tipo') return TIPOS_VAGA.includes(v) ? v : 'clt';
  if (campo === 'modalidade') return MODALIDADES_VAGA.includes(v) ? v : 'presencial';
  if (campo === 'salario_periodo') return PERIODOS_VAGA.includes(v) ? v : 'mes';
  if (campo === 'salario_min' || campo === 'salario_max') return v === '' || v == null ? null : Number(v) || null;
  if (campo === 'posicoes') return Math.max(parseInt(v, 10) || 1, 1);
  if (campo === 'salario_combinar' || campo === 'publicado' || campo === 'aberta') return !!v;
  if (campo === 'cidade') return normalizarCidadeOpcional(v);
  if (campo === 'expira_em') return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null;
  const texto = String(v == null ? '' : v).trim();
  return texto || null;
}

async function slugDeVaga(titulo, cidade) {
  const base = slugificar([titulo, cidade].filter(Boolean).join(' ')).slice(0, 70) || 'vaga';
  const dup = await pool.query('SELECT 1 FROM vagas WHERE slug = $1', [base]);
  return dup.rowCount ? `${base}-${Date.now().toString(36).slice(-4)}` : base;
}

/* ---- painel da clínica ---- */
app.get('/api/vagas', auth, async (req, res) => {
  const r = await pool.query(`
    SELECT ${VAGA_COLS}, ${CANDIDATOS} AS candidatos,
           (SELECT count(*)::int FROM candidaturas k WHERE k.vaga_id = v.id AND k.status = 'nova') AS novas,
           (SELECT count(*)::int FROM candidaturas k WHERE k.vaga_id = v.id AND k.status = 'entrevista') AS entrevistas,
           (SELECT max(k.criado_em) FROM candidaturas k WHERE k.vaga_id = v.id) AS ultima_candidatura
    FROM vagas v WHERE v.clinica_id = $1 ORDER BY v.criado_em DESC`, [req.auth.cid]);
  res.json({ vagas: r.rows });
});

app.post('/api/vagas', auth, async (req, res) => {
  const b = req.body || {};
  const titulo = String(b.titulo || '').trim();
  if (titulo.length < 4) return res.status(400).json({ erro: 'Dê um título à vaga' });
  const campos = CAMPOS_VAGA.filter(c => c in b || c === 'titulo');
  const vals = [req.auth.cid, await slugDeVaga(titulo, b.cidade)];
  campos.forEach(c => vals.push(valorDeVaga(c, c === 'titulo' ? titulo : b[c])));
  const r = await pool.query(`
    INSERT INTO vagas (clinica_id, slug, ${campos.join(', ')})
    VALUES ($1, $2, ${campos.map((_, i) => '$' + (i + 3)).join(', ')})
    RETURNING id, slug`, vals);
  res.status(201).json(r.rows[0]);
});

app.put('/api/vagas/:id', auth, async (req, res) => {
  const b = req.body || {};
  const sets = []; const vals = [req.params.id, req.auth.cid];
  for (const campo of CAMPOS_VAGA) {
    if (!(campo in b)) continue;
    vals.push(valorDeVaga(campo, b[campo]));
    sets.push(`${campo}=$${vals.length}`);
  }
  if (!sets.length) return res.status(400).json({ erro: 'Nada para alterar' });
  const r = await pool.query(
    `UPDATE vagas SET ${sets.join(', ')} WHERE id=$1 AND clinica_id=$2 RETURNING id`, vals);
  if (!r.rowCount) return res.status(404).json({ erro: 'Vaga não encontrada' });
  res.json({ ok: true });
});

app.delete('/api/vagas/:id', auth, async (req, res) => {
  const inscritos = await pool.query('SELECT count(*)::int AS n FROM candidaturas WHERE vaga_id=$1', [req.params.id]);
  if (inscritos.rows[0].n) {
    return res.status(409).json({
      erro: `Esta vaga já tem ${inscritos.rows[0].n} candidato(s). Feche as candidaturas ou despublique em vez de excluir.`,
    });
  }
  const r = await pool.query('DELETE FROM vagas WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  res.json({ removidos: r.rowCount });
});

app.get('/api/vagas/:id/candidaturas', auth, async (req, res) => {
  const vaga = await pool.query(
    `SELECT v.id, v.titulo, v.slug, v.tipo FROM vagas v WHERE v.id=$1 AND v.clinica_id=$2`,
    [req.params.id, req.auth.cid]);
  if (!vaga.rowCount) return res.status(404).json({ erro: 'Vaga não encontrada' });
  const r = await pool.query(`
    SELECT k.id, k.codigo, k.nome, k.email, k.telefone, k.crefito, k.cidade, k.perfil_url, k.mensagem,
           k.status, k.visto_em, k.criado_em, f.slug AS fisio_slug
    FROM candidaturas k LEFT JOIN fisios f ON f.id = k.fisio_id
    WHERE k.vaga_id = $1 ORDER BY k.criado_em DESC`, [req.params.id]);
  // abrir a lista já marca como vistas as que ninguém tinha aberto
  await pool.query(`UPDATE candidaturas SET visto_em = now() WHERE vaga_id = $1 AND visto_em IS NULL`, [req.params.id]);
  res.json({ vaga: vaga.rows[0], candidaturas: r.rows });
});

app.put('/api/candidaturas/:id', auth, async (req, res) => {
  const status = String((req.body || {}).status || '');
  if (!STATUS_CANDIDATURA.includes(status)) return res.status(400).json({ erro: 'Situação inválida' });
  const r = await pool.query(`
    UPDATE candidaturas k SET status = $3
    WHERE k.id = $1 AND EXISTS (SELECT 1 FROM vagas v WHERE v.id = k.vaga_id AND v.clinica_id = $2)
    RETURNING k.id`, [req.params.id, req.auth.cid, status]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Candidatura não encontrada' });
  res.json({ ok: true });
});

/* ---- quadro público ---- */
app.get('/api/public/vagas', async (req, res) => {
  const where = [VAGA_PUBLICA]; const vals = [];
  if (req.query.cidade) {
    // o filtro chega como slug (pelotas-rs): acha a cidade real antes de comparar
    const todas = await pool.query(`SELECT DISTINCT v.cidade FROM vagas v JOIN clinicas cl ON cl.id = v.clinica_id
                                    WHERE ${VAGA_PUBLICA} AND coalesce(v.cidade, '') <> ''`);
    const alvo = todas.rows.map(x => x.cidade).find(x => slugificar(x) === slugificar(req.query.cidade));
    vals.push(alvo || '\u0000'); where.push(`v.cidade = $${vals.length}`);
  }
  if (TIPOS_VAGA.includes(req.query.tipo)) { vals.push(req.query.tipo); where.push(`v.tipo = $${vals.length}`); }
  if (MODALIDADES_VAGA.includes(req.query.modalidade)) {
    vals.push(req.query.modalidade); where.push(`v.modalidade = $${vals.length}`);
  }
  if (req.query.q) {
    vals.push('%' + String(req.query.q).trim() + '%');
    where.push(`(v.titulo ILIKE $${vals.length} OR v.resumo ILIKE $${vals.length}
                 OR v.especialidade ILIKE $${vals.length} OR v.empresa ILIKE $${vals.length})`);
  }
  const r = await pool.query(`
    SELECT ${VAGA_COLS}, cl.nome AS clinica_nome, cl.slug AS clinica_slug, ${CANDIDATOS} AS candidatos
    FROM vagas v JOIN clinicas cl ON cl.id = v.clinica_id
    WHERE ${where.join(' AND ')}
    ORDER BY v.criado_em DESC LIMIT 200`, vals);
  const cidades = await pool.query(`
    SELECT v.cidade, count(*)::int AS n FROM vagas v JOIN clinicas cl ON cl.id = v.clinica_id
    WHERE ${VAGA_PUBLICA} AND coalesce(v.cidade, '') <> '' GROUP BY v.cidade ORDER BY n DESC, v.cidade`);
  const tipos = await pool.query(`
    SELECT v.tipo, count(*)::int AS n FROM vagas v JOIN clinicas cl ON cl.id = v.clinica_id
    WHERE ${VAGA_PUBLICA} GROUP BY v.tipo`);
  res.json({ vagas: r.rows, cidades: cidades.rows, tipos: tipos.rows });
});

app.get('/api/public/vagas/:slug', async (req, res) => {
  const r = await pool.query(`
    SELECT ${VAGA_COLS}, cl.nome AS clinica_nome, cl.slug AS clinica_slug, cl.telefone AS clinica_telefone
    FROM vagas v JOIN clinicas cl ON cl.id = v.clinica_id
    WHERE v.slug = $1 AND ${VAGA_PUBLICA}`, [req.params.slug]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Vaga não encontrada' });
  res.json(r.rows[0]);
});

app.post('/api/public/vagas/:slug/candidatar', async (req, res) => {
  const b = req.body || {};
  const r = await pool.query(`
    SELECT v.id, v.titulo, v.slug, v.clinica_id, v.aberta, v.empresa, cl.nome AS clinica_nome
    FROM vagas v JOIN clinicas cl ON cl.id = v.clinica_id
    WHERE v.slug = $1 AND ${VAGA_PUBLICA}`, [req.params.slug]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Vaga não encontrada' });
  const vaga = r.rows[0];
  if (!vaga.aberta) return res.status(409).json({ erro: 'Esta vaga não está mais recebendo candidaturas' });

  const nome = String(b.nome || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const telefone = String(b.telefone || '').trim();
  if (nome.length < 3) return res.status(400).json({ erro: 'Informe seu nome completo' });
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return res.status(400).json({ erro: 'Informe um e-mail válido' });
  if (!/^\d{10,13}$/.test(telefone.replace(/\D/g, ''))) return res.status(400).json({ erro: 'Informe um telefone com DDD' });

  const jaTem = await pool.query(
    'SELECT codigo FROM candidaturas WHERE vaga_id=$1 AND lower(email)=$2', [vaga.id, email]);
  if (jaTem.rowCount) {
    return res.status(409).json({
      erro: 'Você já se candidatou a esta vaga.',
      codigo: jaTem.rows[0].codigo, candidatura: jaTem.rows[0].codigo,
    });
  }

  // se a pessoa tem perfil público no PerFisio, a clínica vê o perfil junto
  const perfil = String(b.perfil_url || '').trim();
  const apelido = (perfil.match(/\/fisioterapeuta\/([a-z0-9-]+)/i) || [])[1];
  const fisio = apelido
    ? await pool.query('SELECT id FROM fisios WHERE slug = $1 AND publico AND excluido_em IS NULL', [apelido])
    : { rowCount: 0 };

  let candidatura;
  for (let i = 0; i < 5 && !candidatura; i++) {
    const codigo = 'VAG-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const ins = await pool.query(`
      INSERT INTO candidaturas (vaga_id, fisio_id, conta_id, codigo, nome, email, telefone, crefito,
        cidade, perfil_url, mensagem)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (codigo) DO NOTHING
      RETURNING id, codigo, status`,
      [vaga.id, fisio.rowCount ? fisio.rows[0].id : null, contaDoAluno(req), codigo, nome, email, telefone,
        String(b.crefito || '').trim() || null, normalizarCidadeOpcional(b.cidade),
        perfil || null, String(b.mensagem || '').trim() || null]);
    if (ins.rowCount) candidatura = ins.rows[0];
  }
  if (!candidatura) return res.status(500).json({ erro: 'Não foi possível gerar o código da candidatura' });

  await notificar({
    cid: vaga.clinica_id, tipo: 'info', titulo: `Candidatura para ${vaga.titulo}`,
    texto: `${nome}${b.crefito ? ' · ' + String(b.crefito).trim() : ''}`,
    link: `/app/vagas.html?vaga=${vaga.slug}`,
  });

  res.status(201).json({ codigo: candidatura.codigo, status: candidatura.status });
});

// acompanhamento do candidato, pelo código (sem senha)
app.get('/api/public/candidatura/:codigo', async (req, res) => {
  const r = await pool.query(`
    SELECT k.codigo, k.nome, k.email, k.telefone, k.crefito, k.cidade, k.mensagem, k.status, k.criado_em,
           v.titulo, v.slug, v.tipo, v.modalidade, v.cidade AS vaga_cidade, v.local, v.empresa,
           v.aberta, v.publicado, cl.nome AS clinica_nome
    FROM candidaturas k JOIN vagas v ON v.id = k.vaga_id JOIN clinicas cl ON cl.id = v.clinica_id
    WHERE upper(k.codigo) = upper($1)`, [req.params.codigo]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Candidatura não encontrada' });
  res.json(r.rows[0]);
});

// "minhas candidaturas" de quem entra com a conta do PerFisio
app.get('/api/conta/candidaturas', authConta, async (req, res) => {
  const r = await pool.query(`
    SELECT k.codigo, k.status, k.criado_em, v.titulo, v.slug, v.tipo, v.cidade, v.empresa, cl.nome AS clinica_nome
    FROM candidaturas k JOIN vagas v ON v.id = k.vaga_id JOIN clinicas cl ON cl.id = v.clinica_id
    WHERE k.conta_id = $1 OR lower(k.email) = (SELECT lower(email) FROM contas WHERE id = $1)
    ORDER BY k.criado_em DESC`, [req.conta]);
  res.json(r.rows);
});

/* ============ CLÍNICAS DO MAPA (diretório + claim) ============
   19 mil clínicas, estúdios e fisioterapeutas do Brasil levantados de uma
   listagem pública do Google Maps. Elas não têm conta no PerFisio: a ficha
   existe para a própria clínica se reconhecer em /clinicas, clicar em "é a
   minha clínica" e entrar com os dados já preenchidos.

   Nada aqui é conta de verdade — a tabela `clinicas` continua sendo só de
   quem usa o sistema. Quando o claim vira cadastro, as duas se ligam. */
const ARQUIVO_MAPA = path.join(__dirname, 'dados', 'clinicas-mapa.csv.gz');
const TIPOS_MAPA = ['clinica', 'profissional', 'pilates', 'quiropraxia', 'osteopatia', 'outro'];
const STATUS_MAPA = ['nova', 'claim_pendente', 'claimada', 'oculta'];
/* O diretório é um retrato de dados de terceiros, e 19 mil fichas parecidas
   são exatamente o que o Google chama de conteúdo raso. Então ele fica fora
   do índice por padrão: a página serve para a clínica se achar pelo link que
   a gente manda. Para abrir ao buscador um dia: CLINICAS_MAPA_INDEXAR=1. */
const MAPA_INDEXAVEL = process.env.CLINICAS_MAPA_INDEXAR === '1';

const MAPA_COLS = `m.id, m.place_id, m.slug, m.nome, m.tipo, m.categoria, m.endereco, m.rua, m.bairro,
  m.cidade, m.uf, m.cep, m.telefone, m.site, m.lat::float8 AS lat, m.lng::float8 AS lng,
  m.status, m.clinica_id, m.criado_em`;

/* ---- importação ----
   Roda no boot e é idempotente: a chave é o place_id, então subir de novo
   atualiza o que mudou em vez de duplicar. Com a tabela já cheia não faz
   nada, a menos que REIMPORTAR_CLINICAS_MAPA=1. */
async function seedClinicasMapa() {
  if (!require('node:fs').existsSync(ARQUIVO_MAPA)) return;
  const forcar = process.env.REIMPORTAR_CLINICAS_MAPA === '1';
  const tem = await pool.query('SELECT count(*)::int AS n FROM clinicas_mapa');
  await limparDiretorio();

  const bruto = require('node:zlib').gunzipSync(require('node:fs').readFileSync(ARQUIVO_MAPA)).toString('utf8');
  const linhas = analisarCsv(bruto);
  if (!linhas.length) return;
  /* Ficha nunca some do banco (no máximo fica oculta), então o arquivo ter mais
     linhas que a tabela significa lote novo para importar — é assim que uma
     planilha nova entra sem ninguém mexer em nada. */
  if (tem.rows[0].n >= linhas.length && !forcar) return;

  // slug único por nome + cidade; o que repetir ganha sufixo
  const usados = new Set((await pool.query('SELECT slug FROM clinicas_mapa')).rows.map(r => r.slug));
  const registros = [];
  for (const l of linhas) {
    if (!l.place_id || !l.nome) continue;
    let slug = slugificar(`${l.nome} ${String(l.cidade || '').replace('/', ' ')}`).slice(0, 70) || 'clinica';
    if (usados.has(slug)) {
      let i = 2;
      while (usados.has(`${slug}-${i}`)) i++;
      slug = `${slug}-${i}`;
    }
    usados.add(slug);
    registros.push([l.place_id, slug, l.nome, TIPOS_MAPA.includes(l.tipo) ? l.tipo : 'outro',
      l.categoria || null, l.endereco || null, l.rua || null, l.bairro || null, l.cidade || null,
      (l.uf || '').toUpperCase() || null, l.cep || null, l.telefone || null, l.site || null,
      Number(l.lat) || null, Number(l.lng) || null]);
  }

  const COLUNAS = 15;
  let gravadas = 0;
  for (let i = 0; i < registros.length; i += 500) {
    const lote = registros.slice(i, i + 500);
    const valores = lote.map((_, j) =>
      `(${Array.from({ length: COLUNAS }, (_, k) => '$' + (j * COLUNAS + k + 1)).join(',')})`).join(',');
    const r = await pool.query(`
      INSERT INTO clinicas_mapa (place_id, slug, nome, tipo, categoria, endereco, rua, bairro, cidade, uf,
        cep, telefone, site, lat, lng)
      VALUES ${valores}
      ON CONFLICT (place_id) DO UPDATE SET
        nome = EXCLUDED.nome, tipo = EXCLUDED.tipo, categoria = EXCLUDED.categoria,
        endereco = EXCLUDED.endereco, rua = EXCLUDED.rua, bairro = EXCLUDED.bairro,
        cidade = EXCLUDED.cidade, uf = EXCLUDED.uf, cep = EXCLUDED.cep,
        telefone = EXCLUDED.telefone, site = EXCLUDED.site, lat = EXCLUDED.lat, lng = EXCLUDED.lng`,
      lote.flat());
    gravadas += r.rowCount;
  }
  console.log(`✅ Diretório: ${gravadas} clínicas do mapa importadas`);
  /* De novo depois do lote, e não só antes: o insert reescreve a categoria com
     o valor cru do arquivo (desfazendo a tradução de quem já estava) e as fichas
     novas entram como 'nova', ainda sem passar pela limpeza. */
  await limparDiretorio();
}

/* O arrumado que vale para toda ficha, tenha ela acabado de entrar ou não. */
async function limparDiretorio() {
  await esconderFichasSemNome();
  await traduzirCategorias();
}

/* A listagem mistura idiomas: parte das fichas veio com a categoria em inglês
   (e uma em holandês, outra em italiano). Como a categoria aparece no cartão
   que o dono da clínica vai ler, traduzimos as conhecidas. Fica de fora o que
   já se escreve igual nos dois ("Hospital", "Personal trainer", "Pet Shop"). */
const CATEGORIA_PT = {
  'Physical therapy clinic': 'Clínica de fisioterapia',
  'Physical therapist': 'Fisioterapeuta',
  'Physiotherapy equipment supplier': 'Fornecedor de equipamentos de fisioterapia',
  'Pilates studio': 'Estúdio de pilates',
  'Rehabilitation center': 'Centro de reabilitação',
  'Chiropractor': 'Quiropraxia',
  'Osteopath': 'Osteopatia',
  'Medical clinic': 'Clínica médica',
  'Specialized clinic': 'Clínica especializada',
  'Massage therapist': 'Massoterapia',
  'Acupuncture clinic': 'Acupuntura',
  'Sports massage therapist': 'Massagem esportiva',
  'Physiatrist': 'Fisiatria',
  'Orthopedic clinic': 'Clínica ortopédica',
  'Wellness center': 'Centro de bem-estar',
  'Gym': 'Academia',
  // a cauda longa: uma ou duas fichas de cada, mas todas aparecem no cartão
  'Sports medicine clinic': 'Clínica de medicina esportiva',
  'Pediatric clinic': 'Clínica pediátrica',
  'Ophthalmology clinic': 'Clínica oftalmológica',
  'Eye care center': 'Centro oftalmológico',
  'Skin care clinic': 'Clínica de cuidados com a pele',
  'Hair transplantation clinic': 'Clínica de transplante de cabelo',
  "Women's health clinic": 'Clínica de saúde da mulher',
  'Community health center': 'Centro de saúde comunitário',
  'Child health care center': 'Centro de saúde infantil',
  'Medical diagnostic imaging center': 'Centro de diagnóstico por imagem',
  'Medical Center': 'Centro médico',
  'Medical group': 'Grupo médico',
  'Medical office': 'Consultório médico',
  'Medical spa': 'Spa médico',
  'Massage spa': 'Spa de massagem',
  'Health resort': 'Spa de saúde',
  'Health and beauty shop': 'Loja de saúde e beleza',
  'Health consultant': 'Consultor de saúde',
  'Health counselor': 'Orientação em saúde',
  'Home health care service': 'Atendimento domiciliar',
  'Mental health clinic': 'Clínica de saúde mental',
  'Mental health service': 'Serviço de saúde mental',
  'Nursing practice': 'Serviço de enfermagem',
  'Nurse practitioner': 'Enfermagem',
  'Orthotics & prosthetics service': 'Órteses e próteses',
  'Hypnotherapy service': 'Hipnoterapia',
  'Dental clinic': 'Clínica odontológica',
  'Dental implants periodontist': 'Periodontia e implantes',
  'Dentist': 'Dentista',
  'Doctor': 'Médico',
  'Psychologist': 'Psicólogo',
  'Psycholoog': 'Psicólogo',
  'Child psychologist': 'Psicólogo infantil',
  'Neuropsychologist': 'Neuropsicólogo',
  'Psychotherapist': 'Psicoterapeuta',
  'Ophthalmologist': 'Oftalmologista',
  'Endocrinologist': 'Endocrinologista',
  'Nutritionist': 'Nutricionista',
  'Veterinarian': 'Veterinário',
  'Acupuncturist': 'Acupunturista',
  'Acupunctor': 'Acupunturista',
  'Kinesiotherapist': 'Cinesioterapeuta',
  'Fisioterapista': 'Fisioterapeuta',
  'Beauty salon': 'Salão de beleza',
  'Dance school': 'Escola de dança',
  'University': 'Universidade',
  'Cultural center': 'Centro cultural',
  'Shopping center': 'Centro comercial',
  'Store': 'Loja',
  'Auto repair shop': 'Oficina mecânica',
  // rótulos genéricos do Google que escaparam para o meio das clínicas
  'attractions': 'Ponto turístico',
  'Pagoda': 'Templo',
};
async function traduzirCategorias() {
  for (const [en, pt] of Object.entries(CATEGORIA_PT)) {
    await pool.query('UPDATE clinicas_mapa SET categoria = $2 WHERE categoria = $1', [en, pt]);
  }
}

/* A listagem traz um punhado de fichas com nome "-", "." ou "0". Elas ficam
   em primeiro na ordem alfabética, então seriam a primeira coisa que alguém vê
   em /clinicas. Somem do diretório (e podem voltar pelo superadmin). */
async function esconderFichasSemNome() {
  await pool.query(`
    UPDATE clinicas_mapa SET status = 'oculta'
    WHERE status = 'nova'
      AND length(regexp_replace(nome, '[^[:alnum:]]', '', 'g')) < 3
      AND length(btrim(nome)) < 4`);
}

// CSV simples (o arquivo é nosso, gerado na importação): aspas duplas e vírgula
function analisarCsv(texto) {
  const linhas = [];
  let campo = '', atual = [], entreAspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (entreAspas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') entreAspas = false;
      else campo += c;
    } else if (c === '"') entreAspas = true;
    else if (c === ',') { atual.push(campo); campo = ''; }
    else if (c === '\n') { atual.push(campo); linhas.push(atual); atual = []; campo = ''; }
    else if (c !== '\r') campo += c;
  }
  if (campo || atual.length) { atual.push(campo); linhas.push(atual); }
  const cabecalho = linhas.shift() || [];
  return linhas.filter(l => l.length === cabecalho.length)
    .map(l => Object.fromEntries(cabecalho.map((c, i) => [c, l[i]])));
}

/* ---- quadro público ---- */
app.get('/api/public/clinicas-mapa', async (req, res) => {
  const where = [`m.status <> 'oculta'`]; const vals = [];
  if (req.query.uf && /^[A-Za-z]{2}$/.test(req.query.uf)) {
    vals.push(String(req.query.uf).toUpperCase()); where.push(`m.uf = $${vals.length}`);
  }
  if (req.query.cidade) { vals.push(String(req.query.cidade)); where.push(`m.cidade = $${vals.length}`); }
  if (TIPOS_MAPA.includes(req.query.tipo)) { vals.push(req.query.tipo); where.push(`m.tipo = $${vals.length}`); }
  if (req.query.q) {
    vals.push('%' + String(req.query.q).trim() + '%');
    where.push(`(m.nome ILIKE $${vals.length} OR m.bairro ILIKE $${vals.length} OR m.cidade ILIKE $${vals.length})`);
  }
  const filtro = where.join(' AND ');
  const porPagina = 24;
  const pagina = Math.max(parseInt(req.query.pagina, 10) || 1, 1);
  vals.push(porPagina, (pagina - 1) * porPagina);

  const [lista, total] = await Promise.all([
    pool.query(`SELECT ${MAPA_COLS} FROM clinicas_mapa m WHERE ${filtro}
                ORDER BY (m.status = 'claimada'), m.nome LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals),
    pool.query(`SELECT count(*)::int AS n FROM clinicas_mapa m WHERE ${filtro}`, vals.slice(0, -2)),
  ]);
  res.json({
    clinicas: lista.rows, total: total.rows[0].n, pagina, por_pagina: porPagina,
    paginas: Math.ceil(total.rows[0].n / porPagina),
  });
});

// os filtros da página: estados com quantidade e, dentro de um estado, as cidades
app.get('/api/public/clinicas-mapa/filtros', async (req, res) => {
  const ufs = await pool.query(`
    SELECT uf, count(*)::int AS n FROM clinicas_mapa WHERE status <> 'oculta' AND coalesce(uf,'') <> ''
    GROUP BY uf ORDER BY uf`);
  let cidades = { rows: [] };
  if (req.query.uf && /^[A-Za-z]{2}$/.test(req.query.uf)) {
    cidades = await pool.query(`
      SELECT cidade, count(*)::int AS n FROM clinicas_mapa
      WHERE status <> 'oculta' AND uf = $1 GROUP BY cidade ORDER BY n DESC, cidade LIMIT 400`,
      [String(req.query.uf).toUpperCase()]);
  }
  res.json({ ufs: ufs.rows, cidades: cidades.rows });
});

app.get('/api/public/clinicas-mapa/:slug', async (req, res) => {
  const r = await pool.query(`SELECT ${MAPA_COLS} FROM clinicas_mapa m WHERE m.slug = $1 AND m.status <> 'oculta'`,
    [req.params.slug]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Clínica não encontrada' });
  res.json(r.rows[0]);
});

/* ---- o claim: "é a minha clínica" ----
   Não cria conta sozinho. Guarda quem pediu, avisa o PerFisio e devolve um
   código que leva ao cadastro com tudo preenchido — é lá, com e-mail
   verificado, que a clínica vira cliente de verdade. */
app.post('/api/public/clinicas-mapa/:slug/claim', async (req, res) => {
  const b = req.body || {};
  const r = await pool.query(
    `SELECT id, nome, cidade, status, claim_codigo FROM clinicas_mapa WHERE slug = $1 AND status <> 'oculta'`,
    [req.params.slug]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Clínica não encontrada' });
  const ficha = r.rows[0];
  if (ficha.status === 'claimada') {
    return res.status(409).json({ erro: 'Esta clínica já está no PerFisio. Entre com a sua conta.' });
  }

  const nome = String(b.nome || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const telefone = String(b.telefone || '').trim();
  if (nome.length < 3) return res.status(400).json({ erro: 'Informe seu nome completo' });
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return res.status(400).json({ erro: 'Informe um e-mail válido' });
  if (!/^\d{10,13}$/.test(telefone.replace(/\D/g, ''))) return res.status(400).json({ erro: 'Informe um WhatsApp com DDD' });

  const codigo = ficha.claim_codigo || 'CLI-' + Math.random().toString(36).slice(2, 8).toUpperCase();
  await pool.query(`
    UPDATE clinicas_mapa SET status = CASE WHEN status = 'claimada' THEN status ELSE 'claim_pendente' END,
      claim_codigo = $2, claim_nome = $3, claim_email = $4, claim_telefone = $5, claim_cargo = $6,
      claim_obs = $7, claim_em = now()
    WHERE id = $1`,
    [ficha.id, codigo, nome, email, telefone, String(b.cargo || '').trim() || null,
      String(b.obs || '').trim() || null]);

  await pool.query(`
    UPDATE clinicas_mapa SET funil = CASE WHEN funil IN ('apresentacao', 'cliente') THEN funil ELSE 'contato' END,
      atualizado_em = now() WHERE id = $1`, [ficha.id]).catch(() => {});

  const paraEquipe = (process.env.SUPERADMIN_EMAIL || '').toLowerCase();
  if (paraEquipe) {
    await enviarEmail({
      para: paraEquipe,
      assunto: `Claim: ${ficha.nome}${ficha.cidade ? ' · ' + ficha.cidade : ''}`,
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#26343A;line-height:1.6;">
        <p><b>${esc(nome)}</b> quer assumir a ficha de <b>${esc(ficha.nome)}</b>${ficha.cidade ? ` (${esc(ficha.cidade)})` : ''}.</p>
        <p>E-mail: ${esc(email)}<br>WhatsApp: ${esc(telefone)}<br>
           ${b.cargo ? `Cargo: ${esc(String(b.cargo))}<br>` : ''}Código: ${esc(codigo)}</p>
        ${b.obs ? `<p><i>${esc(String(b.obs))}</i></p>` : ''}</div>`,
    }).catch(e => console.error('aviso de claim falhou:', e.message));
  }
  res.status(201).json({ codigo, cadastro: `/cadastro?claim=${codigo}` });
});

// o cadastro lê isto para já vir preenchido
app.get('/api/public/claim/:codigo', async (req, res) => {
  const r = await pool.query(`
    SELECT nome, cidade, telefone, endereco, site, claim_nome, claim_email, claim_telefone, status
    FROM clinicas_mapa WHERE upper(claim_codigo) = upper($1)`, [req.params.codigo]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Código não encontrado' });
  res.json(r.rows[0]);
});

/* liga a clínica recém-criada à ficha do mapa (chamado no cadastro) */
async function fecharClaim(clinicaId, codigo) {
  if (!codigo) return null;
  try {
    const r = await pool.query(`
      UPDATE clinicas_mapa SET status = 'claimada', clinica_id = $2, funil = 'cliente', atualizado_em = now()
      WHERE upper(claim_codigo) = upper($1) AND status <> 'claimada'
      RETURNING id, nome, telefone, endereco, cidade`, [String(codigo), clinicaId]);
    if (!r.rowCount) return null;
    const ficha = r.rows[0];
    // o que já se sabia da clínica entra na conta nova, sem ninguém redigitar
    await pool.query(
      `UPDATE clinicas SET telefone = coalesce(telefone, $2), endereco = coalesce(endereco, $3) WHERE id = $1`,
      [clinicaId, ficha.telefone, ficha.endereco]);
    return ficha;
  } catch (e) {
    console.error('claim não fechado:', e.message);   // nunca derruba um cadastro
    return null;
  }
}

/* ---- superadmin ---- */
app.get('/api/admin/clinicas-mapa', superauth, async (req, res) => {
  const where = []; const vals = [];
  if (STATUS_MAPA.includes(req.query.status)) { vals.push(req.query.status); where.push(`m.status = $${vals.length}`); }
  if (req.query.q) {
    vals.push('%' + String(req.query.q).trim() + '%');
    where.push(`(m.nome ILIKE $${vals.length} OR m.cidade ILIKE $${vals.length} OR m.claim_email ILIKE $${vals.length})`);
  }
  const filtro = where.length ? 'WHERE ' + where.join(' AND ') : '';
  vals.push(Math.min(parseInt(req.query.limite, 10) || 100, 500));
  const lista = await pool.query(`
    SELECT ${MAPA_COLS}, m.claim_codigo, m.claim_nome, m.claim_email, m.claim_telefone, m.claim_cargo,
           m.claim_obs, m.claim_em, c.nome AS clinica_nome
    FROM clinicas_mapa m LEFT JOIN clinicas c ON c.id = m.clinica_id
    ${filtro} ORDER BY (m.status = 'claim_pendente') DESC, m.claim_em DESC NULLS LAST, m.nome
    LIMIT $${vals.length}`, vals);
  const numeros = await pool.query(`SELECT status, count(*)::int AS n FROM clinicas_mapa GROUP BY status`);
  const porUf = await pool.query(`
    SELECT uf, count(*)::int AS n FROM clinicas_mapa WHERE coalesce(uf,'') <> '' GROUP BY uf ORDER BY n DESC LIMIT 10`);
  res.json({ clinicas: lista.rows, numeros: numeros.rows, por_uf: porUf.rows });
});

/* ---- CRM do comercial ----
   O mesmo diretório visto como funil: cada ficha é um card, e o que a clínica
   faz sozinha (pedir o claim, marcar conversa, terminar o cadastro) move o
   card. O resto é a equipe que move. */
const ETAPAS = ['nova', 'contato', 'apresentacao', 'proposta', 'cliente', 'perdida'];

app.get('/api/admin/crm', superauth, async (req, res) => {
  const where = [`m.funil <> 'nova'`]; const vals = [];
  if (req.query.tudo === '1') where.length = 0;
  if (req.query.responsavel) { vals.push(req.query.responsavel); where.push(`m.responsavel_id = $${vals.length}`); }
  if (req.query.q) {
    vals.push('%' + String(req.query.q).trim() + '%');
    where.push(`(m.nome ILIKE $${vals.length} OR m.cidade ILIKE $${vals.length} OR m.claim_nome ILIKE $${vals.length})`);
  }
  const filtro = where.length ? 'WHERE ' + where.join(' AND ') : '';

  /* cada card leva junto a conversa mais próxima: é o que a equipe precisa
     ver sem abrir nada ("quem fala com quem, quando") */
  const cards = await pool.query(`
    SELECT ${MAPA_COLS}, m.funil, m.obs, m.atualizado_em, m.responsavel_id,
           m.claim_nome, m.claim_email, m.claim_telefone, m.claim_cargo, m.claim_em,
           a.nome AS responsavel_nome, c.nome AS clinica_nome,
           d.codigo AS demo_codigo, to_char(d.data, 'YYYY-MM-DD') AS demo_data, d.hora AS demo_hora,
           d.status AS demo_status, da.nome AS demo_apresentador
    FROM clinicas_mapa m
    LEFT JOIN apresentadores a ON a.id = m.responsavel_id
    LEFT JOIN clinicas c ON c.id = m.clinica_id
    LEFT JOIN LATERAL (
      SELECT d.* FROM demos d WHERE d.clinica_mapa_id = m.id
      ORDER BY (d.status = 'cancelada'), d.data DESC, d.hora DESC LIMIT 1
    ) d ON true
    LEFT JOIN apresentadores da ON da.id = d.apresentador_id
    ${filtro}
    ORDER BY m.atualizado_em DESC LIMIT 400`, vals);

  const porEtapa = await pool.query(`SELECT funil, count(*)::int AS n FROM clinicas_mapa GROUP BY funil`);
  const hoje = momentoSP().data;
  const agenda = await pool.query(`
    SELECT d.codigo, to_char(d.data, 'YYYY-MM-DD') AS data, d.hora, d.nome, d.email, d.whatsapp, d.status,
           a.nome AS apresentador, m.nome AS clinica_nome, m.cidade, m.slug
    FROM demos d LEFT JOIN apresentadores a ON a.id = d.apresentador_id
    LEFT JOIN clinicas_mapa m ON m.id = d.clinica_mapa_id
    WHERE d.status IN ('marcada', 'confirmada') AND d.data >= $1
    ORDER BY d.data, d.hora LIMIT 60`, [hoje]);
  const feitas = await pool.query(
    `SELECT count(*)::int AS n FROM demos WHERE status = 'feita'`);

  res.json({ cards: cards.rows, por_etapa: porEtapa.rows, agenda: agenda.rows, feitas: feitas.rows[0].n });
});

app.put('/api/admin/crm/:id', superauth, async (req, res) => {
  const b = req.body || {};
  const sets = []; const vals = [req.params.id];
  if (b.funil !== undefined) {
    if (!ETAPAS.includes(b.funil)) return res.status(400).json({ erro: 'Etapa inválida' });
    vals.push(b.funil); sets.push(`funil=$${vals.length}`);
  }
  if (b.responsavel_id !== undefined) { vals.push(b.responsavel_id || null); sets.push(`responsavel_id=$${vals.length}`); }
  if (b.obs !== undefined) { vals.push(String(b.obs || '').trim() || null); sets.push(`obs=$${vals.length}`); }
  if (!sets.length) return res.status(400).json({ erro: 'Nada para alterar' });
  const r = await pool.query(
    `UPDATE clinicas_mapa SET ${sets.join(', ')}, atualizado_em = now() WHERE id=$1 RETURNING id, funil`, vals);
  if (!r.rowCount) return res.status(404).json({ erro: 'Ficha não encontrada' });
  res.json(r.rows[0]);
});

app.put('/api/admin/clinicas-mapa/:id', superauth, async (req, res) => {
  const status = String((req.body || {}).status || '');
  if (!STATUS_MAPA.includes(status)) return res.status(400).json({ erro: 'Situação inválida' });
  const r = await pool.query('UPDATE clinicas_mapa SET status=$2 WHERE id=$1 RETURNING id, status', [req.params.id, status]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Ficha não encontrada' });
  res.json(r.rows[0]);
});

/* ============ APRESENTAÇÃO AO VIVO E INDICAÇÃO ============
   A página da Mari virou molde. Cada pessoa do comercial — fisioterapeuta ou
   não — tem a sua página em /fale-com/<slug>, com a sua agenda, a sua fala e o
   seu link. Toda clínica que assina vinda daquele link gera comissão para quem
   apresentou, mês a mês, enquanto durar o prazo combinado.

   Quem cria, edita e define a comissão é o superadmin. A pessoa acompanha o que
   fez (e o que tem a receber) por um link privado, sem senha. */
const FUSO_AGENDA = 'America/Sao_Paulo';

// "agora" no fuso de Brasília, como 'YYYY-MM-DD HH:MM' (o servidor roda em UTC)
function momentoSP(deslocamentoHoras = 0) {
  const f = new Intl.DateTimeFormat('sv-SE', {
    timeZone: FUSO_AGENDA, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const [data, hora] = f.format(new Date(Date.now() + deslocamentoHoras * 3600e3)).split(' ');
  return { data, hora: hora.slice(0, 5), carimbo: `${data} ${hora.slice(0, 5)}` };
}
const diaDaSemana = data => new Date(data + 'T12:00:00Z').getUTCDay();
const dataPorExtenso = data => new Date(data + 'T12:00:00Z')
  .toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

const APRES_COLS = `a.id, a.slug, a.nome, a.artigo, a.papel, a.fisioterapeuta, a.chamada, a.lead, a.frase,
  a.email, a.whatsapp, a.foto_url, a.video_youtube, a.duracao, a.dias, a.horas, a.antecedencia, a.janela,
  a.comissao::float8 AS comissao, a.comissao_meses, a.ativo, a.criado_em`;

const chaveSecreta = () => require('node:crypto').randomBytes(9).toString('base64url');

/* A primeira apresentadora é a Mari, com o que já estava nas variáveis de
   ambiente — assim /fale-com-a-mari continua igual e as conversas antigas
   ganham dono. Daqui para frente, quem cria é o superadmin. */
async function seedApresentadores() {
  const slug = (process.env.MARI_SLUG || 'mari').toLowerCase();
  const achada = await pool.query('SELECT id FROM apresentadores WHERE slug=$1', [slug]);
  let id = achada.rows[0] && achada.rows[0].id;
  if (!id) {
    const nova = await pool.query(`
      INSERT INTO apresentadores (slug, nome, artigo, papel, fisioterapeuta, frase, email, whatsapp,
        video_youtube, chave)
      VALUES ($1,$2,'a','fisioterapeuta',true,$3,$4,$5,$6,$7) RETURNING id`,
      [slug, process.env.MARI_NOME || 'Mari', process.env.MARI_FRASE || null,
        (process.env.MARI_EMAIL || process.env.SUPERADMIN_EMAIL || '').toLowerCase(),
        (process.env.MARI_WHATSAPP || '').replace(/\D/g, '') || null,
        process.env.MARI_VIDEO_YOUTUBE || null, chaveSecreta()]);
    id = nova.rows[0].id;
    console.log(`✅ Apresentação criada em /fale-com/${slug}`);
  }
  await pool.query('UPDATE demos SET apresentador_id=$1 WHERE apresentador_id IS NULL', [id]);
}

async function apresentadorPorSlug(slug, exigirAtivo = true) {
  const r = await pool.query(
    `SELECT ${APRES_COLS} FROM apresentadores a WHERE a.slug = $1 ${exigirAtivo ? 'AND a.ativo' : ''}`,
    [String(slug || '').toLowerCase()]);
  return r.rows[0] || null;
}
// a página /fale-com-a-mari (e os links antigos) continuam caindo na primeira pessoa
const apresentadorPadrao = () => apresentadorPorSlug(process.env.MARI_SLUG || 'mari');

function horarioValido(ap, data, hora) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !ap.horas.includes(hora)) return 'Escolha um horário da agenda';
  if (!ap.dias.includes(diaDaSemana(data))) return `${ap.artigo === 'o' ? 'Ele' : 'Ela'} não atende nesse dia da semana`;
  const limite = momentoSP(ap.antecedencia).carimbo;
  if (`${data} ${hora}` < limite) return `Escolha um horário com pelo menos ${ap.antecedencia}h de antecedência`;
  const ultimo = new Date(Date.now() + ap.janela * 86400e3).toISOString().slice(0, 10);
  if (data > ultimo) return 'A agenda ainda não está aberta para essa data';
  return null;
}

async function agendaDe(ap, req) {
  const de = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : momentoSP().data;
  const ate = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to
    : new Date(Date.now() + ap.janela * 86400e3).toISOString().slice(0, 10);
  const r = await pool.query(
    `SELECT to_char(data, 'YYYY-MM-DD') AS data, hora FROM demos
     WHERE apresentador_id = $1 AND status <> 'cancelada' AND data BETWEEN $2 AND $3`, [ap.id, de, ate]);
  return {
    dias: ap.dias, horas: ap.horas, duracao: ap.duracao, janela: ap.janela,
    agora: momentoSP(ap.antecedencia).carimbo, ocupados: r.rows,
  };
}

const htmlDemoParaApresentador = (ap, d) => `
  <div style="font-family:Arial,sans-serif;font-size:15px;color:#26343A;line-height:1.6;">
    <p><b>${esc(d.nome)}</b> marcou uma apresentação do PerFisio com você.</p>
    <p><b>${dataPorExtenso(d.data)} às ${esc(d.hora)}</b> (horário de Brasília) · código ${esc(d.codigo)}</p>
    <p>
      E-mail: ${esc(d.email)}<br>
      WhatsApp: ${esc(d.whatsapp || '—')}<br>
      ${d.crefito ? `CREFITO: ${esc(d.crefito)}<br>` : ''}
      ${d.cidade ? `Cidade: ${esc(d.cidade)}<br>` : ''}
      ${d.interesse ? `Quer ver: ${esc(d.interesse)}<br>` : ''}
    </p>
    ${d.obs ? `<p><i>${esc(d.obs)}</i></p>` : ''}
  </div>`;

const htmlDemoParaFisio = (ap, d) => `
  <div style="font-family:Arial,sans-serif;font-size:15px;color:#26343A;line-height:1.6;">
    <p>Olá, ${esc(d.nome.split(' ')[0])}!</p>
    <p>Sua conversa com ${esc(ap.artigo)} ${esc(ap.nome)} está marcada para
       <b>${dataPorExtenso(d.data)} às ${esc(d.hora)}</b> (horário de Brasília).
       São ${ap.duracao} minutos por vídeo — o link chega antes, no seu WhatsApp ou neste e-mail.</p>
    <p>Precisa remarcar? É só responder este e-mail.</p>
    <p style="color:#64737A;font-size:13px;">Código ${esc(d.codigo)} · PerFisio</p>
  </div>`;

async function marcarConversa(ap, req, res) {
  const b = req.body || {};
  // veio da ficha de uma clínica do diretório? a conversa fica amarrada a ela
  const ficha = b.clinica_mapa
    ? (await pool.query(`SELECT id, nome, cidade FROM clinicas_mapa WHERE slug = $1 AND status <> 'oculta'`,
        [String(b.clinica_mapa)])).rows[0] || null
    : null;
  const nome = String(b.nome || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const whatsapp = String(b.whatsapp || '').trim();
  const data = String(b.data || '').trim();
  const hora = String(b.hora || '').trim();

  if (nome.length < 3) return res.status(400).json({ erro: 'Informe seu nome' });
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return res.status(400).json({ erro: 'Informe um e-mail válido' });
  if (!/^\d{10,13}$/.test(whatsapp.replace(/\D/g, ''))) return res.status(400).json({ erro: 'Informe um WhatsApp com DDD' });
  const problema = horarioValido(ap, data, hora);
  if (problema) return res.status(400).json({ erro: problema });

  const jaTem = await pool.query(
    `SELECT codigo, to_char(data, 'YYYY-MM-DD') AS data, hora FROM demos
     WHERE lower(email) = $1 AND apresentador_id = $2 AND status = 'marcada' AND (data || ' ' || hora) >= $3 LIMIT 1`,
    [email, ap.id, momentoSP().carimbo]);
  if (jaTem.rowCount) {
    const j = jaTem.rows[0];
    return res.status(409).json({
      erro: `Você já tem uma conversa marcada para ${dataPorExtenso(j.data)} às ${j.hora}. Responda o e-mail da confirmação para remarcar.`,
    });
  }

  let demo;
  for (let tentativa = 0; tentativa < 5 && !demo; tentativa++) {
    const codigo = 'DEMO-' + Math.random().toString(36).slice(2, 7).toUpperCase();
    try {
      const r = await pool.query(
        `INSERT INTO demos (codigo, nome, email, whatsapp, crefito, cidade, interesse, obs, data, hora, origem,
           apresentador_id, clinica_mapa_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (codigo) DO NOTHING
         RETURNING id, codigo, nome, email, whatsapp, crefito, cidade, interesse, obs,
                   to_char(data, 'YYYY-MM-DD') AS data, hora`,
        [codigo, nome, email, whatsapp, String(b.crefito || '').trim() || null,
          String(b.cidade || '').trim() || null, String(b.interesse || '').trim() || null,
          String(b.obs || '').trim() || null, data, hora,
          String(b.origem || '').trim() || (ficha ? 'clinicas' : null), ap.id, ficha ? ficha.id : null]);
      if (r.rowCount) demo = r.rows[0];
    } catch (e) {
      // o índice único guarda o horário de cada pessoa: dois cliques no mesmo minuto não viram duas conversas
      if (e.code === '23505') return res.status(409).json({ erro: 'Esse horário acabou de ser reservado. Escolha outro, por favor.' });
      throw e;
    }
  }
  if (!demo) return res.status(500).json({ erro: 'Não foi possível gerar o código da conversa' });

  if (ap.email) {
    await enviarEmail({
      para: ap.email,
      assunto: `Apresentação marcada: ${ficha ? ficha.nome + ' · ' : ''}${demo.nome} · ${demo.data} ${demo.hora}`,
      html: htmlDemoParaApresentador(ap, demo),
    }).catch(e => console.error('aviso da demo falhou:', e.message));
  }
  await enviarEmail({
    para: demo.email, assunto: `Conversa com ${ap.artigo} ${ap.nome} marcada — ${dataPorExtenso(demo.data)}, ${demo.hora}`,
    html: htmlDemoParaFisio(ap, demo),
  }).catch(e => console.error('confirmação da demo falhou:', e.message));

  /* a conversa marcada é o passo seguinte do funil: a ficha anda sozinha e já
     fica com o nome de quem vai apresentar */
  if (ficha) {
    await pool.query(`
      UPDATE clinicas_mapa SET funil = CASE WHEN funil IN ('cliente', 'perdida') THEN funil ELSE 'apresentacao' END,
        responsavel_id = coalesce(responsavel_id, $2), atualizado_em = now()
      WHERE id = $1`, [ficha.id, ap.id]).catch(e => console.error('funil não andou:', e.message));
  }

  // UTC para o convite .ics que o fisioterapeuta baixa (Brasília é UTC-3 o ano todo)
  const emUTC = minutos => new Date(new Date(`${demo.data}T${demo.hora}:00-03:00`).getTime() + minutos * 60000)
    .toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  res.status(201).json({
    codigo: demo.codigo, data: demo.data, hora: demo.hora,
    duracao: ap.duracao, quando: dataPorExtenso(demo.data),
    inicio_utc: emUTC(0), fim_utc: emUTC(ap.duracao),
  });
}

/* ---- quem pode apresentar: a clínica escolhe com quem quer falar ---- */
app.get('/api/public/apresentadores', async (req, res) => {
  const r = await pool.query(`
    SELECT a.slug, a.nome, a.artigo, a.papel, a.fisioterapeuta, a.foto_url, a.duracao, a.frase
    FROM apresentadores a WHERE a.ativo ORDER BY a.criado_em`);
  res.json(r.rows.map(a => ({ ...a, foto: a.foto_url || null })));
});

/* ---- agenda pública, por pessoa ---- */
app.get('/api/public/apresentadores/:slug/agenda', async (req, res) => {
  const ap = await apresentadorPorSlug(req.params.slug);
  if (!ap) return res.status(404).json({ erro: 'Apresentação não encontrada' });
  res.json(await agendaDe(ap, req));
});

app.post('/api/public/apresentadores/:slug/agendar', async (req, res) => {
  const ap = await apresentadorPorSlug(req.params.slug);
  if (!ap) return res.status(404).json({ erro: 'Apresentação não encontrada' });
  await marcarConversa(ap, req, res);
});

// endereços antigos da página da Mari continuam respondendo
app.get('/api/public/mari/agenda', async (req, res) => {
  const ap = await apresentadorPadrao();
  if (!ap) return res.status(404).json({ erro: 'Apresentação não encontrada' });
  res.json(await agendaDe(ap, req));
});
app.post('/api/public/mari/agendar', async (req, res) => {
  const ap = await apresentadorPadrao();
  if (!ap) return res.status(404).json({ erro: 'Apresentação não encontrada' });
  await marcarConversa(ap, req, res);
});

/* ---- painel de quem apresenta: link privado, sem senha ---- */
app.get('/api/public/apresentador/:chave/painel', async (req, res) => {
  const r = await pool.query(`SELECT ${APRES_COLS}, a.chave FROM apresentadores a WHERE a.chave = $1`,
    [String(req.params.chave || '')]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Painel não encontrado' });
  const ap = r.rows[0];
  const [demos, clinicas, comissoes] = await Promise.all([
    pool.query(`SELECT codigo, nome, email, whatsapp, cidade, interesse, status,
                       to_char(data, 'YYYY-MM-DD') AS data, hora, criado_em
                FROM demos WHERE apresentador_id = $1 ORDER BY data DESC, hora DESC LIMIT 200`, [ap.id]),
    pool.query(`SELECT c.nome, c.indicada_em, c.assinatura_status, c.licencas,
                       (SELECT count(*)::int FROM fisios f WHERE f.clinica_id = c.id AND f.ativo) AS profissionais
                FROM clinicas c WHERE c.apresentador_id = $1 AND c.excluida_em IS NULL
                ORDER BY c.indicada_em DESC NULLS LAST LIMIT 200`, [ap.id]),
    pool.query(`SELECT k.descricao, k.base::float8 AS base, k.percentual::float8 AS percentual,
                       k.valor::float8 AS valor, k.status, to_char(k.competencia, 'YYYY-MM-DD') AS competencia,
                       k.pago_em, k.criado_em, c.nome AS clinica_nome
                FROM comissoes k LEFT JOIN clinicas c ON c.id = k.clinica_id
                WHERE k.apresentador_id = $1 ORDER BY k.criado_em DESC LIMIT 300`, [ap.id]),
  ]);
  const soma = status => comissoes.rows.filter(k => k.status === status).reduce((s, k) => s + k.valor, 0);
  res.json({
    apresentador: {
      nome: ap.nome, artigo: ap.artigo, slug: ap.slug, papel: ap.papel,
      comissao: ap.comissao, comissao_meses: ap.comissao_meses, ativo: ap.ativo,
    },
    demos: demos.rows, clinicas: clinicas.rows, comissoes: comissoes.rows,
    totais: { a_pagar: soma('a_pagar'), pago: soma('paga') },
  });
});

/* ---- superadmin: quem apresenta e quanto recebe ---- */
const CAMPOS_APRES = ['nome', 'artigo', 'papel', 'fisioterapeuta', 'chamada', 'lead', 'frase', 'email',
  'whatsapp', 'foto_url', 'video_youtube', 'duracao', 'dias', 'horas', 'antecedencia', 'janela',
  'comissao', 'comissao_meses', 'ativo'];

function valorApres(campo, v) {
  if (campo === 'artigo') return v === 'o' ? 'o' : 'a';
  if (campo === 'fisioterapeuta' || campo === 'ativo') return !!v;
  if (campo === 'duracao') return Math.min(Math.max(parseInt(v, 10) || 30, 10), 180);
  if (campo === 'antecedencia') return Math.max(parseInt(v, 10) || 0, 0);
  if (campo === 'janela') return Math.min(Math.max(parseInt(v, 10) || 60, 1), 365);
  if (campo === 'comissao') return Math.min(Math.max(Number(v) || 0, 0), 100);
  if (campo === 'comissao_meses') return Math.max(parseInt(v, 10) || 0, 0);
  if (campo === 'dias') {
    const dias = (Array.isArray(v) ? v : String(v || '').split(',')).map(d => parseInt(d, 10))
      .filter(d => d >= 0 && d <= 6);
    return [...new Set(dias)].sort();
  }
  if (campo === 'horas') {
    const horas = (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/))
      .map(h => String(h).trim()).filter(h => /^\d{2}:\d{2}$/.test(h));
    return [...new Set(horas)].sort();
  }
  if (campo === 'email') return String(v || '').trim().toLowerCase() || null;
  if (campo === 'whatsapp') return String(v || '').replace(/\D/g, '') || null;
  return String(v == null ? '' : v).trim() || null;
}

app.get('/api/admin/apresentadores', superauth, async (req, res) => {
  const r = await pool.query(`
    SELECT ${APRES_COLS}, a.chave,
           (SELECT count(*)::int FROM demos d WHERE d.apresentador_id = a.id) AS conversas,
           (SELECT count(*)::int FROM demos d WHERE d.apresentador_id = a.id AND d.status = 'feita') AS conversas_feitas,
           (SELECT count(*)::int FROM clinicas c WHERE c.apresentador_id = a.id AND c.excluida_em IS NULL) AS indicadas,
           (SELECT count(*)::int FROM clinicas c WHERE c.apresentador_id = a.id AND c.assinatura_status = 'active') AS assinantes,
           coalesce((SELECT sum(k.valor) FROM comissoes k WHERE k.apresentador_id = a.id AND k.status = 'a_pagar'), 0)::float8 AS a_pagar,
           coalesce((SELECT sum(k.valor) FROM comissoes k WHERE k.apresentador_id = a.id AND k.status = 'paga'), 0)::float8 AS pago
    FROM apresentadores a ORDER BY a.criado_em`);
  res.json({ apresentadores: r.rows });
});

app.post('/api/admin/apresentadores', superauth, async (req, res) => {
  const b = req.body || {};
  const nome = String(b.nome || '').trim();
  if (nome.length < 2) return res.status(400).json({ erro: 'Informe o nome de quem vai apresentar' });
  const base = slugificar(b.slug || nome).slice(0, 40);
  if (!base) return res.status(400).json({ erro: 'Não consegui montar o endereço da página' });
  const dup = await pool.query('SELECT 1 FROM apresentadores WHERE slug=$1', [base]);
  const slug = dup.rowCount ? `${base}-${Date.now().toString(36).slice(-3)}` : base;

  const campos = CAMPOS_APRES.filter(c => c in b || c === 'nome');
  const vals = [slug, chaveSecreta()];
  campos.forEach(c => vals.push(valorApres(c, c === 'nome' ? nome : b[c])));
  const r = await pool.query(`
    INSERT INTO apresentadores (slug, chave, ${campos.join(', ')})
    VALUES ($1, $2, ${campos.map((_, i) => '$' + (i + 3)).join(', ')})
    RETURNING id, slug, chave`, vals);
  res.status(201).json(r.rows[0]);
});

app.put('/api/admin/apresentadores/:id', superauth, async (req, res) => {
  const b = req.body || {};
  const sets = []; const vals = [req.params.id];
  for (const campo of CAMPOS_APRES) {
    if (!(campo in b)) continue;
    vals.push(valorApres(campo, b[campo]));
    sets.push(`${campo}=$${vals.length}`);
  }
  if (!sets.length) return res.status(400).json({ erro: 'Nada para alterar' });
  const r = await pool.query(`UPDATE apresentadores SET ${sets.join(', ')} WHERE id=$1 RETURNING id`, vals);
  if (!r.rowCount) return res.status(404).json({ erro: 'Apresentador não encontrado' });
  res.json({ ok: true });
});

app.delete('/api/admin/apresentadores/:id', superauth, async (req, res) => {
  const usado = await pool.query(
    `SELECT (SELECT count(*)::int FROM demos d WHERE d.apresentador_id = $1) AS conversas,
            (SELECT count(*)::int FROM clinicas c WHERE c.apresentador_id = $1) AS clinicas`,
    [req.params.id]);
  const u = usado.rows[0];
  if (u.conversas || u.clinicas) {
    return res.status(409).json({
      erro: `Esta pessoa já tem ${u.conversas} conversa(s) e ${u.clinicas} clínica(s) indicada(s). Desative em vez de excluir — o histórico de comissão precisa continuar existindo.`,
    });
  }
  const r = await pool.query('DELETE FROM apresentadores WHERE id=$1', [req.params.id]);
  res.json({ removidos: r.rowCount });
});

const STATUS_COMISSAO = ['a_pagar', 'paga', 'cancelada'];
app.get('/api/admin/comissoes', superauth, async (req, res) => {
  const where = []; const vals = [];
  if (STATUS_COMISSAO.includes(req.query.status)) { vals.push(req.query.status); where.push(`k.status = $${vals.length}`); }
  if (req.query.apresentador) { vals.push(req.query.apresentador); where.push(`k.apresentador_id = $${vals.length}`); }
  const r = await pool.query(`
    SELECT k.id, k.descricao, k.base::float8 AS base, k.percentual::float8 AS percentual,
           k.valor::float8 AS valor, k.status, to_char(k.competencia, 'YYYY-MM-DD') AS competencia,
           k.pago_em, k.criado_em, k.referencia,
           a.nome AS apresentador_nome, a.id AS apresentador_id, c.nome AS clinica_nome
    FROM comissoes k JOIN apresentadores a ON a.id = k.apresentador_id
    LEFT JOIN clinicas c ON c.id = k.clinica_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY k.criado_em DESC LIMIT 300`, vals);
  const totais = await pool.query(`
    SELECT k.status, coalesce(sum(k.valor), 0)::float8 AS total, count(*)::int AS n
    FROM comissoes k GROUP BY k.status`);
  res.json({ comissoes: r.rows, totais: totais.rows });
});

app.put('/api/admin/comissoes/:id', superauth, async (req, res) => {
  const status = String((req.body || {}).status || '');
  if (!STATUS_COMISSAO.includes(status)) return res.status(400).json({ erro: 'Situação inválida' });
  const r = await pool.query(
    `UPDATE comissoes SET status=$2, pago_em = CASE WHEN $2 = 'paga' THEN now() ELSE NULL END
     WHERE id=$1 RETURNING id, status`, [req.params.id, status]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Comissão não encontrada' });
  res.json(r.rows[0]);
});

/* ---- a indicação: de quem veio a clínica ---- */
/* O link divulgado é /fale-com/<slug>, mas qualquer página do site aceita
   ?ref=<slug>. O navegador guarda isso e devolve no cadastro; se não devolver,
   ainda tentamos pelo e-mail de quem marcou conversa com alguém. */
async function marcarIndicacao(clinicaId, email, ref) {
  try {
    let ap = null;
    if (ref) ap = await apresentadorPorSlug(ref, false);
    if (!ap && email) {
      const porDemo = await pool.query(`
        SELECT a.id FROM demos d JOIN apresentadores a ON a.id = d.apresentador_id
        WHERE lower(d.email) = $1 ORDER BY d.criado_em DESC LIMIT 1`, [String(email).toLowerCase()]);
      if (porDemo.rowCount) ap = { id: porDemo.rows[0].id };
    }
    if (!ap) return null;
    await pool.query('UPDATE clinicas SET apresentador_id=$2, indicada_em=now() WHERE id=$1 AND apresentador_id IS NULL',
      [clinicaId, ap.id]);
    return ap.id;
  } catch (e) {
    console.error('indicação não registrada:', e.message);   // nunca derruba um cadastro
    return null;
  }
}

/* A comissão nasce de cada fatura paga na Stripe: é o único momento em que
   dinheiro entrou de verdade. A referência é o id da fatura, e a coluna é
   única — a mesma fatura nunca gera duas comissões, mesmo se o webhook repetir. */
async function gerarComissao(fatura) {
  const cliente = typeof fatura.customer === 'string' ? fatura.customer : fatura.customer && fatura.customer.id;
  const pago = (fatura.amount_paid || 0) / 100;
  if (!cliente || pago <= 0) return;
  const r = await pool.query(`
    SELECT c.id, c.nome, c.indicada_em, a.id AS apresentador_id, a.nome AS apresentador_nome,
           a.comissao::float8 AS comissao, a.comissao_meses
    FROM clinicas c JOIN apresentadores a ON a.id = c.apresentador_id
    WHERE c.stripe_customer_id = $1`, [cliente]);
  if (!r.rowCount) return;
  const c = r.rows[0];
  if (!c.comissao) return;
  if (c.comissao_meses && c.indicada_em) {
    const fim = new Date(c.indicada_em);
    fim.setMonth(fim.getMonth() + c.comissao_meses);
    if (Date.now() > fim.getTime()) return;   // o prazo da indicação acabou
  }
  const valor = Math.round(pago * c.comissao) / 100;
  await pool.query(`
    INSERT INTO comissoes (apresentador_id, clinica_id, referencia, descricao, base, percentual, valor, competencia)
    VALUES ($1,$2,$3,$4,$5,$6,$7,current_date) ON CONFLICT (referencia) DO NOTHING`,
    [c.apresentador_id, c.id, fatura.id, `Assinatura de ${c.nome}`, pago, c.comissao, valor]);
}

const STATUS_DEMO = ['marcada', 'confirmada', 'feita', 'faltou', 'cancelada'];
app.get('/api/admin/demos', superauth, async (req, res) => {
  const r = await pool.query(
    `SELECT d.id, d.codigo, d.nome, d.email, d.whatsapp, d.crefito, d.cidade, d.interesse, d.obs,
            d.status, d.origem, to_char(d.data, 'YYYY-MM-DD') AS data, d.hora, d.criado_em,
            a.nome AS apresentador_nome, a.slug AS apresentador_slug
     FROM demos d LEFT JOIN apresentadores a ON a.id = d.apresentador_id
     ORDER BY d.data DESC, d.hora DESC LIMIT 200`);
  res.json({ demos: r.rows });
});

app.put('/api/admin/demos/:id', superauth, async (req, res) => {
  const status = String((req.body || {}).status || '');
  if (!STATUS_DEMO.includes(status)) return res.status(400).json({ erro: 'Status inválido' });
  const r = await pool.query('UPDATE demos SET status=$2 WHERE id=$1 RETURNING codigo, status', [req.params.id, status]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Conversa não encontrada' });
  res.json(r.rows[0]);
});

const TABLES = {
  fisios: ['nome', 'crefito', 'esp', 'cor', 'comissao', 'ativo',
    'publico', 'especialidades', 'domiciliar', 'bairro', 'cidade', 'lat', 'lng', 'preco', 'bio',
    'whatsapp', 'tratamentos', 'regioes', 'instagram', 'valor_consulta'],
  pacientes: ['nome', 'nascimento', 'cpf', 'telefone', 'email', 'endereco', 'sexo', 'convenio', 'queixa', 'obs', 'fisio_id', 'status', 'pacote_nome', 'sessoes_total', 'sessoes_feitas', 'avaliacao'],
  leads: ['nome', 'telefone', 'origem', 'interesse', 'obs', 'valor', 'fisio_id', 'col'],
  sessoes: ['paciente_id', 'tratamento_id', 'fisio_id', 'titulo', 'tipo', 'data', 'hora', 'duracao', 'obs', 'status'],
  tratamentos: ['paciente_id', 'titulo', 'regiao', 'descricao', 'fisio_id', 'status', 'inicio', 'alta', 'avaliacao'],
  evolucoes: ['paciente_id', 'tratamento_id', 'sessao_id', 'fisio_id', 'data', 's', 'o', 'a', 'p', 'eva'],
  pacotes: ['nome', 'descricao', 'valor', 'sessoes', 'tipo'],
  pagamentos: ['paciente_id', 'descricao', 'forma', 'vencimento', 'valor', 'status'],
  convenios: ['nome', 'valor_sessao', 'ativo'],
  despesas: ['descricao', 'categoria', 'fisio_id', 'competencia', 'valor', 'vencimento', 'status', 'obs'],
};
const JSONB_COLS = new Set(['avaliacao', 'itens']);
const ORDER = {
  sessoes: 'data, hora', evolucoes: 'data DESC, criado_em DESC', pagamentos: 'vencimento NULLS LAST, criado_em DESC',
  leads: 'criado_em DESC',
};

const SELECT_COLS = {
  fisios: `id, clinica_id, slug, nome, crefito, esp, cor, comissao, ativo, publico, especialidades,
    domiciliar, bairro, cidade, lat, lng, preco, valor_consulta, bio, whatsapp, tratamentos, regioes, instagram,
    (foto IS NOT NULL) AS tem_foto, foto_mime, criado_em`,
};

function tableGuard(req, res, next) {
  if (!TABLES[req.params.table]) return res.status(404).json({ erro: 'Recurso inexistente' });
  next();
}

app.get('/api/:table', auth, tableGuard, async (req, res) => {
  const t = req.params.table;
  const cols = TABLES[t];
  const where = ['clinica_id=$1']; const vals = [req.auth.cid];
  if (t === 'fisios') where.push('fisios.excluido_em IS NULL'); // excluídos pelo superadmin somem da clínica
  for (const [k, v] of Object.entries(req.query)) {
    if (cols.includes(k)) { vals.push(v); where.push(`${k}=$${vals.length}`); }
  }
  if (t === 'sessoes') {
    if (req.query.from) { vals.push(req.query.from); where.push(`data >= $${vals.length}`); }
    if (req.query.to) { vals.push(req.query.to); where.push(`data <= $${vals.length}`); }
  }
  /* perfil fisioterapeuta: só os pacientes dele (e o que pende deles) */
  if (req.escopoFisio && ['pacientes', 'tratamentos', 'evolucoes'].includes(t)) {
    vals.push(req.escopoFisio);
    const i = vals.length;
    where.push(t === 'pacientes'
      ? filtroPacienteDoFisio(t, i)
      : `paciente_id IN (SELECT p.id FROM pacientes p WHERE p.clinica_id = $1 AND ${filtroPacienteDoFisio('p', i)})`);
  }
  const extra = t === 'fisios' ? vinculoFisioSQL(!req.perfilFisio) : '';
  const r = await pool.query(`SELECT ${SELECT_COLS[t] || '*'}${extra} FROM ${t} WHERE ${where.join(' AND ')} ORDER BY ${ORDER[t] || 'criado_em'}`, vals);
  res.json(r.rows);
});

app.post('/api/:table', auth, tableGuard, async (req, res) => {
  const t = req.params.table;
  if (t === 'sessoes' && req.body.status !== 'cancelada' &&
      await choqueNaAgenda({ fisioId: req.body.fisio_id, data: req.body.data, hora: req.body.hora, duracao: req.body.duracao }))
    return res.status(409).json({ erro: avisoChoque(req.body.data, req.body.hora) });
  const cols = TABLES[t].filter(c => req.body[c] !== undefined);
  if (!cols.length) return res.status(400).json({ erro: 'Nenhum campo válido' });
  const vals = cols.map(c => JSONB_COLS.has(c) ? JSON.stringify(req.body[c]) : (req.body[c] === '' ? null : req.body[c]));
  try {
    const r = await pool.query(
      `INSERT INTO ${t} (clinica_id, ${cols.join(',')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(',')}) RETURNING ${SELECT_COLS[t] || '*'}`,
      [req.auth.cid, ...vals]);
    if (t === 'fisios') await preencherSlugs();
    res.json(r.rows[0]);
  } catch (e) { console.error(e); res.status(400).json({ erro: 'Dados inválidos' }); }
});

app.put('/api/:table/:id', auth, tableGuard, async (req, res) => {
  const t = req.params.table;
  // quem veio de outra clínica usa o perfil público de lá — a ficha daqui não vira um segundo perfil
  if (t === 'fisios' && req.body.publico === true && !await ehFichaDoPerfil(req.params.id)) req.body.publico = false;
  const cols = TABLES[t].filter(c => req.body[c] !== undefined);
  if (!cols.length) return res.status(400).json({ erro: 'Nenhum campo válido' });
  if (t === 'sessoes') {
    const atual = (await pool.query('SELECT fisio_id, data, hora, duracao, status FROM sessoes WHERE id=$1 AND clinica_id=$2',
      [req.params.id, req.auth.cid])).rows[0];
    const n = atual && { ...atual, ...Object.fromEntries(cols.map(c => [c, req.body[c]])) };
    if (n && n.status !== 'cancelada' &&
        await choqueNaAgenda({ fisioId: n.fisio_id, data: n.data, hora: n.hora, duracao: n.duracao, ignorar: req.params.id }))
      return res.status(409).json({ erro: avisoChoque(n.data, n.hora) });
  }
  const vals = cols.map(c => JSONB_COLS.has(c) ? JSON.stringify(req.body[c]) : (req.body[c] === '' ? null : req.body[c]));
  const sets = cols.map((c, i) => `${c}=$${i + 3}`).join(',');
  const extra = t === 'leads' ? ', atualizado_em=now()' : '';
  try {
    const r = await pool.query(`UPDATE ${t} SET ${sets}${extra} WHERE id=$1 AND clinica_id=$2 RETURNING ${SELECT_COLS[t] || '*'}`, [req.params.id, req.auth.cid, ...vals]);
    if (!r.rowCount) return res.status(404).json({ erro: 'Não encontrado' });
    res.json(r.rows[0]);
  } catch (e) { console.error(e); res.status(400).json({ erro: 'Dados inválidos' }); }
});

app.delete('/api/:table/:id', auth, tableGuard, async (req, res) => {
  const r = await pool.query(`DELETE FROM ${req.params.table} WHERE id=$1 AND clinica_id=$2`, [req.params.id, req.auth.cid]);
  res.json({ ok: r.rowCount > 0 });
});

/* ---------- AÇÕES ESPECIAIS ---------- */
// horários dos profissionais desta clínica que estão ocupados em OUTRAS clínicas — sem paciente,
// sem título e sem dizer onde; só a própria pessoa (ex.: gestora que também atende) vê a clínica
app.get('/api/sessoes/ocupadas', auth, async (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ erro: 'Informe o período' });
  const vals = [req.auth.cid, from, to, req.auth.uid];
  let filtro = '';
  if (req.query.fisio_id) { vals.push(req.query.fisio_id); filtro = ` AND meu.id = $${vals.length}`; }
  const r = await pool.query(`
    SELECT meu.id AS fisio_id, to_char(s.data, 'YYYY-MM-DD') AS data, s.hora, s.duracao, c.nome AS clinica_nome,
           EXISTS (SELECT 1 FROM usuarios u JOIN fisios x ON x.id = u.fisio_id
                   WHERE u.id = $4 AND x.pessoa_id = meu.pessoa_id) AS proprio
    FROM fisios meu
    JOIN fisios outro ON outro.pessoa_id = meu.pessoa_id AND outro.clinica_id <> meu.clinica_id
    JOIN sessoes s ON s.fisio_id = outro.id AND s.status <> 'cancelada' AND s.data BETWEEN $2::date AND $3::date
    JOIN clinicas c ON c.id = outro.clinica_id
    WHERE meu.clinica_id = $1 AND meu.excluido_em IS NULL${filtro}
    ORDER BY s.data, s.hora`, vals);
  res.json(r.rows.map(x => ({
    fisio_id: x.fisio_id, data: x.data, hora: x.hora.slice(0, 5), duracao: x.duracao,
    ...(x.proprio ? { clinica_nome: x.clinica_nome } : {}),
  })));
});

// marcar sessão realizada/falta — incrementa contagem do paciente
app.patch('/api/sessoes/:id/status', auth, async (req, res) => {
  const { status } = req.body || {};
  if (!['agendada', 'realizada', 'falta', 'cancelada'].includes(status)) return res.status(400).json({ erro: 'Status inválido' });
  const cur = await pool.query('SELECT * FROM sessoes WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  if (!cur.rowCount) return res.status(404).json({ erro: 'Sessão não encontrada' });
  const s = cur.rows[0];
  if (s.status === 'cancelada' && status !== 'cancelada' &&
      await choqueNaAgenda({ fisioId: s.fisio_id, data: s.data, hora: s.hora, duracao: s.duracao, ignorar: s.id }))
    return res.status(409).json({ erro: avisoChoque(s.data, s.hora) });
  const r = await pool.query('UPDATE sessoes SET status=$3 WHERE id=$1 AND clinica_id=$2 RETURNING *', [req.params.id, req.auth.cid, status]);
  if (s.paciente_id && status === 'realizada' && s.status !== 'realizada')
    await pool.query('UPDATE pacientes SET sessoes_feitas = sessoes_feitas + 1 WHERE id=$1', [s.paciente_id]);
  if (s.paciente_id && s.status === 'realizada' && status !== 'realizada')
    await pool.query('UPDATE pacientes SET sessoes_feitas = GREATEST(sessoes_feitas - 1, 0) WHERE id=$1', [s.paciente_id]);
  // devolve o saldo de créditos do pacote (agenda ↔ financeiro)
  let creditos = null;
  if (s.paciente_id) {
    const p = (await pool.query('SELECT nome, pacote_nome, sessoes_total, sessoes_feitas FROM pacientes WHERE id=$1', [s.paciente_id])).rows[0];
    if (p) creditos = { pacote: p.pacote_nome, total: p.sessoes_total, usadas: p.sessoes_feitas, saldo: p.sessoes_total - p.sessoes_feitas };
  }
  res.json({ ...r.rows[0], creditos });
});

// converter lead em paciente
app.post('/api/leads/:id/converter', auth, async (req, res) => {
  const cur = await pool.query('SELECT * FROM leads WHERE id=$1 AND clinica_id=$2', [req.params.id, req.auth.cid]);
  if (!cur.rowCount) return res.status(404).json({ erro: 'Lead não encontrado' });
  const l = cur.rows[0];
  const p = await pool.query(
    'INSERT INTO pacientes (clinica_id,nome,telefone,queixa,fisio_id,status) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [req.auth.cid, l.nome, l.telefone, l.interesse, l.fisio_id, 'avaliacao']);
  await pool.query(`UPDATE leads SET col='convertido', atualizado_em=now() WHERE id=$1`, [l.id]);
  res.json({ paciente: p.rows[0] });
});

/* ---------- SUPERADMIN ---------- */
function superauth(req, res, next) {
  auth(req, res, () => {
    if (!req.auth.sa) return res.status(403).json({ erro: 'Acesso restrito ao superadmin' });
    next();
  });
}

app.get('/api/admin/clinicas', superauth, async (req, res) => {
  const r = await pool.query(`
    SELECT c.id, c.nome, c.email, c.endereco, c.ativa, c.plano_social, c.plano_cursos, c.criado_em, c.excluida_em,
      c.assinatura_status, c.licencas, (c.stripe_subscription_id IS NOT NULL) AS assinante,
      c.dominio, c.dominio_status,
      (c.perfil->>'visivel')::boolean AS visivel,
      (SELECT count(*)::int FROM usuarios u WHERE u.clinica_id = c.id) AS usuarios,
      (SELECT count(*)::int FROM pacientes p WHERE p.clinica_id = c.id) AS pacientes,
      (SELECT count(*)::int FROM leads l WHERE l.clinica_id = c.id) AS leads,
      (SELECT count(*)::int FROM sessoes s WHERE s.clinica_id = c.id AND s.data >= CURRENT_DATE - 30) AS sessoes_30d,
      (SELECT coalesce(sum(pg.valor), 0)::numeric FROM pagamentos pg WHERE pg.clinica_id = c.id AND pg.status = 'pago') AS receita,
      GREATEST(
        (SELECT max(s.criado_em) FROM sessoes s WHERE s.clinica_id = c.id),
        (SELECT max(u.ultimo_acesso) FROM usuarios u WHERE u.clinica_id = c.id)
      ) AS ult_atividade
    FROM clinicas c ORDER BY c.criado_em DESC`);
  res.json(r.rows);
});

app.get('/api/admin/metricas', superauth, async (req, res) => {
  const tot = (await pool.query(`SELECT
    (SELECT count(*)::int FROM clinicas WHERE excluida_em IS NULL) AS clinicas,
    (SELECT count(*)::int FROM clinicas WHERE ativa) AS clinicas_ativas,
    (SELECT count(*)::int FROM clinicas WHERE ativa AND (perfil->>'visivel')::boolean IS TRUE) AS no_diretorio,
    (SELECT count(*)::int FROM pacientes) AS pacientes,
    (SELECT count(*)::int FROM sessoes WHERE data >= CURRENT_DATE - 30) AS sessoes_30d,
    (SELECT count(*)::int FROM leads WHERE origem = 'Site PerFisio') AS leads_site,
    (SELECT coalesce(sum(valor), 0)::numeric FROM pagamentos WHERE status = 'pago') AS receita_total`)).rows[0];
  const porMes = (await pool.query(`
    SELECT to_char(date_trunc('month', criado_em), 'YYYY-MM') AS mes, count(*)::int AS novas
    FROM clinicas WHERE criado_em >= date_trunc('month', now()) - interval '5 months'
    GROUP BY 1 ORDER BY 1`)).rows;
  res.json({ ...tot, clinicas_por_mes: porMes });
});

// cria clínica completa (gestor + fisio + seed) — onboarding pelo superadmin
app.post('/api/admin/clinicas', superauth, async (req, res) => {
  const { nome, gestor_nome, email, senha, telefone, endereco, plano_social } = req.body || {};
  if (!nome || !gestor_nome || !email || !senha) return res.status(400).json({ erro: 'Preencha clínica, gestor, e-mail e senha' });
  if (senha.length < 6) return res.status(400).json({ erro: 'Senha com ao menos 6 caracteres' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const dup = await client.query('SELECT 1 FROM usuarios WHERE email=$1', [email.toLowerCase()]);
    if (dup.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ erro: 'E-mail já cadastrado' }); }
    const c = (await client.query(
      'INSERT INTO clinicas (nome, email, telefone, endereco, plano_social) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [nome, email.toLowerCase(), telefone || null, endereco || null, !!plano_social])).rows[0];
    const f = (await client.query(
      'INSERT INTO fisios (clinica_id, nome, cor) VALUES ($1,$2,$3) RETURNING id', [c.id, gestor_nome, '#0DA189'])).rows[0];
    await client.query(
      'INSERT INTO usuarios (clinica_id, nome, email, senha_hash, perfil, fisio_id) VALUES ($1,$2,$3,$4,$5,$6)',
      [c.id, gestor_nome, email.toLowerCase(), bcrypt.hashSync(senha, 10), 'gestor', f.id]);
    await seedClinica(client, c.id);
    await client.query('COMMIT');
    await preencherSlugs();
    res.json({ id: c.id, nome, email: email.toLowerCase() });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ erro: 'Erro ao criar clínica' });
  } finally { client.release(); }
});

// detalhe da clínica: dados + equipe + usuários
app.get('/api/admin/clinicas/:id', superauth, async (req, res) => {
  const c = await pool.query(`SELECT id, nome, cnpj, email, telefone, endereco, horario, ativa, plano_social, plano_cursos, perfil,
    assinatura_status, licencas, assinatura_fim, (stripe_subscription_id IS NOT NULL) AS assinante,
    dominio, dominio_status, criado_em, excluida_em
    FROM clinicas WHERE id=$1`, [req.params.id]);
  if (!c.rowCount) return res.status(404).json({ erro: 'Clínica não encontrada' });
  const fisios = await pool.query(`
    SELECT id, nome, crefito, esp, cor, comissao, ativo, publico, especialidades, domiciliar,
           bairro, cidade, preco, whatsapp, excluido_em, (foto IS NOT NULL) AS tem_foto
    FROM fisios WHERE clinica_id=$1 ORDER BY (excluido_em IS NOT NULL), nome`, [req.params.id]);
  const usuarios = await pool.query(
    'SELECT id, nome, email, perfil, ultimo_acesso FROM usuarios WHERE clinica_id=$1 ORDER BY criado_em', [req.params.id]);
  res.json({ ...c.rows[0], fisios: fisios.rows, usuarios: usuarios.rows });
});

// edita dados da clínica
app.put('/api/admin/clinicas/:id', superauth, async (req, res) => {
  const cols = ['nome', 'cnpj', 'email', 'telefone', 'endereco', 'horario', 'plano_social', 'plano_cursos'].filter(c => req.body[c] !== undefined);
  if (!cols.length) return res.status(400).json({ erro: 'Nada a atualizar' });
  const sets = cols.map((c, i) => `${c}=$${i + 2}`).join(',');
  const r = await pool.query(`UPDATE clinicas SET ${sets} WHERE id=$1 RETURNING id`, [req.params.id, ...cols.map(c => req.body[c])]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Clínica não encontrada' });
  res.json({ ok: true });
});

// fisioterapeutas de todas as clínicas
const ADMIN_FISIO_COLS = ['nome', 'crefito', 'esp', 'cor', 'comissao', 'ativo', 'publico', 'especialidades',
  'domiciliar', 'bairro', 'cidade', 'lat', 'lng', 'preco', 'bio', 'whatsapp', 'tratamentos', 'regioes', 'instagram', 'valor_consulta'];

app.get('/api/admin/fisios', superauth, async (req, res) => {
  const r = await pool.query(`
    SELECT f.id, f.clinica_id, f.nome, f.crefito, f.esp, f.cor, f.comissao, f.ativo, f.publico,
           f.especialidades, f.domiciliar, f.bairro, f.cidade, f.preco, f.valor_consulta, f.whatsapp, f.bio,
           f.tratamentos, f.regioes, f.instagram, f.lat, f.lng, f.excluido_em, f.slug,
           (c.excluida_em IS NOT NULL) AS clinica_excluida, c.ativa AS clinica_ativa,
           (f.foto IS NOT NULL) AS tem_foto, c.nome AS clinica_nome,
           (SELECT count(*)::int FROM sessoes s WHERE s.fisio_id = f.id AND s.status = 'agendada' AND s.data >= CURRENT_DATE) AS sessoes_futuras
    FROM fisios f JOIN clinicas c ON c.id = f.clinica_id ORDER BY c.nome, f.nome`);
  // endereços prontos para o painel: perfil no site público (www) e link curto (perfis.io)
  const sitePublico = HOST_SITE || 'www.perfisio.com.br';
  res.json(r.rows.map(f => ({
    ...f,
    url_publica: f.slug ? `https://${sitePublico}${caminhoPerfil(f)}` : null,
    url_curta: f.slug ? `https://${HOST_CURTO}/${f.slug}` : null,
  })));
});

/* exclusão lógica: tira do diretório, da equipe e do login, mas guarda a ficha —
   sessões, prontuários e comissões antigas continuam apontando para ela */
app.delete('/api/admin/fisios/:id', superauth, async (req, res) => {
  const r = await pool.query(
    `UPDATE fisios SET excluido_em = now(), ativo = false, publico = false
     WHERE id = $1 AND excluido_em IS NULL RETURNING id, nome`, [req.params.id]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Profissional não encontrado ou já excluído' });
  const logins = await pool.query("SELECT id FROM usuarios WHERE fisio_id = $1 AND perfil = 'fisio'", [req.params.id]);
  logins.rows.forEach(u => esquecerPerfil(u.id)); // derruba o acesso na hora, sem esperar o cache
  res.json({ ok: true, nome: r.rows[0].nome, logins_bloqueados: logins.rowCount });
});

app.post('/api/admin/fisios/:id/restaurar', superauth, async (req, res) => {
  // volta ativo na equipe; o perfil público fica desligado até alguém religar de propósito
  const r = await pool.query(
    `UPDATE fisios SET excluido_em = NULL, ativo = true
     WHERE id = $1 AND excluido_em IS NOT NULL RETURNING id, nome`, [req.params.id]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Profissional não está nos excluídos' });
  const logins = await pool.query("SELECT id FROM usuarios WHERE fisio_id = $1 AND perfil = 'fisio'", [req.params.id]);
  logins.rows.forEach(u => esquecerPerfil(u.id));
  res.json({ ok: true, nome: r.rows[0].nome });
});

// superadmin troca o username (link curto) de qualquer profissional
app.put('/api/admin/fisios/:id/slug', superauth, async (req, res) => {
  try { res.json(await trocarSlugFisio(req.params.id, (req.body || {}).slug, null)); }
  catch (e) { if (!e.status) throw e; res.status(e.status).json({ erro: e.message }); }
});

app.post('/api/admin/fisios', superauth, async (req, res) => {
  const { clinica_id } = req.body || {};
  if (!clinica_id || !req.body.nome) return res.status(400).json({ erro: 'Informe a clínica e o nome' });
  const cols = ADMIN_FISIO_COLS.filter(c => req.body[c] !== undefined);
  const vals = cols.map(c => req.body[c] === '' ? null : req.body[c]);
  const r = await pool.query(
    `INSERT INTO fisios (clinica_id, ${cols.join(',')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(',')}) RETURNING id, nome`,
    [clinica_id, ...vals]);
  await preencherSlugs();
  res.json(r.rows[0]);
});

app.put('/api/admin/fisios/:id', superauth, async (req, res) => {
  if (req.body && req.body.publico === true && !await ehFichaDoPerfil(req.params.id)) req.body.publico = false;
  const cols = ADMIN_FISIO_COLS.filter(c => req.body[c] !== undefined);
  if (!cols.length) return res.status(400).json({ erro: 'Nada a atualizar' });
  const sets = cols.map((c, i) => `${c}=$${i + 2}`).join(',');
  const r = await pool.query(`UPDATE fisios SET ${sets} WHERE id=$1 RETURNING id`,
    [req.params.id, ...cols.map(c => req.body[c] === '' ? null : req.body[c])]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Profissional não encontrado' });
  res.json({ ok: true });
});

// usuários de qualquer clínica + reset de senha
app.post('/api/admin/usuarios', superauth, async (req, res) => {
  const { clinica_id, nome, email, senha, perfil } = req.body || {};
  if (!clinica_id || !nome || !email || !senha) return res.status(400).json({ erro: 'Preencha todos os campos' });
  const papel = perfil || 'fisio';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      'INSERT INTO usuarios (clinica_id, nome, email, senha_hash, perfil) VALUES ($1,$2,$3,$4,$5) RETURNING id, nome, email',
      [clinica_id, nome, email.toLowerCase(), bcrypt.hashSync(senha, 10), papel]);
    // mesma regra do painel da clínica: perfil de fisio nasce com ficha na Equipe
    if (papel === 'fisio') await criarFichaFisio(client, clinica_id, r.rows[0].id, nome);
    await client.query('COMMIT');
    if (papel === 'fisio') await preencherSlugs();
    res.json(r.rows[0]);
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    res.status(409).json({ erro: 'E-mail já cadastrado' });
  } finally { client.release(); }
});

app.put('/api/admin/usuarios/:id/senha', superauth, async (req, res) => {
  const { senha } = req.body || {};
  if (!senha || senha.length < 6) return res.status(400).json({ erro: 'Senha com ao menos 6 caracteres' });
  const r = await pool.query('UPDATE usuarios SET senha_hash=$2 WHERE id=$1 AND superadmin IS NOT TRUE RETURNING id',
    [req.params.id, bcrypt.hashSync(senha, 10)]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Usuário não encontrado' });
  res.json({ ok: true });
});

// entrar como a clínica (impersonation): gera sessão do gestor
app.post('/api/admin/clinicas/:id/impersonar', superauth, async (req, res) => {
  const r = await pool.query(`
    SELECT u.*, c.nome AS clinica_nome, c.ativa, c.excluida_em FROM usuarios u JOIN clinicas c ON c.id = u.clinica_id
    WHERE u.clinica_id = $1 ORDER BY (u.perfil = 'gestor') DESC, u.criado_em LIMIT 1`, [req.params.id]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Esta clínica não tem usuários' });
  const u = r.rows[0];
  if (u.excluida_em) return res.status(400).json({ erro: 'Clínica excluída — restaure antes de entrar' });
  if (!u.ativa) return res.status(400).json({ erro: 'Clínica desativada — reative antes de entrar' });
  res.json({
    token: sign(u),
    usuario: { id: u.id, clinica_id: u.clinica_id, nome: u.nome, email: u.email, perfil: u.perfil, clinica_nome: u.clinica_nome },
  });
});

app.patch('/api/admin/clinicas/:id', superauth, async (req, res) => {
  const { ativa } = req.body || {};
  if (typeof ativa !== 'boolean') return res.status(400).json({ erro: 'Informe ativa: true/false' });
  const r = await pool.query('UPDATE clinicas SET ativa=$2 WHERE id=$1 AND excluida_em IS NULL RETURNING id, nome, ativa', [req.params.id, ativa]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Clínica não encontrada (se foi excluída, restaure primeiro)' });
  res.json(r.rows[0]);
});

/* exclusão lógica da clínica: some do diretório, do domínio próprio e do login de toda a equipe,
   mas pacientes, prontuários e financeiro ficam guardados para uma eventual restauração */
app.delete('/api/admin/clinicas/:id', superauth, async (req, res) => {
  const r = await pool.query(
    `UPDATE clinicas SET excluida_em = now(), ativa = false
     WHERE id = $1 AND excluida_em IS NULL
     RETURNING id, nome, (stripe_subscription_id IS NOT NULL) AS assinante, assinatura_status`, [req.params.id]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Clínica não encontrada ou já excluída' });
  const us = await pool.query('SELECT id FROM usuarios WHERE clinica_id = $1', [req.params.id]);
  us.rows.forEach(u => esquecerPerfil(u.id)); // derruba quem estiver logado, sem esperar o cache
  limparCacheHost();                           // domínio próprio para de responder na hora
  res.json({ ok: true, nome: r.rows[0].nome, usuarios_bloqueados: us.rowCount,
    assinante: r.rows[0].assinante, assinatura_status: r.rows[0].assinatura_status });
});

app.post('/api/admin/clinicas/:id/restaurar', superauth, async (req, res) => {
  const r = await pool.query(
    `UPDATE clinicas SET excluida_em = NULL, ativa = true
     WHERE id = $1 AND excluida_em IS NOT NULL RETURNING id, nome`, [req.params.id]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Clínica não está nas excluídas' });
  const us = await pool.query('SELECT id FROM usuarios WHERE clinica_id = $1', [req.params.id]);
  us.rows.forEach(u => esquecerPerfil(u.id));
  limparCacheHost();
  res.json({ ok: true, nome: r.rows[0].nome });
});

/* ---------- BLOG ---------- */
const slugify = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

app.get('/api/public/posts', async (req, res) => {
  const lim = Math.min(Number(req.query.limit) || 20, 50);
  const r = await pool.query(
    `SELECT slug, titulo, resumo, categoria, emoji, autor, publicado_em FROM posts
     WHERE publicado ORDER BY publicado_em DESC, criado_em DESC LIMIT $1`, [lim]);
  res.json(r.rows);
});

app.get('/api/public/posts/:slug', async (req, res) => {
  const r = await pool.query('SELECT * FROM posts WHERE slug=$1 AND publicado', [req.params.slug]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Artigo não encontrado' });
  const outros = await pool.query(
    `SELECT slug, titulo, categoria, emoji FROM posts WHERE publicado AND slug <> $1
     ORDER BY publicado_em DESC LIMIT 3`, [req.params.slug]);
  res.json({ ...r.rows[0], outros: outros.rows });
});

// gestão do blog: só superadmin
app.get('/api/admin/posts', superauth, async (req, res) => {
  const r = await pool.query('SELECT * FROM posts ORDER BY publicado_em DESC, criado_em DESC');
  res.json(r.rows);
});
app.post('/api/admin/posts', superauth, async (req, res) => {
  const { titulo, resumo, conteudo, categoria, emoji, autor, publicado, publicado_em } = req.body || {};
  if (!titulo || !conteudo) return res.status(400).json({ erro: 'Informe título e conteúdo' });
  let slug = slugify(titulo);
  const dup = await pool.query('SELECT 1 FROM posts WHERE slug=$1', [slug]);
  if (dup.rowCount) slug += '-' + Date.now().toString(36).slice(-4);
  const r = await pool.query(
    `INSERT INTO posts (slug,titulo,resumo,conteudo,categoria,emoji,autor,publicado,publicado_em)
     VALUES ($1,$2,$3,$4,COALESCE($5,'Gestão'),COALESCE($6,'📄'),COALESCE($7,'Equipe PerFisio'),COALESCE($8,true),COALESCE($9,CURRENT_DATE)) RETURNING *`,
    [slug, titulo, resumo || null, conteudo, categoria, emoji, autor, publicado, publicado_em || null]);
  res.json(r.rows[0]);
});
app.put('/api/admin/posts/:id', superauth, async (req, res) => {
  const cols = ['titulo', 'resumo', 'conteudo', 'categoria', 'emoji', 'autor', 'publicado', 'publicado_em']
    .filter(c => req.body[c] !== undefined);
  if (!cols.length) return res.status(400).json({ erro: 'Nada a atualizar' });
  const sets = cols.map((c, i) => `${c}=$${i + 2}`).join(',');
  const r = await pool.query(`UPDATE posts SET ${sets} WHERE id=$1 RETURNING *`,
    [req.params.id, ...cols.map(c => req.body[c])]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Artigo não encontrado' });
  res.json(r.rows[0]);
});
app.delete('/api/admin/posts/:id', superauth, async (req, res) => {
  const r = await pool.query('DELETE FROM posts WHERE id=$1', [req.params.id]);
  res.json({ ok: r.rowCount > 0 });
});

/* ---------- ROTAS PÚBLICAS (diretório) ---------- */
// config pública (token do mapa)
app.get('/api/public/config', (req, res) => {
  res.json({ mapbox: process.env.MAPBOX_TOKEN || null, google: process.env.GOOGLE_CLIENT_ID || null });
});

// diretório de PROFISSIONAIS (vinculados ou não a uma clínica)
// cidades com profissionais públicos — alimenta as páginas /fisioterapeutas-em-...
app.get('/api/public/cidades', async (req, res) => {
  res.json(await cidadesPublicas());
});

app.get('/api/public/profissionais', async (req, res) => {
  const lat = req.query.lat ? Number(req.query.lat) : null;
  const lng = req.query.lng ? Number(req.query.lng) : null;
  const temGeo = Number.isFinite(lat) && Number.isFinite(lng);
  // ?cidade=slug filtra pela cidade da URL amigável
  let cidade = null;
  if (req.query.cidade) {
    const achada = (await cidadesPublicas()).find(c => c.slug === slugificar(req.query.cidade));
    if (!achada) return res.json([]);
    cidade = achada.cidade;
  }
  const r = await pool.query(`
    SELECT f.id, f.slug, f.nome, f.crefito, f.esp, f.cor, f.especialidades, f.domiciliar,
           f.bairro, f.cidade, f.preco, f.valor_consulta, f.bio, f.lat, f.lng,
           (f.foto IS NOT NULL) AS tem_foto,
           c.id AS clinica_id, c.slug AS clinica_slug, c.nome AS clinica_nome, c.endereco AS clinica_endereco,
           (c.perfil->>'agenda_online') AS agenda_online,
           CASE WHEN $1::boolean AND f.lat IS NOT NULL AND f.lng IS NOT NULL THEN
             6371000 * acos(LEAST(1, GREATEST(-1,
               cos(radians($2::numeric)) * cos(radians(f.lat)) * cos(radians(f.lng) - radians($3::numeric))
               + sin(radians($2::numeric)) * sin(radians(f.lat)))))
           END AS distancia
    FROM fisios f
    JOIN clinicas c ON c.id = f.clinica_id
    WHERE f.publico AND f.ativo AND c.ativa AND ($4::text IS NULL OR f.cidade = $4)
    ORDER BY distancia NULLS LAST, f.nome
    LIMIT 60`, [temGeo, temGeo ? lat : 0, temGeo ? lng : 0, cidade]);
  res.json(r.rows.map(p => ({
    ...p,
    lat: p.lat === null ? null : Number(p.lat),
    lng: p.lng === null ? null : Number(p.lng),
    distancia: p.distancia === null ? null : Math.round(Number(p.distancia)),
    preco: precoExibido(p),
    url: caminhoPerfil(p),
    especialidades: (p.especialidades || '').split(',').map(s => s.trim()).filter(Boolean),
  })));
});

// página interna do profissional
app.get('/api/public/profissionais/:id', async (req, res) => {
  const r = await pool.query(`
    SELECT f.id, f.slug, f.nome, f.crefito, f.esp, f.cor, f.especialidades, f.domiciliar,
           f.bairro, f.cidade, f.preco, f.valor_consulta, f.bio, f.lat, f.lng,
           f.whatsapp, f.tratamentos, f.regioes, f.instagram,
           (f.foto IS NOT NULL) AS tem_foto,
           c.id AS clinica_id, c.slug AS clinica_slug, c.nome AS clinica_nome, c.endereco AS clinica_endereco,
           c.telefone AS clinica_telefone, c.horario AS clinica_horario
    FROM fisios f JOIN clinicas c ON c.id = f.clinica_id
    WHERE (f.slug = $1 OR ($2::boolean AND f.id::text = $1)) AND f.publico AND f.ativo AND c.ativa`,
    [req.params.id, UUID.test(req.params.id)]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Profissional não encontrado' });
  const p = r.rows[0];
  const colegas = await pool.query(`
    SELECT id, slug, nome, esp, cor, especialidades, bairro, cidade, preco, valor_consulta, domiciliar, (foto IS NOT NULL) AS tem_foto
    FROM fisios WHERE clinica_id = $1 AND id <> $2 AND publico AND ativo ORDER BY nome LIMIT 6`,
    [p.clinica_id, p.id]);
  // só os pacotes da clínica ligados para este profissional
  const pacotes = await pool.query(`
    SELECT p.nome, p.descricao, p.valor, p.sessoes, p.tipo
    FROM pacotes p LEFT JOIN fisio_pacotes fp ON fp.pacote_id = p.id AND fp.fisio_id = $2
    WHERE p.clinica_id = $1 AND ${PACOTE_ATIVO_SQL}
    ORDER BY p.valor`, [p.clinica_id, p.id]);
  const galeria = await pool.query(
    'SELECT id, nome FROM fisio_fotos WHERE fisio_id = $1 ORDER BY criado_em', [p.id]);
  // todas as clínicas onde a pessoa atende (a do perfil primeiro) — o paciente escolhe onde agendar
  const locais = await pool.query(`
    SELECT f.id AS fisio_id, f.valor_consulta, c.id AS clinica_id, c.nome, c.slug, c.endereco, c.telefone, c.horario
    FROM fisios eu
    JOIN fisios f ON f.pessoa_id = eu.pessoa_id AND f.ativo AND f.excluido_em IS NULL
    JOIN clinicas c ON c.id = f.clinica_id AND c.ativa AND c.excluida_em IS NULL
    WHERE eu.id = $1 ORDER BY (f.id = $1) DESC, c.nome`, [p.id]);
  res.json({
    ...p,
    preco: precoExibido(p),
    url: caminhoPerfil(p),
    lat: p.lat === null ? null : Number(p.lat), lng: p.lng === null ? null : Number(p.lng),
    especialidades: (p.especialidades || '').split(',').map(s => s.trim()).filter(Boolean),
    tratamentos: (p.tratamentos || '').split(',').map(s => s.trim()).filter(Boolean),
    colegas: colegas.rows.map(c => ({ ...c, preco: precoExibido(c), url: caminhoPerfil(c), especialidades: (c.especialidades || '').split(',').map(s => s.trim()).filter(Boolean) })),
    // a consulta individual vem do profissional; depois, os pacotes/planos da clínica ligados no perfil
    pacotes: [
      ...(p.valor_consulta != null ? [{
        nome: 'Consulta individual', tipo: 'consulta', valor: Number(p.valor_consulta), sessoes: 1,
        descricao: `Consulta com ${p.nome.split(' ')[0]}`,
      }] : []),
      ...pacotes.rows.map(x => ({ ...x, valor: Number(x.valor) })),
    ],
    galeria: galeria.rows,
    locais: locais.rows.map(l => ({ ...l, valor_consulta: l.valor_consulta == null ? null : Number(l.valor_consulta) })),
  });
});

// página interna da clínica
app.get('/api/public/clinicas/:id', async (req, res) => {
  const c = await pool.query(
    `SELECT id, slug, nome, endereco, telefone, horario, perfil FROM clinicas
     WHERE (slug = $1 OR ($2::boolean AND id::text = $1)) AND ativa`,
    [req.params.id, UUID.test(req.params.id)]);
  if (!c.rowCount) return res.status(404).json({ erro: 'Clínica não encontrada' });
  // quem veio de outra clínica aparece com o perfil público dele (que é um só)
  const equipe = await pool.query(`
    SELECT DISTINCT ON (pf.id) pf.id, pf.slug, pf.nome, pf.crefito, pf.esp, pf.cor, pf.especialidades, pf.domiciliar,
           pf.bairro, pf.cidade, pf.preco, COALESCE(aqui.valor_consulta, pf.valor_consulta) AS valor_consulta,
           pf.bio, pf.lat, pf.lng, (pf.foto IS NOT NULL) AS tem_foto
    FROM fisios aqui
    JOIN fisios pf ON pf.pessoa_id = aqui.pessoa_id AND pf.publico AND pf.ativo AND pf.excluido_em IS NULL
    WHERE aqui.clinica_id = $1 AND aqui.ativo AND aqui.excluido_em IS NULL
    ORDER BY pf.id`, [c.rows[0].id]);
  equipe.rows.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  res.json({
    ...c.rows[0],
    equipe: equipe.rows.map(f => ({
      ...f, preco: precoExibido(f), url: caminhoPerfil(f), lat: f.lat === null ? null : Number(f.lat), lng: f.lng === null ? null : Number(f.lng),
      especialidades: (f.especialidades || '').split(',').map(s => s.trim()).filter(Boolean),
    })),
  });
});

/* ---------- AGENDAMENTO ONLINE (público) ---------- */
// horários ocupados do profissional (sem nenhum dado de paciente)
// as URLs amigáveis passam o slug; as antigas passam o uuid — as rotas públicas aceitam os dois
async function acharFisioPublico(valor) {
  if (!valor) return null;
  const r = await pool.query(
    `SELECT f.id, f.nome, f.clinica_id, f.slug FROM fisios f JOIN clinicas c ON c.id = f.clinica_id
     WHERE (f.slug = $1 OR ($2::boolean AND f.id::text = $1)) AND f.publico AND f.ativo AND c.ativa`,
    [String(valor), UUID.test(String(valor))]);
  if (r.rowCount) return r.rows[0];
  // username antigo (QR e cartão impressos) continua achando o profissional
  const novo = await slugAtualPorApelido(valor);
  return novo && novo !== String(valor) ? acharFisioPublico(novo) : null;
}

app.get('/api/public/agenda/:fisioId', async (req, res) => {
  const f = await acharFisioPublico(req.params.fisioId);
  if (!f) return res.status(404).json({ erro: 'Profissional não encontrado' });
  // a agenda é da pessoa: horários ocupados em todas as clínicas onde ela atende
  const r = await pool.query(
    `SELECT to_char(s.data, 'YYYY-MM-DD') AS data, s.hora, s.duracao
     FROM fisios eu JOIN fisios f ON f.pessoa_id = eu.pessoa_id JOIN sessoes s ON s.fisio_id = f.id
     WHERE eu.id=$1 AND s.status <> 'cancelada' AND s.data >= $2::date AND s.data <= $3::date`,
    [f.id, req.query.from, req.query.to]);
  res.json(r.rows.map(s => ({ data: s.data, hora: s.hora.slice(0, 5), duracao: s.duracao })));
});

const gerarCodigo = () => 'PF-' + Math.random().toString(36).slice(2, 8).toUpperCase();

// cria o agendamento (único ou recorrente semanal)
app.post('/api/public/agendar', authConta, async (req, res) => {
  const { fisio_id, data, hora, semanas, obs } = req.body || {};
  if (!fisio_id || !data || !hora) return res.status(400).json({ erro: 'Escolha data e horário' });
  if (data < new Date().toISOString().slice(0, 10)) return res.status(400).json({ erro: 'Escolha uma data futura' });
  // nome e telefone vêm da conta, não do formulário
  const cq = await pool.query('SELECT id, nome, telefone FROM contas WHERE id=$1', [req.conta]);
  if (!cq.rowCount) return res.status(401).json({ erro: 'Conta não encontrada' });
  const conta = cq.rows[0];
  const nome = conta.nome, telefone = req.body?.telefone || conta.telefone;
  const perfil = await acharFisioPublico(fisio_id);
  if (!perfil) return res.status(404).json({ erro: 'Profissional não encontrado' });
  // quem atende em mais de uma clínica: o paciente escolhe o local (a ficha daquela clínica)
  let fisio = perfil;
  if (req.body.local && req.body.local !== perfil.id) {
    const l = await pool.query(`
      SELECT f.id, f.nome, f.clinica_id, f.slug FROM fisios eu
      JOIN fisios f ON f.pessoa_id = eu.pessoa_id AND f.ativo AND f.excluido_em IS NULL
      JOIN clinicas c ON c.id = f.clinica_id AND c.ativa AND c.excluida_em IS NULL
      WHERE eu.id = $1 AND f.id = $2`, [perfil.id, req.body.local]);
    if (!l.rowCount) return res.status(400).json({ erro: 'Escolha um local de atendimento válido' });
    fisio = l.rows[0];
  }

  // acha o paciente desta clínica pela conta; senão pelo telefone; senão cria
  let pacienteId = null;
  const jaVinculado = await pool.query(
    'SELECT id FROM pacientes WHERE clinica_id=$1 AND conta_id=$2 LIMIT 1', [fisio.clinica_id, conta.id]);
  if (jaVinculado.rowCount) pacienteId = jaVinculado.rows[0].id;
  const telLimpo = (telefone || '').replace(/\D/g, '');
  if (!pacienteId && telLimpo) {
    const ex = await pool.query(
      `SELECT id FROM pacientes WHERE clinica_id=$1 AND regexp_replace(COALESCE(telefone,''), '\\D', '', 'g') = $2 LIMIT 1`,
      [fisio.clinica_id, telLimpo]);
    if (ex.rowCount) pacienteId = ex.rows[0].id;
  }
  if (pacienteId) {
    await pool.query('UPDATE pacientes SET conta_id=$2 WHERE id=$1 AND conta_id IS NULL', [pacienteId, conta.id]);
  } else {
    const novo = await pool.query(
      `INSERT INTO pacientes (clinica_id, nome, telefone, fisio_id, status, queixa, conta_id)
       VALUES ($1,$2,$3,$4,'avaliacao',$5,$6) RETURNING id`,
      [fisio.clinica_id, nome, telefone || null, fisio.id, obs || null, conta.id]);
    pacienteId = novo.rows[0].id;
  }

  const n = Math.min(Math.max(Number(semanas) || 1, 1), 12);
  const datas = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(data + 'T12:00:00');
    d.setDate(d.getDate() + i * 7);
    datas.push(d.toISOString().slice(0, 10));
  }

  const codigo = gerarCodigo();
  const criadas = [], conflitos = [];
  for (let i = 0; i < datas.length; i++) {
    const dt = datas[i];
    if (await choqueNaAgenda({ fisioId: fisio.id, data: dt, hora, duracao: '50 min', todasClinicas: true })) {
      conflitos.push(dt); continue;
    }
    await pool.query(
      `INSERT INTO sessoes (clinica_id, paciente_id, fisio_id, tipo, data, hora, status, obs, reserva)
       VALUES ($1,$2,$3,$4,$5::date,$6,'agendada',$7,$8)`,
      [fisio.clinica_id, pacienteId, fisio.id,
       i === 0 ? 'Avaliação inicial' : 'Sessão de tratamento', dt, hora,
       'Agendado pelo site' + (obs ? ' · ' + obs.slice(0, 140) : ''), codigo]);
    criadas.push(dt);
  }
  if (!criadas.length) return res.status(409).json({ erro: 'Os horários escolhidos acabaram de ser ocupados. Escolha outro.' });
  await notificar({
    cid: fisio.clinica_id, fisioId: fisio.id, tipo: 'agenda',
    titulo: 'Novo agendamento pelo site',
    texto: `${nome} marcou ${criadas.map(d => d.split('-').reverse().join('/')).join(', ')} às ${hora}` +
      (criadas.length > 1 ? ` (${criadas.length} sessões)` : '') + ` com ${fisio.nome}.`,
    link: '/app/agenda.html',
  });
  res.json({ codigo, hora, criadas, conflitos, fisio_nome: fisio.nome });
});

// consulta reserva pelo código (para remarcar/cancelar)
app.get('/api/public/reserva/:codigo', async (req, res) => {
  const r = await pool.query(`
    SELECT s.id, to_char(s.data, 'YYYY-MM-DD') AS data, s.hora, s.tipo, f.nome AS fisio_nome, f.id AS fisio_id
    FROM sessoes s JOIN fisios f ON f.id = s.fisio_id
    WHERE s.reserva = $1 AND s.status = 'agendada' AND s.data >= CURRENT_DATE
    ORDER BY s.data, s.hora`, [req.params.codigo.toUpperCase()]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Nenhum agendamento futuro com este código' });
  res.json(r.rows.map(s => ({ ...s, hora: s.hora.slice(0, 5) })));
});

// remarca uma sessão da reserva
app.post('/api/public/reserva/:codigo/remarcar', async (req, res) => {
  const { sessao_id, data, hora } = req.body || {};
  if (!sessao_id || !data || !hora) return res.status(400).json({ erro: 'Informe a sessão e o novo horário' });
  if (data < new Date().toISOString().slice(0, 10)) return res.status(400).json({ erro: 'Escolha uma data futura' });
  const s = await pool.query(
    `SELECT id, fisio_id, duracao FROM sessoes WHERE id=$1 AND reserva=$2 AND status='agendada'`,
    [sessao_id, req.params.codigo.toUpperCase()]);
  if (!s.rowCount) return res.status(404).json({ erro: 'Sessão não encontrada para este código' });
  if (await choqueNaAgenda({ fisioId: s.rows[0].fisio_id, data, hora, duracao: s.rows[0].duracao, ignorar: sessao_id, todasClinicas: true }))
    return res.status(409).json({ erro: 'Este horário acabou de ser ocupado. Escolha outro.' });
  await pool.query(`UPDATE sessoes SET data=$2::date, hora=$3 WHERE id=$1`, [sessao_id, data, hora]);
  const dono = (await pool.query(
    `SELECT s.clinica_id, s.fisio_id, p.nome FROM sessoes s LEFT JOIN pacientes p ON p.id = s.paciente_id WHERE s.id=$1`,
    [sessao_id])).rows[0];
  if (dono) await notificar({
    cid: dono.clinica_id, fisioId: dono.fisio_id, tipo: 'agenda',
    titulo: 'Paciente remarcou pelo site',
    texto: `${dono.nome || 'Um paciente'} passou a sessão para ${data.split('-').reverse().join('/')} às ${hora}.`,
    link: '/app/agenda.html',
  });
  res.json({ ok: true, data, hora });
});

// cancela uma sessão da reserva
app.post('/api/public/reserva/:codigo/cancelar', async (req, res) => {
  const { sessao_id } = req.body || {};
  const r = await pool.query(
    `UPDATE sessoes SET status='cancelada' WHERE id=$1 AND reserva=$2 AND status='agendada'
     RETURNING id, clinica_id, fisio_id, to_char(data, 'DD/MM') AS dia, hora, paciente_id`,
    [sessao_id, req.params.codigo.toUpperCase()]);
  if (!r.rowCount) return res.status(404).json({ erro: 'Sessão não encontrada para este código' });
  const s = r.rows[0];
  const pac = s.paciente_id && (await pool.query('SELECT nome FROM pacientes WHERE id=$1', [s.paciente_id])).rows[0];
  await notificar({
    cid: s.clinica_id, fisioId: s.fisio_id, tipo: 'cancelamento',
    titulo: 'Paciente cancelou pelo site',
    texto: `${(pac && pac.nome) || 'Um paciente'} cancelou a sessão de ${s.dia} às ${s.hora.slice(0, 5)}. O horário está livre de novo.`,
    link: '/app/agenda.html',
  });
  res.json({ ok: true });
});

// lead direto para um profissional
app.post('/api/public/leads-profissional', async (req, res) => {
  const { fisio_id, nome, telefone, obs } = req.body || {};
  if (!fisio_id || !nome) return res.status(400).json({ erro: 'Informe seu nome' });
  const f = await acharFisioPublico(fisio_id);
  if (!f) return res.status(404).json({ erro: 'Profissional não encontrado' });
  await pool.query(
    `INSERT INTO leads (clinica_id, nome, telefone, origem, interesse, obs, fisio_id)
     VALUES ($1,$2,$3,'Site PerFisio',$4,$5,$6)`,
    [f.clinica_id, nome, telefone || null, 'Avaliação fisioterapêutica', obs || null, f.id]);
  await notificar({
    cid: f.clinica_id, fisioId: f.id, tipo: 'lead',
    titulo: 'Novo contato pelo seu perfil',
    texto: `${nome} pediu uma avaliação${telefone ? ` · ${telefone}` : ''}.`,
    link: '/app/crm.html',
  });
  res.json({ ok: true });
});

app.get('/api/public/perfis', async (req, res) => {
  const r = await pool.query(
    `SELECT id, nome, endereco, perfil FROM clinicas WHERE (perfil->>'visivel')::boolean IS TRUE AND ativa ORDER BY criado_em DESC LIMIT 24`);
  res.json(r.rows);
});
app.post('/api/public/leads', async (req, res) => {
  const { clinica_id, nome, telefone, interesse, obs } = req.body || {};
  if (!clinica_id || !nome) return res.status(400).json({ erro: 'Informe seu nome' });
  const ok = await pool.query('SELECT 1 FROM clinicas WHERE id=$1 AND ativa', [clinica_id]);
  if (!ok.rowCount) return res.status(404).json({ erro: 'Clínica não encontrada' });
  await pool.query(
    'INSERT INTO leads (clinica_id,nome,telefone,origem,interesse,obs) VALUES ($1,$2,$3,$4,$5,$6)',
    [clinica_id, nome, telefone, 'Site PerFisio', interesse, obs]);
  await notificar({
    cid: clinica_id, tipo: 'lead',
    titulo: 'Novo contato pelo site da clínica',
    texto: `${nome}${interesse ? ` · ${interesse}` : ''}${telefone ? ` · ${telefone}` : ''}`,
    link: '/app/crm.html',
  });
  res.json({ ok: true });
});

/* ---------- ESTÁTICO ---------- */
const ROOT = path.join(__dirname, '..');

/* ---- SITE (www) x SISTEMA (app) ----
   www.perfisio.com.br  → páginas públicas (home, planos, perfis, clínicas)
   app.perfisio.com.br  → login, painel da clínica e superadmin
   Como os links entre as páginas continuam relativos, é aqui que cada host manda
   o visitante para o lugar certo. Sem SITE_HOST definido nada disso roda. */
const ehDoSistema = p => p === '/login.html' || p === '/login' || p === '/verificar-email.html'
  || p === '/cadastro' || p === '/cadastro.html' // o cadastro cria a sessão: mora junto com o app
  || p.startsWith('/app/') || p.startsWith('/admin');
const passaDireto = p => p.startsWith('/api/') || p.startsWith('/assets/') || p.startsWith('/.well-known');

if (HOST_SITE) {
  app.use((req, res, next) => {
    const h = soHost(req.headers.host);
    if (passaDireto(req.path)) return next();
    const destino = alvo => res.redirect(301, `https://${alvo}${req.originalUrl}`);

    if (h === HOST_APEX) return destino(HOST_SITE);            // perfisio.com.br → www
    if (h === HOST_SITE) return ehDoSistema(req.path) ? destino(HOST_APP) : next();
    if (h === HOST_APP) {
      if (req.path === '/') return res.redirect(302, '/login.html');  // o app abre no login
      return ehDoSistema(req.path) ? next() : destino(HOST_SITE);
    }
    // domínio próprio de clínica: login e painel ficam sempre no app
    if (ehDoSistema(req.path) && !hostDoSistema(h)) return destino(HOST_APP);
    next();
  });
}

/* No domínio próprio de uma clínica, a raiz é a página dela — não o diretório do PerFisio.
   Os demais caminhos (assets, fisio.html, login, app/) continuam funcionando normalmente. */
app.use(async (req, res, next) => {
  if (req.path !== '/' || hostDoSistema(req.headers.host)) return next();
  try {
    const id = await clinicaDoHost(req.headers.host);
    if (id) return res.sendFile(path.join(ROOT, 'clinica.html'));
  } catch (e) { console.error('erro no roteamento por domínio', e); }
  next();
});

/* ---- URLs amigáveis + SEO ----
   /fisioterapeutas-em-{cidade}  · listagem da cidade
   /fisioterapeuta/{slug}        · perfil do profissional
   /clinica/{slug}               · página da clínica
   As páginas continuam sendo renderizadas no navegador; aqui injetamos title,
   description, canonical, Open Graph e JSON-LD no HTML antes de servir. */
const fsp = require('node:fs/promises');
const HOST_CANONICO = HOST_SITE || HOST_APP;
const paginasCache = new Map();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// cacheia o HTML, mas relê quando o arquivo muda (evita reiniciar em dev)
async function lerPagina(arq) {
  const caminho = path.join(ROOT, arq);
  const { mtimeMs } = await fsp.stat(caminho);
  const guardado = paginasCache.get(arq);
  if (guardado && guardado.mtimeMs === mtimeMs) return guardado.html;
  const html = await fsp.readFile(caminho, 'utf8');
  paginasCache.set(arq, { mtimeMs, html });
  return html;
}
const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// preço mostrado nas páginas públicas: valor da consulta do profissional; texto antigo como reserva
const reaisBR = v => 'R$ ' + Number(v).toLocaleString('pt-BR',
  { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const precoExibido = f => (f.valor_consulta != null && f.valor_consulta !== ''
  ? `${reaisBR(f.valor_consulta)} por consulta` : (f.preco || ''));

// endereço do perfil pensado para SEO local: /fisioterapeuta-{cidade}/{username}
// (sem cidade cadastrada, fica /fisioterapeuta/{username})
const caminhoPerfil = f => {
  const c = slugificar(f && f.cidade);
  return c ? `/fisioterapeuta-${c}/${f.slug}` : `/fisioterapeuta/${f.slug}`;
};
const cidadeTitulo = c => String(c || '').trim().replace(/\s*\/\s*/, ' - '); // "Caruaru/PE" → "Caruaru - PE"

const resumir = (t, n = 155) => {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  return s.length <= n ? s : s.slice(0, n - 1).replace(/\s\S*$/, '') + '…';
};

async function servirSeo(res, arq, seo) {
  const html = await lerPagina(arq);
  const jsonld = seo.jsonld
    ? `<script type="application/ld+json">${JSON.stringify(seo.jsonld).replace(/</g, '\\u003c')}</script>` : '';
  const dados = seo.dados
    ? `<script>window.__PF = ${JSON.stringify(seo.dados).replace(/</g, '\\u003c')};</script>` : '';
  const tags = `
  <meta name="description" content="${esc(seo.descricao)}">
  <link rel="canonical" href="${esc(seo.url)}">
  <meta property="og:type" content="${seo.tipo || 'website'}">
  <meta property="og:site_name" content="PerFisio">
  <meta property="og:locale" content="pt_BR">
  <meta property="og:title" content="${esc(seo.titulo)}">
  <meta property="og:description" content="${esc(seo.descricao)}">
  <meta property="og:url" content="${esc(seo.url)}">
  ${seo.imagem ? `<meta property="og:image" content="${esc(seo.imagem)}">` : ''}
  <meta name="twitter:card" content="summary_large_image">
  ${jsonld}${dados}
`;
  // página montada na hora (title, canonical, dados): o navegador revalida sempre
  res.setHeader('Cache-Control', 'no-cache');
  res.type('html').send(html
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(seo.titulo)}</title>`)
    .replace('</head>', tags + '</head>'));
}

const urlPublica = (req, caminho) => `https://${HOST_CANONICO}${caminho}`;

async function cidadesPublicas() {
  const r = await pool.query(`
    SELECT f.cidade, count(*)::int AS n FROM fisios f JOIN clinicas c ON c.id = f.clinica_id
    WHERE f.publico AND f.ativo AND c.ativa AND coalesce(f.cidade, '') <> ''
    GROUP BY f.cidade ORDER BY n DESC, f.cidade`);
  return r.rows.map(x => ({ cidade: x.cidade, slug: slugificar(x.cidade), total: x.n }));
}

/* ---- perfis.io: link curto do profissional ----
   perfis.io/{slug} abre o perfil resumido com a agenda compacta.
   O canonical aponta para o perfil completo, para não competir no Google. */
app.use(async (req, res, next) => {
  if (!ehHostCurto(req.headers.host)) return next();
  if (passaDireto(req.path)) return next();
  const destinoSite = `https://${HOST_CANONICO}`;
  if (req.path === '/') return res.redirect(302, destinoSite);
  const slug = decodeURIComponent(req.path.slice(1).replace(/\/$/, ''));
  if (!/^[a-z0-9-]{2,70}$/.test(slug)) return res.redirect(302, destinoSite);
  try {
    const r = await pool.query(`
      SELECT f.id, f.slug, f.nome, f.esp, f.bio, f.cidade, f.bairro, f.preco, f.valor_consulta, (f.foto IS NOT NULL) AS tem_foto
      FROM fisios f JOIN clinicas c ON c.id = f.clinica_id
      WHERE f.slug = $1 AND f.publico AND f.ativo AND c.ativa`, [slug]);
    if (!r.rowCount) {
      const novo = await slugAtualPorApelido(slug); // username trocado → 301 para o atual
      return novo ? res.redirect(301, `/${novo}`) : res.redirect(302, destinoSite);
    }
    const f = r.rows[0];
    const onde = [f.bairro, f.cidade].filter(Boolean).join(', ');
    return await servirSeo(res, 'perfil-curto.html', {
      titulo: `${f.nome} — agende sua sessão | PerFisio`,
      descricao: resumir(f.bio || `Agende online com ${f.nome}${onde ? ', ' + onde : ''}. ${precoExibido(f)}`),
      url: `https://${HOST_CANONICO}${caminhoPerfil(f)}`, // canonical = perfil completo
      tipo: 'profile',
      imagem: f.tem_foto ? `https://${HOST_CANONICO}/api/public/fisio-foto/${f.id}` : null,
      dados: { slug: f.slug, curto: true },
    });
  } catch (e) { next(e); }
});

// home e planos também ganham title/description/canonical de verdade
app.get('/', async (req, res, next) => {
  try {
    await servirSeo(res, 'index.html', {
      titulo: 'PerFisio — encontre fisioterapeutas perto de você e agende online',
      descricao: 'Diretório de fisioterapeutas com CREFITO verificado: veja especialidade, preço, distância e agende online. Para clínicas, um CRM completo por R$ 40 por profissional/mês.',
      url: urlPublica(req, '/'),
      jsonld: {
        '@context': 'https://schema.org', '@type': 'WebSite', name: 'PerFisio',
        url: urlPublica(req, '/'), inLanguage: 'pt-BR',
      },
    });
  } catch (e) { next(e); }
});

app.get('/planos.html', async (req, res, next) => {
  try {
    await servirSeo(res, 'planos.html', {
      titulo: 'Planos e preços — R$ 40 por profissional/mês | PerFisio',
      descricao: 'Comece grátis até 10 consultas por mês. Depois, R$ 40 por fisioterapeuta: agenda, prontuário eletrônico, CRM, financeiro e perfil no diretório. Sem fidelidade.',
      url: urlPublica(req, '/planos.html'),
    });
  } catch (e) { next(e); }
});

/* ---------- CONTEÚDO DO SITE (landing do profissional + blog) ----------
   Slugs iguais aos do site antigo em WordPress, para não perder o que já ranqueia. */
const POSTS = [
  {
    slug: 'como-criar-site-para-fisioterapeuta',
    titulo: 'Como criar um site para fisioterapeuta em poucos minutos',
    descricao: 'O passo a passo, com prints da plataforma: o que ter em mãos, como publicar a página com CREFITO, cidade e agenda online, e o que fazer na primeira semana para o link começar a trazer paciente.',
    data: '2026-10-01', capa: '/assets/img/blog/capa-criar-site.jpg',
  },
  {
    slug: 'o-que-nao-pode-faltar-no-site-do-fisioterapeuta',
    titulo: 'O que não pode faltar no site de um fisioterapeuta',
    descricao: 'Checklist de oito itens que o paciente procura antes de marcar — CREFITO visível, especialidade em palavras de paciente, região, preço, agendamento, pacotes, foto e avaliações — e o que fazer com cada um.',
    data: '2026-10-01', capa: '/assets/img/blog/capa-checklist.jpg',
  },
  {
    slug: 'como-aparecer-no-google-como-fisioterapeuta',
    titulo: 'Como aparecer no Google como fisioterapeuta na sua cidade',
    descricao: 'O que a busca local precisa encontrar: página com endereço próprio e cidade, texto do jeito que o paciente fala, listagem da cidade, perfil no Google Empresas e avaliações de verdade.',
    data: '2026-10-01', capa: '/assets/img/blog/capa-google.jpg',
  },
  {
    slug: 'porque-eu-criei-o-perfisio',
    titulo: 'Porque eu criei o Perfisio, site para Fisioterapeutas',
    descricao: 'A história por trás do PerFisio: o que eu vi trabalhando com fisioterapeutas, por que quase todos precisavam da mesma coisa e como a distância afasta paciente e profissional.',
    data: '2024-07-09', capa: '/assets/img/blog/post03.jpg',
  },
  {
    slug: 'fisioterapeuta-precisa-de-site',
    titulo: 'Você é fisioterapeuta e precisa de um site profissional?',
    descricao: 'Sete motivos para ter presença online como fisioterapeuta — visibilidade, credibilidade, agendamento e SEO — e por que um site tradicional quase nunca é a melhor resposta.',
    data: '2024-07-09', capa: '/assets/img/blog/post02.jpg',
  },
  {
    slug: 'queremos-conectar-pacientes-e-profissionais',
    titulo: 'Queremos conectar pacientes e profissionais',
    descricao: 'A distância entre o paciente e o fisioterapeuta muitas vezes inviabiliza o atendimento. O PerFisio nasceu para ser a ponte entre os dois.',
    data: '2024-07-09', capa: '/assets/img/blog/post01.jpg',
  },
];

/* o WordPress usava barra no fim; manda pra URL canônica sem barra
   (senão os links relativos da página quebram e o Google vê duas URLs) */
const ROTAS_CONTEUDO = new Set(['/site-para-fisioterapeutas', '/blog', '/loja', '/fale-com-a-mari', '/cursos', '/vagas', '/clinicas', ...POSTS.map(p => `/blog/${p.slug}`)]);
app.get(/^\/[a-z0-9-]+(\/[a-z0-9-]+)?\/$/, (req, res, next) => {
  const semBarra = req.path.slice(0, -1);
  // as páginas de produto são dinâmicas: /loja/{slug}/ também vai para a URL sem barra
  const conhecida = ROTAS_CONTEUDO.has(semBarra) || semBarra.startsWith('/loja/')
    || semBarra.startsWith('/curso/') || semBarra.startsWith('/inscricao/')
    || semBarra.startsWith('/vaga/') || semBarra.startsWith('/candidatura/')
    || semBarra.startsWith('/clinicas/') || semBarra.startsWith('/fale-com/');
  return conhecida ? res.redirect(301, semBarra) : next();
});

/* ---------- CURSOS ---------- */
app.get('/cursos', async (req, res, next) => {
  try {
    await servirSeo(res, 'cursos.html', {
      titulo: 'Conhecimento em movimento — cursos e workshops de fisioterapia | PerFisio',
      descricao: 'Cursos, workshops e turmas práticas criados por clínicas e fisioterapeutas do PerFisio. '
        + 'Veja as datas, as vagas e garanta a sua online.',
      url: urlPublica(req, '/cursos'),
      jsonld: {
        '@context': 'https://schema.org', '@type': 'CollectionPage', inLanguage: 'pt-BR',
        name: 'Conhecimento em movimento', url: urlPublica(req, '/cursos'),
      },
    });
  } catch (e) { next(e); }
});

app.get('/curso/:slug', async (req, res, next) => {
  try {
    const r = await pool.query(`
      SELECT ${CURSO_COLS}, cl.nome AS clinica_nome, f.nome AS fisio_nome, ${ENCONTRO_JSON} AS encontros
      FROM cursos c JOIN clinicas cl ON cl.id = c.clinica_id LEFT JOIN fisios f ON f.id = c.fisio_id
      WHERE c.slug = $1 AND ${CURSO_PUBLICO}`, [req.params.slug]);
    if (!r.rowCount) return next();
    const curso = r.rows[0];
    const url = urlPublica(req, `/curso/${curso.slug}`);
    const comeca = (curso.encontros[0] || {}).data || null;
    await servirSeo(res, 'curso.html', {
      titulo: `${curso.titulo} — ${curso.clinica_nome} | PerFisio`,
      descricao: resumir(curso.resumo || curso.descricao
        || `${curso.titulo}, com ${curso.clinica_nome}${curso.cidade ? ' em ' + cidadeTitulo(curso.cidade) : ''}.`),
      url, tipo: 'article',
      dados: { curso },
      jsonld: {
        '@context': 'https://schema.org', '@type': 'Course', name: curso.titulo,
        description: resumir(curso.resumo || curso.descricao || curso.titulo, 300),
        provider: { '@type': 'Organization', name: curso.clinica_nome },
        ...(comeca ? {
          hasCourseInstance: {
            '@type': 'CourseInstance',
            courseMode: curso.modalidade === 'online' ? 'Online' : 'Onsite',
            startDate: comeca,
            ...(curso.local || curso.cidade ? { location: [curso.local, cidadeTitulo(curso.cidade)].filter(Boolean).join(' — ') } : {}),
          },
        } : {}),
        ...(curso.preco ? {
          offers: { '@type': 'Offer', price: curso.preco, priceCurrency: 'BRL', url, category: 'Paid' },
        } : {}),
      },
    });
  } catch (e) { next(e); }
});

/* ---------- VAGAS ---------- */
// o Google Empregos lê JobPosting; os nomes dos vínculos daqui viram os de lá
const EMPREGO_SCHEMA = {
  clt: 'FULL_TIME', pj: 'CONTRACTOR', freela: 'CONTRACTOR', plantao: 'PER_DIEM',
  estagio: 'INTERN', temporario: 'TEMPORARY', voluntario: 'VOLUNTEER',
};
const PERIODO_SCHEMA = { hora: 'HOUR', plantao: 'DAY', dia: 'DAY', mes: 'MONTH', atendimento: 'HOUR' };

app.get('/vagas', async (req, res, next) => {
  try {
    await servirSeo(res, 'vagas.html', {
      titulo: 'Vagas para fisioterapeutas — emprego, plantão e freela | PerFisio',
      descricao: 'Vagas de fisioterapia publicadas por clínicas, hospitais e home cares: CLT, PJ, plantão, '
        + 'freela e estágio. Candidate-se em um minuto, sem currículo em PDF.',
      url: urlPublica(req, '/vagas'),
      jsonld: {
        '@context': 'https://schema.org', '@type': 'CollectionPage', inLanguage: 'pt-BR',
        name: 'Vagas para fisioterapeutas', url: urlPublica(req, '/vagas'),
      },
    });
  } catch (e) { next(e); }
});

app.get('/vaga/:slug', async (req, res, next) => {
  try {
    const r = await pool.query(`
      SELECT ${VAGA_COLS}, cl.nome AS clinica_nome
      FROM vagas v JOIN clinicas cl ON cl.id = v.clinica_id
      WHERE v.slug = $1 AND ${VAGA_PUBLICA}`, [req.params.slug]);
    if (!r.rowCount) return next();
    const vaga = r.rows[0];
    const url = urlPublica(req, `/vaga/${vaga.slug}`);
    const quem = vaga.empresa || vaga.clinica_nome;
    const onde = vaga.cidade ? cidadeTitulo(vaga.cidade) : null;
    const [municipio, uf] = String(vaga.cidade || '').split('/');
    const salario = !vaga.salario_combinar && (vaga.salario_min || vaga.salario_max);
    await servirSeo(res, 'vaga.html', {
      titulo: `${vaga.titulo}${onde ? ' — ' + onde : ''} | Vagas PerFisio`,
      descricao: resumir(vaga.resumo || vaga.descricao
        || `${vaga.titulo} em ${quem}${onde ? ', ' + onde : ''}. Candidate-se pelo PerFisio.`),
      url, tipo: 'article',
      dados: { vaga },
      jsonld: {
        '@context': 'https://schema.org', '@type': 'JobPosting',
        title: vaga.titulo,
        description: resumir([vaga.resumo, vaga.descricao, vaga.requisitos].filter(Boolean).join(' '), 1200),
        datePosted: new Date(vaga.criado_em).toISOString().slice(0, 10),
        ...(vaga.expira_em ? { validThrough: vaga.expira_em } : {}),
        employmentType: EMPREGO_SCHEMA[vaga.tipo] || 'OTHER',
        hiringOrganization: { '@type': 'Organization', name: quem },
        directApply: true,
        ...(vaga.modalidade === 'online' ? { jobLocationType: 'TELECOMMUTE' } : {}),
        ...(municipio ? {
          jobLocation: {
            '@type': 'Place',
            address: {
              '@type': 'PostalAddress', addressLocality: municipio,
              ...(uf ? { addressRegion: uf } : {}), addressCountry: 'BR',
            },
          },
        } : {}),
        ...(salario ? {
          baseSalary: {
            '@type': 'MonetaryAmount', currency: 'BRL',
            value: {
              '@type': 'QuantitativeValue',
              ...(vaga.salario_min && vaga.salario_max && vaga.salario_min !== vaga.salario_max
                ? { minValue: vaga.salario_min, maxValue: vaga.salario_max }
                : { value: vaga.salario_min || vaga.salario_max }),
              unitText: PERIODO_SCHEMA[vaga.salario_periodo] || 'MONTH',
            },
          },
        } : {}),
      },
    });
  } catch (e) { next(e); }
});

// acompanhamento do candidato, aberto pelo código (sem senha)
app.get('/candidatura/:codigo', async (req, res, next) => {
  try {
    res.setHeader('X-Robots-Tag', 'noindex'); // é a página de uma pessoa, não vai para o índice
    await servirSeo(res, 'candidatura.html', {
      titulo: 'Sua candidatura — PerFisio',
      descricao: 'Acompanhe a situação da sua candidatura.',
      url: urlPublica(req, `/candidatura/${req.params.codigo}`),
      dados: { codigo: String(req.params.codigo || '').trim() },
    });
  } catch (e) { next(e); }
});

// página do aluno, aberta pelo código da inscrição (sem senha)
app.get('/inscricao/:codigo', async (req, res, next) => {
  try {
    res.setHeader('X-Robots-Tag', 'noindex'); // é a página de uma pessoa, não vai para o índice
    await servirSeo(res, 'inscricao.html', {
      titulo: 'Sua inscrição — PerFisio',
      descricao: 'Acompanhe sua inscrição, veja as datas e confirme presença em cada encontro.',
      url: urlPublica(req, `/inscricao/${req.params.codigo}`),
      dados: { codigo: String(req.params.codigo || '').trim() },
    });
  } catch (e) { next(e); }
});

/* ---------- CLÍNICAS DO MAPA ---------- */
app.get('/clinicas', async (req, res, next) => {
  try {
    if (!MAPA_INDEXAVEL) res.setHeader('X-Robots-Tag', 'noindex, follow');
    await servirSeo(res, 'clinicas.html', {
      titulo: 'Clínicas de fisioterapia do Brasil — encontre a sua e assuma a ficha | PerFisio',
      descricao: 'Levantamos as clínicas de fisioterapia, estúdios de pilates e fisioterapeutas do Brasil. '
        + 'Ache a sua, confira os dados e assuma a ficha para começar a usar o PerFisio.',
      url: urlPublica(req, '/clinicas'),
      jsonld: {
        '@context': 'https://schema.org', '@type': 'CollectionPage', inLanguage: 'pt-BR',
        name: 'Clínicas de fisioterapia do Brasil', url: urlPublica(req, '/clinicas'),
      },
    });
  } catch (e) { next(e); }
});

app.get('/clinicas/:slug', async (req, res, next) => {
  try {
    const r = await pool.query(
      `SELECT ${MAPA_COLS} FROM clinicas_mapa m WHERE m.slug = $1 AND m.status <> 'oculta'`, [req.params.slug]);
    if (!r.rowCount) return next();
    const c = r.rows[0];
    if (!MAPA_INDEXAVEL) res.setHeader('X-Robots-Tag', 'noindex, follow');
    const onde = c.cidade ? cidadeTitulo(c.cidade) : 'Brasil';
    await servirSeo(res, 'clinica-mapa.html', {
      titulo: `${c.nome} — ${onde} | PerFisio`,
      descricao: `${c.nome}${c.categoria ? ', ' + c.categoria.toLowerCase() : ''} em ${onde}. `
        + 'É a sua clínica? Assuma a ficha e comece a usar o PerFisio.',
      url: urlPublica(req, `/clinicas/${c.slug}`), tipo: 'profile',
      dados: { clinica: c },
    });
  } catch (e) { next(e); }
});

/* ---------- PÁGINAS DE APRESENTAÇÃO ----------
   Uma página por pessoa: /fale-com/<slug>. A foto e o vídeo podem vir do
   cadastro (superadmin) ou de arquivos na pasta com o nome do slug — assim dá
   para só soltar o arquivo em assets/img/<slug>.jpg e pronto. */
// vídeo público usado como prévia (TED — "How to Speak So That People Want to
// Listen"): entra só enquanto a pessoa não tiver o vídeo dela, e a página avisa
const VIDEO_EXEMPLO = 'eIho2S0ZahI';
const midiaCache = {};
function midiaDe(ap) {
  const cache = midiaCache[ap.slug];
  if (cache && Date.now() - cache.quando < 30000) return cache.valor;
  const existe = arq => { try { return require('node:fs').existsSync(path.join(ROOT, arq)); } catch (e) { return false; } };
  const achar = (base, extensoes) => extensoes.map(e => `${base}.${e}`).find(existe) || null;
  const valor = {
    foto: ap.foto_url || achar(`assets/img/${ap.slug}`, ['jpg', 'jpeg', 'png', 'webp']),
    video: achar(`assets/video/${ap.slug}`, ['mp4', 'webm']),
    poster: achar(`assets/img/${ap.slug}-poster`, ['jpg', 'jpeg', 'png', 'webp']),
    youtube: ap.video_youtube || VIDEO_EXEMPLO,
    youtubeExemplo: !ap.video_youtube,
  };
  midiaCache[ap.slug] = { quando: Date.now(), valor };
  return valor;
}

async function servirApresentacao(req, res, next, ap, caminho) {
  if (!ap) return next();
  const url = urlPublica(req, caminho);
  const ele = ap.artigo === 'o' ? 'ele' : 'ela';
  const quem = `${ap.artigo} ${ap.nome}`;
  const papel = ap.papel || (ap.fisioterapeuta ? 'fisioterapeuta' : 'do time do PerFisio');
  await servirSeo(res, 'apresentacao.html', {
    titulo: `Converse com ${quem} — ${ap.fisioterapeuta
      ? `${ap.artigo === 'o' ? 'um fisioterapeuta' : 'uma fisioterapeuta'} mostra o PerFisio`
      : 'uma apresentação ao vivo do PerFisio'}`,
    descricao: `${ap.duracao} minutos por vídeo, sem compromisso: ${quem} abre o sistema com o seu caso na `
      + `frente e mostra como o PerFisio organiza a agenda, o prontuário e a captação de pacientes. `
      + `Escolha o horário na agenda d${ele}.`,
    url, tipo: 'profile',
    dados: {
      apresentador: {
        slug: ap.slug, nome: ap.nome, artigo: ap.artigo, papel, fisioterapeuta: ap.fisioterapeuta,
        chamada: ap.chamada, lead: ap.lead, frase: ap.frase,
        duracao: ap.duracao, whatsapp: ap.whatsapp,
      },
      midia: midiaDe(ap),
    },
    jsonld: {
      '@context': 'https://schema.org', '@type': 'WebPage', inLanguage: 'pt-BR',
      name: `Converse com ${quem} sobre o PerFisio`, url,
      about: { '@type': 'SoftwareApplication', name: 'PerFisio', applicationCategory: 'BusinessApplication' },
    },
  });
}

app.get('/fale-com/:slug', async (req, res, next) => {
  try {
    const ap = await apresentadorPorSlug(req.params.slug);
    await servirApresentacao(req, res, next, ap, `/fale-com/${req.params.slug}`);
  } catch (e) { next(e); }
});

// o endereço antigo continua sendo o da primeira pessoa (nada de link quebrado)
app.get('/fale-com-a-mari', async (req, res, next) => {
  try {
    const ap = await apresentadorPadrao();
    await servirApresentacao(req, res, next, ap, '/fale-com-a-mari');
  } catch (e) { next(e); }
});

// painel de quem apresenta: link privado, fora do índice
app.get('/meus-resultados/:chave', async (req, res, next) => {
  try {
    res.setHeader('X-Robots-Tag', 'noindex');
    await servirSeo(res, 'meus-resultados.html', {
      titulo: 'Seus resultados — PerFisio',
      descricao: 'Conversas marcadas, clínicas indicadas e comissões.',
      url: urlPublica(req, `/meus-resultados/${req.params.chave}`),
      dados: { chave: String(req.params.chave || '').trim() },
    });
  } catch (e) { next(e); }
});

/* ---------- LOJA ---------- */
app.get('/loja', async (req, res, next) => {
  try {
    await servirSeo(res, 'loja.html', {
      titulo: 'Loja do PerFisio — equipamento e material para fisioterapia',
      descricao: `Eletroterapia, pilates, terapia manual, avaliação e consumíveis para a sua clínica. `
        + `Fisioterapeutas que usam o PerFisio têm ${LOJA.desconto}% de desconto em todo o pedido.`,
      url: urlPublica(req, '/loja'),
      jsonld: {
        '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'Loja do PerFisio',
        url: urlPublica(req, '/loja'), inLanguage: 'pt-BR',
      },
    });
  } catch (e) { next(e); }
});

app.get('/loja/:slug', async (req, res, next) => {
  try {
    const r = await pool.query(`SELECT ${PRODUTO_COLS} FROM produtos WHERE slug=$1 AND ativo`, [req.params.slug]);
    if (!r.rowCount) return next();
    const p = r.rows[0];
    const outros = await pool.query(
      `SELECT ${PRODUTO_COLS} FROM produtos WHERE ativo AND categoria=$1 AND id <> $2
       ORDER BY destaque DESC, nome LIMIT 4`, [p.categoria, p.id]);
    const url = urlPublica(req, `/loja/${p.slug}`);
    await servirSeo(res, 'produto.html', {
      titulo: `${p.nome}${p.marca ? ' · ' + p.marca : ''} — Loja do PerFisio`,
      descricao: resumir(p.resumo || p.descricao || p.nome),
      url, tipo: 'product',
      jsonld: {
        '@context': 'https://schema.org', '@type': 'Product', name: p.nome,
        description: resumir(p.resumo || p.descricao || p.nome, 300),
        category: p.categoria, ...(p.marca ? { brand: { '@type': 'Brand', name: p.marca } } : {}),
        offers: {
          '@type': 'Offer', url, price: p.preco, priceCurrency: 'BRL',
          availability: p.estoque > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        },
      },
      dados: { loja: LOJA, produto: p, relacionados: outros.rows },
    });
  } catch (e) { next(e); }
});

app.get('/site-para-fisioterapeutas', async (req, res, next) => {
  try {
    await servirSeo(res, 'site-para-fisioterapeutas.html', {
      titulo: 'Site para fisioterapeutas — crie seu perfil profissional | PerFisio',
      descricao: 'Crie seu perfil de fisioterapeuta em poucos minutos: currículo, especialidades, álbum de fotos, avaliações, agenda online e link curto para divulgar. De graça.',
      url: urlPublica(req, '/site-para-fisioterapeutas'),
    });
  } catch (e) { next(e); }
});

app.get('/blog', async (req, res, next) => {
  try {
    await servirSeo(res, 'blog.html', {
      titulo: 'Blog — fisioterapia, presença online e pacientes | PerFisio',
      descricao: 'Por que criamos o PerFisio, o que aprendemos trabalhando com fisioterapeutas e como ser encontrado por quem precisa de você.',
      url: urlPublica(req, '/blog'),
      jsonld: {
        '@context': 'https://schema.org', '@type': 'Blog', name: 'Blog do PerFisio',
        url: urlPublica(req, '/blog'), inLanguage: 'pt-BR',
        blogPost: POSTS.map(p => ({
          '@type': 'BlogPosting', headline: p.titulo, datePublished: p.data,
          url: urlPublica(req, `/blog/${p.slug}`),
        })),
      },
    });
  } catch (e) { next(e); }
});

for (const post of POSTS) {
  // os artigos moram em /blog/{slug}; o endereço antigo (raiz, herdado do WordPress) leva 301 para lá
  app.get(`/${post.slug}`, (req, res) => res.redirect(301, `/blog/${post.slug}`));
  app.get(`/blog/${post.slug}`, async (req, res, next) => {
    try {
      await servirSeo(res, `${post.slug}.html`, {
        titulo: `${post.titulo} | PerFisio`,
        descricao: post.descricao,
        url: urlPublica(req, `/blog/${post.slug}`),
        tipo: 'article',
        imagem: urlPublica(req, post.capa),
        jsonld: {
          '@context': 'https://schema.org', '@type': 'BlogPosting',
          headline: post.titulo, description: post.descricao, image: urlPublica(req, post.capa),
          datePublished: post.data, dateModified: post.data, inLanguage: 'pt-BR',
          mainEntityOfPage: urlPublica(req, `/blog/${post.slug}`),
          publisher: { '@type': 'Organization', name: 'PerFisio', url: `https://${HOST_CANONICO}/` },
        },
      });
    } catch (e) { next(e); }
  });
}

// listagem por cidade — a página que queremos ranqueando no Google
app.get('/fisioterapeutas-em-:cidade', async (req, res, next) => {
  try {
    const alvo = slugificar(req.params.cidade);
    const cidade = (await cidadesPublicas()).find(c => c.slug === alvo);
    if (!cidade) return next();
    const nome = cidade.cidade;
    await servirSeo(res, 'cidade.html', {
      titulo: `Fisioterapeutas em ${nome} — agende online | PerFisio`,
      descricao: `${cidade.total} fisioterapeuta(s) em ${nome} com CREFITO verificado: especialidade, preço, região de atendimento e agendamento online direto pelo PerFisio.`,
      url: urlPublica(req, `/fisioterapeutas-em-${alvo}`),
      jsonld: {
        '@context': 'https://schema.org', '@type': 'CollectionPage',
        name: `Fisioterapeutas em ${nome}`, url: urlPublica(req, `/fisioterapeutas-em-${alvo}`),
        about: { '@type': 'Place', name: nome },
      },
    });
  } catch (e) { next(e); }
});

// perfil do profissional
async function servirPerfilFisio(req, res, next) {
  try {
    const r = await pool.query(`
      SELECT f.nome, f.esp, f.bio, f.cidade, f.bairro, f.preco, f.valor_consulta, f.especialidades, f.slug, f.id,
             (f.foto IS NOT NULL) AS tem_foto, c.nome AS clinica_nome
      FROM fisios f JOIN clinicas c ON c.id = f.clinica_id
      WHERE f.slug = $1 AND f.publico AND f.ativo AND c.ativa`, [req.params.slug]);
    if (!r.rowCount) {
      const novo = await slugAtualPorApelido(req.params.slug); // username trocado → 301 para o atual
      if (!novo) return next();
      const atual = (await pool.query('SELECT slug, cidade FROM fisios WHERE slug=$1', [novo])).rows[0];
      return res.redirect(301, caminhoPerfil(atual));
    }
    const f = r.rows[0];
    // endereço certo é /fisioterapeuta-{cidade}/{username}: o antigo /fisioterapeuta/{username},
    // cidade desatualizada ou barra no fim levam 301 para ele
    const canonico = caminhoPerfil(f);
    if (req.path !== canonico) {
      const q = req.originalUrl.split('?')[1];
      return res.redirect(301, canonico + (q ? '?' + q : ''));
    }
    const onde = cidadeTitulo(f.cidade) || f.bairro || '';
    await servirSeo(res, 'fisio.html', {
      titulo: onde ? `Fisioterapeuta em ${onde} — ${f.nome} | PerFisio` : `${f.nome} — Fisioterapeuta | PerFisio`,
      descricao: resumir(`${f.nome}, fisioterapeuta${f.esp ? ' de ' + f.esp : ''}${onde ? ' em ' + onde : ''}. `
        + (f.bio || `${precoExibido(f) ? precoExibido(f) + '. ' : ''}Agende sua sessão online pelo PerFisio.`)),
      url: urlPublica(req, canonico),
      tipo: 'profile',
      imagem: f.tem_foto ? urlPublica(req, `/api/public/fisio-foto/${f.id}`) : null,
      jsonld: {
        '@context': 'https://schema.org', '@type': 'Physician',
        name: f.nome, medicalSpecialty: 'Physiotherapy',
        url: urlPublica(req, canonico),
        ...(f.clinica_nome ? { worksFor: { '@type': 'Organization', name: f.clinica_nome } } : {}),
        ...(onde ? { address: { '@type': 'PostalAddress', addressLocality: f.cidade || onde } } : {}),
      },
    });
  } catch (e) { next(e); }
}
app.get('/fisioterapeuta-:cidade/:slug', servirPerfilFisio); // canônico
app.get('/fisioterapeuta/:slug', servirPerfilFisio);         // antigo → 301

// página da clínica
app.get('/clinica/:slug', async (req, res, next) => {
  try {
    const r = await pool.query(`
      SELECT c.id, c.nome, c.slug, c.endereco, c.telefone, c.horario, c.perfil,
             (SELECT count(*)::int FROM fisios f WHERE f.clinica_id = c.id AND f.publico AND f.ativo) AS equipe
      FROM clinicas c WHERE c.slug = $1 AND c.ativa`, [req.params.slug]);
    if (!r.rowCount) return next();
    const c = r.rows[0], perfil = c.perfil || {};
    await servirSeo(res, 'clinica.html', {
      titulo: `${c.nome} — Fisioterapia${c.endereco ? ' · ' + String(c.endereco).split('·').pop().trim() : ''} | PerFisio`,
      descricao: resumir(perfil.bio || `${c.nome}: ${c.equipe} fisioterapeuta(s), agendamento online e prontuário digital. ${c.endereco || ''}`),
      url: urlPublica(req, `/clinica/${c.slug}`),
      jsonld: {
        '@context': 'https://schema.org', '@type': 'MedicalClinic',
        name: c.nome, url: urlPublica(req, `/clinica/${c.slug}`),
        ...(c.telefone ? { telephone: c.telefone } : {}),
        ...(c.endereco ? { address: { '@type': 'PostalAddress', streetAddress: c.endereco } } : {}),
        ...(c.horario ? { openingHours: c.horario } : {}),
      },
    });
  } catch (e) { next(e); }
});

// URLs antigas com ?id= continuam funcionando, mas mandam 301 para a nova
const redirLegado = (tabela, prefixo) => async (req, res, next) => {
  const id = req.query.id;
  if (!id || !UUID.test(id)) return next();
  const r = await pool.query(`SELECT slug FROM ${tabela} WHERE id = $1`, [id]);
  if (!r.rowCount || !r.rows[0].slug) return next();
  res.redirect(301, `${prefixo}/${r.rows[0].slug}`);
};
// link antigo fisio.html?id= vai direto para o endereço com a cidade (um 301 só)
app.get('/fisio.html', async (req, res, next) => {
  const id = req.query.id;
  if (!id || !UUID.test(id)) return next();
  const r = await pool.query('SELECT slug, cidade FROM fisios WHERE id = $1', [id]);
  if (!r.rowCount || !r.rows[0].slug) return next();
  res.redirect(301, caminhoPerfil(r.rows[0]));
});
app.get('/clinica.html', redirLegado('clinicas', '/clinica'));

app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(
    // /app/ e /admin/ não são bloqueados aqui: saem do índice pelo X-Robots-Tag noindex,
    // que o Google só enxerga se puder buscar a página (bloqueio gerava "Bloqueada pelo robots.txt")
    `User-agent: *\nAllow: /\nAllow: /api/public/\nDisallow: /api/\n\nSitemap: https://${HOST_CANONICO}/sitemap.xml\n`);
});

app.get('/sitemap.xml', async (req, res) => {
  try {
    const [cidades, fisios, clinicas, produtos, cursos, vagas] = await Promise.all([
      cidadesPublicas(),
      pool.query(`SELECT f.slug, f.cidade FROM fisios f JOIN clinicas c ON c.id = f.clinica_id
                  WHERE f.publico AND f.ativo AND c.ativa AND coalesce(f.slug,'') <> ''`),
      pool.query(`SELECT slug FROM clinicas WHERE ativa AND coalesce(slug,'') <> ''
                  AND (perfil->>'visivel')::boolean IS TRUE`),
      pool.query(`SELECT slug FROM produtos WHERE ativo AND coalesce(slug,'') <> '' ORDER BY categoria, nome`),
      pool.query(`SELECT c.slug FROM cursos c JOIN clinicas cl ON cl.id = c.clinica_id
                  WHERE ${CURSO_PUBLICO} AND coalesce(c.slug,'') <> ''`),
      pool.query(`SELECT v.slug FROM vagas v JOIN clinicas cl ON cl.id = v.clinica_id
                  WHERE ${VAGA_PUBLICA} AND coalesce(v.slug,'') <> ''`),
    ]);
    const urls = [
      { loc: '/', prio: '1.0' },
      { loc: '/planos.html', prio: '0.8' },
      { loc: '/site-para-fisioterapeutas', prio: '0.9' },
      { loc: '/fale-com-a-mari', prio: '0.8' },
      { loc: '/cursos', prio: '0.8' },
      ...cursos.rows.map(c => ({ loc: `/curso/${c.slug}`, prio: '0.7' })),
      { loc: '/vagas', prio: '0.8' },
      ...vagas.rows.map(v => ({ loc: `/vaga/${v.slug}`, prio: '0.7' })),
      { loc: '/loja', prio: '0.8' },
      ...produtos.rows.map(p => ({ loc: `/loja/${p.slug}`, prio: '0.6' })),
      { loc: '/blog', prio: '0.6' },
      ...POSTS.map(p => ({ loc: `/blog/${p.slug}`, prio: '0.6' })),
      ...cidades.map(c => ({ loc: `/fisioterapeutas-em-${c.slug}`, prio: '0.9' })),
      ...fisios.rows.map(f => ({ loc: caminhoPerfil(f), prio: '0.8' })),
      ...clinicas.rows.map(c => ({ loc: `/clinica/${c.slug}`, prio: '0.7' })),
    ];
    res.type('application/xml').send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urls.map(u => `  <url><loc>https://${HOST_CANONICO}${u.loc}</loc><priority>${u.prio}</priority></url>`).join('\n') +
      `\n</urlset>\n`);
  } catch (e) { res.status(500).type('text/plain').send('erro ao gerar sitemap'); }
});

/* Cada página pública tem UM endereço. As variantes que o express.static também serviria
   (/index.html, /blog.html, /planos…) levam 301 para a versão com canonical. */
const HTML_CANONICO = new Map([
  ['/index.html', '/'], ['/planos', '/planos.html'], ['/cadastro.html', '/cadastro'], ['/loja.html', '/loja'],
  ['/fale-com-a-mari.html', '/fale-com-a-mari'], ['/fale-com-mari', '/fale-com-a-mari'],
  ['/cursos.html', '/cursos'],
  ['/site-para-fisioterapeutas.html', '/site-para-fisioterapeutas'], ['/blog.html', '/blog'],
  ...POSTS.map(p => [`/${p.slug}.html`, `/blog/${p.slug}`]),
]);
app.use((req, res, next) => {
  const alvo = (req.method === 'GET' || req.method === 'HEAD') && HTML_CANONICO.get(req.path);
  if (!alvo) return next();
  const q = req.originalUrl.indexOf('?');
  res.redirect(301, alvo + (q >= 0 ? req.originalUrl.slice(q) : ''));
});

// HTML servido direto do disco é modelo (fisio.html sem id, cidade.html…), login ou painel:
// as páginas indexáveis passam pelas rotas de SEO acima, com canonical
/* Cache: sem Cache-Control nosso, quem decidia era o Cloudflare — e ele mandava
   o navegador guardar CSS, JS e sprite por 4 horas. Resultado: depois de um
   deploy o visitante ficava com HTML novo e assets velhos (os ícones chegaram
   a aparecer em 300x150 porque o .i não estava no CSS guardado). Agora o
   código revalida rápido e só as imagens ficam muito tempo em cache. */
app.use(express.static(ROOT, {
  extensions: ['html'],
  setHeaders: (res, arquivo) => {
    if (arquivo.endsWith('.html')) {
      res.setHeader('X-Robots-Tag', 'noindex');
      res.setHeader('Cache-Control', 'no-cache');
    } else if (/\.(css|js|svg|json|webmanifest)$/i.test(arquivo)) {
      // sempre revalida (o 304 custa um round-trip e alguns bytes): com max-age
      // o navegador segurava o sprite antigo e o ícone novo simplesmente não
      // aparecia — e o Cloudflare ainda esticava esse prazo para 4 horas
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    }
  },
}));

/* A casca do 404 é uma página da raiz, e ela carrega CSS por caminho relativo.
   Num endereço com subpasta (/clinicas/sei-la) isso virava /clinicas/assets/... e
   a pessoa via a página sem estilo nenhum. O <base> devolve a raiz. */
async function pagina404(res, arquivo) {
  try {
    const html = await lerPagina(arquivo);
    res.status(404).type('html').send(html.replace('<head>', '<head>\n  <base href="/">'));
  } catch (e) {
    res.status(404).sendFile(path.join(ROOT, arquivo));
  }
}

app.use(async (req, res) => {
  if (!hostDoSistema(req.headers.host)) {
    try {
      const id = await clinicaDoHost(req.headers.host);
      if (id) return pagina404(res, 'clinica.html');
    } catch (e) { /* cai no fallback padrão */ }
  }
  await pagina404(res, 'index.html');
});

/* último recurso: erro em qualquer rota vira resposta, nunca silêncio */
app.use((err, req, res, next) => {
  console.error('erro em', req.method, req.originalUrl, '·', err.message);
  if (res.headersSent) return;
  const dadoRuim = err.code === '22P02' || err.code === '22007' || err.code === '22008'
    || err.type === 'entity.parse.failed'; // JSON malformado no corpo do POST
  res.status(dadoRuim ? 400 : 500)
    .json({ erro: dadoRuim ? 'Dados inválidos na requisição' : 'Erro interno do servidor' });
});

/* ---------- BOOT ---------- */
async function seedSuperadmin() {
  const email = (process.env.SUPERADMIN_EMAIL || '').toLowerCase();
  const senha = process.env.SUPERADMIN_PASSWORD;
  if (!email || !senha) return;
  const existe = await pool.query('SELECT id FROM usuarios WHERE email=$1', [email]);
  if (existe.rowCount) {
    // garante flag + senha sincronizada com a env (permite trocar a senha via variável)
    await pool.query('UPDATE usuarios SET superadmin=true, senha_hash=$2 WHERE id=$1', [existe.rows[0].id, bcrypt.hashSync(senha, 10)]);
  } else {
    await pool.query(
      'INSERT INTO usuarios (clinica_id, nome, email, senha_hash, perfil, superadmin) VALUES (NULL, $1, $2, $3, $4, true)',
      ['Superadmin', email, bcrypt.hashSync(senha, 10), 'superadmin']);
    console.log('✅ Superadmin criado:', email);
  }
}

(async () => {
  if (!process.env.DATABASE_URL) console.warn('⚠️  DATABASE_URL não definida — a API vai falhar; o site estático continua servido.');
  else {
    await pool.query(SCHEMA);
    await migrarTratamentos();
    await preencherSlugs();
    await grandfatherVerificacao();
    await seedSuperadmin();
    await seedLoja();
    await seedApresentadores();
    console.log('✅ Schema verificado/migrado');
  }
  app.listen(PORT, () => console.log(`PerFisio rodando na porta ${PORT}`));
  /* O diretório tem dezenas de milhares de linhas: importar antes de ouvir a
     porta atrasaria o healthcheck do deploy à toa. O site já está no ar
     enquanto isso — e quem chega em /clinicas vê o que já está importado. */
  if (process.env.DATABASE_URL) {
    seedClinicasMapa().catch(e => console.error('diretório não importado:', e.message));
  }
})().catch(e => { console.error('Falha ao iniciar:', e); process.exit(1); });

/* Uma requisição malformada não pode derrubar o servidor de todo mundo:
   loga e segue. (Já aconteceu: slug onde a query esperava uuid.) */
process.on('unhandledRejection', e => console.error('⚠️  promessa não tratada:', e));
process.on('uncaughtException', e => console.error('⚠️  exceção não tratada:', e));
