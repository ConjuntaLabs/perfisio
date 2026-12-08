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
  // P2 — clínica e equipe (0020–0022)
  clinicas_cnpj_check: 'CNPJ inválido: use os 14 dígitos.',
  clinicas_telefone_check: 'Telefone inválido: use DDD e número (10 a 13 dígitos).',
  clinicas_endereco_check: 'O endereço pode ter até 300 caracteres.',
  clinicas_horario_check: 'O horário pode ter até 300 caracteres.',
  clinicas_resp_tecnico_check: 'O responsável técnico pode ter até 120 caracteres, sem < e >.',
  clinicas_perfil_check: 'O perfil público da clínica tem um campo inválido.',
  clinicas_slug_check: 'Endereço da clínica inválido.',
  clinicas_dominio_check: 'Domínio inválido. Use algo como clinicamovimente.com.br',
  fisios_slug_check: 'Endereço inválido: use de 3 a 40 letras sem acento, números e hífen.',
  fisios_especialidades_check: 'As especialidades podem ter até 500 caracteres, sem < e >.',
  fisios_bairro_check: 'O bairro pode ter até 120 caracteres, sem < e >.',
  fisios_cidade_check: 'Escolha o estado e a cidade na lista.',
  fisios_lat_check: 'Latitude inválida.',
  fisios_lng_check: 'Longitude inválida.',
  fisios_bio_check: 'A bio pode ter até 2.000 caracteres.',
  fisios_whatsapp_check: 'WhatsApp inválido: use DDD e número (10 a 13 dígitos).',
  fisios_tratamentos_check: 'Os tratamentos podem ter até 1.000 caracteres.',
  fisios_regioes_check: 'As regiões podem ter até 300 caracteres.',
  fisios_instagram_check: 'Instagram inválido: use só o usuário, sem @ nem endereço.',
  fisios_valor_consulta_check: 'O valor da consulta precisa ficar entre 0 e 9.999.999,99.',
  fisios_crefito_check: 'O CREFITO pode ter até 30 caracteres, sem < e >.',
  fisios_esp_check: 'A especialidade pode ter até 120 caracteres, sem < e >.',
  fisio_fotos_nome_check: 'O nome da foto pode ter até 120 caracteres, sem < e >.',
  convites_clinica_email_check: 'E-mail inválido.',
  // P3 — clínico (0030, 0031)
  pacientes_nome_check: 'O nome do paciente precisa ter de 2 a 120 caracteres, sem < e >.',
  pacientes_cpf_check: 'CPF inválido: use os 11 dígitos.',
  pacientes_telefone_check: 'Telefone inválido: use DDD e número (10 a 13 dígitos).',
  pacientes_email_check: 'E-mail inválido.',
  pacientes_endereco_check: 'O endereço pode ter até 300 caracteres.',
  pacientes_sexo_check: 'Sexo inválido: use Feminino, Masculino ou Outro.',
  pacientes_convenio_check: 'O convênio precisa ter de 1 a 120 caracteres, sem < e >.',
  pacientes_queixa_check: 'A queixa pode ter até 2.000 caracteres.',
  pacientes_obs_check: 'A observação pode ter até 2.000 caracteres.',
  pacientes_status_check: 'Status inválido: use avaliacao, tratamento, alta ou inativo.',
  pacientes_sessoes_total_check: 'O total de sessões precisa ser um número de 0 a 100.000.',
  pacientes_sessoes_feitas_check: 'As sessões feitas precisam ser um número de 0 a 100.000.',
  agendamentos_tratamento_com_paciente: 'A ocorrência só vale numa sessão com paciente.',
  agendamentos_titulo_check: 'O título pode ter até 120 caracteres.',
  agendamentos_tipo_check: 'Tipo de sessão inválido.',
  agendamentos_duracao_check: 'A duração precisa ficar entre 5 minutos e 8 horas.',
  agendamentos_obs_check: 'A observação pode ter até 500 caracteres.',
  agendamentos_status_check: 'Status inválido: use agendada, realizada, falta ou cancelada.',
  tratamentos_titulo_check: 'O título da ocorrência precisa ter de 2 a 120 caracteres.',
  tratamentos_regiao_check: 'Região inválida.',
  tratamentos_descricao_check: 'A descrição pode ter até 2.000 caracteres.',
  tratamentos_status_check: 'Status inválido: use ativo ou concluido.',
  tratamentos_alta_check: 'A alta não pode ser antes do início da ocorrência.',
  tratamentos_avaliacao_check: 'A avaliação tem um campo desconhecido ou longo demais.',
  evolucoes_soap_check: 'Cada campo da evolução pode ter até 10.000 caracteres.',
  evolucoes_eva_check: 'A EVA vai de 0 a 10.',
  evolucoes_motivo_exclusao_check: 'O motivo pode ter até 300 caracteres.',
  anexos_nome_check: 'O nome do arquivo precisa ter de 1 a 200 caracteres.',
  anexos_tipo_check: 'Formato não suportado: envie uma foto (JPG, PNG, WebP ou HEIC) ou um PDF.',
  anexos_tamanho_check: 'O arquivo passa de 8 MB.',
  // P4 — comercial e financeiro (0040–0043)
  pacotes_nome_check: 'O nome do pacote precisa ter de 2 a 120 caracteres, sem < e >.',
  pacotes_descricao_check: 'A descrição do pacote pode ter até 300 caracteres, sem < e >.',
  pacotes_valor_check: 'O valor precisa ficar entre 0 e 9.999.999,99.',
  pacotes_sessoes_check: 'O pacote precisa ter de 1 a 1.000 sessões.',
  pacotes_tipo_check: 'Tipo de pacote inválido: use pacote, avulsa ou mensal.',
  leads_nome_check: 'O nome precisa ter de 2 a 120 caracteres, sem < e >.',
  leads_telefone_check: 'Telefone inválido: use DDD e número (10 a 13 dígitos).',
  leads_origem_check: 'A origem pode ter até 60 caracteres, sem < e >.',
  leads_interesse_check: 'O interesse pode ter até 200 caracteres, sem < e >.',
  leads_obs_check: 'A observação pode ter até 1.000 caracteres.',
  leads_valor_check: 'O valor precisa ficar entre 0 e 9.999.999,99.',
  leads_col_check: 'Etapa inválida: use novo, contato, avaliacao, proposta ou convertido.',
  pagamentos_descricao_check: 'A descrição pode ter até 200 caracteres.',
  pagamentos_forma_check: 'Forma de pagamento inválida.',
  pagamentos_valor_check: 'O valor precisa ficar entre 0 e 9.999.999,99.',
  pagamentos_status_check: 'Status inválido: use aberto, pago ou agendado.',
  convenios_nome_check: 'O nome do convênio precisa ter de 2 a 120 caracteres, sem < e >.',
  convenios_valor_sessao_check: 'O valor da sessão precisa ficar entre 0 e 9.999.999,99.',
  despesas_descricao_check: 'A descrição precisa ter de 2 a 200 caracteres.',
  despesas_categoria_check: 'Categoria inválida.',
  despesas_competencia_check: 'Competência inválida: use AAAA-MM.',
  despesas_valor_check: 'O valor precisa ficar entre 0 e 9.999.999,99.',
  despesas_status_check: 'Status inválido: use aberto ou pago.',
  despesas_obs_check: 'A observação pode ter até 1.000 caracteres.',
  campanhas_assunto_check: 'O assunto precisa ter de 2 a 200 caracteres, numa linha só.',
  campanhas_corpo_check: 'A mensagem pode ter até 20.000 caracteres.',
  campanhas_filtro_check: 'Filtro inválido: use todos, avaliacao, tratamento, alta ou inativo.',
  posts_sociais_titulo_check: 'O título pode ter até 120 caracteres.',
  posts_sociais_legenda_check: 'A legenda precisa ter de 1 a 2.200 caracteres.',
  posts_sociais_plataforma_check: 'Plataforma inválida: use instagram, facebook, linkedin ou tiktok.',
  posts_sociais_cor_check: 'Cor inválida: use o formato #RRGGBB.',
  posts_sociais_status_check: 'Status inválido: use pendente, aprovado ou ajustes.',
  posts_sociais_comentario_check: 'O comentário pode ter até 1.000 caracteres.',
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
  // P2 — clínica e equipe (0020–0022)
  clinicas_slug_key: 'Este endereço já está em uso.',
  clinicas_dominio_key: 'Este domínio já está em uso por outra clínica.',
  fisios_slug_key: 'Este endereço já está em uso.',
  fisio_slugs_antigos_pkey: 'Este endereço já está em uso.',
  convites_um_pendente: 'Já existe um convite esperando a resposta deste e-mail.',
  // P3 — clínico (0030)
  pacientes_cpf_por_clinica: 'Já existe um paciente com este CPF nesta clínica.',
  // P4 — comercial e financeiro (0040–0042)
  pacotes_nome_por_clinica: 'Já existe um pacote com este nome nesta clínica.',
  convenios_nome_por_clinica: 'Já existe um convênio com este nome nesta clínica.',
  leads_um_por_paciente: 'Este paciente já veio de outro lead.',
  despesas_uma_comissao_gerada: 'A comissão deste profissional nesse mês já foi lançada.',
};

/** UNIQUE com código próprio, que o front ou o serviço usam para decidir (sem ele, DUPLICADO) */
export const CODIGOS_DE_UNICIDADE: Record<string, string> = {
  usuarios_email_key: 'EMAIL_EM_USO',
  contas_email_key: 'EMAIL_EM_USO',
  // P2: o endereço e o domínio de outra pessoa ou clínica (a corrida que o serviço não pegou)
  clinicas_dominio_key: 'DOMINIO_EM_USO',
  fisios_slug_key: 'SLUG_EM_USO',
  fisio_slugs_antigos_pkey: 'SLUG_EM_USO',
  convites_um_pendente: 'CONVITE_PENDENTE',
  pacientes_cpf_por_clinica: 'CPF_EM_USO',
  // P4: o nome do pacote identifica o pacote do paciente (R16); o do convênio, o convênio
  pacotes_nome_por_clinica: 'PACOTE_EM_USO',
  convenios_nome_por_clinica: 'CONVENIO_EM_USO',
};

/**
 * Regra levantada pelo banco com `raise ... using constraint = '<nome>'`:
 * o status e o código da resposta (sem entrada aqui, 422 REGRA_DE_NEGOCIO).
 * A frase é a do próprio raise, já escrita para o usuário.
 */
export const REGRAS_DO_BANCO: Record<string, { status: number; codigo: string }> = {
  ultimo_gestor: { status: 409, codigo: 'ULTIMO_GESTOR' },
  // P2: a 13ª foto da galeria (R15) e o convite fora do prazo
  galeria_cheia: { status: 409, codigo: 'GALERIA_CHEIA' },
  convite_vencido: { status: 409, codigo: 'CONVITE_VENCIDO' },
  // P3: o paciente de uma linha do prontuário não muda (R13)
  paciente_imutavel: { status: 422, codigo: 'PACIENTE_IMUTAVEL' },
};
