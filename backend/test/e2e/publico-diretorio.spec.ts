import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { Limitador } from '../../src/infra/limites/limitador.js';
import { hostsDoSistema } from '../../src/modulos/clinica/dominios.js';
import { DiretorioService } from '../../src/modulos/publico/diretorio.service.js';
import {
  CONSULTAS_DO_CORS,
  DominiosNoCors,
  HOSTS_NO_CACHE,
  hostDaOrigem,
} from '../../src/modulos/publico/dominios-no-cors.js';
import { LEADS_POR_CLINICA } from '../../src/modulos/publico/leads-publicos.service.js';
import { qrEmSvg } from '../../src/modulos/publico/qrcode.js';
import {
  CAPTCHA_VALIDO,
  CLIENTE_GOOGLE_DE_TESTE,
  configDeTeste,
  criarAppDeTeste,
  ORIGEM_DO_APP,
  zerarLimites,
} from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { cadastrar, criarClinica, vincular, type Cadastrado } from '../apoio/identidade.js';
import { contaDePaciente, opcoesDaClinica, perfilPublico } from '../apoio/p7.js';

// O diretório público da P7 (docs/desenho.md, 4.7.1, rotas 1–6, 12, 13, 18 e
// 19): a configuração, as cidades, a lista com a distância, o perfil com os
// colegas, os pacotes, a galeria e os locais, a página da clínica (só a
// visível, com o perfil nas chaves públicas: L2-17), a clínica do domínio
// próprio, o QR code, os contatos do site (captcha, limite e o nome sem < e
// >: R5, R12), os domínios das clínicas no CORS, e as rotas que saíram (R28).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let a: Cadastrado;
let b: Cadastrado;
let ana: { id: string; slug: string };
let carla: { id: string; slug: string };
let oculta: string;
let foraDoAr: { id: string; slug: string };
const http = () => request(app.getHttpServer());
/** O corpo do SVG como texto (o supertest não guarda image/svg+xml em `text`) */
const svg = (caminho: string) =>
  http()
    .get(caminho)
    .buffer(true)
    .parse((resposta, pronto) => {
      let texto = '';
      resposta.setEncoding('utf8');
      resposta.on('data', (parte: string) => (texto += parte));
      resposta.on('end', () => pronto(null, texto));
    });

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  a = await cadastrar(app, { clinica: 'Clínica Movimento', nome: 'Ana Souza' });
  b = await cadastrar(app, { clinica: 'Clínica Bem Estar', nome: 'Beto Gestor' });
  // A Ana (gestora da A) tem o perfil público, e também atende na B, por outro valor
  ana = await perfilPublico(banco.dono, a.clinicaId, {
    fichaId: a.fichaId,
    nome: 'Ana Souza',
    cidade: 'São Paulo/SP',
    valor: 200,
    lat: -23.55,
    lng: -46.63,
  });
  const naB = await vincular(banco.dono, { clinicaId: b.clinicaId, usuarioId: a.usuarioId, papel: 'fisio' });
  await banco.dono
    .updateTable('fisios')
    .set({ valor_consulta: 150 })
    .where('id', '=', naB.fichaId as string)
    .execute();
  carla = await perfilPublico(banco.dono, a.clinicaId, {
    nome: 'Carla Colega',
    cidade: 'São Paulo/SP',
    valor: null,
    lat: -22.9,
    lng: -43.2,
  });
  oculta = (
    await banco.dono
      .insertInto('fisios')
      .values({ clinica_id: a.clinicaId, nome: 'Ficha Escondida', cidade: 'Campinas/SP' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  const desativada = await criarClinica(banco.dono, 'Clínica Desativada');
  await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', desativada).execute();
  foraDoAr = await perfilPublico(banco.dono, desativada, { nome: 'Fora do Ar', cidade: 'Recife/PE' });
  await opcoesDaClinica(banco.dono, a.clinicaId, {
    visivel: true,
    bio: 'Fisioterapia ortopédica',
    titulo: 'Movimento',
  });
  app.get(DiretorioService, { strict: false }).esquecerCidades();
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

describe('a configuração e as cidades (rotas 1 e 2)', () => {
  it('GET /api/public/config: as chaves públicas (o `turnstile` é novo)', async () => {
    const r = await http().get('/api/public/config').expect(200);
    expect(r.body).toEqual({ mapbox: 'pk.token-de-teste', google: CLIENTE_GOOGLE_DE_TESTE, turnstile: null });
  });

  it('GET /api/public/cidades: só as dos perfis públicos de clínica no ar, com o slug', async () => {
    const r = await http().get('/api/public/cidades').expect(200);
    expect(r.body).toEqual([{ cidade: 'São Paulo/SP', slug: 'sao-paulo-sp', total: 2 }]);
  });
});

describe('a lista dos profissionais (rota 3)', () => {
  it('o formato do antigo (o preço exibido, a URL, as especialidades em lista), sem perfil escondido nem de clínica fora do ar', async () => {
    const r = await http().get('/api/public/profissionais').expect(200);
    expect(r.body.map((p: { nome: string }) => p.nome)).toEqual(['Ana Souza', 'Carla Colega']);
    expect(r.body[0]).toMatchObject({
      id: ana.id,
      slug: ana.slug,
      preco: 'R$ 200 por consulta',
      valor_consulta: '200',
      especialidades: ['Ortopedia', 'Pilates'],
      lat: -23.55,
      lng: -46.63,
      tem_foto: false,
      foto_url: null,
      clinica_id: a.clinicaId,
      clinica_nome: 'Clínica Movimento',
      agenda_online: true,
      distancia: null,
      url: `/fisioterapeuta-sao-paulo-sp/${ana.slug}`,
    });
    expect(r.body[1]).toMatchObject({ preco: '', valor_consulta: null });
    expect(JSON.stringify(r.body)).not.toContain(oculta);
    expect(JSON.stringify(r.body)).not.toContain(foraDoAr.id);
  });

  it('com lat e lng, os mais perto primeiro, com a distância em metros; a cidade pelo slug; a cidade sem ninguém dá []', async () => {
    const r = await http().get('/api/public/profissionais?lat=-22.91&lng=-43.21').expect(200);
    expect(r.body.map((p: { nome: string }) => p.nome)).toEqual(['Carla Colega', 'Ana Souza']);
    expect(r.body[0].distancia).toBeGreaterThan(0);
    expect(r.body[0].distancia).toBeLessThan(2000);
    expect(r.body[1].distancia).toBeGreaterThan(300_000);
    expect((await http().get('/api/public/profissionais?cidade=sao-paulo-sp').expect(200)).body).toHaveLength(2);
    expect((await http().get('/api/public/profissionais?cidade=recife-pe').expect(200)).body).toEqual([]);
  });

  it('lat ou lng fora da faixa dá 422', async () => {
    expect((await http().get('/api/public/profissionais?lat=91&lng=0')).status).toBe(422);
    expect((await http().get('/api/public/profissionais?lat=0&lng=-181')).status).toBe(422);
    expect((await http().get('/api/public/profissionais?lat=abc')).status).toBe(422);
  });
});

describe('o perfil (rota 4)', () => {
  it('pelo username e pelo uuid: os colegas, os pacotes (a consulta individual primeiro, sem a avulsa sem escolha), a galeria com a URL e os locais', async () => {
    await banco.dono
      .insertInto('fisio_fotos')
      .values({
        clinica_id: a.clinicaId,
        fisio_id: ana.id,
        chave: `perfil/${ana.id}/00000000-0000-4000-8000-000000000001.jpg`,
        tipo: 'image/jpeg',
        tamanho: 100,
        nome: 'Sala',
        id: '00000000-0000-4000-8000-000000000001',
      })
      .execute();
    const r = await http().get(`/api/public/profissionais/${ana.slug}`).expect(200);
    expect(r.body).toMatchObject({
      id: ana.id,
      nome: 'Ana Souza',
      tratamentos: [],
      clinica_nome: 'Clínica Movimento',
      colegas: [expect.objectContaining({ id: carla.id, url: `/fisioterapeuta-sao-paulo-sp/${carla.slug}` })],
      galeria: [
        {
          id: '00000000-0000-4000-8000-000000000001',
          nome: 'Sala',
          url: `https://midia.teste/publico/perfil/${ana.id}/00000000-0000-4000-8000-000000000001.jpg`,
        },
      ],
    });
    expect(r.body.pacotes[0]).toEqual({
      nome: 'Consulta individual',
      tipo: 'consulta',
      valor: 200,
      sessoes: 1,
      descricao: 'Consulta com Ana',
    });
    expect(r.body.pacotes.slice(1).every((p: { tipo: string }) => p.tipo !== 'avulsa')).toBe(true);
    expect(r.body.pacotes.length).toBeGreaterThan(1);
    expect(r.body.locais).toEqual([
      expect.objectContaining({ fisio_id: ana.id, clinica_id: a.clinicaId, valor_consulta: 200, agenda_online: true }),
      expect.objectContaining({ clinica_id: b.clinicaId, nome: 'Clínica Bem Estar', valor_consulta: 150 }),
    ]);
    expect((await http().get(`/api/public/profissionais/${ana.id}`).expect(200)).body.id).toBe(ana.id);
  });

  it('a ficha escondida, a de clínica fora do ar e o username antigo (= antigo) dão 404', async () => {
    await banco.dono
      .insertInto('fisio_slugs_antigos')
      .values({ slug: 'ana-antiga', clinica_id: a.clinicaId, fisio_id: ana.id })
      .execute();
    for (const valor of [oculta, foraDoAr.slug, 'ana-antiga', 'nao-existe']) {
      expect((await http().get(`/api/public/profissionais/${valor}`)).status).toBe(404);
    }
  });
});

describe('a página da clínica (rota 5)', () => {
  it('a visível: o perfil só com as chaves públicas e a equipe com o perfil de cada pessoa (o valor daqui)', async () => {
    const r = await http().get(`/api/public/clinicas/${a.clinicaId}`).expect(200);
    expect(Object.keys(r.body.perfil).sort()).toEqual(['agenda_online', 'bio', 'titulo']);
    expect(r.body.equipe.map((f: { nome: string }) => f.nome)).toEqual(['Ana Souza', 'Carla Colega']);
    // Na B a Ana não carrega o perfil, mas aparece pelo perfil dela, com o valor da B
    await opcoesDaClinica(banco.dono, b.clinicaId, { visivel: true });
    const naB = await http().get(`/api/public/clinicas/${b.clinicaId}`).expect(200);
    expect(naB.body.equipe).toEqual([
      expect.objectContaining({ id: ana.id, valor_consulta: '150', preco: 'R$ 150 por consulta' }),
    ]);
    const pelaSlug = await http()
      .get(`/api/public/clinicas/${(r.body as { slug: string }).slug}`)
      .expect(200);
    expect(pelaSlug.body.id).toBe(a.clinicaId);
  });

  it('a invisível (`perfil.visivel` falso ou ausente) e a fora do ar dão 404 (L2-17)', async () => {
    await opcoesDaClinica(banco.dono, b.clinicaId, { visivel: false });
    expect((await http().get(`/api/public/clinicas/${b.clinicaId}`)).status).toBe(404);
    const semNada = await criarClinica(banco.dono, 'Clínica Sem Perfil');
    expect((await http().get(`/api/public/clinicas/${semNada}`)).status).toBe(404);
  });
});

describe('o domínio próprio (rota 6), o QR code (rotas 18 e 19) e o CORS das clínicas', () => {
  beforeAll(async () => {
    await banco.dono
      .updateTable('clinicas')
      .set({ dominio: 'clinicamovimento.com.br', dominio_status: 'ativo' })
      .where('id', '=', a.clinicaId)
      .execute();
    await banco.dono
      .updateTable('clinicas')
      .set({ dominio: 'bemestar.com.br', dominio_status: 'pendente' })
      .where('id', '=', b.clinicaId)
      .execute();
  });

  it('a clínica do host: o X-Forwarded-Host do `front` (ou o ?host=) com o domínio ativo; o pendente, o desconhecido e o do sistema dão 404', async () => {
    const r = await http()
      .get('/api/public/clinica-do-host')
      .set('X-Forwarded-Host', 'ClinicaMovimento.com.br:443')
      .expect(200);
    expect(r.body).toEqual({ id: a.clinicaId });
    expect((await http().get('/api/public/clinica-do-host?host=clinicamovimento.com.br')).body).toEqual({
      id: a.clinicaId,
    });
    for (const host of ['bemestar.com.br', 'nao-existe.com.br', 'app.teste']) {
      expect((await http().get('/api/public/clinica-do-host').set('X-Forwarded-Host', host)).status).toBe(404);
    }
  });

  it('o QR do perfil leva ao link curto com o username atual; o da clínica, ao domínio ativo; o desconhecido, 404 com o SVG vazio', async () => {
    const r = await svg(`/api/public/qrcode/${ana.slug}.svg`).expect(200);
    expect(r.headers['content-type']).toMatch(/^image\/svg\+xml/);
    expect(r.headers['cache-control']).toBe('public, max-age=86400');
    expect(r.body).toBe(qrEmSvg(`http://curto.teste/${ana.slug}`));
    // O username antigo e o uuid levam ao atual
    expect((await svg(`/api/public/qrcode/ana-antiga.svg`).expect(200)).body).toBe(r.body);
    const clinica = await svg(`/api/public/qrcode-clinica/${a.clinicaId}.svg`).expect(200);
    expect(clinica.body).toBe(qrEmSvg('https://clinicamovimento.com.br'));
    const semDominio = await banco.dono
      .selectFrom('clinicas')
      .select('slug')
      .where('id', '=', b.clinicaId)
      .executeTakeFirstOrThrow();
    expect((await svg(`/api/public/qrcode-clinica/${semDominio.slug}.svg`).expect(200)).body).toBe(
      qrEmSvg(`http://site.teste/clinica/${semDominio.slug}`),
    );
    for (const caminho of [
      `/api/public/qrcode/${oculta}.svg`,
      '/api/public/qrcode/nao-existe.svg',
      `/api/public/qrcode/${ana.slug}`,
    ]) {
      const nada = await svg(caminho).expect(404);
      expect(nada.body).toBe('<svg xmlns="http://www.w3.org/2000/svg"/>');
      expect(nada.headers['cache-control']).toBe('no-store');
    }
  });

  it('o CORS: o domínio ativo de uma clínica no ar passa; o pendente, o desconhecido e o de clínica desativada não; o sistema continua', async () => {
    const preflight = (origem: string) =>
      http().options('/api/public/leads').set('Origin', origem).set('Access-Control-Request-Method', 'POST');
    const ativa = await preflight('https://clinicamovimento.com.br');
    expect(ativa.headers['access-control-allow-origin']).toBe('https://clinicamovimento.com.br');
    expect(ativa.headers['access-control-allow-credentials']).toBeUndefined();
    for (const origem of [
      'https://bemestar.com.br',
      'https://outra.com.br',
      'https://clinicamovimento.com.br.golpe.com',
    ]) {
      expect((await preflight(origem)).headers['access-control-allow-origin']).toBeUndefined();
    }
    expect((await preflight(ORIGEM_DO_APP)).headers['access-control-allow-origin']).toBe(ORIGEM_DO_APP);
    // A clínica desativada sai na hora (a cache guarda 60 s; esquecida aqui)
    await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', a.clinicaId).execute();
    app.get(DominiosNoCors, { strict: false }).limpar();
    try {
      expect(
        (await preflight('https://clinicamovimento.com.br')).headers['access-control-allow-origin'],
      ).toBeUndefined();
    } finally {
      await banco.dono.updateTable('clinicas').set({ ativa: true }).where('id', '=', a.clinicaId).execute();
      app.get(DominiosNoCors, { strict: false }).limpar();
    }
  });

  it('o CORS na produção: só https, sem porta, sem caminho, nunca host do sistema; a cache não passa de 1.000 hosts (L2-13, R26)', async () => {
    const sistema = hostsDoSistema(configDeTeste(banco.urlApp, { SITE_URL: 'https://www.perfisio.com.br' }));
    expect(hostDaOrigem('https://clinica.com.br', sistema, true)).toBe('clinica.com.br');
    expect(hostDaOrigem('http://clinica.com.br', sistema, true)).toBeNull();
    expect(hostDaOrigem('https://clinica.com.br:8443', sistema, true)).toBeNull();
    expect(hostDaOrigem('https://clinica.com.br/x', sistema, true)).toBeNull();
    expect(hostDaOrigem('https://www.perfisio.com.br', sistema, true)).toBeNull();
    expect(hostDaOrigem('null', sistema, true)).toBeNull();
    expect(hostDaOrigem('http://x.clinica.localhost:3300', sistema, false)).toBe('x.clinica.localhost');
    const dominios = app.get(DominiosNoCors, { strict: false });
    dominios.limpar();
    for (let i = 0; i < HOSTS_NO_CACHE + 200; i++) {
      // O teto de consultas por minuto (600) também vale: zerado de tempos em tempos para chegar às 1.200
      if (i % 500 === 0) zerarLimites(app);
      await dominios.permite(`https://host-${i}.com.br`);
    }
    expect(dominios.tamanho()).toBe(HOSTS_NO_CACHE);
    // Passou do teto de consultas: a origem nova não passa, e nada vai ao banco nem ao cache
    dominios.limpar();
    zerarLimites(app);
    for (let i = 0; i < CONSULTAS_DO_CORS.limite; i++) await dominios.permite(`https://outro-${i}.com.br`);
    expect(await dominios.permite('https://clinicamovimento.com.br')).toBe(false);
    expect(dominios.tamanho()).toBe(CONSULTAS_DO_CORS.limite);
    dominios.limpar();
    zerarLimites(app);
    expect(await dominios.permite('https://clinicamovimento.com.br')).toBe(true);
  });
});

describe('os contatos do site (rotas 12 e 13; R5, R12)', () => {
  it('o lead do perfil: sem captcha 422; o nome com < e > dá 422; grava na clínica do perfil, no nome do profissional, e avisa no sino dele', async () => {
    const semCaptcha = await http()
      .post('/api/public/leads-profissional')
      .send({ fisio_id: ana.slug, nome: 'Joana' })
      .expect(422);
    expect(semCaptcha.body.codigo).toBe('CAPTCHA_INVALIDO');
    const xss = await http()
      .post('/api/public/leads-profissional')
      .send({ fisio_id: ana.slug, nome: '<img src=x onerror=alert(1)>', captcha: CAPTCHA_VALIDO })
      .expect(422);
    expect(xss.body.campo).toBe('nome');
    await http()
      .post('/api/public/leads-profissional')
      .send({
        fisio_id: ana.slug,
        nome: 'Joana Lima',
        telefone: '(11) 98888-1111',
        obs: 'Dor no joelho',
        captcha: CAPTCHA_VALIDO,
      })
      .expect(200, { ok: true });
    const lead = await banco.dono
      .selectFrom('leads')
      .selectAll()
      .where('nome', '=', 'Joana Lima')
      .executeTakeFirstOrThrow();
    expect(lead).toMatchObject({
      clinica_id: a.clinicaId,
      fisio_id: ana.id,
      origem: 'Site PerFisio',
      interesse: 'Avaliação fisioterapêutica',
      obs: 'Dor no joelho',
      col: 'novo',
    });
    const sino = await banco.dono
      .selectFrom('notificacoes')
      .select(['fisio_id', 'tipo', 'texto'])
      .where('titulo', '=', 'Novo contato pelo seu perfil')
      .executeTakeFirstOrThrow();
    expect(sino).toEqual({
      fisio_id: ana.id,
      tipo: 'lead',
      texto: 'Joana Lima pediu uma avaliação · (11) 98888-1111.',
    });
    expect(
      (
        await http()
          .post('/api/public/leads-profissional')
          .send({ fisio_id: oculta, nome: 'Ninguém', captcha: CAPTCHA_VALIDO })
      ).status,
    ).toBe(404);
  });

  it('o lead da clínica: grava na clínica e avisa; a clínica fora do ar 404; 5 por IP por hora; 50 por clínica por dia', async () => {
    const enviar = (corpo: Record<string, unknown>) =>
      http()
        .post('/api/public/leads')
        .send({ clinica_id: a.clinicaId, nome: 'Pedro Paz', captcha: CAPTCHA_VALIDO, ...corpo });
    await enviar({ interesse: 'Pilates', telefone: '(11) 97777-0000' }).expect(200);
    const sino = await banco.dono
      .selectFrom('notificacoes')
      .select(['fisio_id', 'texto'])
      .where('titulo', '=', 'Novo contato pelo site da clínica')
      .executeTakeFirstOrThrow();
    expect(sino).toEqual({ fisio_id: null, texto: 'Pedro Paz · Pilates · (11) 97777-0000' });
    const desativada = (
      await banco.dono.selectFrom('fisios').select('clinica_id').where('id', '=', foraDoAr.id).executeTakeFirstOrThrow()
    ).clinica_id;
    expect((await enviar({ clinica_id: desativada })).status).toBe(404);
    // O 404 também conta: o 5º do IP passa, o 6º não
    for (let i = 0; i < 2; i++) await enviar({}).expect(200);
    expect((await enviar({})).status).toBe(200);
    expect((await enviar({})).status).toBe(429);
    zerarLimites(app);
    const limitador = app.get(Limitador, { strict: false });
    for (let i = 0; i < LEADS_POR_CLINICA.limite; i++) {
      await limitador.registrar(`lead-do-site:clinica:${a.clinicaId}`, LEADS_POR_CLINICA);
    }
    const cheia = await enviar({}).expect(429);
    expect(cheia.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });
});

describe('as rotas que saíram (R28; docs/desenho.md, 4.8)', () => {
  it('GET /api/public/perfis, /api/public/galeria/:fisioId e /api/conta/agendamentos dão 404, para o anônimo e para a conta', async () => {
    const conta = await contaDePaciente(app, banco.dono);
    for (const caminho of ['/api/public/perfis', `/api/public/galeria/${ana.id}`, '/api/conta/agendamentos']) {
      expect((await http().get(caminho)).status).toBe(404);
      expect((await http().get(caminho).set('Authorization', `Bearer ${conta.token}`)).status).toBe(404);
    }
  });
});
