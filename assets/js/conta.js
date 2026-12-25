/* PERFISIO — conta do paciente (agendamento online)
   Uso: await Conta.exigir()  → resolve com a conta logada, abrindo a modal se precisar.
   Guarda a sessão em localStorage (pf_conta_token / pf_conta). */
window.Conta = (function () {
  const TOKEN = 'pf_conta_token', DADOS = 'pf_conta';

  const token = () => localStorage.getItem(TOKEN);
  const atual = () => { try { return JSON.parse(localStorage.getItem(DADOS)); } catch { return null; } };
  function salvar(t, c) {
    localStorage.setItem(TOKEN, t); localStorage.setItem(DADOS, JSON.stringify(c));
    if (c && c.email_verificado === false) avisarEmail(c.email); else esconderAviso();
  }
  function limpar() { localStorage.removeItem(TOKEN); localStorage.removeItem(DADOS); esconderAviso(); }
  /* Sair encerra a sessão no servidor (senão o token vale até vencer). O
     navegador limpa na hora (a tela relê Conta.atual() logo em seguida); a
     chamada segue com o token guardado, e uma falha não segura ninguém. */
  function sair() {
    const t = token();
    const fim = t
      ? fetch('/api/conta/sair', {
          method: 'POST', keepalive: true,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: '{}',
        }).catch(() => {})
      : Promise.resolve();
    limpar();
    return fim;
  }

  /* O erro guarda o que a API manda (desenho §0.4): `codigo`, `campo`, `status`, `requestId` */
  async function api(caminho, body, metodo) {
    const headers = { 'Content-Type': 'application/json' };
    if (token()) headers.Authorization = 'Bearer ' + token();
    const res = await fetch(caminho, {
      method: metodo || (body ? 'POST' : 'GET'), headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const dados = await res.json().catch(() => ({}));
    if (!res.ok) {
      const requestId = dados.requestId || res.headers.get('X-Request-Id') || '';
      let msg = dados.erro || 'Erro na requisição';
      if (res.status >= 500 && requestId) msg += ` (código do erro: ${requestId})`;
      // agendar e avaliar pedem o e-mail confirmado: o aviso com o reenvio aparece sozinho
      if (res.status === 403 && dados.codigo === 'EMAIL_NAO_VERIFICADO') avisarEmail((atual() || {}).email);
      throw Object.assign(new Error(msg), {
        status: res.status, codigo: dados.codigo || null, campo: dados.campo || null,
        detalhes: dados.detalhes || null, requestId,
      });
    }
    return dados;
  }
  const apagar = caminho => api(caminho, null, 'DELETE');

  const CSS = `
    .cta-overlay { position: fixed; inset: 0; background: rgba(10,20,22,.55); z-index: 200;
      display: none; align-items: center; justify-content: center; padding: 20px; }
    .cta-overlay.aberta { display: flex; }
    .cta-modal { background: #fff; border-radius: 16px; width: 100%; max-width: 400px;
      box-shadow: 0 22px 60px rgba(0,0,0,.3); overflow: hidden; font-family: Inter, sans-serif; }
    .cta-topo { padding: 22px 24px 0; }
    .cta-topo h3 { font-size: 1.12rem; font-weight: 800; color: #0F2A2E; letter-spacing: -.3px; }
    .cta-topo p { font-size: .84rem; color: #64737A; line-height: 1.55; margin-top: 6px; }
    .cta-abas { display: flex; gap: 4px; padding: 18px 24px 0; }
    .cta-abas button { flex: 1; border: none; background: none; padding: 9px 0 11px; font-family: inherit;
      font-size: .88rem; font-weight: 700; color: #64737A; cursor: pointer; border-bottom: 2px solid #E4EBEA; }
    .cta-abas button.on { color: #0A8270; border-bottom-color: #0DA189; }
    .cta-corpo { padding: 18px 24px 24px; }
    .cta-corpo label { display: block; font-size: .78rem; font-weight: 600; color: #0F2A2E; margin-bottom: 5px; }
    .cta-corpo input { width: 100%; border: 1px solid #DDE6E4; border-radius: 9px; padding: 10px 12px;
      font-size: .92rem; font-family: inherit; margin-bottom: 12px; color: #0F2A2E; background: #fff; }
    .cta-corpo input:focus { outline: none; border-color: #0DA189; }
    .cta-erro { display: none; background: #FBE9E9; color: #D64545; border-radius: 8px;
      padding: 9px 12px; font-size: .82rem; font-weight: 600; margin-bottom: 12px; }
    .cta-btn { width: 100%; border: none; background: #0DA189; color: #fff; border-radius: 9px;
      padding: 12px; font-size: .92rem; font-weight: 700; font-family: inherit; cursor: pointer; }
    .cta-btn:disabled { opacity: .6; cursor: default; }
    .cta-fechar { background: none; border: none; font-size: .8rem; color: #64737A; cursor: pointer;
      font-family: inherit; display: block; margin: 12px auto 0; }
    .cta-google { padding: 0 24px 4px; }
    .cta-google .gbtn { display: flex; justify-content: center; min-height: 44px; }
    .cta-ou { display: flex; align-items: center; gap: 10px; color: #93A5A3; font-size: .74rem;
      font-weight: 600; text-transform: uppercase; letter-spacing: 1px; padding: 14px 24px 0; }
    .cta-ou::before, .cta-ou::after { content: ''; flex: 1; height: 1px; background: #E4EBEA; }
    .cta-ok { background: #E1F4F0; color: #0A8270; border-radius: 8px; padding: 9px 12px; font-size: .82rem;
      font-weight: 600; margin-bottom: 12px; line-height: 1.5; }
    .cta-link { background: none; border: none; padding: 0; font-family: inherit; font-size: .8rem; font-weight: 700;
      color: #0A8270; cursor: pointer; display: block; margin: -4px 0 12px auto; }
    .cta-captcha { margin: 2px 0 12px; min-height: 0; }
    .cta-aviso { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); z-index: 210;
      width: calc(100% - 32px); max-width: 460px; background: #FFF8E8; border: 1px solid #F1D79A; border-radius: 12px;
      box-shadow: 0 12px 34px rgba(0,0,0,.16); padding: 14px 16px; font-family: Inter, sans-serif; font-size: .84rem;
      color: #5B4A1E; line-height: 1.5; }
    .cta-aviso b { color: #0F2A2E; }
    .cta-aviso .acoes { display: flex; gap: 10px; align-items: center; margin-top: 10px; flex-wrap: wrap; }
    .cta-aviso button { border: none; border-radius: 8px; padding: 7px 12px; font-family: inherit; font-size: .8rem;
      font-weight: 700; cursor: pointer; }
    .cta-aviso .reenviar { background: #0DA189; color: #fff; }
    .cta-aviso .reenviar:disabled { opacity: .6; cursor: default; }
    .cta-aviso .fechar { background: none; color: #64737A; }
    .cta-aviso .msg { font-size: .78rem; font-weight: 600; }
  `;
  let estiloPosto = false;
  function porEstilo() {
    if (estiloPosto) return;
    const estilo = document.createElement('style');
    estilo.textContent = CSS;
    document.head.appendChild(estilo);
    estiloPosto = true;
  }

  let overlay = null, resolver = null, aba = 'entrar';
  const PADRAO = { titulo: 'Falta pouco para confirmar', texto: 'Sua conta guarda os agendamentos e deixa remarcar em um clique.' };
  let textos = PADRAO;

  function montar() {
    if (overlay) return overlay;
    porEstilo();

    overlay = document.createElement('div');
    overlay.className = 'cta-overlay';
    overlay.innerHTML = `
      <div class="cta-modal" role="dialog" aria-modal="true">
        <div class="cta-topo">
          <h3>Falta pouco para confirmar</h3>
          <p>Sua conta guarda os agendamentos e deixa remarcar em um clique.</p>
        </div>
        <div class="cta-google" id="ctaGoogleBox" style="display:none;">
          <div class="gbtn" id="ctaGoogle"></div>
          <div class="cta-ou">ou com e-mail</div>
        </div>
        <div class="cta-abas">
          <button type="button" data-aba="entrar">Entrar</button>
          <button type="button" data-aba="criar">Criar conta</button>
        </div>
        <div class="cta-corpo">
          <div class="cta-erro" id="ctaErro"></div>
          <div class="cta-ok" id="ctaAviso" style="display:none;"></div>
          <div id="ctaCampos"></div>
          <div class="cta-captcha" id="ctaCaptcha"></div>
          <button class="cta-btn" id="ctaOk"></button>
          <button class="cta-fechar" id="ctaCancelar">Agora não</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    overlay.querySelectorAll('.cta-abas button').forEach(b =>
      b.addEventListener('click', () => { aba = b.dataset.aba; render(); }));
    overlay.querySelector('#ctaOk').addEventListener('click', enviar);
    overlay.querySelector('#ctaCancelar').addEventListener('click', () => fechar(null));
    overlay.addEventListener('click', e => { if (e.target === overlay) fechar(null); });
    return overlay;
  }

  /* botão oficial do Google (só aparece com GOOGLE_CLIENT_ID configurado) */
  let googlePronto = false;
  async function prepararGoogle() {
    if (googlePronto) return;
    let clientId = null;
    try { clientId = (await (await fetch('/api/public/config')).json()).google; } catch (e) { return; }
    if (!clientId) return;
    await new Promise((ok, falhou) => {
      if (window.google?.accounts?.id) return ok();
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true; s.defer = true; s.onload = ok; s.onerror = falhou;
      document.head.appendChild(s);
    }).catch(() => {});
      // o onload nem sempre chega (script em cache, bloqueio momentâneo): espera o
      // objeto do Google aparecer por até 3s antes de desistir
      for (let i = 0; i < 30 && !window.google?.accounts?.id; i++) await new Promise(r => setTimeout(r, 100));
    if (!window.google?.accounts?.id) return;
    window.google.accounts.id.initialize({ client_id: clientId, callback: entrarComGoogle });
    window.google.accounts.id.renderButton(overlay.querySelector('#ctaGoogle'),
      { theme: 'outline', size: 'large', text: 'continue_with', locale: 'pt-BR', width: 320 });
    overlay.querySelector('#ctaGoogleBox').style.display = '';
    googlePronto = true;
  }

  async function entrarComGoogle(resposta) {
    try {
      const r = await api('/api/conta/google', { credential: resposta.credential });
      salvar(r.token, r.conta);
      fechar(r.conta);
    } catch (e) { erro(e.message); }
  }

  /* o captcha (Turnstile) dos formulários que criam conta ou mandam e-mail;
     sem app.js na página, ou com o captcha desligado no ambiente, vai vazio */
  const comCaptcha = () => aba === 'criar' || aba === 'esqueci';
  const pegarCaptcha = () => (window.App && App.captcha ? App.captcha(overlay.querySelector('#ctaCaptcha')) : Promise.resolve(''));

  function render() {
    const emailAntes = (overlay.querySelector('#ctaEmail') || {}).value || '';
    overlay.querySelector('.cta-topo h3').textContent = aba === 'esqueci' ? 'Criar uma nova senha' : textos.titulo;
    overlay.querySelector('.cta-topo p').textContent = aba === 'esqueci'
      ? 'Informe o e-mail da sua conta. Se ele estiver cadastrado, enviamos um link para criar uma nova senha.'
      : textos.texto;
    overlay.querySelectorAll('.cta-abas button').forEach(b => b.classList.toggle('on', b.dataset.aba === aba));
    overlay.querySelector('#ctaErro').style.display = 'none';
    overlay.querySelector('#ctaAviso').style.display = 'none';
    overlay.querySelector('#ctaOk').disabled = false;
    overlay.querySelector('#ctaOk').textContent = { entrar: 'Entrar e confirmar', criar: 'Criar conta e confirmar', esqueci: 'Enviar link' }[aba];
    overlay.querySelector('#ctaCampos').innerHTML = aba === 'entrar' ? `
      <label>E-mail</label><input type="email" id="ctaEmail" autocomplete="email" placeholder="voce@email.com">
      <label>Senha</label><input type="password" id="ctaSenha" autocomplete="current-password" placeholder="••••••••">
      <button type="button" class="cta-link" id="ctaEsqueci">Esqueci a senha</button>`
      : aba === 'esqueci' ? `
      <label>E-mail</label><input type="email" id="ctaEmail" autocomplete="email" placeholder="voce@email.com">`
      : `
      <label>Seu nome</label><input type="text" id="ctaNome" autocomplete="name" placeholder="Nome e sobrenome">
      <label>E-mail</label><input type="email" id="ctaEmail" autocomplete="email" placeholder="voce@email.com">
      <label>WhatsApp</label><input type="tel" id="ctaTel" autocomplete="tel" placeholder="(51) 9 0000-0000">
      <label>Senha</label><input type="password" id="ctaSenha" autocomplete="new-password" placeholder="mínimo 8 caracteres">`;
    if (emailAntes) overlay.querySelector('#ctaEmail').value = emailAntes;
    const esqueci = overlay.querySelector('#ctaEsqueci');
    if (esqueci) esqueci.addEventListener('click', () => { aba = 'esqueci'; render(); });
    const caixaCaptcha = overlay.querySelector('#ctaCaptcha');
    caixaCaptcha.style.display = comCaptcha() ? '' : 'none';
    if (comCaptcha() && window.App && App.captcha) App.captcha.preparar(caixaCaptcha);
    const primeiro = overlay.querySelector('#ctaCampos input');
    if (primeiro) setTimeout(() => primeiro.focus(), 50);
    overlay.querySelectorAll('#ctaCampos input').forEach(i =>
      i.addEventListener('keydown', e => { if (e.key === 'Enter') enviar(); }));
  }

  function erro(msg) {
    const el = overlay.querySelector('#ctaErro');
    el.textContent = msg; el.style.display = 'block';
  }

  async function enviar() {
    const btn = overlay.querySelector('#ctaOk');
    if (btn.disabled) return;
    const v = id => (overlay.querySelector('#' + id) || {}).value?.trim() || '';
    if (aba === 'criar' && v('ctaSenha').length < 8) { erro('A senha precisa de pelo menos 8 caracteres.'); return; }
    if (aba === 'esqueci' && !v('ctaEmail')) { erro('Informe o e-mail da sua conta.'); return; }
    btn.disabled = true;
    const rotulo = btn.textContent;
    btn.textContent = 'Aguarde...';
    overlay.querySelector('#ctaErro').style.display = 'none';
    try {
      if (aba === 'esqueci') {
        const captcha = await pegarCaptcha();
        await api('/api/conta/esqueci-senha', { email: v('ctaEmail'), captcha });
        const ok = overlay.querySelector('#ctaAviso');
        ok.textContent = 'Se houver conta com esse e-mail, enviamos um link para criar uma nova senha.';
        ok.style.display = 'block';
        btn.disabled = false; btn.textContent = rotulo;
        return;
      }
      let r;
      if (aba === 'entrar') {
        r = await api('/api/conta/login', { email: v('ctaEmail'), senha: v('ctaSenha') });
      } else {
        const captcha = await pegarCaptcha();
        r = await api('/api/conta/registrar', { nome: v('ctaNome'), email: v('ctaEmail'), telefone: v('ctaTel'), senha: v('ctaSenha'), captcha });
      }
      salvar(r.token, r.conta);
      fechar(r.conta);
    } catch (e) {
      erro(e.message);
      btn.disabled = false; btn.textContent = rotulo;
    }
  }

  function fechar(conta) {
    overlay.classList.remove('aberta');
    const f = resolver; resolver = null;
    if (f) f(conta);
  }

  function abrir(inicial, msgs) {
    montar();
    textos = msgs || PADRAO;
    aba = inicial || 'entrar';
    render();
    overlay.classList.add('aberta');
    prepararGoogle();
    return new Promise(res => { resolver = res; });
  }

  /* garante uma conta logada: devolve a conta ou null se a pessoa desistir */
  async function exigir(msgs) {
    if (token()) {
      try { const r = await api('/api/conta/me'); salvar(token(), r.conta); return r.conta; }
      catch (e) { limpar(); }
    }
    return abrir('entrar', msgs);
  }

  /* ---------- "confirme seu e-mail" (desenho §8.3, item 6) ----------
     Agendar e avaliar pedem o e-mail confirmado (403 EMAIL_NAO_VERIFICADO).
     O aviso aparece quando a conta chega sem a confirmação e quando a API
     recusa por isso, com o botão de mandar o link de novo. */
  let aviso = null;
  function esconderAviso() { if (aviso) aviso.style.display = 'none'; }
  function avisarEmail(email) {
    if (!document.body) return;
    porEstilo();
    if (!aviso) {
      aviso = document.createElement('div');
      aviso.className = 'cta-aviso';
      aviso.setAttribute('role', 'status');
      aviso.innerHTML = `
        <div><b>Confirme seu e-mail.</b> <span class="txt"></span></div>
        <div class="acoes">
          <button type="button" class="reenviar">Reenviar o link</button>
          <button type="button" class="fechar">Fechar</button>
          <span class="msg"></span>
        </div>`;
      document.body.appendChild(aviso);
      aviso.querySelector('.fechar').addEventListener('click', esconderAviso);
      aviso.querySelector('.reenviar').addEventListener('click', reenviarVerificacao);
    }
    aviso.querySelector('.txt').textContent = (email
      ? `Enviamos um link para ${email}.`
      : 'Enviamos um link para o seu e-mail.') + ' Abra-o para poder agendar e avaliar pelo PerFisio.';
    aviso.querySelector('.msg').textContent = '';
    aviso.querySelector('.reenviar').disabled = false;
    aviso.style.display = '';
  }
  async function reenviarVerificacao() {
    const btn = aviso.querySelector('.reenviar'), msg = aviso.querySelector('.msg');
    btn.disabled = true; msg.textContent = 'Enviando...';
    try {
      const r = await api('/api/conta/reenviar-verificacao', {});
      if (r && r.jaVerificado) {
        const c = atual();
        if (c) localStorage.setItem(DADOS, JSON.stringify({ ...c, email_verificado: true }));
        msg.textContent = 'Seu e-mail já está confirmado.';
      } else {
        msg.textContent = 'Link enviado' + (r && r.para ? ` para ${r.para}` : '') + '. Confira também o spam.';
      }
    } catch (e) {
      msg.textContent = e.message;
      btn.disabled = false;
    }
  }
  // a conta guardada sem a confirmação: confere de novo (pode ter confirmado em outra aba) e avisa
  function conferirAoAbrir() {
    const c = atual();
    if (!token() || !c || c.email_verificado !== false) return;
    api('/api/conta/me').then(r => salvar(token(), r.conta)).catch(() => {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', conferirAoAbrir);
  else conferirAoAbrir();

  return { token, atual, exigir, abrir, sair, api, apagar, avisarEmail };
})();
