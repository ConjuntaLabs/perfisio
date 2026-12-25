import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { SeoService } from '../../src/modulos/publico/seo.service.js';
import { configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { cadastrar, criarClinica, type Cadastrado } from '../apoio/identidade.js';
import { ligarPlanoCursos, novaInscricao, novaVaga, novoApresentador, novoCurso, novoProduto } from '../apoio/p6.js';
import { opcoesDaClinica, perfilPublico } from '../apoio/p7.js';

// Os dados das páginas de SEO (docs/desenho.md, 4.7.1, rotas 20–29, e a
// página do apresentador do `main`): o `front` monta o <head> com eles. O
// escopo público decide o que existe (a ficha escondida, a clínica invisível,
// o curso sem o plano: 404, L2-17); o curso nunca leva o link da aula (L2-3)
// e leva os inscritos (L2-19); o canônico é sempre do SITE_URL.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let a: Cadastrado;
let ana: { id: string; slug: string };
let escondida: string;
let slugDaClinica: string;
const http = () => request(app.getHttpServer());
const seo = (caminho: string) => http().get(`/api/public/seo/${caminho}`);

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  a = await cadastrar(app, { clinica: 'Clínica Movimento', nome: 'Ana Souza' });
  ana = await perfilPublico(banco.dono, a.clinicaId, { fichaId: a.fichaId, nome: 'Ana Souza', cidade: 'Caruaru/PE' });
  await banco.dono
    .updateTable('fisios')
    .set({
      esp: 'Ortopedia',
      foto_chave: `perfil/${ana.id}/00000000-0000-4000-8000-0000000000aa.jpg`,
      foto_tipo: 'image/jpeg',
    })
    .where('id', '=', ana.id)
    .execute();
  escondida = (
    await banco.dono
      .insertInto('fisios')
      .values({ clinica_id: a.clinicaId, nome: 'Ficha Escondida', slug: 'ficha-escondida' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  await opcoesDaClinica(banco.dono, a.clinicaId, { visivel: true, bio: 'Fisioterapia com o seu caso na frente.' });
  await banco.dono
    .updateTable('clinicas')
    .set({ endereco: 'Rua A, 10 · Centro · Caruaru - PE', telefone: '(81) 3333-4444' })
    .where('id', '=', a.clinicaId)
    .execute();
  slugDaClinica = (
    await banco.dono.selectFrom('clinicas').select('slug').where('id', '=', a.clinicaId).executeTakeFirstOrThrow()
  ).slug as string;
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

describe('o perfil (rota 20) e o link curto (rota 21)', () => {
  it('no caminho canônico: o título da busca local, a foto, o Physician, sem `redirecionar`', async () => {
    const r = await seo(`perfil/${ana.slug}?cidade=caruaru-pe`).expect(200);
    expect(r.body).toEqual({
      canonico: `http://site.teste/fisioterapeuta-caruaru-pe/${ana.slug}`,
      titulo: 'Fisioterapeuta em Caruaru - PE — Ana Souza | PerFisio',
      descricao: expect.stringMatching(/^Ana Souza, fisioterapeuta de Ortopedia em Caruaru - PE\. Atendo dor lombar/),
      imagem: `https://midia.teste/publico/perfil/${ana.id}/00000000-0000-4000-8000-0000000000aa.jpg`,
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'Physician',
        name: 'Ana Souza',
        medicalSpecialty: 'Physiotherapy',
        url: `http://site.teste/fisioterapeuta-caruaru-pe/${ana.slug}`,
        worksFor: { '@type': 'Organization', name: 'Clínica Movimento' },
        address: { '@type': 'PostalAddress', addressLocality: 'Caruaru/PE' },
      },
      pf: null,
    });
  });

  it('o caminho que não é o canônico leva a ele: o formato antigo, a cidade errada, o uuid (o /fisio.html?id=) e o username antigo', async () => {
    const canonico = `/fisioterapeuta-caruaru-pe/${ana.slug}`;
    await banco.dono
      .insertInto('fisio_slugs_antigos')
      .values({ slug: 'ana-de-antes', clinica_id: a.clinicaId, fisio_id: ana.id })
      .execute();
    for (const caminho of [
      `perfil/${ana.slug}`,
      `perfil/${ana.slug}?cidade=recife-pe`,
      `perfil/${ana.id}`,
      'perfil/ana-de-antes?cidade=caruaru-pe',
    ]) {
      expect({ caminho, redirecionar: (await seo(caminho).expect(200)).body.redirecionar }).toEqual({
        caminho,
        redirecionar: canonico,
      });
    }
  });

  it('a ficha que não é pública dá 404, pelo username e pelo uuid (fecha o /fisio.html?id= do L2-17)', async () => {
    expect((await seo('perfil/ficha-escondida')).status).toBe(404);
    expect((await seo(`perfil/${escondida}`)).status).toBe(404);
    expect((await seo('curto/ficha-escondida')).status).toBe(404);
  });

  it('o curto: o canônico é o perfil completo no site; o username antigo e o uuid levam ao atual no host curto', async () => {
    const r = await seo(`curto/${ana.slug}`).expect(200);
    expect(r.body).toMatchObject({
      canonico: `http://site.teste/fisioterapeuta-caruaru-pe/${ana.slug}`,
      titulo: 'Ana Souza — agende sua sessão | PerFisio',
      pf: { slug: ana.slug, curto: true },
    });
    expect(r.body.redirecionar).toBeUndefined();
    expect((await seo('curto/ana-de-antes').expect(200)).body.redirecionar).toBe(`/${ana.slug}`);
  });
});

describe('a clínica (rota 22), a cidade (rota 23) e o host (rota 29)', () => {
  it('a clínica visível: o MedicalClinic e o canônico; pelo uuid, `redirecionar` para o slug; o domínio ativo sai em `dominio`', async () => {
    const r = await seo(`clinica/${slugDaClinica}`).expect(200);
    expect(r.body).toMatchObject({
      canonico: `http://site.teste/clinica/${slugDaClinica}`,
      titulo: 'Clínica Movimento — Fisioterapia · Caruaru - PE | PerFisio',
      descricao: 'Fisioterapia com o seu caso na frente.',
      jsonld: {
        '@type': 'MedicalClinic',
        telephone: '(81) 3333-4444',
        address: { '@type': 'PostalAddress', streetAddress: 'Rua A, 10 · Centro · Caruaru - PE' },
      },
      dominio: null,
    });
    expect((await seo(`clinica/${a.clinicaId}`).expect(200)).body.redirecionar).toBe(`/clinica/${slugDaClinica}`);
    await banco.dono
      .updateTable('clinicas')
      .set({ dominio: 'movimento.com.br', dominio_status: 'ativo' })
      .where('id', '=', a.clinicaId)
      .execute();
    expect((await seo(`clinica/${slugDaClinica}`).expect(200)).body.dominio).toBe('https://movimento.com.br');
    expect((await seo('host?host=movimento.com.br').expect(200)).body).toEqual({
      tipo: 'clinica',
      clinica: { id: a.clinicaId, slug: slugDaClinica, nome: 'Clínica Movimento' },
    });
    expect((await seo('host?host=outro.com.br')).status).toBe(404);
    expect((await seo('host')).status).toBe(404);
  });

  it('a clínica invisível dá 404 (L2-17); a cidade com perfil público, com o canônico normalizado; a sem ninguém, 404', async () => {
    const outra = await criarClinica(banco.dono, 'Clínica Escondida');
    expect((await seo(`clinica/${outra}`)).status).toBe(404);
    const r = await seo('cidade/Caruaru-PE').expect(200);
    expect(r.body).toEqual({
      canonico: 'http://site.teste/fisioterapeutas-em-caruaru-pe',
      titulo: 'Fisioterapeutas em Caruaru/PE — agende online | PerFisio',
      descricao: expect.stringMatching(/^1 fisioterapeuta\(s\) em Caruaru\/PE/),
      jsonld: expect.objectContaining({ '@type': 'CollectionPage', about: { '@type': 'Place', name: 'Caruaru/PE' } }),
    });
    expect((await seo('cidade/recife-pe')).status).toBe(404);
  });
});

describe('o curso (rota 24), a vaga (rota 25) e o produto (rota 26)', () => {
  it('o curso: o Course com a primeira data e a oferta, os inscritos e as vagas restantes, nunca o link da aula; sem o plano, 404', async () => {
    const curso = await novoCurso(banco.dono, a.clinicaId, {
      titulo: 'Pilates na prática',
      preco: 300,
      vagas: 10,
      modalidade: 'online',
      link: 'https://meet.exemplo.com/sala-secreta',
      encontros: [{ data: '2027-04-10', inicio: '19:00' }],
    });
    await novaInscricao(app, banco.dono, a.clinicaId, curso.id);
    expect((await seo(`curso/${curso.slug}`)).status).toBe(404);
    await ligarPlanoCursos(banco.dono, a.clinicaId);
    const r = await seo(`curso/${curso.slug}`).expect(200);
    expect(JSON.stringify(r.body)).not.toContain('sala-secreta');
    expect(r.body).toMatchObject({
      canonico: `http://site.teste/curso/${curso.slug}`,
      titulo: 'Pilates na prática — Clínica Movimento | PerFisio',
      jsonld: {
        '@type': 'Course',
        provider: { '@type': 'Organization', name: 'Clínica Movimento' },
        hasCourseInstance: { '@type': 'CourseInstance', courseMode: 'Online', startDate: '2027-04-10' },
        offers: { '@type': 'Offer', price: 300, priceCurrency: 'BRL' },
      },
      pf: { curso: { slug: curso.slug, inscritos: 1, vagas_restantes: 9 } },
    });
  });

  it('a vaga: o JobPosting com o `directApply` só sem link externo e o `clinica_slug`; a vencida, 404', async () => {
    const vaga = await novaVaga(banco.dono, a.clinicaId, { titulo: 'Fisio ortopédico', cidade: 'Caruaru/PE' });
    const r = await seo(`vaga/${vaga.slug}`).expect(200);
    expect(r.body).toMatchObject({
      titulo: 'Fisio ortopédico — Caruaru - PE | Vagas PerFisio',
      jsonld: {
        '@type': 'JobPosting',
        directApply: true,
        jobLocation: { address: { addressLocality: 'Caruaru', addressRegion: 'PE', addressCountry: 'BR' } },
      },
      pf: { vaga: { slug: vaga.slug, clinica_slug: slugDaClinica } },
    });
    await banco.dono
      .updateTable('vagas')
      .set({ link_externo: 'https://empregos.exemplo.com/1' })
      .where('id', '=', vaga.id)
      .execute();
    expect((await seo(`vaga/${vaga.slug}`).expect(200)).body.jsonld.directApply).toBe(false);
    const vencida = await novaVaga(banco.dono, a.clinicaId, { expiraEm: '2020-01-01' });
    expect((await seo(`vaga/${vencida.slug}`)).status).toBe(404);
  });

  it('o produto: o Product com a oferta e a loja; o inativo, 404', async () => {
    const produto = await novoProduto(banco.dono, { nome: 'Faixa elástica', preco: 49.9, marca: 'Fisiomax' });
    const r = await seo(`produto/${produto.slug}`).expect(200);
    expect(r.body).toMatchObject({
      titulo: 'Faixa elástica · Fisiomax — Loja do PerFisio',
      jsonld: {
        '@type': 'Product',
        offers: { price: 49.9, priceCurrency: 'BRL', availability: 'https://schema.org/OutOfStock' },
      },
      pf: { loja: { desconto: 5 }, produto: { slug: produto.slug }, relacionados: [] },
    });
    const inativo = await novoProduto(banco.dono, { ativo: false });
    expect((await seo(`produto/${inativo.slug}`)).status).toBe(404);
  });
});

describe('o geral (rota 27), o apresentador e o sitemap (rota 28)', () => {
  it('o geral: o desconto da loja e a pessoa da /fale-com-a-mari (null sem ela); a página de cada apresentador ativo', async () => {
    expect((await seo('geral').expect(200)).body).toEqual({ desconto_loja: 5, mari: null });
    await novoApresentador(app, banco.dono, { slug: 'mari', nome: 'Mari Souza' });
    const geral = await seo('geral').expect(200);
    expect(geral.body.mari).toMatchObject({ slug: 'mari', nome: 'Mari Souza', artigo: 'a', duracao: 30 });
    const thiago = await novoApresentador(app, banco.dono, { nome: 'Thiago Lima', artigo: 'o' });
    const r = await seo(`apresentador/${thiago.slug}`).expect(200);
    expect(r.body).toMatchObject({
      canonico: `http://site.teste/fale-com/${thiago.slug}`,
      titulo: 'Converse com o Thiago Lima — uma apresentação ao vivo do PerFisio',
      pf: {
        apresentador: { slug: thiago.slug, nome: 'Thiago Lima', artigo: 'o' },
        midia: { foto: null, youtube: null },
      },
    });
    expect(JSON.stringify(r.body)).not.toContain('chave');
    expect((await seo('apresentador/mari').expect(200)).body.canonico).toBe('http://site.teste/fale-com-a-mari');
    const inativo = await novoApresentador(app, banco.dono, { ativo: false });
    expect((await seo(`apresentador/${inativo.slug}`)).status).toBe(404);
  });

  it('o sitemap: os cursos, as vagas, os produtos, as cidades, os perfis e as clínicas visíveis; nada escondido', async () => {
    app.get(SeoService, { strict: false }).esquecerSitemap();
    const r = await seo('sitemap').expect(200);
    const caminhos = r.body.urls.map((u: { caminho: string }) => u.caminho);
    expect(caminhos).toEqual(
      expect.arrayContaining([
        '/fisioterapeutas-em-caruaru-pe',
        `/fisioterapeuta-caruaru-pe/${ana.slug}`,
        `/clinica/${slugDaClinica}`,
      ]),
    );
    expect(caminhos.some((c: string) => c.startsWith('/curso/'))).toBe(true);
    expect(caminhos.some((c: string) => c.startsWith('/vaga/'))).toBe(true);
    expect(caminhos.some((c: string) => c.startsWith('/loja/'))).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain('ficha-escondida');
    expect(r.body.urls.find((u: { caminho: string }) => u.caminho === `/clinica/${slugDaClinica}`)).toEqual({
      caminho: `/clinica/${slugDaClinica}`,
      prioridade: '0.7',
      atualizado_em: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(caminhos).not.toContain('/clinicas');
  });
});
