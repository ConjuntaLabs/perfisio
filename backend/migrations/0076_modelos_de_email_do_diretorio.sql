-- ============================================================
-- 0076 — O modelo de e-mail do claim do diretório (o `main` do antigo)
--
-- claim_recebido: para a equipe do comercial (COMERCIAL_EMAIL), a cada
-- pedido de "é a minha clínica" em /clinicas, com quem pediu e o link do
-- cadastro já com o código. Os valores entram escapados no HTML.
--
-- Roda como pf_dono.
-- ============================================================

insert into modelos_email (chave, nome, descricao, variaveis, assunto, corpo, assunto_padrao, corpo_padrao, ordem)
select chave, nome, descricao, variaveis, assunto, corpo, assunto, corpo, ordem
  from (values
    (
      'claim_recebido',
      'Diretório: pedido de claim (para a equipe)',
      'Enviado à equipe do comercial (COMERCIAL_EMAIL) quando alguém pede para assumir uma ficha do diretório.',
      'Ficha, Cidade, Nome, Email, Telefone, Cargo, Obs, Codigo, CadastroURL',
      'Claim: {{ .Ficha }} · {{ .Cidade }}',
      $html$<div style="font-family:Arial,sans-serif;font-size:15px;color:#26343A;line-height:1.6;max-width:560px;margin:0 auto;padding:24px;">
  <p><b>{{ .Nome }}</b> quer assumir a ficha de <b>{{ .Ficha }}</b> ({{ .Cidade }}).</p>
  <p>
    E-mail: {{ .Email }}<br>
    WhatsApp: {{ .Telefone }}<br>
    Cargo: {{ .Cargo }}<br>
    Código: {{ .Codigo }}
  </p>
  <p><i>{{ .Obs }}</i></p>
  <p style="font-size:13px;color:#64737A;">O cadastro com a ficha preenchida: <a href="{{ .CadastroURL }}">{{ .CadastroURL }}</a></p>
</div>$html$,
      90
    )
  ) as m (chave, nome, descricao, variaveis, assunto, corpo, ordem);
