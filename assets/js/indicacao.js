/* PERFISIO — de quem veio esta visita
   Quem apresenta o PerFisio divulga /fale-com/<slug>, mas o link pode levar a
   qualquer página do site com ?ref=<slug>. Este arquivo guarda esse nome por 90
   dias e devolve no cadastro — é o que liga a clínica nova a quem a trouxe.

   Fica só no navegador de quem visita: o servidor só vê o nome no momento do
   cadastro, junto com os dados que a pessoa digitou. */
window.Indicacao = (function () {
  const CHAVE = 'pf_ref';
  const DIAS = 90;

  const valido = s => /^[a-z0-9-]{2,40}$/.test(String(s || ''));

  function guardar(slug) {
    if (!valido(slug)) return;
    const ate = Date.now() + DIAS * 86400e3;
    try { localStorage.setItem(CHAVE, JSON.stringify({ slug, ate })); } catch (e) {}
    // o cookie cobre quem abre o cadastro em outra aba com o localStorage bloqueado
    try {
      document.cookie = `${CHAVE}=${encodeURIComponent(slug)};path=/;max-age=${DIAS * 86400};samesite=lax`;
    } catch (e) {}
  }

  function atual() {
    try {
      const g = JSON.parse(localStorage.getItem(CHAVE) || 'null');
      if (g && g.slug && g.ate > Date.now()) return g.slug;
    } catch (e) {}
    const m = document.cookie.match(/(?:^|;\s*)pf_ref=([^;]+)/);
    const doCookie = m && decodeURIComponent(m[1]);
    return valido(doCookie) ? doCookie : null;
  }

  // ?ref=slug em qualquer página, ou a própria página de apresentação
  const q = new URLSearchParams(location.search).get('ref');
  if (q) guardar(q.toLowerCase());
  const daPagina = location.pathname.match(/^\/fale-com\/([a-z0-9-]+)\/?$/);
  if (daPagina) guardar(daPagina[1]);
  // o endereço antigo é da primeira pessoa
  if (location.pathname === '/fale-com-a-mari') guardar('mari');

  return { guardar, atual };
})();
