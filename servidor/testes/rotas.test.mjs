// O roteamento por host (desenho §1.3 e §4.7.2; L2 §3.1-3.4), nos três ambientes

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { classificarHost, normalizarHost } from '../hosts.mjs';
import { listarPublicados } from '../publicacao.mjs';
import { analisarUrl, CAMINHO_DO_AMBIENTE, decidir, ehDaConta, ehDoSistema, HTML_CANONICO, PAGINAS } from '../rotas.mjs';
import { SLUGS_DOS_POSTS } from '../blog.mjs';
import { AMBIENTES, CLINICA_ATIVA, HOSTS, RAIZ, configDe, pedir, subir, verificadorFalso } from './apoio.mjs';

const PUBLICADOS = listarPublicados(RAIZ);
const existe = rel => PUBLICADOS.has(rel);

function decidirEm(config, host, urlBruta, { metodo = 'GET', clinica = null } = {}) {
  const url = analisarUrl(urlBruta);
  assert.ok(url.ok, `endereço inválido no teste: ${urlBruta}`);
  const classe = classificarHost(normalizarHost(host), config);
  return decidir({ metodo, classe, url }, { config, existe, clinica });
}

describe('classe do host', () => {
  for (const ambiente of Object.keys(AMBIENTES)) {
    test(`${ambiente}: site, app, curto, apex e clínica`, () => {
      const config = configDe(ambiente);
      const h = HOSTS[ambiente];
      assert.equal(classificarHost(normalizarHost(h.site), config), 'site');
      assert.equal(classificarHost(normalizarHost(h.app), config), 'app');
      assert.equal(classificarHost(normalizarHost(h.curto), config), 'curto');
      assert.equal(classificarHost(normalizarHost(h.clinica), config), 'clinica');
      if (h.curtoWww) assert.equal(classificarHost(normalizarHost(h.curtoWww), config), 'curto');
      if (h.apex) assert.equal(classificarHost(normalizarHost(h.apex), config), 'apex');
      // maiúscula, porta e ponto final não mudam a classe
      assert.equal(classificarHost(normalizarHost(`${h.site.split(':')[0].toUpperCase()}.:443`), config), 'site');
      // *.traefik.me deixou de ser host do sistema (desenho §1.3): é "outro host"
      assert.equal(classificarHost(normalizarHost('perfisio-abc.traefik.me'), config), 'clinica');
    });
  }

  test('sem APEX_HOST, o apex de produção é só mais um host (desenvolvimento e homologação)', () => {
    assert.equal(classificarHost('perfisio.com.br', configDe('homologacao')), 'clinica');
  });

  test('normalizarHost recusa o que não é nome de host', () => {
    for (const ruim of ['', ' ', 'a b', 'exemplo.com/x', 'exemplo.com:porta', 'exemplo.com:3300:1', '[::1', 'ex@mplo.com', undefined]) {
      assert.equal(normalizarHost(ruim), null, String(ruim));
    }
    assert.equal(normalizarHost('Exemplo.COM.:3300'), 'exemplo.com');
    assert.equal(normalizarHost('[::1]:3300'), '[::1]');
  });
});

describe('o endereço pedido', () => {
  test('escape malformado dá 400; segmento perigoso dá 404', () => {
    assert.deepEqual(analisarUrl('/%E0%A4%A'), { ok: false, status: 400 });
    assert.deepEqual(analisarUrl('/a b'), { ok: false, status: 400 });
    assert.deepEqual(analisarUrl('/é'), { ok: false, status: 400 });
    assert.deepEqual(analisarUrl('sem-barra'), { ok: false, status: 400 });
    for (const ruim of ['/..', '/a/../b', '/%2e%2e/x', '/%2E%2e/x', '/./x', '//x', '/a//b', '/app%2Fdashboard.html',
      '/a%5cb', '/a\\b', '/index.html%00.png', '/.git/config', '/assets/.oculto.js']) {
      assert.deepEqual(analisarUrl(ruim), { ok: false, status: 404 }, ruim);
    }
  });

  test('decodifica por segmento e guarda o bruto e a consulta', () => {
    assert.deepEqual(analisarUrl('/%63ursos?x=%2F'), { ok: true, caminho: '/cursos', caminhoBruto: '/%63ursos', consulta: 'x=%2F', urlBruta: '/%63ursos?x=%2F' });
    assert.equal(analisarUrl('/blog/').caminho, '/blog/');
    assert.equal(analisarUrl('/').caminho, '/');
  });
});

for (const ambiente of Object.keys(AMBIENTES)) {
  describe(`rotas em ${ambiente}`, () => {
    const config = configDe(ambiente);
    const h = HOSTS[ambiente];
    const site = config.siteUrl;
    const app = config.appUrl;

    test('/api/* vai para a API em todo host, com qualquer método', () => {
      for (const host of Object.values(h)) {
        assert.deepEqual(decidirEm(config, host, '/api/saude/vivo'), { tipo: 'api' }, host);
        assert.deepEqual(decidirEm(config, host, '/api/stripe/webhook', { metodo: 'POST' }), { tipo: 'api' }, host);
        assert.deepEqual(decidirEm(config, host, '/API/despesas'), { tipo: 'api' }, host);
      }
    });

    test('site: as páginas e os caminhos do sistema (301 para o app)', () => {
      assert.equal(decidirEm(config, h.site, '/').arquivo, 'index.html');
      for (const caminho of ['/login', '/login.html?destino=assinatura', '/cadastro', '/cadastro.html', '/app/dashboard.html',
        '/app/agenda.html?d=1', '/admin', '/admin/']) {
        assert.deepEqual(decidirEm(config, h.site, caminho), { tipo: 'redireciona', status: 301, destino: app + caminho }, caminho);
      }
      // os links de e-mail da conta de paciente vêm no SITE_URL: o site os serve (e o app também, abaixo)
      for (const [caminho, arquivo] of [['/verificar-email?t=abc', 'verificar-email.html'], ['/nova-senha?t=abc', 'nova-senha.html'],
        ['/descadastro?c=1&e=2&h=3', 'descadastro.html']]) {
        const d = decidirEm(config, h.site, caminho);
        assert.deepEqual([d.tipo, d.arquivo, d.seo, d.perfil.referrer, d.perfil.cache], ['pagina', arquivo, null, 'no-referrer', 'no-store'], caminho);
      }
      assert.deepEqual(decidirEm(config, h.site, '/verificar-email.html?t=abc'), { tipo: 'redireciona', status: 301, destino: '/verificar-email?t=abc' });
      assert.equal(decidirEm(config, h.site, '/assets/css/app.css').arquivo, 'assets/css/app.css');
    });

    test('app: / abre o login; o sistema fica; o resto vai ao site (301)', () => {
      assert.deepEqual(decidirEm(config, h.app, '/'), { tipo: 'redireciona', status: 302, destino: '/login.html' });
      assert.equal(decidirEm(config, h.app, '/login.html').arquivo, 'login.html');
      assert.equal(decidirEm(config, h.app, '/login').arquivo, 'login.html');
      assert.equal(decidirEm(config, h.app, '/cadastro').arquivo, 'cadastro.html');
      assert.deepEqual(decidirEm(config, h.app, '/cadastro.html?x=1'), { tipo: 'redireciona', status: 301, destino: '/cadastro?x=1' });
      assert.equal(decidirEm(config, h.app, '/app/dashboard.html').arquivo, 'app/dashboard.html');
      assert.equal(decidirEm(config, h.app, '/app/dashboard').arquivo, 'app/dashboard.html');
      assert.deepEqual(decidirEm(config, h.app, '/admin'), { tipo: 'redireciona', status: 301, destino: '/admin/' });
      assert.equal(decidirEm(config, h.app, '/admin/').arquivo, 'admin/index.html');
      assert.equal(decidirEm(config, h.app, '/assets/js/api.js').arquivo, 'assets/js/api.js');
      const verificar = decidirEm(config, h.app, '/verificar-email?t=abc');
      assert.equal(verificar.tipo, 'pagina');
      assert.equal(verificar.arquivo, 'verificar-email.html');
      assert.equal(decidirEm(config, h.app, '/nova-senha?t=abc').arquivo, 'nova-senha.html');
      for (const caminho of ['/cursos', '/fisioterapeuta/x', '/index.html', '/planos.html?y=2', '/sitemap.xml', '/qualquer',
        '/descadastro?c=1&e=2&h=3', '/clinicas', '/fale-com-a-mari']) {
        assert.deepEqual(decidirEm(config, h.app, caminho), { tipo: 'redireciona', status: 301, destino: site + caminho }, caminho);
      }
      const robots = decidirEm(config, h.app, '/robots.txt');
      assert.equal(robots.corpo, 'User-agent: *\nDisallow: /\n');
      assert.equal(decidirEm(config, h.app, '/app/nao-existe.html').tipo, 'nao-encontrado');
      assert.equal(decidirEm(config, h.app, '/app/nao-existe.html').arquivo, 'index.html');
    });

    test('link curto: / e o que não é slug vão ao site (302); o slug abre o perfil curto', () => {
      for (const host of [h.curto, h.curtoWww].filter(Boolean)) {
        assert.deepEqual(decidirEm(config, host, '/'), { tipo: 'redireciona', status: 302, destino: `${site}/` });
        const perfil = decidirEm(config, host, '/mariane-lapinski');
        assert.equal(perfil.tipo, 'pagina');
        assert.equal(perfil.arquivo, 'perfil-curto.html');
        assert.deepEqual(perfil.seo, { endpoint: 'curto', slug: 'mariane-lapinski' });
        assert.equal(decidirEm(config, host, '/mariane-lapinski/').arquivo, 'perfil-curto.html');
        for (const fora of ['/Mariane', '/a', `/${'a'.repeat(71)}`, '/x/y', '/index.html', '/login.html', '/app/dashboard.html', '/favicon.ico']) {
          assert.deepEqual(decidirEm(config, host, fora), { tipo: 'redireciona', status: 302, destino: `${site}/` }, fora);
        }
        assert.equal(decidirEm(config, host, '/assets/css/app.css').arquivo, 'assets/css/app.css');
        assert.equal(decidirEm(config, host, '/assets/nao-existe.css').arquivo, null);
        const robots = decidirEm(config, host, '/robots.txt').corpo;
        assert.equal(robots, ambiente === 'homologacao'
          ? 'User-agent: *\nDisallow: /\n'
          : `User-agent: *\nDisallow:\n\nSitemap: ${site}/sitemap.xml\n`);
      }
    });

    if (h.apex) {
      test('apex: 301 para o site com o caminho e a consulta', () => {
        for (const caminho of ['/', '/cursos?x=1', '/login.html', '/assets/css/app.css', '/robots.txt']) {
          assert.deepEqual(decidirEm(config, h.apex, caminho), { tipo: 'redireciona', status: 301, destino: site + caminho }, caminho);
        }
      });
    }

    test('domínio de clínica: / é a página da clínica; o sistema vai ao app; o site responde; host desconhecido dá 404 seco', () => {
      const raiz = decidirEm(config, h.clinica, '/', { clinica: CLINICA_ATIVA });
      assert.equal(raiz.tipo, 'pagina');
      assert.equal(raiz.arquivo, 'clinica.html');
      assert.deepEqual(raiz.seo, { endpoint: 'clinica', slug: 'clinica-movimento', dominio: true });
      for (const caminho of ['/login.html', '/app/dashboard.html', '/cadastro', '/admin/', '/verificar-email?t=x', '/nova-senha?t=x']) {
        assert.deepEqual(decidirEm(config, h.clinica, caminho, { clinica: CLINICA_ATIVA }), { tipo: 'redireciona', status: 301, destino: app + caminho });
      }
      assert.equal(decidirEm(config, h.clinica, '/fisioterapeuta/mariane', { clinica: CLINICA_ATIVA }).arquivo, 'fisio.html');
      assert.equal(decidirEm(config, h.clinica, '/assets/css/app.css', { clinica: CLINICA_ATIVA }).arquivo, 'assets/css/app.css');
      const faltou = decidirEm(config, h.clinica, '/nao-existe', { clinica: CLINICA_ATIVA });
      assert.equal(faltou.tipo, 'nao-encontrado');
      assert.equal(faltou.arquivo, 'clinica.html');

      for (const caminho of ['/', '/assets/css/app.css', '/login.html', '/robots.txt']) {
        const seco = decidirEm(config, h.clinica, caminho, { clinica: { estado: 'nao' } });
        assert.deepEqual([seco.tipo, seco.arquivo], ['nao-encontrado', null], caminho);
      }
      assert.deepEqual(decidirEm(config, h.clinica, '/', { clinica: { estado: 'indisponivel' } }), { tipo: 'indisponivel' });
    });

    test('/assets/js/ambiente.js é gerado em todo host do front (menos o apex, que redireciona, e o host que não é de clínica)', () => {
      for (const host of [h.site, h.app, h.curto, h.curtoWww].filter(Boolean)) {
        assert.deepEqual(decidirEm(config, host, CAMINHO_DO_AMBIENTE), { tipo: 'ambiente' }, host);
      }
      assert.deepEqual(decidirEm(config, h.clinica, CAMINHO_DO_AMBIENTE, { clinica: CLINICA_ATIVA }), { tipo: 'ambiente' });
      assert.equal(decidirEm(config, h.clinica, CAMINHO_DO_AMBIENTE, { clinica: { estado: 'nao' } }).tipo, 'nao-encontrado');
      assert.equal(existe('assets/js/ambiente.js'), false, 'o ambiente.js é gerado: não pode haver um no disco');
    });

    test('método que não é GET nem HEAD fora do /api: 405', () => {
      for (const host of [h.site, h.app, h.curto]) {
        assert.deepEqual(decidirEm(config, host, '/', { metodo: 'POST' }), { tipo: 'metodo-nao-permitido' });
      }
      assert.equal(decidirEm(config, h.site, '/', { metodo: 'HEAD' }).arquivo, 'index.html');
    });
  });
}

describe('páginas e redirecionamentos de formato (site de produção)', () => {
  const config = configDe('producao');
  const site = HOSTS.producao.site;

  test('cada rota de página serve o seu arquivo, com o que a P7 vai buscar em `seo`', () => {
    for (const p of PAGINAS) {
      const [caminho] = p.exemplo.split('?');
      if (ehDoSistema(caminho)) continue;
      const d = decidirEm(config, site, p.exemplo);
      if (!existe(p.arquivo)) {
        assert.equal(d.tipo, 'nao-encontrado', `${p.exemplo}: ${p.arquivo} não existe ainda`);
        continue;
      }
      assert.equal(d.tipo, 'pagina', p.exemplo);
      assert.equal(d.arquivo, p.arquivo, p.exemplo);
    }
    assert.deepEqual(decidirEm(config, site, '/curso/pilates-clinico').seo, { endpoint: 'curso', slug: 'pilates-clinico' });
    assert.deepEqual(decidirEm(config, site, '/fisioterapeuta-pelotas-rs/mariane').seo, { endpoint: 'perfil', slug: 'mariane', cidade: 'pelotas-rs' });
    assert.deepEqual(decidirEm(config, site, '/fisioterapeuta/mariane').seo, { endpoint: 'perfil', slug: 'mariane' });
    assert.deepEqual(decidirEm(config, site, '/inscricao/CUR-ABC').seo, { fixo: 'inscricao', pf: { codigo: 'CUR-ABC' } });
    // o código fora do formato não vai para o window.__PF (a página o lê do endereço)
    assert.deepEqual(decidirEm(config, site, '/candidatura/%3Cb%3E').seo, { fixo: 'candidatura', pf: { codigo: null } });
    assert.deepEqual(decidirEm(config, site, '/meus-resultados/abc_DEF-1').seo, { fixo: 'meus-resultados', pf: { chave: 'abc_DEF-1' } });
    assert.deepEqual(decidirEm(config, site, '/fale-com-a-mari').seo, { endpoint: 'apresentador', padrao: true });
    assert.deepEqual(decidirEm(config, site, '/fale-com/thiago').seo, { endpoint: 'apresentador', slug: 'thiago' });
    assert.equal(decidirEm(config, site, '/fale-com/thiago').arquivo, 'apresentacao.html');
    assert.deepEqual(decidirEm(config, site, '/clinicas').seo, { endpoint: 'clinicas' });
    assert.deepEqual(decidirEm(config, site, '/clinicas/fisio-centro').seo, { endpoint: 'clinica-mapa', slug: 'fisio-centro' });
    assert.equal(decidirEm(config, site, '/clinicas/fisio-centro').arquivo, 'clinica-mapa.html');
    assert.equal(decidirEm(config, site, '/blog/nao-existe').tipo, 'nao-encontrado');
  });

  test('as páginas com código ou chave na URL ficam fora do índice e sem Referer; a loja só com ?pedido=', () => {
    for (const caminho of ['/inscricao/CUR-X', '/candidatura/VAG-X', '/meus-resultados/abc', '/loja?pedido=PED-X']) {
      const { perfil } = decidirEm(config, site, caminho);
      assert.deepEqual([perfil.robots, perfil.referrer], ['noindex', 'no-referrer'], caminho);
    }
    const loja = decidirEm(config, site, '/loja');
    assert.deepEqual([loja.perfil.robots, loja.perfil.referrer], [undefined, undefined]);
  });

  test('HTML_CANONICO: 301 para o endereço único, mantendo a consulta', () => {
    assert.ok(HTML_CANONICO.size >= 15);
    for (const [de, para] of HTML_CANONICO) {
      if (ehDoSistema(de)) continue;
      assert.ok(!ehDaConta(de) || ehDaConta(para), de);
      assert.deepEqual(decidirEm(config, site, `${de}?utm=x`), { tipo: 'redireciona', status: 301, destino: `${para}?utm=x` }, de);
    }
    assert.deepEqual(decidirEm(config, site, '/planos'), { tipo: 'redireciona', status: 301, destino: '/planos.html' });
    assert.deepEqual(decidirEm(config, site, '/fale-com-mari'), { tipo: 'redireciona', status: 301, destino: '/fale-com-a-mari' });
  });

  test('o endereço do WordPress na raiz vai para /blog/{post}', () => {
    for (const slug of SLUGS_DOS_POSTS) {
      assert.deepEqual(decidirEm(config, site, `/${slug}`), { tipo: 'redireciona', status: 301, destino: `/blog/${slug}` });
      assert.equal(decidirEm(config, site, `/blog/${slug}`).arquivo, `${slug}.html`);
    }
  });

  test('a barra no fim sai só das rotas de conteúdo', () => {
    for (const [de, para] of [['/blog/', '/blog'], ['/loja/', '/loja'], ['/cursos/', '/cursos'], ['/vagas/', '/vagas'],
      ['/site-para-fisioterapeutas/', '/site-para-fisioterapeutas'], ['/fale-com-a-mari/', '/fale-com-a-mari'],
      ['/loja/faixa/', '/loja/faixa'], ['/curso/x/', '/curso/x'], ['/vaga/x/', '/vaga/x'], ['/inscricao/x/', '/inscricao/x'],
      ['/candidatura/x/', '/candidatura/x'], [`/blog/${SLUGS_DOS_POSTS[0]}/`, `/blog/${SLUGS_DOS_POSTS[0]}`],
      ['/clinicas/', '/clinicas'], ['/clinicas/fisio-centro/', '/clinicas/fisio-centro'], ['/fale-com/thiago/', '/fale-com/thiago'],
      ['/fisioterapeuta-pelotas-rs/mariane/', '/fisioterapeuta-pelotas-rs/mariane'], ['/fisioterapeuta/mariane/', '/fisioterapeuta/mariane'],
      ['/fisioterapeutas-em-pelotas-rs/', '/fisioterapeutas-em-pelotas-rs'], ['/clinica/clinica-movimento/', '/clinica/clinica-movimento']]) {
      assert.deepEqual(decidirEm(config, site, de), { tipo: 'redireciona', status: 301, destino: para }, de);
    }
    assert.equal(decidirEm(config, site, '/qualquer/').tipo, 'nao-encontrado');
    assert.equal(decidirEm(config, site, '/blog/x/y/').tipo, 'nao-encontrado');
  });

  test('legado: /fisio.html e /clinica.html saem crus (noindex); com ?id=<uuid>, a P7 recebe o id', () => {
    const semId = decidirEm(config, site, '/fisio.html');
    assert.equal(semId.arquivo, 'fisio.html');
    assert.equal(semId.seo, null);
    assert.equal(semId.perfil.robots, 'noindex');
    const comId = decidirEm(config, site, '/fisio.html?id=0B8F7A3E-0000-4000-8000-000000000001');
    assert.deepEqual(comId.seo, { endpoint: 'perfil', slug: '0b8f7a3e-0000-4000-8000-000000000001', legado: true });
    assert.deepEqual(decidirEm(config, site, '/clinica.html?id=0b8f7a3e-0000-4000-8000-000000000001').seo,
      { endpoint: 'clinica', slug: '0b8f7a3e-0000-4000-8000-000000000001', legado: true });
    assert.equal(decidirEm(config, site, '/clinica.html?id=nao-e-uuid').seo, null);
  });

  test('o 404 do site é o index.html', () => {
    const d = decidirEm(config, site, '/nao-existe');
    assert.deepEqual([d.tipo, d.arquivo], ['nao-encontrado', 'index.html']);
  });
});

describe('pela rede (o servidor de verdade)', () => {
  let front;
  const config = configDe('producao');
  const h = HOSTS.producao;
  const verificador = verificadorFalso({ [h.clinica]: CLINICA_ATIVA });

  before(async () => { front = await subir({ config, verificador }); });
  after(async () => { await front.fechar(); });

  test('cada redirecionamento sai com o status e o Location certos', async () => {
    const casos = [
      [h.apex, '/cursos?x=1', 301, 'https://www.perfisio.com.br/cursos?x=1'],
      [h.site, '/login.html', 301, 'https://app.perfisio.com.br/login.html'],
      [h.site, '/app/dashboard.html', 301, 'https://app.perfisio.com.br/app/dashboard.html'],
      [h.app, '/', 302, '/login.html'],
      [h.app, '/cursos', 301, 'https://www.perfisio.com.br/cursos'],
      [h.curto, '/', 302, 'https://www.perfisio.com.br/'],
      [h.curtoWww, '/Nao-Slug', 302, 'https://www.perfisio.com.br/'],
      [h.site, '/index.html', 301, '/'],
      [h.site, '/blog/', 301, '/blog'],
      [h.site, `/${SLUGS_DOS_POSTS[0]}`, 301, `/blog/${SLUGS_DOS_POSTS[0]}`],
      [h.clinica, '/login.html', 301, 'https://app.perfisio.com.br/login.html'],
    ];
    for (const [host, caminho, status, local] of casos) {
      const r = await pedir(front.porta, { host, caminho });
      assert.equal(r.status, status, `${host}${caminho}`);
      assert.equal(r.headers.location, local, `${host}${caminho}`);
    }
  });

  test('o site serve / e o app serve /app/dashboard.html', async () => {
    const inicio = await pedir(front.porta, { host: h.site, caminho: '/' });
    assert.equal(inicio.status, 200);
    assert.match(inicio.corpo.toString(), /<html/i);
    const painel = await pedir(front.porta, { host: h.app, caminho: '/app/dashboard.html' });
    assert.equal(painel.status, 200);
    assert.match(painel.corpo.toString(), /sidebar\.js/);
  });

  test('o domínio de clínica serve a clinica.html na raiz e 404 seco quando a API não reconhece o host', async () => {
    const raiz = await pedir(front.porta, { host: h.clinica, caminho: '/' });
    assert.equal(raiz.status, 200);
    assert.match(raiz.corpo.toString(), /clinica-do-host|clinicaId/);
    const outro = await pedir(front.porta, { host: 'nao-e-clinica.com.br', caminho: '/' });
    assert.equal(outro.status, 404);
    assert.equal(outro.headers['content-type'], 'text/plain; charset=utf-8');
    const faltou = await pedir(front.porta, { host: h.clinica, caminho: '/nao-existe' });
    assert.equal(faltou.status, 404);
    assert.match(faltou.corpo.toString(), /clinicaId/);
  });

  test('sem Host, ou com Host inválido: 400; escape malformado: 400', async () => {
    assert.equal((await pedir(front.porta, { host: 'a b', caminho: '/' })).status, 400);
    assert.equal((await pedir(front.porta, { host: 'exemplo.com:porta', caminho: '/' })).status, 400);
    assert.equal((await pedir(front.porta, { host: h.site, caminho: '/%E0%A4%A' })).status, 400);
    const api = await pedir(front.porta, { host: h.site, caminho: '/api/%E0%A4%A' });
    assert.equal(api.status, 400);
    assert.equal(JSON.parse(api.corpo).codigo, 'REQUISICAO_INVALIDA');
  });

  test('POST fora do /api: 405 com Allow', async () => {
    const r = await pedir(front.porta, { host: h.site, caminho: '/', metodo: 'POST', corpo: 'x' });
    assert.equal(r.status, 405);
    assert.equal(r.headers.allow, 'GET, HEAD');
  });

  test('HEAD não manda corpo', async () => {
    const r = await pedir(front.porta, { host: h.site, caminho: '/', metodo: 'HEAD' });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.length, 0);
    assert.ok(Number(r.headers['content-length']) > 1000);
  });
});
