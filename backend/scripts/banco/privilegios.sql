-- ============================================================
-- Os privilégios das migrations (GRANT e REVOKE), para depois de restaurar
-- um backup (psql -f privilegios.sql). GERADO: npm run privilegios.
-- Não edite à mão; o teste de sincronia falha se ficar diferente do que
-- as migrations dão a um banco recém-migrado.
--
-- ultima-migracao: 0001_fundacao
-- ============================================================
\set ON_ERROR_STOP on
begin;
GRANT USAGE ON SCHEMA app TO pf_app;
REVOKE USAGE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO pf_app;
REVOKE ALL ON FUNCTION app.instalar_triggers(tabela regclass) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.migracoes_aplicadas() FROM PUBLIC;
GRANT ALL ON FUNCTION app.migracoes_aplicadas() TO pf_app;
GRANT SELECT,INSERT ON TABLE public.auditoria TO pf_app;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.idempotencia TO pf_app;
GRANT SELECT ON TABLE public.modelos_email TO pf_app;
GRANT UPDATE(assunto) ON TABLE public.modelos_email TO pf_app;
GRANT UPDATE(corpo) ON TABLE public.modelos_email TO pf_app;
GRANT UPDATE(atualizado_em) ON TABLE public.modelos_email TO pf_app;
GRANT INSERT ON TABLE public.registros_acesso TO pf_app;
commit;
