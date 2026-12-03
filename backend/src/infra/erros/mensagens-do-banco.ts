// Mensagens em português para as constraints do banco. Sem isto, o
// Postgres responde em inglês com o nome técnico da regra
// ("new row ... violates check constraint auditoria_detalhes_objeto"), e
// era esse texto que chegaria à tela.
//
// Constraint que não estiver aqui cai na mensagem genérica, nunca no
// texto do Postgres. Cada migration que cria CHECK, UNIQUE ou EXCLUDE que
// o usuário pode violar acrescenta a frase aqui.

/** CHECK (23514) */
export const MENSAGENS_DE_CHECK: Record<string, string> = {
  auditoria_detalhes_objeto: 'Os detalhes da auditoria precisam ser um objeto.',
  idempotencia_chave_check: 'Chave de repetição inválida.',
  // P1 — identidade e acesso (0010)
  clinicas_nome_check: 'O nome da clínica precisa ter de 2 a 120 caracteres, sem < e >.',
  usuarios_nome_check: 'O nome precisa ter de 2 a 120 caracteres, sem < e >.',
  usuarios_email_check: 'E-mail inválido.',
  fisios_nome_check: 'O nome precisa ter de 2 a 120 caracteres, sem < e >.',
  fisios_cor_check: 'Cor inválida: use o formato #RRGGBB.',
  fisios_comissao_check: 'A comissão precisa ficar entre 0 e 100.',
  membros_clinica_papel_check: 'Papel inválido: use gestor, recepcao ou fisio.',
  membros_clinica_fisio_tem_ficha: 'O acesso de fisioterapeuta precisa de uma ficha na equipe.',
  contas_nome_check: 'O nome precisa ter de 2 a 120 caracteres, sem < e >.',
  contas_email_check: 'E-mail inválido.',
  contas_telefone_check: 'Telefone inválido: use DDD e número (10 a 13 dígitos).',
};

/** UNIQUE (23505) e EXCLUDE (23P01) */
export const MENSAGENS_DE_UNICIDADE: Record<string, string> = {
  idempotencia_pkey: 'Esta chave de repetição já foi usada.',
  // P1 — identidade e acesso (0010)
  usuarios_email_key: 'Já existe uma conta com este e-mail. Entre com ela, ou use "Esqueci a senha".',
  contas_email_key: 'Já existe uma conta com este e-mail. Entre com ela, ou use "Esqueci a senha".',
  usuarios_google_sub_key: 'Esta conta do Google já está ligada a outra conta.',
  contas_google_sub_key: 'Esta conta do Google já está ligada a outra conta.',
  membros_clinica_clinica_id_usuario_id_key: 'Esta pessoa já faz parte da equipe da clínica.',
  membros_clinica_um_login_por_ficha: 'Este profissional já tem um acesso.',
  fisios_uma_ficha_por_clinica: 'Esta pessoa já tem uma ficha nesta clínica.',
};

/** UNIQUE com código próprio, que o front ou o serviço usam para decidir (sem ele, DUPLICADO) */
export const CODIGOS_DE_UNICIDADE: Record<string, string> = {
  usuarios_email_key: 'EMAIL_EM_USO',
  contas_email_key: 'EMAIL_EM_USO',
};

/**
 * Regra levantada pelo banco com `raise ... using constraint = '<nome>'`:
 * o status e o código da resposta (sem entrada aqui, 422 REGRA_DE_NEGOCIO).
 * A frase é a do próprio raise, já escrita para o usuário.
 */
export const REGRAS_DO_BANCO: Record<string, { status: number; codigo: string }> = {
  ultimo_gestor: { status: 409, codigo: 'ULTIMO_GESTOR' },
};
