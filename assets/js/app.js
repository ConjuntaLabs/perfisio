/* PERFISIO — helpers + dados compartilhados (mock) */
window.App = (function () {

  /* ---------- Fisioterapeutas (compartilhado entre páginas) ---------- */
  const FISIOS = [
    { id: 'camila', nome: 'Camila Rocha',  cor: '#0DA189', crefito: 'CREFITO-3 45.678-F', esp: 'Ortopedia e Traumato' },
    { id: 'rafael', nome: 'Rafael Nunes',  cor: '#2D7DD2', crefito: 'CREFITO-3 51.230-F', esp: 'Fisioterapia Esportiva' },
    { id: 'marina', nome: 'Marina Alves',  cor: '#7C5CBF', crefito: 'CREFITO-3 48.902-F', esp: 'Pilates Clínico · RPG' },
    { id: 'pedro',  nome: 'Pedro Sampaio', cor: '#D9820B', crefito: 'CREFITO-3 55.114-F', esp: 'Neurofuncional' },
  ];
  const fisio = id => FISIOS.find(f => f.id === id);
  const iniciais = nome => nome.split(' ').map(p => p[0]).slice(0, 2).join('').toUpperCase();

  /* ---------- Toast ---------- */
  let toastWrap;
  function toast(msg, type = 'success') {
    if (!toastWrap) {
      toastWrap = document.createElement('div');
      toastWrap.className = 'toast-wrap';
      document.body.appendChild(toastWrap);
    }
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    const ico = { success: '<svg class="i" aria-hidden="true"><use href="/assets/img/icones.svg#verificado"></use></svg>', error: '<svg class="i" aria-hidden="true"><use href="/assets/img/icones.svg#aviso"></use></svg>', info: '<svg class="i" aria-hidden="true"><use href="/assets/img/icones.svg#ideia"></use></svg>' }[type] || '';
    // a mensagem entra como texto: muitas levam o nome de um paciente ou a frase da API
    el.innerHTML = `${ico} <span></span>`;
    el.querySelector('span').textContent = msg == null ? '' : String(msg);
    toastWrap.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 3200);
    setTimeout(() => el.remove(), 3600);
  }

  /* ---------- Modal ---------- */
  function openModal(id) {
    const m = document.getElementById(id);
    if (m) { m.classList.add('open'); }
  }
  function closeModal(id) {
    const m = document.getElementById(id);
    if (m) m.classList.remove('open');
  }
  document.addEventListener('click', e => {
    if (e.target.classList && e.target.classList.contains('modal-overlay')) {
      e.target.classList.remove('open');
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') document.querySelectorAll('.modal-overlay.open').forEach(m => m.classList.remove('open'));
  });

  /* ---------- Formatação ---------- */
  const money = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  const moneyShort = v => v >= 1e6 ? `R$ ${(v / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
    : `R$ ${(v / 1e3).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;

  /* ---------- Tabs ---------- */
  function initTabs(container) {
    const tabs = container.querySelectorAll('.tab');
    tabs.forEach(t => t.addEventListener('click', () => {
      tabs.forEach(x => x.classList.remove('active'));
      t.classList.add('active');
      const target = t.dataset.tab;
      container.parentElement.querySelectorAll('[data-tab-panel]').forEach(p => {
        p.style.display = p.dataset.tabPanel === target ? '' : 'none';
      });
    }));
  }
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.tabs[data-auto]').forEach(initTabs);
  });

  /* ---------- Captcha (Turnstile, desenho §0.5 e §8.1 item 4) ----------
     App.captcha(elemento) devolve uma Promise com o token do widget posto
     dentro de `elemento` (desenhado na primeira chamada; chame antes, ao
     abrir o formulário, para o visitante já resolver enquanto preenche).
     O token vale uma vez: a chamada seguinte no mesmo elemento reinicia o
     widget e espera um novo. Sem chave em GET /api/public/config
     (`turnstile` vazio: captcha desligado no ambiente), devolve '' na hora,
     sem desenhar nada. A API confere o campo `captcha` do corpo. */
  let chaveDoCaptcha = null, scriptDoCaptcha = null;
  const widgets = new Map();
  const lerChaveDoCaptcha = () => (chaveDoCaptcha = chaveDoCaptcha || fetch('/api/public/config')
    .then(r => (r.ok ? r.json() : {})).then(c => (c && typeof c.turnstile === 'string' ? c.turnstile : ''))
    .catch(() => { chaveDoCaptcha = null; return ''; }));
  const carregarTurnstile = () => (scriptDoCaptcha = scriptDoCaptcha || new Promise((ok, falha) => {
    if (window.turnstile) return ok(window.turnstile);
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = () => ok(window.turnstile);
    s.onerror = () => { scriptDoCaptcha = null; falha(new Error('Não foi possível carregar a verificação anti-robô. Recarregue a página.')); };
    document.head.appendChild(s);
  }));
  async function widgetDoCaptcha(elemento) {
    const el = typeof elemento === 'string' ? document.getElementById(elemento) : elemento;
    const chave = await lerChaveDoCaptcha();
    if (!chave || !el) return null;
    const ts = await carregarTurnstile();
    let w = widgets.get(el);
    if (!w) {
      w = { ts, token: null, usado: false, esperando: [] };
      widgets.set(el, w);
      w.id = ts.render(el, {
        sitekey: chave, language: 'pt-br',
        callback: (t) => { w.token = t; w.esperando.splice(0).forEach(f => f.ok(t)); },
        'expired-callback': () => { w.token = null; },
        'error-callback': () => {
          w.token = null;
          w.esperando.splice(0).forEach(f => f.falha(new Error('A verificação anti-robô falhou. Tente de novo.')));
        },
      });
    }
    return w;
  }
  async function captcha(elemento) {
    const w = await widgetDoCaptcha(elemento);
    if (!w) return '';
    if (w.usado) { w.usado = false; w.token = null; w.ts.reset(w.id); }
    const t = w.token || await new Promise((ok, falha) => w.esperando.push({ ok, falha }));
    w.usado = true;
    return t;
  }
  /** Desenha o widget sem gastar o token (ao abrir o formulário) */
  captcha.preparar = elemento => { widgetDoCaptcha(elemento).catch(() => {}); };

  return { FISIOS, fisio, iniciais, toast, openModal, closeModal, money, moneyShort, initTabs, captcha };
})();
