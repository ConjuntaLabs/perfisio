/* PERFISIO — menu do celular nas páginas públicas
   No telefone os links do cabeçalho ficavam escondidos e não havia como chegar
   neles. Este arquivo põe o botão do menu e a folha que abre com os links.
   Leva o próprio CSS de propósito: assim as páginas que não carregam o
   site.css (home, planos, perfil, clínica, cidade) ganham o menu do mesmo
   jeito, e um CSS velho no cache não deixa o botão sem forma. */
(function () {
  const cabecalho = document.querySelector('.lp-header');
  const nav = cabecalho && cabecalho.querySelector('nav');
  if (!nav || cabecalho.querySelector('.lp-menu')) return;

  const CSS = `
    .lp-menu { display: none; align-items: center; justify-content: center; width: 42px; height: 42px;
      margin-left: auto; border: 1px solid var(--line, #E2E8E6); border-radius: 11px; background: #fff;
      color: var(--ink, #0F2A2E); cursor: pointer; padding: 0; flex: none; }
    .lp-menu:hover { border-color: var(--primary, #0DA189); color: var(--primary-dark, #0A8270); }
    .lp-menu svg { width: 22px; height: 22px; display: block; }
    .lp-menu .barra { stroke: currentColor; stroke-width: 2.1; stroke-linecap: round; fill: none;
      transition: transform .22s ease, opacity .18s ease; transform-origin: center; }
    .lp-header.menu-aberto .lp-menu .de-cima { transform: translateY(5.4px) rotate(45deg); }
    .lp-header.menu-aberto .lp-menu .do-meio { opacity: 0; }
    .lp-header.menu-aberto .lp-menu .de-baixo { transform: translateY(-5.4px) rotate(-45deg); }

    .lp-veu { position: fixed; inset: 0; background: rgba(15, 42, 46, .42); z-index: 48;
      opacity: 0; pointer-events: none; transition: opacity .2s ease; }
    .lp-veu.abre { opacity: 1; pointer-events: auto; }

    @media (max-width: 900px) {
      .lp-menu { display: flex; order: 2; margin-left: 0; }
      /* com a folha aberta o nav desce para a linha de baixo e levava o
         margin-left:auto com ele: sem isto o botão encosta no logo */
      .lp-header.menu-aberto .lp-menu { margin-left: auto; }
      .lp-header { position: sticky; flex-wrap: wrap; }
      .lp-header .logo { order: 0; }
      /* fechado, a barra mostra só o que não pode sumir (o carrinho da loja) */
      .lp-header nav { order: 1; margin-left: auto; width: auto; display: flex;
        flex-direction: row; align-items: center; gap: 8px; padding: 0; }
      .lp-header nav > *:not([data-loja-cart]) { display: none; }
      /* aberto, a folha desce com tudo */
      .lp-header.menu-aberto nav { order: 3; width: 100%; margin-left: 0;
        flex-direction: column; align-items: stretch; gap: 0; padding: 6px 0 10px; }
      .lp-header.menu-aberto nav > * { display: block; }
      /* o site.css esconde os links no celular com .lp-header nav a:not(.btn);
         para a folha aberta mostrar de novo, a regra precisa ser mais específica */
      .lp-header.menu-aberto nav a:not(.btn) { display: block; font-size: .98rem; font-weight: 600;
        color: var(--ink, #0F2A2E); padding: 13px 2px; border-bottom: 1px solid var(--line, #E2E8E6); }
      .lp-header.menu-aberto nav a:not(.btn):last-of-type { border-bottom: none; }
      .lp-header.menu-aberto nav .btn { justify-content: center; padding: 12px; margin-top: 8px; width: 100%; }
      .lp-header.menu-aberto nav [data-loja-cart] { order: -1; }
      .lp-header.menu-aberto .lj-rotulo { display: inline; }
    }

    /* ---- excedente do cabeçalho no desktop ----
       O menu cresceu (diretório, vagas, cursos, loja, blog) e entre 900 e
       1300px os links quebravam em duas linhas, deixando o cabeçalho com
       cara de rascunho. Em vez de escolher na mão o que cortar em cada
       página, o que não couber entra sozinho num "Mais". */
    .lp-header nav a { white-space: nowrap; }
    /* O logo não é a folga do cabeçalho: sem isto ele é o único que encolhe
       (tem overflow hidden) e some antes de qualquer link sair da barra. */
    .lp-header .logo { flex: none; }
    /* herda a cor do nav em vez de fixar --text-soft: o "Mais" é mais um link
       da barra, e numa página que escurece os links (a home, por causa do
       cabeçalho de vidro sobre o hero colorido) ele ficava para trás */
    .lp-mais { display: none; align-items: center; gap: 5px; border: 0; background: none;
      font: inherit; font-size: .9rem; font-weight: 600; color: inherit;
      cursor: pointer; padding: 0; white-space: nowrap; }
    .lp-mais:hover { color: var(--ink, #0F2A2E); }
    .lp-mais svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2.4;
      stroke-linecap: round; stroke-linejoin: round; transition: transform .18s ease; }
    .lp-mais[aria-expanded="true"] { color: var(--ink, #0F2A2E); }
    .lp-mais[aria-expanded="true"] svg { transform: rotate(180deg); }
    .lp-mais-caixa { position: absolute; top: 100%; right: 6vw; margin-top: 8px; min-width: 186px;
      background: #fff; border: 1px solid var(--line, #E2E8E6); border-radius: 16px;
      box-shadow: 0 4px 10px rgba(12,38,41,.06), 0 24px 48px -14px rgba(12,38,41,.22);
      padding: 7px; display: none; flex-direction: column; z-index: 60; }
    .lp-mais-caixa.abre { display: flex; }
    .lp-mais-caixa a { display: block; padding: 9px 12px; border-radius: 10px;
      font-size: .88rem; font-weight: 600; color: var(--text, #26343A); white-space: nowrap; }
    .lp-mais-caixa a:hover { background: var(--bg, #F4F7F6); color: var(--ink, #0F2A2E); }
    @media (max-width: 900px) { .lp-mais, .lp-mais-caixa { display: none !important; } }

    /* ---- "Entrar" + "Criar perfil grátis" são um par ----
       Soltos na lista, os dois herdavam o mesmo respiro dos links (16 a 22px
       conforme a página) e liam como mais dois itens do menu, não como as
       ações do cabeçalho. O par anda junto, com um respiro só dele. */
    .lp-par { display: flex; align-items: center; gap: 9px; }
    @media (max-width: 900px) {
      /* na barra do celular o par some com os links e, na folha aberta, os dois
         voltam a ser blocos de largura inteira — por isso ele deixa de existir
         como caixa e entrega os filhos ao nav */
      .lp-par { display: contents; }
    }
  `;

  const folha = document.createElement('style');
  folha.textContent = CSS;
  document.head.appendChild(folha);

  /* o ícone é o menu de sempre com a linha do meio em movimento — a mesma
     ondulação do símbolo da marca, que é do que o PerFisio fala o tempo todo */
  const botao = document.createElement('button');
  botao.className = 'lp-menu';
  botao.type = 'button';
  botao.setAttribute('aria-label', 'Abrir o menu');
  botao.setAttribute('aria-expanded', 'false');
  botao.innerHTML = `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path class="barra de-cima" d="M3.5 6.6h17"/>
      <path class="barra do-meio" d="M3.5 12q4.25-3.2 8.5 0t8.5 0"/>
      <path class="barra de-baixo" d="M3.5 17.4h17"/>
    </svg>`;
  cabecalho.appendChild(botao);

  const veu = document.createElement('div');
  veu.className = 'lp-veu';
  document.body.appendChild(veu);

  const aberto = () => cabecalho.classList.contains('menu-aberto');
  function alternar(abrir = !aberto()) {
    cabecalho.classList.toggle('menu-aberto', abrir);
    veu.classList.toggle('abre', abrir);
    botao.setAttribute('aria-expanded', String(abrir));
    botao.setAttribute('aria-label', abrir ? 'Fechar o menu' : 'Abrir o menu');
  }

  botao.addEventListener('click', () => alternar());
  veu.addEventListener('click', () => alternar(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && aberto()) alternar(false); });
  // clicou num link (inclusive âncora da mesma página): o menu sai da frente
  nav.addEventListener('click', e => { if (e.target.closest('a')) alternar(false); });
  // voltou para o tamanho de desktop com o menu aberto
  window.matchMedia('(min-width: 901px)').addEventListener('change', e => { if (e.matches) alternar(false); });

  /* ================= "Mais": o que não couber na barra =================
     Mede de verdade em vez de decidir por largura de tela: cada página tem a
     sua lista de links, e a fonte pode chegar depois e mudar tudo de lugar. */
  /* o par entra antes de qualquer medida: o "Mais" é inserido na frente dele,
     e os botões deixam de ser filhos diretos do nav */
  /* o carrinho da loja também é .btn, mas não é ação de cabeçalho: dentro do
     par ele sumiria da barra do celular, que é justamente onde ele não pode sumir */
  const botoes = [...nav.children].filter(el =>
    el.classList && el.classList.contains('btn') && !el.hasAttribute('data-loja-cart'));
  let ancora = nav.querySelector('.btn');
  if (botoes.length > 1) {
    const par = document.createElement('span');
    par.className = 'lp-par';
    nav.insertBefore(par, botoes[0]);
    botoes.forEach(b => par.appendChild(b));
    ancora = par;
  }

  const movediços = [...nav.querySelectorAll('a')].filter(a => !a.classList.contains('btn') && !a.closest('[data-loja-cart]'));

  // quantos links ficam à vista na barra; o excedente é do "Mais"
  const TETO = 4;

  if (movediços.length) {
    const mais = document.createElement('button');
    mais.className = 'lp-mais';
    mais.type = 'button';
    mais.setAttribute('aria-expanded', 'false');
    mais.innerHTML = 'Mais <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9l7 7 7-7"/></svg>';
    nav.insertBefore(mais, ancora || null);

    const caixa = document.createElement('div');
    caixa.className = 'lp-mais-caixa';
    cabecalho.appendChild(caixa);

    const abreMais = () => caixa.classList.contains('abre');
    function alternarMais(abrir = !abreMais()) {
      caixa.classList.toggle('abre', abrir);
      mais.setAttribute('aria-expanded', String(abrir));
    }
    mais.addEventListener('click', e => { e.stopPropagation(); alternarMais(); });
    /* O cabeçalho é sticky e tem z-index próprio: ouvir "blur" aqui não
       funciona, porque o clique de fora nem sempre chega ao botão. Quem
       fecha é o clique no documento. */
    document.addEventListener('click', e => {
      if (abreMais() && !caixa.contains(e.target) && e.target !== mais) alternarMais(false);
    });
    caixa.addEventListener('click', e => { if (e.target.closest('a')) alternarMais(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && abreMais()) alternarMais(false); });

    function arrumar() {
      alternarMais(false);
      // devolve tudo para a barra e remede do zero
      movediços.forEach(a => nav.insertBefore(a, mais));
      mais.style.display = 'none';
      caixa.textContent = '';
      if (window.innerWidth <= 900) return;

      /* Com o logo travado em flex:none, não couber vira uma coisa só: a barra
         passa da borda de dentro do cabeçalho. Medir assim não depende da
         largura da tela, que não sabe quantos links a página tem nem quanto a
         fonte do Google mudou a largura de cada um ao chegar.
         (Olhar o scrollWidth do logo não serve: a animação de entrada dele
         transborda a máscara e o teste acusaria excesso que não existe.) */
      const folgaDireita = parseFloat(getComputedStyle(cabecalho).paddingRight) || 0;
      const sobra = () =>
        nav.getBoundingClientRect().right > cabecalho.getBoundingClientRect().right - folgaDireita + 1;
      /* Caber não bastava: com nove links a barra cabia e mesmo assim virava
         uma parede de texto, encostando no logo e nos botões. Agora há um teto
         — só os TETO primeiros ficam à vista, o resto desce para o "Mais" por
         decisão, não por falta de espaço. A medida continua depois, para as
         telas em que nem esses TETO cabem. */
      mais.style.display = 'inline-flex';
      let i = movediços.length - 1;
      // tira do fim para o começo: o que está mais à direita é o menos importante
      const recolher = () => caixa.insertBefore(movediços[i--], caixa.firstChild);
      while (i >= TETO) recolher();
      while (i >= 0 && sobra()) recolher();
      // nenhum link sobrou na barra e ainda não coube: o "Mais" sozinho não ajuda
      if (!caixa.children.length) mais.style.display = 'none';
    }

    let espera;
    window.addEventListener('resize', () => { clearTimeout(espera); espera = setTimeout(arrumar, 150); });
    // a fonte do Google chega depois e muda a largura de cada link
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(arrumar);
    arrumar();
  }
})();
