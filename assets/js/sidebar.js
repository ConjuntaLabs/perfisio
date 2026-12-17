/* PERFISIO — Sidebar + Topbar injetadas + guarda de autenticação
   Uso: <body data-page="pacientes" data-title="Pacientes" data-subtitle="...">
   Requer app.js e api.js carregados antes. */
(function () {
  // Guarda: páginas do app exigem login
  // sem sessão: o superadmin cuja impersonação acabou volta ao painel dele (admin/ restaura a sessão)
  if (!PF.token()) { location.href = localStorage.getItem('pf_admin_token') ? '../admin/' : '../login.html'; return; }
  const usuario = PF.user() || { nome: 'Usuário', clinica_nome: 'Minha clínica', perfil: 'gestor' };
  const esc = PF.esc;

  const body = document.body;
  const page = body.dataset.page || '';
  const title = body.dataset.title || 'PerFisio';
  const subtitle = body.dataset.subtitle || '';

  /* fisioterapeuta acessa só a agenda dele e o prontuário dos pacientes dele —
     o servidor recusa o resto; aqui a gente só não mostra o que ele não pode usar */
  const SO_AGENDA = usuario.perfil === 'fisio';
  // em Configurações o fisio só vê a aba "Minha senha" (a página esconde o resto)
  const PAGINAS_DO_FISIO = ['agenda', 'prontuarios', 'loja', 'configuracoes'];
  if (SO_AGENDA && page && !PAGINAS_DO_FISIO.includes(page)) { location.replace('agenda.html'); return; }

  /* a recepção não lê evolução nem anexo (dado de saúde) e não mexe na assinatura nem
     nos dados da clínica; a impersonação do superadmin não lê prontuário. O servidor
     dá 403 nesses casos (desenho §3.2); aqui o menu só não mostra o que não abre. */
  const RECEPCAO = usuario.perfil === 'recepcao';
  const IMPERSONANDO = usuario.impersonando === true;
  /* o superadmin fora do "entrar como" não é da equipe de clínica nenhuma: cada tela daqui
     dava "Você não faz parte da equipe desta clínica". O painel dele é o admin/ */
  if (usuario.superadmin === true && !IMPERSONANDO) { location.replace('../admin/'); return; }
  if (RECEPCAO && page === 'assinatura') { location.replace('dashboard.html'); return; }
  const FORA_DO_MENU = new Set([
    ...(RECEPCAO ? ['prontuarios', 'assinatura'] : []),
    ...(IMPERSONANDO ? ['prontuarios'] : []),
  ]);
  // quem não tem Configurações (fisio, recepção) troca a própria senha por esta entrada
  const MINHA_SENHA = { id: 'configuracoes', href: 'configuracoes.html', ico: 'chave', text: 'Minha senha' };

  /* os ícones vêm do sprite (assets/img/icones.svg), sólidos e de cor única */
  const ICO = n => `<svg class="i" aria-hidden="true"><use href="/assets/img/icones.svg#${n}"></use></svg>`;

  const NAV = SO_AGENDA ? [
    { label: 'Principal' },
    { id: 'agenda',      href: 'agenda.html',      ico: 'agenda',     text: 'Minha agenda' },
    { id: 'prontuarios', href: 'prontuarios.html', ico: 'prontuario', text: 'Prontuários' },
    { id: 'loja',        href: 'loja.html',        ico: 'loja',       text: 'Loja' },
    MINHA_SENHA,
  ] : [
    { label: 'Principal' },
    { id: 'dashboard',     href: 'dashboard.html',     ico: 'grafico',      text: 'Dashboard' },
    { id: 'agenda',        href: 'agenda.html',        ico: 'agenda',       text: 'Agenda' },
    { id: 'pacientes',     href: 'pacientes.html',     ico: 'pessoas',      text: 'Pacientes' },
    { id: 'crm',           href: 'crm.html',           ico: 'alvo',         text: 'CRM · Captação' },
    { label: 'Clínica' },
    { id: 'prontuarios',   href: 'prontuarios.html',   ico: 'prontuario',   text: 'Prontuários' },
    { id: 'financeiro',    href: 'financeiro.html',    ico: 'cartao',       text: 'Financeiro' },
    { id: 'marketing',     href: 'marketing.html',     ico: 'megafone',     text: 'Marketing' },
    { id: 'aprovacoes',    href: 'aprovacoes.html',    ico: 'celular',      text: 'Aprovações' },
    { id: 'equipe',        href: 'equipe.html',        ico: 'estetoscopio', text: 'Equipe' },
    { id: 'relatorios',    href: 'relatorios.html',    ico: 'subindo',      text: 'Relatórios' },
    { id: 'cursos',        href: 'cursos.html',        ico: 'ideia',        text: 'Cursos' },
    { id: 'vagas',         href: 'vagas.html',         ico: 'maleta',       text: 'Vagas' },
    { id: 'loja',          href: 'loja.html',          ico: 'loja',         text: 'Loja · 5% off' },
    { id: 'assinatura',    href: 'assinatura.html',    ico: 'recibo',       text: 'Assinatura' },
    RECEPCAO ? MINHA_SENHA
      : { id: 'configuracoes', href: 'configuracoes.html', ico: 'engrenagem',   text: 'Configurações' },
  ].filter(n => !n.id || !FORA_DO_MENU.has(n.id));

  const navHtml = NAV.map(n => n.label
    ? `<div class="nav-label">${n.label}</div>`
    : `<a class="nav-item${n.id === page ? ' active' : ''}" href="${n.href}">
         <span class="ico">${ICO(n.ico)}</span>${n.text}</a>`
  ).join('');

  const PERFIS = { gestor: 'Gestor(a)', fisio: 'Fisioterapeuta', recepcao: 'Recepção' };

  const sidebar = document.createElement('aside');
  sidebar.className = 'sidebar';
  sidebar.innerHTML = `
    <div class="brand">
      <a href="../index.html" style="display:block;">
        <img class="logo-img" src="../assets/img/logo-perfisio-branco.svg" alt="PerFisio" width="164" height="28">
      </a>
      <div class="logo-sub">Gestão &amp; CRM</div>
    </div>
    <nav>${navHtml}</nav>
    <div class="user-box">
      <div class="avatar">${esc(App.iniciais(usuario.nome))}</div>
      <div style="min-width:0;">
        <div class="u-name">${esc(usuario.nome)}</div>
        <div class="u-role">${esc(PERFIS[usuario.perfil] || usuario.perfil)} · ${esc(usuario.clinica_nome || '')}</div>
      </div>
      <button class="logout" title="${IMPERSONANDO ? 'Voltar ao painel' : 'Sair'}" id="pfLogout"><svg class="i" aria-hidden="true"><use href="/assets/img/icones.svg#sair"></use></svg></button>
    </div>`;

  const topbar = document.createElement('header');
  topbar.className = 'topbar';
  topbar.innerHTML = `
    <div>
      <h1>${title}</h1>
      ${subtitle ? `<div class="subtitle">${subtitle}</div>` : ''}
    </div>
    <div class="spacer"></div>
    ${SO_AGENDA ? '' : '<div class="search"><svg class="i" aria-hidden="true"><use href="/assets/img/icones.svg#busca"></use></svg> <input type="text" placeholder="Buscar paciente..." id="pfGlobalSearch"></div>'}
    <div class="sino-wrap">
      <button class="sino-btn" id="pfSino" title="Avisos" aria-label="Avisos">
        ${ICO('sino')}<span class="sino-contador" id="pfSinoContador" hidden></span>
      </button>
      <div class="sino-pop" id="pfSinoPop" hidden>
        <div class="sino-topo">
          <strong>Avisos</strong>
          <button type="button" id="pfSinoLidas">Marcar todos como lidos</button>
        </div>
        <div class="sino-lista" id="pfSinoLista"></div>
      </div>
    </div>`;

  const shell = document.createElement('div');
  shell.className = 'app-shell';
  const main = document.createElement('div');
  main.className = 'main';

  // move o conteúdo existente do body para dentro de .main > .content
  const content = document.createElement('div');
  content.className = 'content';
  while (body.firstChild) content.appendChild(body.firstChild);

  main.appendChild(topbar);
  main.appendChild(content);
  shell.appendChild(sidebar);
  shell.appendChild(main);
  body.appendChild(shell);

  // na impersonação, "sair" é voltar ao painel: senão o token do superadmin ficava guardado no navegador
  sidebar.querySelector('#pfLogout').addEventListener('click', () => (IMPERSONANDO ? voltarAoPainel() : PF.logout()));

  /* ---------- sino de avisos ----------
     O que chegou enquanto ninguém olhava: agendamento pelo site, remarcação,
     cancelamento, contato novo e avaliação. Recarrega sozinho a cada 20s e
     quando a aba volta para a frente; toca um aviso curto quando sobe o número. */
  (function sino() {
    const btn = document.getElementById('pfSino');
    const pop = document.getElementById('pfSinoPop');
    const contador = document.getElementById('pfSinoContador');
    const lista = document.getElementById('pfSinoLista');
    if (!btn) return;
    const ICONE = { agenda: 'agenda', cancelamento: 'faltou', lead: 'pessoa', avaliacao: 'estrela', equipe: 'pessoas', info: 'sino' };

    const quando = iso => {
      const s = (Date.now() - new Date(iso).getTime()) / 1000;
      if (s < 60) return 'agora';
      if (s < 3600) return `há ${Math.floor(s / 60)} min`;
      if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
      return new Date(iso).toLocaleDateString('pt-BR');
    };

    /* aviso sonoro curto — o navegador só deixa tocar depois do primeiro gesto */
    let audio = null, ultimoSom = 0;
    const destravar = () => { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === 'suspended') audio.resume(); } catch (e) {} };
    ['click', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, destravar, { once: true, passive: true }));
    function tocar() {
      if (!audio || Date.now() - ultimoSom < 1500) return;
      ultimoSom = Date.now();
      try {
        const t0 = audio.currentTime;
        [[880, 0], [1174.66, .12]].forEach(([hz, atraso]) => {
          const o = audio.createOscillator(), g = audio.createGain();
          o.type = 'sine'; o.frequency.value = hz; o.connect(g); g.connect(audio.destination);
          const i = t0 + atraso;
          g.gain.setValueAtTime(0.0001, i);
          g.gain.exponentialRampToValueAtTime(0.18, i + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, i + 0.2);
          o.start(i); o.stop(i + 0.22);
        });
      } catch (e) {}
    }

    let anterior = null;
    async function carregar() {
      let d;
      try { d = await PF.api('/api/notificacoes'); } catch (e) { return; }
      contador.textContent = d.naoLidas > 99 ? '99+' : d.naoLidas;
      contador.hidden = !d.naoLidas;
      if (anterior !== null && d.naoLidas > anterior) tocar();
      anterior = d.naoLidas;
      lista.innerHTML = d.itens.length ? d.itens.map(n => `
        <a class="sino-item${n.lida ? '' : ' nova'}" href="${PF.urlSegura(n.link)}">
          <span class="sino-ico">${ICO(ICONE[n.tipo] || 'sino')}</span>
          <span>
            <b>${esc(n.titulo)}</b>
            ${n.texto ? `<em>${esc(n.texto)}</em>` : ''}
            <time>${quando(n.criado_em)}</time>
          </span>
        </a>`).join('')
        : '<div class="sino-vazio">Nenhum aviso por enquanto.</div>';
    }

    btn.addEventListener('click', e => {
      e.stopPropagation();
      pop.hidden = !pop.hidden;
      if (!pop.hidden) carregar();
    });
    document.addEventListener('click', e => { if (!pop.hidden && !pop.contains(e.target) && !btn.contains(e.target)) pop.hidden = true; });
    document.getElementById('pfSinoLidas').addEventListener('click', async e => {
      e.stopPropagation();
      try { await PF.api('/api/notificacoes/lidas', { method: 'POST' }); await carregar(); } catch (err) {}
    });
    carregar();
    setInterval(carregar, 20000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) carregar(); });
  })();

  /* profissional em mais de uma clínica: escolhe em qual está agora (prontuários e cadastros
     são de cada clínica; a agenda soma todas) e responde aos convites de clínicas novas */
  (async function clinicasDoProfissional() {
    let eu;
    try { eu = await PF.api('/api/me'); } catch (e) { return; }
    PF.setSession(PF.token(), { ...(PF.user() || {}), ...eu });
    // o perfil depende da clínica em uso (gestora aqui, fisioterapeuta ou recepção na outra): recarrega com o menu certo
    const menuDe = p => (p === 'fisio' || p === 'recepcao' ? p : 'gestor');
    if (menuDe(usuario.perfil) !== menuDe(eu.perfil)) { location.reload(); return; }

    const vinculos = eu.vinculos || [];
    if (vinculos.length > 1) {
      const box = document.createElement('div');
      box.style.cssText = 'padding:0 14px 12px;';
      box.innerHTML = `<label style="display:block;font-size:.66rem;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:rgba(255,255,255,.55);margin:0 0 5px 2px;">Clínica em uso</label>
        <select style="width:100%;background:rgba(255,255,255,.1);color:#fff;border:1px solid rgba(255,255,255,.22);border-radius:9px;padding:8px 10px;font-size:.8rem;font-weight:600;">
          ${vinculos.map(v => `<option style="color:#1d2b28;" value="${v.clinica_id}"${v.clinica_id === eu.clinica_id ? ' selected' : ''}>${esc(v.clinica_nome)}</option>`).join('')}
        </select>`;
      box.querySelector('select').addEventListener('change', async e => {
        PF.setClinica(e.target.value === eu.clinica_origem ? null : e.target.value);
        try { PF.setSession(PF.token(), { ...(PF.user() || {}), ...(await PF.api('/api/me')) }); } catch (err) {}
        location.href = 'agenda.html';
      });
      sidebar.querySelector('.user-box').before(box);
    }

    let convites = [];
    try { convites = await PF.api('/api/convites'); } catch (e) { return; }
    convites.forEach(cv => {
      const barra = document.createElement('div');
      barra.style.cssText = 'background:var(--primary-soft);border-bottom:1px solid #BFE5DD;color:var(--primary-dark);' +
        'padding:12px 20px;font-size:.85rem;display:flex;gap:10px 12px;align-items:center;flex-wrap:wrap;';
      barra.innerHTML = `<svg class="i" aria-hidden="true"><use href="/assets/img/icones.svg#hospital"></use></svg> <span style="flex:1;min-width:240px;line-height:1.5;"><b>${esc(cv.clinica_nome)}</b> convidou você para atender também por lá.
        Sua agenda continua uma só: a clínica vê apenas os pacientes dela e, dos seus outros horários, só que estão ocupados.</span>
        <button class="btn btn-primary btn-sm" type="button" data-a="aceitar">Aceitar</button>
        <button class="btn btn-ghost btn-sm" type="button" data-a="recusar">Recusar</button>`;
      barra.querySelectorAll('button').forEach(b => b.addEventListener('click', async () => {
        barra.querySelectorAll('button').forEach(x => { x.disabled = true; });
        try {
          const r = await PF.api(`/api/convites/${cv.id}/${b.dataset.a}`, { method: 'POST' });
          App.toast(b.dataset.a === 'aceitar' ? `Pronto! Agora você também atende na ${r.clinica_nome}` : 'Convite recusado');
          setTimeout(() => location.reload(), 900);
        } catch (err) {
          App.toast(err.message, 'error');
          barra.querySelectorAll('button').forEach(x => { x.disabled = false; });
        }
      }));
      main.insertBefore(barra, content);
    });
  })();

  /* aviso de e-mail não confirmado (some sozinho quando o usuário confirma) */
  (async function avisoVerificacao() {
    let v;
    try { v = await PF.api('/api/auth/verificacao'); } catch (e) { return; }
    if (!v || v.email_verificado) return;
    const barra = document.createElement('div');
    barra.style.cssText = 'background:var(--amber-soft);border-bottom:1px solid #EED9B8;color:var(--amber);' +
      'padding:11px 20px;font-size:.85rem;font-weight:600;display:flex;gap:12px;align-items:center;flex-wrap:wrap;';
    barra.innerHTML = `<svg class="i" aria-hidden="true"><use href="/assets/img/icones.svg#email"></use></svg> <span style="flex:1;min-width:220px;">Confirme seu e-mail — enviamos um link para <b>${esc(v.email)}</b>.</span>
      <button class="btn btn-soft btn-sm" type="button">Reenviar e-mail</button>`;
    const botao = barra.querySelector('button');
    botao.addEventListener('click', async () => {
      botao.disabled = true; botao.textContent = 'Enviando...';
      try {
        const r = await PF.api('/api/auth/reenviar-verificacao', { method: 'POST' });
        if (r.jaVerificado) { barra.remove(); App.toast('E-mail já confirmado!'); return; }
        App.toast(r.enviado ? 'Link reenviado — confira sua caixa de entrada' : 'Envio de e-mail ainda não configurado no servidor',
          r.enviado ? 'success' : 'error');
      } catch (e) { App.toast(e.message, 'error'); }
      botao.disabled = false; botao.textContent = 'Reenviar e-mail';
    });
    main.insertBefore(barra, content);
  })();

  /* modo superadmin (impersonação): faixa fixa para voltar ao painel. O token do
     superadmin fica guardado em pf_admin_token (admin/index.html, entrarComo); a
     sessão da impersonação acaba no servidor antes da troca (desenho §8.3, item 2). */
  async function voltarAoPainel() {
    const tokenAdmin = localStorage.getItem('pf_admin_token');
    const usuarioAdmin = localStorage.getItem('pf_admin_user');
    await PF.encerrarNoServidor(PF.token());
    localStorage.removeItem('pf_admin_token');
    localStorage.removeItem('pf_admin_user');
    localStorage.removeItem('pf_clinica');
    if (tokenAdmin) {
      localStorage.setItem('pf_token', tokenAdmin);
      localStorage.setItem('pf_user', usuarioAdmin || '{}');
    } else { // sem a sessão do superadmin guardada: o painel pede o login de novo
      localStorage.removeItem('pf_token');
      localStorage.removeItem('pf_user');
    }
    location.href = '../admin/';
  }
  if (IMPERSONANDO) {
    const faixa = document.createElement('div');
    faixa.style.cssText = 'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:300;' +
      'background:#4A3480;color:#fff;padding:10px 18px;border-radius:99px;display:flex;gap:12px;align-items:center;' +
      'font-size:.84rem;font-weight:600;box-shadow:0 8px 30px rgba(0,0,0,.3);';
    faixa.innerHTML = `<svg class="i" aria-hidden="true"><use href="/assets/img/icones.svg#trocar"></use></svg> Você está vendo o sistema como <b>${esc(usuario.clinica_nome || 'a clínica')}</b>
      <button style="background:#fff;color:#4A3480;border:none;border-radius:99px;padding:6px 14px;font-weight:700;font-size:.8rem;cursor:pointer;">
        Voltar ao painel</button>`;
    faixa.querySelector('button').addEventListener('click', e => { e.currentTarget.disabled = true; voltarAoPainel(); });
    document.body.appendChild(faixa);
  }
  const busca = topbar.querySelector('#pfGlobalSearch');
  if (busca) busca.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.value.trim())
      location.href = 'pacientes.html?q=' + encodeURIComponent(e.target.value.trim());
  });
})();
