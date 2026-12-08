-- ============================================================
-- 0071 — Os modelos de e-mail do agendamento online (P7)
--
-- Para a conta de paciente que agendou pelo site:
-- - reserva_confirmada: logo depois do agendamento, com o código da reserva
--   (o que abre remarcar e cancelar sem login) e o link do perfil;
-- - lembrete_de_sessao: de 24 a 23 horas antes de cada sessão agendada pelo
--   site (a rotina lembretes-de-sessao), uma vez por sessão.
--
-- Os valores entram escapados no HTML (src/infra/email/modelos.ts).
--
-- Roda como pf_dono.
-- ============================================================

insert into modelos_email (chave, nome, descricao, variaveis, assunto, corpo, assunto_padrao, corpo_padrao, ordem)
select chave, nome, descricao, variaveis, assunto, corpo, assunto, corpo, ordem
  from (values
    (
      'reserva_confirmada',
      'Agendamento online: reserva confirmada',
      'Enviado à conta de paciente logo depois do agendamento pelo site, com o código da reserva.',
      'Nome, Profissional, Clinica, Endereco, Datas, Hora, Codigo, PerfilURL',
      'Agendamento confirmado com {{ .Profissional }} — código {{ .Codigo }}',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Seu horário está marcado</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! O seu agendamento com <b>{{ .Profissional }}</b>, em {{ .Clinica }}, está confirmado.</p>
  <p style="font-size:15px;line-height:1.6;"><b>{{ .Datas }}</b>, às <b>{{ .Hora }}</b> (horário de Brasília)<br>{{ .Endereco }}</p>
  <p style="font-size:15px;line-height:1.6;">Código da reserva: <b style="font-family:monospace;">{{ .Codigo }}</b></p>
  <p style="margin:24px 0;"><a href="{{ .PerfilURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Remarcar ou cancelar</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Para remarcar ou cancelar, abra a página do profissional e use o código acima. Guarde este e-mail: o código é a chave da sua reserva.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · agendamento online</p>
</div>$html$,
      80
    ),
    (
      'lembrete_de_sessao',
      'Agendamento online: lembrete da sessão',
      'Enviado à conta de paciente um dia antes de cada sessão agendada pelo site.',
      'Nome, Profissional, Clinica, Endereco, Quando, Hora, Codigo, PerfilURL',
      'Lembrete: sua sessão com {{ .Profissional }} é amanhã, às {{ .Hora }}',
      $html$<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#0F2A2E;">
  <h1 style="font-size:20px;margin:0 0 14px;">Sua sessão é amanhã</h1>
  <p style="font-size:15px;line-height:1.6;">Olá, {{ .Nome }}! Lembrete da sua sessão com <b>{{ .Profissional }}</b>, em {{ .Clinica }}:</p>
  <p style="font-size:15px;line-height:1.6;"><b>{{ .Quando }}</b>, às <b>{{ .Hora }}</b> (horário de Brasília)<br>{{ .Endereco }}</p>
  <p style="margin:24px 0;"><a href="{{ .PerfilURL }}" style="background:#0DA189;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:9px;display:inline-block;">Remarcar ou cancelar</a></p>
  <p style="font-size:13px;color:#64737A;line-height:1.6;">Não vai poder ir? Remarque ou cancele pela página do profissional com o código <b style="font-family:monospace;">{{ .Codigo }}</b>: o horário fica livre para outra pessoa.</p>
  <p style="font-size:12px;color:#93A5A3;margin-top:26px;">PerFisio · agendamento online</p>
</div>$html$,
      81
    )
  ) as m (chave, nome, descricao, variaveis, assunto, corpo, ordem);
