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
};

/** UNIQUE (23505) e EXCLUDE (23P01) */
export const MENSAGENS_DE_UNICIDADE: Record<string, string> = {
  idempotencia_pkey: 'Esta chave de repetição já foi usada.',
};
