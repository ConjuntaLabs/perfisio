-- ============================================================
-- 0011 — Os modelos de e-mail da identidade (docs/desenho.md, P1)
--
-- Renderizados pelo servidor na hora de enviar (src/infra/email), com a
-- sintaxe {{ .Variavel }}; o valor entra escapado no HTML. O link é montado
-- só pelo servidor, do APP_URL (equipe) ou do SITE_URL (conta de paciente),
-- nunca do Host da requisição (R21). O texto padrão fica em *_padrao, para a
-- plataforma voltar a ele depois de editar.
-- ============================================================

insert into modelos_email (chave, nome, descricao, variaveis, assunto, corpo, assunto_padrao, corpo_padrao, ordem)
select chave, nome, descricao, variaveis, assunto, corpo, assunto, corpo, ordem
  from (values
    (
      'confirmar_email',
      'Confirmar o e-mail (equipe)',
      'Enviado no cadastro da clínica e no reenvio pelo aviso do painel. O link vale 48 horas.',
      'Nome, ConfirmationURL',
      'Confirme seu e-mail no PerFisio',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Confirme seu e-mail</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! Para ativar sua conta no PerFisio, confirme que este e-mail é seu.</p>
  <p style="margin:24px 0;"><a href="{{ .ConfirmationURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Confirmar meu e-mail</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Ou copie e cole este endereço no navegador:<br><span style="color:#0A8270;">{{ .ConfirmationURL }}</span></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">O link vale por 48 horas. Se não foi você quem criou a conta, pode ignorar esta mensagem.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · gestão e captação para fisioterapeutas</p>
</div>$html$,
      10
    ),
    (
      'confirmar_email_conta',
      'Confirmar o e-mail (conta de paciente)',
      'Enviado no cadastro da conta de paciente, aluno ou candidato e no reenvio. O link vale 48 horas.',
      'Nome, ConfirmationURL',
      'Confirme seu e-mail no PerFisio',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Confirme seu e-mail</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! Confirme que este e-mail é seu para agendar e avaliar profissionais no PerFisio.</p>
  <p style="margin:24px 0;"><a href="{{ .ConfirmationURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Confirmar meu e-mail</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Ou copie e cole este endereço no navegador:<br><span style="color:#0A8270;">{{ .ConfirmationURL }}</span></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">O link vale por 48 horas. Se não foi você quem criou a conta, pode ignorar esta mensagem.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · encontre seu fisioterapeuta</p>
</div>$html$,
      11
    ),
    (
      'redefinir_senha',
      'Redefinir a senha (equipe)',
      'Enviado pelo "esqueci a senha" do login da equipe. O link vale 1 hora.',
      'Nome, ConfirmationURL',
      'Redefina sua senha do PerFisio',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Redefina sua senha</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! Recebemos um pedido para trocar a senha da sua conta no PerFisio.</p>
  <p style="margin:24px 0;"><a href="{{ .ConfirmationURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Criar uma senha nova</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Ou copie e cole este endereço no navegador:<br><span style="color:#0A8270;">{{ .ConfirmationURL }}</span></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">O link vale por 1 hora e só pode ser usado uma vez. Ao trocar a senha, todas as sessões abertas da conta são encerradas. Se não foi você quem pediu, ignore esta mensagem: a senha atual continua valendo.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · gestão e captação para fisioterapeutas</p>
</div>$html$,
      20
    ),
    (
      'redefinir_senha_conta',
      'Redefinir a senha (conta de paciente)',
      'Enviado pelo "esqueci a senha" da conta de paciente, aluno ou candidato. O link vale 1 hora.',
      'Nome, ConfirmationURL',
      'Redefina sua senha do PerFisio',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Redefina sua senha</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! Recebemos um pedido para trocar a senha da sua conta no PerFisio.</p>
  <p style="margin:24px 0;"><a href="{{ .ConfirmationURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Criar uma senha nova</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Ou copie e cole este endereço no navegador:<br><span style="color:#0A8270;">{{ .ConfirmationURL }}</span></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">O link vale por 1 hora e só pode ser usado uma vez. Se não foi você quem pediu, ignore esta mensagem: a senha atual continua valendo.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · encontre seu fisioterapeuta</p>
</div>$html$,
      21
    ),
    (
      'criar_senha',
      'Criar a senha (conta criada pela clínica ou pela plataforma)',
      'Enviado quando a clínica ou o superadmin cria a conta de alguém sem definir a senha. O link vale 7 dias e confirma o e-mail.',
      'Nome, ConfirmationURL',
      'Crie sua senha no PerFisio',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Sua conta no PerFisio está pronta</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! Criaram uma conta para você no PerFisio. Para entrar, crie a sua senha.</p>
  <p style="margin:24px 0;"><a href="{{ .ConfirmationURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Criar minha senha</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Ou copie e cole este endereço no navegador:<br><span style="color:#0A8270;">{{ .ConfirmationURL }}</span></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">O link vale por 7 dias e só pode ser usado uma vez. Se você não esperava este convite, pode ignorar esta mensagem.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · gestão e captação para fisioterapeutas</p>
</div>$html$,
      30
    ),
    (
      'senha_alterada',
      'Aviso de senha alterada',
      'Enviado ao dono da conta (equipe ou paciente) depois que a senha muda, pela troca ou pelo link.',
      'Nome',
      'Sua senha do PerFisio foi alterada',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Sua senha foi alterada</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! A senha da sua conta no PerFisio acabou de ser alterada, e as outras sessões abertas foram encerradas.</p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Se foi você, está tudo certo. Se não foi, use "Esqueci a senha" na tela de entrada para criar uma senha nova e fale com o suporte do PerFisio.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio</p>
</div>$html$,
      40
    )
  ) as m (chave, nome, descricao, variaveis, assunto, corpo, ordem);
