-- ============================================================
-- 0064 — Os modelos de e-mail da loja, dos cursos, das vagas e da
-- apresentação (docs/desenho.md, P6)
--
-- Renderizados pelo servidor na hora de enviar (src/infra/email), com a
-- sintaxe {{ .Variavel }}: todo valor entra escapado no HTML (o nome, a
-- observação e a cidade vêm de formulário anônimo); o assunto é texto puro,
-- numa linha só. Os links são montados só pelo servidor, do SITE_URL, nunca
-- do Host (R21). O código público vai só para o e-mail informado (L2-6).
--
-- - pedido_recebido: o pedido da loja, com o código para acompanhar;
-- - inscricao_recebida e inscricao_confirmada: o curso (a tela prometia o
--   e-mail e o antigo não mandava, L2 §4.2);
-- - candidatura_recebida: a vaga;
-- - codigo_reenviado: o e-mail que já estava inscrito ou candidato recebe o
--   código aqui, e não no 409 (L2-6);
-- - mari_nova_conversa (para quem apresenta) e mari_confirmacao (para quem
--   marcou): a conversa ao vivo.
--
-- Roda como pf_dono.
-- ============================================================

insert into modelos_email (chave, nome, descricao, variaveis, assunto, corpo, assunto_padrao, corpo_padrao, ordem)
select chave, nome, descricao, variaveis, assunto, corpo, assunto, corpo, ordem
  from (values
    (
      'pedido_recebido',
      'Loja: pedido recebido',
      'Enviado a quem compra na loja, com o código para acompanhar o pedido.',
      'Nome, Codigo, Itens, Total, PedidoURL',
      'Pedido {{ .Codigo }} recebido — Loja do PerFisio',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Recebemos o seu pedido</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! O seu pedido na loja do PerFisio foi registrado.</p>
  <p style="font-size:15px;line-height:1.6;"><b>{{ .Itens }}</b><br>Total: <b>{{ .Total }}</b></p>
  <p style="font-size:15px;line-height:1.6;">Código do pedido: <b style="font-family:monospace;">{{ .Codigo }}</b></p>
  <p style="margin:24px 0;"><a href="{{ .PedidoURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Acompanhar o pedido</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Guarde este e-mail: o código é o que abre o acompanhamento do pedido.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · loja para fisioterapeutas</p>
</div>$html$,
      70
    ),
    (
      'inscricao_recebida',
      'Cursos: inscrição recebida',
      'Enviado ao aluno logo depois da inscrição, com o código que abre a página da inscrição.',
      'Nome, Curso, Clinica, Situacao, Codigo, InscricaoURL',
      'Inscrição em {{ .Curso }}: guarde o seu código',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Recebemos a sua inscrição</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! A sua inscrição em <b>{{ .Curso }}</b>, de {{ .Clinica }}, foi registrada.</p>
  <p style="font-size:15px;line-height:1.6;">Situação: <b>{{ .Situacao }}</b></p>
  <p style="font-size:15px;line-height:1.6;">Código da inscrição: <b style="font-family:monospace;">{{ .Codigo }}</b></p>
  <p style="margin:24px 0;"><a href="{{ .InscricaoURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Ver a minha inscrição</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Na página da inscrição você confirma se vai a cada encontro. Guarde este e-mail: o código é o que abre a página.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · cursos para fisioterapeutas</p>
</div>$html$,
      71
    ),
    (
      'inscricao_confirmada',
      'Cursos: inscrição confirmada',
      'Enviado quando o pagamento confirma a inscrição, ou quando a clínica a confirma.',
      'Nome, Curso, Clinica, Codigo, InscricaoURL',
      'Inscrição confirmada: {{ .Curso }}',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Sua vaga está garantida</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! A sua inscrição em <b>{{ .Curso }}</b>, de {{ .Clinica }}, está confirmada.</p>
  <p style="font-size:15px;line-height:1.6;">Código da inscrição: <b style="font-family:monospace;">{{ .Codigo }}</b></p>
  <p style="margin:24px 0;"><a href="{{ .InscricaoURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Ver os encontros</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Os encontros, o local e, no curso online, o link da aula ficam na página da inscrição.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · cursos para fisioterapeutas</p>
</div>$html$,
      72
    ),
    (
      'candidatura_recebida',
      'Vagas: candidatura recebida',
      'Enviado a quem se candidata, com o código para acompanhar a candidatura.',
      'Nome, Vaga, Empresa, Codigo, CandidaturaURL',
      'Candidatura enviada: {{ .Vaga }}',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Sua candidatura foi enviada</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! A sua candidatura para <b>{{ .Vaga }}</b> ({{ .Empresa }}) chegou.</p>
  <p style="font-size:15px;line-height:1.6;">Código da candidatura: <b style="font-family:monospace;">{{ .Codigo }}</b></p>
  <p style="margin:24px 0;"><a href="{{ .CandidaturaURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Acompanhar a candidatura</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Guarde este e-mail: o código é o que abre o acompanhamento.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · vagas para fisioterapeutas</p>
</div>$html$,
      73
    ),
    (
      'codigo_reenviado',
      'Código de acesso reenviado',
      'Enviado quando alguém tenta se inscrever (ou se candidatar) de novo com o mesmo e-mail: o código vai só para a caixa do e-mail, nunca na resposta. No máximo 3 por e-mail por dia.',
      'Nome, OQue, Codigo, Link',
      'Seu código de acesso no PerFisio',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Aqui está o seu código</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! Alguém (provavelmente você) tentou de novo {{ .OQue }} com este e-mail. Ele já estava registrado, então mandamos o código de acesso para cá.</p>
  <p style="font-size:15px;line-height:1.6;">Código: <b style="font-family:monospace;">{{ .Codigo }}</b></p>
  <p style="margin:24px 0;"><a href="{{ .Link }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Abrir</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Se não foi você, pode ignorar esta mensagem: nada mudou.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio</p>
</div>$html$,
      74
    ),
    (
      'mari_nova_conversa',
      'Apresentação: conversa marcada (para quem apresenta)',
      'Enviado ao e-mail de quem apresenta a cada conversa marcada na agenda dela(e).',
      'Nome, Email, Whatsapp, Crefito, Cidade, Interesse, Obs, Quando, Data, Hora, Codigo',
      'Apresentação marcada: {{ .Nome }} · {{ .Data }} {{ .Hora }}',
      $html$<div style="font-family:Arial,sans-serif;font-size:15px;color:#26343A;line-height:1.6;max-width:560px;margin:0 auto;padding:24px;">
  <p><b>{{ .Nome }}</b> marcou uma apresentação do PerFisio com você.</p>
  <p><b>{{ .Quando }} às {{ .Hora }}</b> (horário de Brasília) · código {{ .Codigo }}</p>
  <p>
    E-mail: {{ .Email }}<br>
    WhatsApp: {{ .Whatsapp }}<br>
    CREFITO: {{ .Crefito }}<br>
    Cidade: {{ .Cidade }}<br>
    Quer ver: {{ .Interesse }}
  </p>
  <p><i>{{ .Obs }}</i></p>
</div>$html$,
      75
    ),
    (
      'mari_confirmacao',
      'Apresentação: confirmação para quem marcou',
      'Enviado a quem marcou a conversa ao vivo, com o dia, a hora e o código.',
      'Nome, Artigo, Apresentador, Quando, Hora, Duracao, Codigo',
      'Conversa com {{ .Artigo }} {{ .Apresentador }} marcada — {{ .Quando }}, {{ .Hora }}',
      $html$<div style="font-family:Arial,sans-serif;font-size:15px;color:#26343A;line-height:1.6;max-width:560px;margin:0 auto;padding:24px;">
  <p>Olá, {{ .Nome }}!</p>
  <p>Sua conversa com {{ .Artigo }} {{ .Apresentador }} está marcada para <b>{{ .Quando }} às {{ .Hora }}</b> (horário de Brasília). São {{ .Duracao }} minutos por vídeo — o link chega antes, no seu WhatsApp ou neste e-mail.</p>
  <p>Precisa remarcar? É só responder este e-mail.</p>
  <p style="color:#64737A;font-size:13px;">Código {{ .Codigo }} · PerFisio</p>
</div>$html$,
      76
    )
  ) as m (chave, nome, descricao, variaveis, assunto, corpo, ordem);
