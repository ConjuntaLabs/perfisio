-- ============================================================
-- Os privilégios das migrations (GRANT e REVOKE), para depois de restaurar
-- um backup (psql -f privilegios.sql). GERADO: npm run privilegios.
-- Não edite à mão; o teste de sincronia falha se ficar diferente do que
-- as migrations dão a um banco recém-migrado.
--
-- ultima-migracao: 0011_modelos_de_email_da_identidade
-- ============================================================
\set ON_ERROR_STOP on
begin;
GRANT USAGE ON SCHEMA app TO pf_app;
REVOKE USAGE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO pf_app;
REVOKE ALL ON FUNCTION app.acesso_a_clinica(p_usuario uuid, p_clinica uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.acesso_a_clinica(p_usuario uuid, p_clinica uuid) TO pf_app;
REVOKE ALL ON FUNCTION app.credenciais_conta(p_email public.citext, p_google_sub text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.credenciais_conta(p_email public.citext, p_google_sub text) TO pf_app;
REVOKE ALL ON FUNCTION app.credenciais_staff(p_email public.citext, p_google_sub text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.credenciais_staff(p_email public.citext, p_google_sub text) TO pf_app;
REVOKE ALL ON FUNCTION app.instalar_triggers(tabela regclass) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.manter_um_gestor() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.migracoes_aplicadas() FROM PUBLIC;
GRANT ALL ON FUNCTION app.migracoes_aplicadas() TO pf_app;
REVOKE ALL ON FUNCTION app.revogar_sessoes_de(p_usuario uuid, p_motivo text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.revogar_sessoes_de(p_usuario uuid, p_motivo text) TO pf_app;
REVOKE ALL ON FUNCTION app.sessao_do_token(p_hash text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.sessao_do_token(p_hash text) TO pf_app;
REVOKE ALL ON FUNCTION app.tocar_sessao(p_sessao uuid, p_agora timestamp with time zone, p_dias integer) FROM PUBLIC;
GRANT ALL ON FUNCTION app.tocar_sessao(p_sessao uuid, p_agora timestamp with time zone, p_dias integer) TO pf_app;
REVOKE ALL ON FUNCTION app.token_de_email(p_hash text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.token_de_email(p_hash text) TO pf_app;
GRANT SELECT,INSERT ON TABLE public.auditoria TO pf_app;
GRANT SELECT,INSERT ON TABLE public.clinicas TO pf_app;
GRANT UPDATE(nome) ON TABLE public.clinicas TO pf_app;
GRANT UPDATE(email) ON TABLE public.clinicas TO pf_app;
GRANT SELECT,INSERT,UPDATE ON TABLE public.contas TO pf_app;
GRANT SELECT,INSERT,UPDATE ON TABLE public.fisios TO pf_app;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.idempotencia TO pf_app;
GRANT SELECT,INSERT,DELETE ON TABLE public.membros_clinica TO pf_app;
GRANT UPDATE(papel) ON TABLE public.membros_clinica TO pf_app;
GRANT UPDATE(fisio_id) ON TABLE public.membros_clinica TO pf_app;
GRANT SELECT ON TABLE public.modelos_email TO pf_app;
GRANT UPDATE(assunto) ON TABLE public.modelos_email TO pf_app;
GRANT UPDATE(corpo) ON TABLE public.modelos_email TO pf_app;
GRANT UPDATE(atualizado_em) ON TABLE public.modelos_email TO pf_app;
GRANT INSERT,DELETE ON TABLE public.registros_acesso TO pf_app;
GRANT SELECT(quando) ON TABLE public.registros_acesso TO pf_app;
GRANT SELECT,INSERT,DELETE ON TABLE public.sessoes TO pf_app;
GRANT UPDATE(ultimo_uso_em) ON TABLE public.sessoes TO pf_app;
GRANT UPDATE(expira_em) ON TABLE public.sessoes TO pf_app;
GRANT UPDATE(revogada_em) ON TABLE public.sessoes TO pf_app;
GRANT UPDATE(motivo_revogacao) ON TABLE public.sessoes TO pf_app;
GRANT SELECT,INSERT,DELETE ON TABLE public.tokens_uso_unico TO pf_app;
GRANT UPDATE(usado_em) ON TABLE public.tokens_uso_unico TO pf_app;
GRANT SELECT ON TABLE public.usuarios TO pf_app;
GRANT INSERT(id) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(nome),UPDATE(nome) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(email),UPDATE(email) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(senha_hash),UPDATE(senha_hash) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(email_verificado_em),UPDATE(email_verificado_em) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(google_sub),UPDATE(google_sub) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(clinica_padrao_id),UPDATE(clinica_padrao_id) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(criado_por_clinica_id) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(senha_alterada_em),UPDATE(senha_alterada_em) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(ultimo_acesso_em),UPDATE(ultimo_acesso_em) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(bloqueado_em),UPDATE(bloqueado_em) ON TABLE public.usuarios TO pf_app;
GRANT INSERT(excluido_em),UPDATE(excluido_em) ON TABLE public.usuarios TO pf_app;
GRANT UPDATE(atualizado_em) ON TABLE public.usuarios TO pf_app;
commit;
