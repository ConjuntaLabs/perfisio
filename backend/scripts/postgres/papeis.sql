-- ============================================================
-- Os dois papéis da aplicação e o banco, num Postgres onde se entra como
-- superusuário. Script do psql (não é SQL puro): roda igual no
-- docker-compose (01-papeis.sh), nos testes (test/apoio/postgres.ts), no
-- Postgres do Dokploy (homologação e produção).
--
--   pf_dono  dono do banco e do schema; só as migrations e os comandos de
--            operação usam.
--   pf_app   o papel da API: não é dono de nada, não é superusuário, não tem
--            BYPASSRLS. Recebe GRANT explícito em cada migration.
--
-- Idempotente: rodar de novo não falha e não muda senha nenhuma. Papel que
-- já existe fica (os atributos do pf_app são reafirmados); banco que já
-- existe fica. Assim o mesmo arquivo recria a homologação (dropdb + este
-- script) sem recriar os papéis.
--
-- As senhas nunca passam pelo shell nem por interpolação de texto: o psql
-- as põe como literal (:'variavel', com as aspas escapadas). Duas formas:
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
--        -v dono_senha="$PF_DONO_SENHA" -v app_senha="$PF_APP_SENHA" -f papeis.sql
--
--   psql -U postgres -d postgres -f papeis.sql
--        (sem as variáveis: o psql pergunta a senha de cada papel novo com
--        \password, sem mostrar o que se digita; o servidor recebe só o hash)
--
-- Variáveis opcionais:
--   -v banco=<nome>       outro banco (padrão: perfisio)
--   -v trocar_senhas=1    troca a senha dos papéis que já existem
-- ============================================================
\set ON_ERROR_STOP on
\set QUIET on

\if :{?banco}
\else
  \set banco perfisio
\endif

-- ---------- pf_dono ----------
select not exists (select from pg_roles where rolname = 'pf_dono') as criar_dono \gset
\if :criar_dono
  create role pf_dono login;
  \echo 'Papel pf_dono criado.'
  \set senha_dono 1
\elif :{?trocar_senhas}
  \set senha_dono 1
\else
  \set senha_dono 0
\endif
\if :senha_dono
  \if :{?dono_senha}
    select format('alter role pf_dono password %L', :'dono_senha') \gexec
  \else
    \echo 'Senha do pf_dono (não aparece na tela):'
    \password pf_dono
  \endif
\endif

-- ---------- pf_app ----------
select not exists (select from pg_roles where rolname = 'pf_app') as criar_app \gset
\if :criar_app
  create role pf_app login;
  \echo 'Papel pf_app criado.'
  \set senha_app 1
\elif :{?trocar_senhas}
  \set senha_app 1
\else
  \set senha_app 0
\endif
-- Sempre, também no papel que já existia: se alguém ligou um destes à mão,
-- a RLS deixa de valer para a API
alter role pf_app nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
\if :senha_app
  \if :{?app_senha}
    select format('alter role pf_app password %L', :'app_senha') \gexec
  \else
    \echo 'Senha do pf_app (não aparece na tela):'
    \password pf_app
  \endif
\endif

-- ---------- o banco ----------
select format('create database %I owner pf_dono', :'banco')
 where not exists (select from pg_database where datname = :'banco') \gexec
select format('revoke all on database %I from public', :'banco') \gexec
select format('grant connect, temporary on database %I to pf_app', :'banco') \gexec

\connect :banco
-- O schema public não aceita nada de PUBLIC; o pf_app só o enxerga (as
-- tabelas ele recebe por GRANT nas migrations)
revoke all on schema public from public;
grant usage on schema public to pf_app;
\echo 'Papéis e banco prontos:' :banco
