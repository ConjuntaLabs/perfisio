/* PERFISIO — camada de acesso à API (sessão Bearer em localStorage) */
window.PF = (function () {
  const TOKEN_KEY = 'pf_token';
  const USER_KEY = 'pf_user';
  // profissional em mais de uma clínica: em qual delas está agora (vazio = a de origem)
  const CLINICA_KEY = 'pf_clinica';

  const token = () => localStorage.getItem(TOKEN_KEY);
  const user = () => { try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch { return null; } };
  const clinica = () => localStorage.getItem(CLINICA_KEY);
  const setClinica = id => id ? localStorage.setItem(CLINICA_KEY, id) : localStorage.removeItem(CLINICA_KEY);

  // link com ?c= (ex.: prontuário de um paciente de outra clínica, vindo da agenda) troca a clínica em uso
  try {
    const c = new URLSearchParams(location.search).get('c');
    if (c && location.pathname.includes('/app/')) setClinica(c);
  } catch (e) {}

  function setSession(tok, usuario) {
    localStorage.setItem(TOKEN_KEY, tok);
    localStorage.setItem(USER_KEY, JSON.stringify(usuario));
  }
  /* Sair encerra a sessão no servidor antes de limpar o navegador (senão o
     token continua valendo até vencer). A API fora não segura ninguém aqui. */
  async function encerrarNoServidor(tok) {
    if (!tok) return;
    try {
      await fetch('/api/auth/sair', {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: '{}',
      });
    } catch (e) { /* segue saindo */ }
  }
  async function logout() {
    const tok = token();
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(CLINICA_KEY);
    await encerrarNoServidor(tok);
    location.href = '/login.html';
  }

  /* ---------- os endereços do ambiente ----------
     O front gera /assets/js/ambiente.js (window.PF_AMBIENTE) com o SITE_URL,
     o APP_URL e o CURTO_URL do ambiente: a página que mostra um link curto ou
     o endereço do site carrega esse script antes deste. Sem ele, valem os de
     produção. */
  function urls() {
    const a = window.PF_AMBIENTE || {};
    return {
      site: a.site || 'https://www.perfisio.com.br',
      app: a.app || 'https://app.perfisio.com.br',
      curto: a.curto || 'https://perfis.io', // host: o de produção, sem o ambiente.js
    };
  }
  /** https://perfis.io/{slug} (o do ambiente); semEsquema: perfis.io/{slug}, para mostrar */
  function linkCurto(slug, semEsquema = false) {
    const u = `${urls().curto}/${encodeURIComponent(slug == null ? '' : slug)}`;
    return semEsquema ? u.replace(/^https?:\/\//, '') : u;
  }

  /* ---------- escape do que vem da API (desenho §8.2) ----------
     esc: todo texto que entra em innerHTML ou num template de HTML.
     urlSegura: toda URL que vai para href ou src; só http(s) e caminho
       relativo passam, o resto vira o `padrao` ('#'). Aspas e < > saem
       codificadas, então a URL também é segura dentro de um atributo.
     corSegura: toda cor que vai para um style; só #RRGGBB. */
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ESC[c]);
  function urlSegura(u, padrao = '#') {
    const s = String(u == null ? '' : u).trim();
    if (!s) return padrao;
    // o navegador ignora tab, quebra de linha e espaço no começo: "java\tscript:" é "javascript:"
    const limpo = s.replace(/[\u0000-\u0020\u007f-\u009f]+/g, '');
    // dentro de um atributo href o navegador decodifica as entidades antes de ler o
    // esquema: "&#106;avascript:", "javascript&colon;" e "java&Tab;script:" são
    // "javascript:". Um & antes do primeiro / ? # não é URL que a gente aceita
    // (o & da consulta, depois do ?, continua valendo)
    if (/&/.test(limpo.split(/[/?#]/)[0])) return padrao;
    const esquema = /^([a-z][a-z0-9+.-]*):/i.exec(limpo);
    if (esquema && !/^https?$/i.test(esquema[1])) return padrao;
    if (/^[\\]|^\/[\\]/.test(limpo)) return padrao;
    return s.replace(/["'<>`\s]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
  }
  const corSegura = (c, padrao = '#0DA189') => (/^#[0-9a-f]{6}$/i.test(String(c == null ? '' : c).trim()) ? String(c).trim() : padrao);

  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token()) headers.Authorization = 'Bearer ' + token();
    // opts.clinica fala com uma clínica específica (agenda somada); senão vale a clínica em uso
    const daSessao = !('clinica' in opts);
    const cid = daSessao ? clinica() : opts.clinica;
    if (cid) headers['X-Clinica'] = cid;
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    if (res.status === 401 && !path.startsWith('/api/auth') && !path.startsWith('/api/public')) {
      localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); localStorage.removeItem(CLINICA_KEY);
      // o superadmin tem a própria tela de entrada dentro da página; mandá-lo para
      // /admin/login.html (que não existe) deixava o painel inalcançável quando deslogado
      if (!location.pathname.includes('/admin')) {
        location.href = location.pathname.includes('/app/') ? '../login.html' : 'login.html';
      }
      throw new Error('Não autenticado');
    }
    const data = await res.json().catch(() => ({}));
    // saiu da equipe daquela clínica: volta para a de origem
    if (res.status === 403 && data.codigo === 'sem_vinculo' && daSessao && clinica()) {
      setClinica(null);
      location.reload();
    }
    if (!res.ok) throw erroDaApi(res, data);
    // lista cortada no teto de 5.000 linhas (desenho §0.3): a tela pode avisar
    if (Array.isArray(data) && res.headers.get('X-Lista-Cortada') === '1') {
      Object.defineProperty(data, 'cortada', { value: true });
    }
    return data;
  }

  /* O erro da API vira um Error com a frase dela (`erro`) e o resto do corpo
     (desenho §0.4): `codigo`, `campo`, `detalhes`, `status` e `requestId`.
     No 5xx, a frase leva o requestId, que o suporte acha no log. */
  function erroDaApi(res, data) {
    const requestId = data.requestId || res.headers.get('X-Request-Id') || '';
    let msg = data.erro || (res.status === 413 ? 'O arquivo passou do tamanho permitido.' : 'Erro na requisição');
    if (res.status >= 500 && requestId) msg += ` (código do erro: ${requestId})`;
    return Object.assign(new Error(msg), {
      status: res.status, codigo: data.codigo || null, campo: data.campo || null,
      detalhes: data.detalhes || null, requestId,
    });
  }

  const get = (t, q) => api('/api/' + t + (q ? '?' + new URLSearchParams(q) : ''));
  const post = (t, body) => api('/api/' + t, { method: 'POST', body });
  const put = (t, id, body) => api(`/api/${t}/${id}`, { method: 'PUT', body });
  const del = (t, id) => api(`/api/${t}/${id}`, { method: 'DELETE' });

  /* datas */
  const hojeISO = () => new Date().toISOString().slice(0, 10);
  const fmtData = iso => iso ? new Date(iso + (iso.length === 10 ? 'T12:00:00' : '')).toLocaleDateString('pt-BR') : '—';
  const idade = nasc => nasc ? Math.floor((Date.now() - new Date(nasc)) / 31557600000) : null;

  return {
    token, user, setSession, logout, encerrarNoServidor, api, get, post, put, del, hojeISO, fmtData, idade,
    clinica, setClinica, esc, urlSegura, corSegura, erroDaApi, urls, linkCurto,
  };
})();
