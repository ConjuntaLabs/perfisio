// A costura da P7: hoje a página sai como está no disco

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { listarPublicados } from '../publicacao.mjs';
import { PAGINAS } from '../rotas.mjs';
import { montarPagina, montarSitemap, urlsFixasDoSitemap } from '../seo.mjs';
import { SLUGS_DOS_POSTS } from '../blog.mjs';
import { CLINICA_ATIVA, HOSTS, RAIZ, configDe, pedir, subir, verificadorFalso } from './apoio.mjs';

const PUBLICADOS = listarPublicados(RAIZ);

test('montarPagina devolve o HTML do arquivo sem mudar um byte', async () => {
  const ler = rel => fs.promises.readFile(path.join(RAIZ, rel));
  for (const p of PAGINAS) {
    if (!PUBLICADOS.has(p.arquivo)) continue;
    const r = await montarPagina({ decisao: { arquivo: p.arquivo, status: 200, seo: { endpoint: 'geral' } }, ler });
    assert.equal(r.tipo, 'html');
    assert.equal(r.status, 200);
    assert.ok(r.corpo.equals(fs.readFileSync(path.join(RAIZ, p.arquivo))), p.arquivo);
  }
});

test('pela rede, toda página pública sai com os bytes do arquivo (sem <head> injetado, sem window.__PF)', async () => {
  const config = configDe('producao');
  const h = HOSTS.producao;
  const front = await subir({ config, verificador: verificadorFalso({ [h.clinica]: CLINICA_ATIVA }) });
  try {
    const casos = [[h.site, '/', 'index.html'], [h.site, '/curso/x', 'curso.html'], [h.site, '/fisioterapeuta-pelotas-rs/x', 'fisio.html'],
      [h.curto, '/mariane', 'perfil-curto.html'], [h.clinica, '/', 'clinica.html'], [h.site, `/blog/${SLUGS_DOS_POSTS[0]}`, `${SLUGS_DOS_POSTS[0]}.html`],
      [h.app, '/verificar-email?t=abc', 'verificar-email.html']];
    for (const [host, caminho, arquivo] of casos) {
      const r = await pedir(front.porta, { host, caminho });
      assert.equal(r.status, 200, `${host}${caminho}`);
      assert.ok(r.corpo.equals(fs.readFileSync(path.join(RAIZ, arquivo))), `${host}${caminho}`);
      assert.ok(!r.corpo.toString().includes('window.__PF ='), `${host}${caminho}`);
    }
  } finally {
    await front.fechar();
  }
});

test('cada rota de página diz o que a P7 vai buscar (ou null)', () => {
  for (const p of PAGINAS) {
    const m = p.re.exec(p.exemplo.split('?')[0]);
    assert.ok(m, `${p.nome}: o exemplo ${p.exemplo} não casa com a rota`);
    const seo = p.seo(m, p.exemplo.split('?')[1] ?? '');
    assert.ok(seo === null || typeof seo === 'object', p.nome);
    if (seo?.endpoint) assert.match(seo.endpoint, /^(geral|curso|vaga|produto|cidade|perfil|clinica|curto)$/, p.nome);
  }
});

test('o sitemap: as URLs fixas e o blog, sempre no SITE_URL, com escape de XML', () => {
  const config = configDe('homologacao');
  const xml = montarSitemap({ config, urlsDaApi: [{ caminho: '/clinica/a&b', prioridade: '0.7' }] });
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset /);
  for (const u of urlsFixasDoSitemap()) assert.ok(xml.includes(`<loc>https://www-hml.perfisio.com.br${u.caminho}</loc>`), u.caminho);
  for (const slug of SLUGS_DOS_POSTS) assert.ok(xml.includes(`/blog/${slug}</loc>`));
  assert.ok(xml.includes('<loc>https://www-hml.perfisio.com.br/clinica/a&amp;b</loc>'));
});
