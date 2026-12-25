import { createHash } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { VerificadorDoGoogle } from '../../src/modulos/identidade/google.js';
import { CAPTCHA_VALIDO, caixaDeSaida, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { googleDeTeste } from '../apoio/google.js';
import { comToken, criarUsuario, emailNovo, SENHA, sessaoDoBanco } from '../apoio/identidade.js';
import { novoApresentador, unico } from '../apoio/p6.js';
import { daquiA } from '../apoio/p7.js';

// O diretório de clínicas do `main` do antigo (3e19717, bae5ae8, d84a0bf,
// e35e05a, 937f503): o quadro público (só o que não está oculto, e só as
// colunas da ficha: nada do claim nem do funil), o claim com o código próprio
// de 130 bits (adivinhar, repetir, pedir duas vezes, pedir a ficha já
// assumida), o cadastro e o Google que assumem a ficha, a conversa marcada
// pela ficha, e o painel do superadmin (as fichas e o CRM), auditado.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let google: Awaited<ReturnType<typeof googleDeTeste>>;
let superadmin: { token: string };
const http = () => request(app.getHttpServer());

interface Ficha {
  id: string;
  slug: string;
}

async function novaFicha(
  dados: Partial<{
    nome: string;
    cidade: string;
    uf: string;
    tipo: string;
    status: string;
    telefone: string;
    endereco: string;
  }> = {},
): Promise<Ficha> {
  const slug = unico('ficha');
  const r = await banco.dono
    .insertInto('clinicas_mapa')
    .values({
      place_id: `ChIJ${slug.replace(/-/g, '_')}`,
      slug,
      nome: dados.nome ?? 'Fisio Center',
      tipo: dados.tipo ?? 'clinica',
      categoria: 'Clínica de fisioterapia',
      cidade: dados.cidade ?? 'Recife/PE',
      uf: dados.uf ?? 'PE',
      telefone: dados.telefone ?? '8130917475',
      endereco: dados.endereco ?? 'R. do Progresso, 429 - Soledade, Recife - PE',
      site: 'https://fisiocenter.exemplo.com.br',
      lat: -8.0583847,
      lng: -34.8921907,
      status: dados.status ?? 'nova',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: r.id, slug };
}

const pedirClaim = (ficha: Ficha, corpo: Record<string, unknown> = {}) =>
  http()
    .post(`/api/public/clinicas-mapa/${ficha.slug}/claim`)
    .send({
      nome: 'Rafaela Dona',
      email: emailNovo('dona'),
      telefone: '(81) 99999-0000',
      cargo: 'Sócia',
      obs: 'O telefone mudou',
      captcha: CAPTCHA_VALIDO,
      ...corpo,
    });

const cadastrarComClaim = (claim: string | null, email = emailNovo('cadastro')) =>
  http()
    .post('/api/auth/register')
    .send({ clinica: 'Clínica Nova', nome: 'Rafaela Dona', email, senha: SENHA, captcha: CAPTCHA_VALIDO, claim });

async function fichaNoBanco(id: string) {
  return banco.dono
    .selectFrom('clinicas_mapa as m')
    .leftJoin('clinicas_mapa_funil as f', 'f.clinica_mapa_id', 'm.id')
    .select(['m.status', 'm.clinica_id', 'f.funil', 'f.responsavel_id'])
    .where('m.id', '=', id)
    .executeTakeFirstOrThrow();
}

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  google = await googleDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[VerificadorDoGoogle, google.verificador]]);
  const sa = await criarUsuario(banco.dono, { nome: 'Sara Suporte', superadmin: true });
  superadmin = { token: await sessaoDoBanco(banco.dono, sa.usuarioId) };
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

describe('o quadro público (GET /api/public/clinicas-mapa, /filtros, /:slug)', () => {
  it('24 por página, as assumidas por último, os filtros; a oculta não aparece; só as colunas da ficha', async () => {
    const recife = [];
    for (let i = 0; i < 25; i++) recife.push(await novaFicha({ nome: `Recife ${String(i).padStart(2, '0')}` }));
    const oculta = await novaFicha({ nome: 'Recife Oculta', status: 'oculta' });
    await novaFicha({ nome: 'Olinda Pilates', cidade: 'Olinda/PE', tipo: 'pilates' });
    await novaFicha({ nome: 'Paulista 100% Fisio', cidade: 'São Paulo/SP', uf: 'SP' });
    const r = await http().get('/api/public/clinicas-mapa?uf=pe&cidade=Recife/PE').expect(200);
    expect(r.body).toMatchObject({ total: 25, pagina: 1, por_pagina: 24, paginas: 2 });
    expect(r.body.clinicas).toHaveLength(24);
    expect(Object.keys(r.body.clinicas[0]).sort()).toEqual(
      [
        'bairro',
        'categoria',
        'cep',
        'cidade',
        'clinica_id',
        'criado_em',
        'endereco',
        'id',
        'lat',
        'lng',
        'nome',
        'place_id',
        'rua',
        'site',
        'slug',
        'status',
        'telefone',
        'tipo',
        'uf',
      ].sort(),
    );
    expect(r.body.clinicas[0]).toMatchObject({ nome: 'Recife 00', lat: -8.0583847, lng: -34.8921907 });
    const segunda = await http().get('/api/public/clinicas-mapa?uf=PE&cidade=Recife/PE&pagina=2').expect(200);
    expect(segunda.body.clinicas.map((c: { nome: string }) => c.nome)).toEqual(['Recife 24']);
    expect(JSON.stringify([r.body, segunda.body])).not.toContain(oculta.id);
    expect((await http().get('/api/public/clinicas-mapa?tipo=pilates').expect(200)).body.total).toBe(1);
    // A busca é literal: o % digitado não lista tudo (L2-19)
    const porcento = await http().get('/api/public/clinicas-mapa?q=100%25').expect(200);
    expect(porcento.body.clinicas.map((c: { nome: string }) => c.nome)).toEqual(['Paulista 100% Fisio']);
    expect((await http().get('/api/public/clinicas-mapa?q=%25').expect(200)).body.total).toBe(1);
    // A assumida vai para o fim
    await banco.dono
      .updateTable('clinicas_mapa')
      .set({
        status: 'claimada',
        clinica_id: (
          await banco.dono.insertInto('clinicas').values({ nome: 'Dona' }).returning('id').executeTakeFirstOrThrow()
        ).id,
      })
      .where('id', '=', recife[0]?.id as string)
      .execute();
    const depois = await http().get('/api/public/clinicas-mapa?cidade=Recife/PE&pagina=2').expect(200);
    expect(depois.body.clinicas.map((c: { nome: string }) => c.nome)).toEqual(['Recife 00']);
  });

  it('os filtros: os estados com a contagem (sem as ocultas) e as cidades do estado; a ficha pelo slug; a oculta 404', async () => {
    const r = await http().get('/api/public/clinicas-mapa/filtros?uf=PE').expect(200);
    expect(r.body.ufs).toEqual([
      { uf: 'PE', n: 26 },
      { uf: 'SP', n: 1 },
    ]);
    expect(r.body.cidades).toEqual([
      { cidade: 'Recife/PE', n: 25 },
      { cidade: 'Olinda/PE', n: 1 },
    ]);
    expect((await http().get('/api/public/clinicas-mapa/filtros?uf=xyz').expect(200)).body.cidades).toEqual([]);
    const ficha = await novaFicha({ nome: 'Clínica do Slug' });
    expect((await http().get(`/api/public/clinicas-mapa/${ficha.slug}`).expect(200)).body).toMatchObject({
      id: ficha.id,
      nome: 'Clínica do Slug',
      status: 'nova',
    });
    const oculta = await novaFicha({ status: 'oculta' });
    expect((await http().get(`/api/public/clinicas-mapa/${oculta.slug}`)).status).toBe(404);
  });
});

describe('o claim (POST /api/public/clinicas-mapa/:slug/claim e GET /api/public/claim/:codigo)', () => {
  it('sem captcha 422; o pedido: o código CLI- de 130 bits (só o hash e o cifrado), a ficha pendente, o funil em contato, o e-mail da equipe', async () => {
    const ficha = await novaFicha({ nome: 'Fisio do Claim' });
    expect((await pedirClaim(ficha, { captcha: undefined })).body.codigo).toBe('CAPTCHA_INVALIDO');
    const r = await pedirClaim(ficha, { email: 'rafa@clinica.com.br' }).expect(201);
    expect(r.body).toEqual({
      codigo: expect.stringMatching(/^CLI-[0-9A-HJKMNP-TV-Z]{26}$/),
      cadastro: `/cadastro?claim=${r.body.codigo}`,
    });
    const pedido = await banco.dono
      .selectFrom('clinicas_mapa_claims')
      .selectAll()
      .where('clinica_mapa_id', '=', ficha.id)
      .executeTakeFirstOrThrow();
    expect(pedido.codigo_hash).toBe(createHash('sha256').update(r.body.codigo).digest('hex'));
    expect(pedido.codigo_cifrado).not.toContain(r.body.codigo.slice(4));
    expect(pedido).toMatchObject({
      nome: 'Rafaela Dona',
      email: 'rafa@clinica.com.br',
      usado_em: null,
      clinica_id: null,
    });
    expect(await fichaNoBanco(ficha.id)).toMatchObject({ status: 'claim_pendente', funil: 'contato' });
    const email = caixaDeSaida(app).ultimoPara('comercial@perfisio.teste');
    expect(email?.assunto).toBe('Claim: Fisio do Claim · Recife/PE');
    expect(email?.html).toContain(`http://app.teste/cadastro?claim=${r.body.codigo}`);

    const lido = await http().get(`/api/public/claim/${r.body.codigo}`).expect(200);
    expect(lido.body).toEqual({
      nome: 'Fisio do Claim',
      cidade: 'Recife/PE',
      telefone: '8130917475',
      endereco: 'R. do Progresso, 429 - Soledade, Recife - PE',
      site: 'https://fisiocenter.exemplo.com.br',
      claim_nome: 'Rafaela Dona',
      claim_email: 'rafa@clinica.com.br',
      claim_telefone: '(81) 99999-0000',
      status: 'claim_pendente',
    });
    // O que o público lê da ficha nunca traz quem pediu
    const publico = JSON.stringify([
      (await http().get(`/api/public/clinicas-mapa/${ficha.slug}`).expect(200)).body,
      (await http().get('/api/public/clinicas-mapa?q=Fisio do Claim').expect(200)).body,
      (await http().get(`/api/public/seo/clinica-mapa/${ficha.slug}`).expect(200)).body,
    ]);
    for (const privado of [
      'rafa@clinica.com.br',
      'Rafaela',
      '99999-0000',
      'O telefone mudou',
      'contato',
      r.body.codigo,
    ]) {
      expect(publico).not.toContain(privado);
    }
  });

  it('pedir de novo (outra pessoa) não sobrescreve o pedido de antes nem devolve o código dele: cada um tem o seu', async () => {
    const ficha = await novaFicha();
    const primeiro = await pedirClaim(ficha, { nome: 'Primeira Pessoa', email: 'primeira@x.com.br' }).expect(201);
    const segundo = await pedirClaim(ficha, { nome: 'Segunda Pessoa', email: 'segunda@x.com.br' }).expect(201);
    expect(segundo.body.codigo).not.toBe(primeiro.body.codigo);
    expect((await http().get(`/api/public/claim/${primeiro.body.codigo}`).expect(200)).body.claim_nome).toBe(
      'Primeira Pessoa',
    );
    expect((await http().get(`/api/public/claim/${segundo.body.codigo}`).expect(200)).body.claim_nome).toBe(
      'Segunda Pessoa',
    );
  });

  it('adivinhar: o código errado dá 404 e conta; a 21ª errada no IP dá 429, mesmo com o código certo', async () => {
    const ficha = await novaFicha();
    const certo = (await pedirClaim(ficha).expect(201)).body.codigo as string;
    for (let i = 0; i < 20; i++) {
      const errado = i % 2 ? 'CLI-ABC123' : `CLI-${'Z'.repeat(26)}`;
      expect((await http().get(`/api/public/claim/${errado}`)).status).toBe(404);
    }
    expect((await http().get(`/api/public/claim/${certo}`)).status).toBe(429);
  });

  it('a ficha oculta dá 404; a já assumida, 409 CLINICA_JA_ASSUMIDA; 5 pedidos por IP por hora', async () => {
    expect((await pedirClaim(await novaFicha({ status: 'oculta' }))).status).toBe(404);
    const ficha = await novaFicha();
    await pedirClaim(ficha).expect(201);
    await cadastrarComClaim((await pedirClaim(ficha).expect(201)).body.codigo).expect(200);
    const assumida = await pedirClaim(ficha).expect(409);
    expect(assumida.body.codigo).toBe('CLINICA_JA_ASSUMIDA');
    zerarLimites(app);
    const outra = await novaFicha();
    for (let i = 0; i < 5; i++) await pedirClaim(outra).expect(201);
    expect((await pedirClaim(outra)).status).toBe(429);
  });
});

describe('o cadastro e o Google assumem a ficha (o campo `claim`)', () => {
  it('o cadastro com o código: a ficha fica da clínica nova, o funil em cliente, o telefone e o endereço entram na clínica; o código não vale mais (repetir)', async () => {
    const ficha = await novaFicha({ nome: 'Clínica Assumida' });
    const codigo = (await pedirClaim(ficha).expect(201)).body.codigo as string;
    const r = await cadastrarComClaim(codigo.toLowerCase()).expect(200);
    const clinicaId = r.body.usuario.clinica_id as string;
    expect(await fichaNoBanco(ficha.id)).toMatchObject({ status: 'claimada', clinica_id: clinicaId, funil: 'cliente' });
    const clinica = await banco.dono
      .selectFrom('clinicas')
      .select(['telefone', 'endereco'])
      .where('id', '=', clinicaId)
      .executeTakeFirstOrThrow();
    expect(clinica).toEqual({ telefone: '8130917475', endereco: 'R. do Progresso, 429 - Soledade, Recife - PE' });
    const pedido = await banco.dono
      .selectFrom('clinicas_mapa_claims')
      .select(['usado_em', 'clinica_id'])
      .where('clinica_mapa_id', '=', ficha.id)
      .executeTakeFirstOrThrow();
    expect(pedido).toEqual({ usado_em: expect.any(Date), clinica_id: clinicaId });
    const auditoria = await banco.dono
      .selectFrom('auditoria')
      .select(['acao', 'clinica_id'])
      .where('acao', '=', 'clinica_mapa.assumida')
      .where('recurso_id', '=', ficha.id)
      .execute();
    expect(auditoria).toEqual([{ acao: 'clinica_mapa.assumida', clinica_id: clinicaId }]);
    // Repetir: o código usado não abre mais o cadastro, e outro cadastro com ele não leva a ficha
    expect((await http().get(`/api/public/claim/${codigo}`)).status).toBe(404);
    await cadastrarComClaim(codigo).expect(200);
    expect(await fichaNoBanco(ficha.id)).toMatchObject({ clinica_id: clinicaId });
  });

  it('dois pedidos da mesma ficha: o primeiro cadastro leva; o segundo cadastro segue, sem a ficha; o código fora do formato não derruba o cadastro', async () => {
    const ficha = await novaFicha();
    const a = (await pedirClaim(ficha).expect(201)).body.codigo as string;
    const b = (await pedirClaim(ficha).expect(201)).body.codigo as string;
    const primeiro = await cadastrarComClaim(b).expect(200);
    const segundo = await cadastrarComClaim(a).expect(200);
    expect(await fichaNoBanco(ficha.id)).toMatchObject({ clinica_id: primeiro.body.usuario.clinica_id });
    expect(segundo.body.usuario.clinica_id).not.toBe(primeiro.body.usuario.clinica_id);
    expect((await http().get(`/api/public/claim/${a}`)).status).toBe(404);
    await cadastrarComClaim('CLI-torto').expect(200);
    await cadastrarComClaim(`CLI-${'0'.repeat(26)}`).expect(200);
  });

  it('o Google: a clínica nova pelo Google também assume a ficha', async () => {
    const ficha = await novaFicha();
    const codigo = (await pedirClaim(ficha).expect(201)).body.codigo as string;
    const credential = await google.emitir({
      sub: `sub-${Date.now()}`,
      email: emailNovo('google'),
      name: 'Gabi Prado',
    });
    const r = await http()
      .post('/api/auth/google')
      .send({ credential, clinica: 'Clínica Google', claim: codigo })
      .expect(200);
    expect(r.body.novo).toBe(true);
    expect(await fichaNoBanco(ficha.id)).toMatchObject({ status: 'claimada', clinica_id: r.body.usuario.clinica_id });
  });
});

describe('a conversa marcada pela ficha (o `clinica_mapa` da apresentação, e35e05a)', () => {
  it('a conversa fica ligada à ficha, com a origem "clinicas"; o funil anda para apresentação, com quem apresenta como responsável; a ficha que não existe é ignorada', async () => {
    const ap = await novoApresentador(app, banco.dono, { nome: 'Thiago Lima', artigo: 'o', antecedencia: 0 });
    const ficha = await novaFicha({ nome: 'Ficha da Conversa' });
    // O próximo dia útil a partir de daqui a 3 dias (a agenda padrão é de segunda a sexta)
    let dia = daquiA(3);
    for (let i = 4; [0, 6].includes(new Date(`${dia}T12:00:00Z`).getUTCDay()); i++) dia = daquiA(i);
    const marcar = (hora: string, clinicaMapa: string) =>
      http()
        .post(`/api/public/apresentadores/${ap.slug}/agendar`)
        .send({
          nome: 'Dona da Ficha',
          email: emailNovo('conversa'),
          whatsapp: '(81) 98888-7777',
          data: dia,
          hora,
          cidade: 'Recife/PE',
          clinica_mapa: clinicaMapa,
          interesse: 'Ficha Ficha da Conversa',
          captcha: CAPTCHA_VALIDO,
        });
    await marcar('10:00', ficha.slug).expect(201);
    const demo = await banco.dono
      .selectFrom('demos')
      .select(['clinica_mapa_id', 'origem'])
      .where('data', '=', dia)
      .where('hora', '=', '10:00')
      .executeTakeFirstOrThrow();
    expect(demo).toEqual({ clinica_mapa_id: ficha.id, origem: 'clinicas' });
    expect(await fichaNoBanco(ficha.id)).toMatchObject({ funil: 'apresentacao', responsavel_id: ap.id });
    await marcar('10:30', 'nao-existe').expect(201);
    const semFicha = await banco.dono
      .selectFrom('demos')
      .select(['clinica_mapa_id', 'origem'])
      .where('data', '=', dia)
      .where('hora', '=', '10:30')
      .executeTakeFirstOrThrow();
    expect(semFicha).toEqual({ clinica_mapa_id: null, origem: null });
  });
});

describe('o superadmin: as fichas e o CRM (só a plataforma, auditado)', () => {
  it('GET /api/admin/clinicas-mapa: o pedido mais novo com o código decifrado, a contagem por situação e os estados', async () => {
    const ficha = await novaFicha({ nome: 'Pendente do Admin', cidade: 'Natal/RN', uf: 'RN' });
    await pedirClaim(ficha, { nome: 'Antiga Pessoa' }).expect(201);
    const novo = await pedirClaim(ficha, { nome: 'Nova Pessoa', email: 'nova@x.com.br' }).expect(201);
    const r = await http()
      .get('/api/admin/clinicas-mapa?status=claim_pendente&q=nova@x')
      .set(comToken(superadmin.token))
      .expect(200);
    expect(r.body.clinicas).toEqual([
      expect.objectContaining({
        id: ficha.id,
        claim_codigo: novo.body.codigo,
        claim_nome: 'Nova Pessoa',
        claim_email: 'nova@x.com.br',
        claim_cargo: 'Sócia',
        claim_obs: 'O telefone mudou',
        clinica_nome: null,
      }),
    ]);
    expect(r.body.numeros).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'claim_pendente' })]));
    expect(r.body.por_uf.length).toBeGreaterThan(0);
    expect(
      (await http().get('/api/admin/clinicas-mapa').set(comToken(superadmin.token)).expect(200)).body.clinicas[0]
        .status,
    ).toBe('claim_pendente');
  });

  it('PUT /api/admin/clinicas-mapa/:id: ocultar e mostrar, auditado; "claimada" à mão 422; tirar da assumida a desliga da clínica', async () => {
    const ficha = await novaFicha();
    await http()
      .put(`/api/admin/clinicas-mapa/${ficha.id}`)
      .set(comToken(superadmin.token))
      .send({ status: 'oculta' })
      .expect(200, { id: ficha.id, status: 'oculta' });
    expect((await http().get(`/api/public/clinicas-mapa/${ficha.slug}`)).status).toBe(404);
    const auditoria = await banco.dono
      .selectFrom('auditoria')
      .select(['acao', 'detalhes', 'usuario_id'])
      .where('recurso_id', '=', ficha.id)
      .execute();
    expect(auditoria).toEqual([
      { acao: 'clinica_mapa.status', detalhes: { de: 'nova', para: 'oculta' }, usuario_id: expect.any(String) },
    ]);
    expect(
      (
        await http()
          .put(`/api/admin/clinicas-mapa/${ficha.id}`)
          .set(comToken(superadmin.token))
          .send({ status: 'claimada' })
      ).status,
    ).toBe(422);
    const assumida = await novaFicha();
    const codigo = (await pedirClaim(assumida).expect(201)).body.codigo as string;
    const clinicaId = (await cadastrarComClaim(codigo).expect(200)).body.usuario.clinica_id;
    await http()
      .put(`/api/admin/clinicas-mapa/${assumida.id}`)
      .set(comToken(superadmin.token))
      .send({ status: 'nova' })
      .expect(200);
    expect(await fichaNoBanco(assumida.id)).toMatchObject({ status: 'nova', clinica_id: null });
    const desligada = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'clinica_mapa.status')
      .where('recurso_id', '=', assumida.id)
      .executeTakeFirstOrThrow();
    expect(desligada.detalhes).toEqual({ de: 'claimada', para: 'nova', desligada_de: clinicaId });
    expect(
      (
        await http()
          .put('/api/admin/clinicas-mapa/00000000-0000-4000-8000-000000000000')
          .set(comToken(superadmin.token))
          .send({ status: 'nova' })
      ).status,
    ).toBe(404);
  });

  it('o CRM: os cards fora de "nova" (todas com tudo=1), a contagem por etapa, a agenda e as feitas; mover, anotar e dar responsável, auditado', async () => {
    const ap = await novoApresentador(app, banco.dono, { nome: 'Comercial Um' });
    const ficha = await novaFicha({ nome: 'Card do CRM' });
    await pedirClaim(ficha, { nome: 'Quem Pediu' }).expect(201);
    const r = await http().get('/api/admin/crm?q=Card do CRM').set(comToken(superadmin.token)).expect(200);
    expect(r.body.cards).toEqual([
      expect.objectContaining({ id: ficha.id, funil: 'contato', claim_nome: 'Quem Pediu', responsavel_id: null }),
    ]);
    expect(r.body.por_etapa).toEqual(expect.arrayContaining([expect.objectContaining({ funil: 'nova' })]));
    expect(Array.isArray(r.body.agenda)).toBe(true);
    expect(typeof r.body.feitas).toBe('number');
    const nunca = await novaFicha({ nome: 'Nunca Andou' });
    expect((await http().get('/api/admin/crm?q=Nunca Andou').set(comToken(superadmin.token))).body.cards).toEqual([]);
    expect(
      (await http().get('/api/admin/crm?q=Nunca Andou&tudo=1').set(comToken(superadmin.token))).body.cards[0],
    ).toMatchObject({ id: nunca.id, funil: 'nova' });

    await http()
      .put(`/api/admin/crm/${ficha.id}`)
      .set(comToken(superadmin.token))
      .send({ funil: 'proposta', responsavel_id: ap.id, obs: 'Ligar na segunda' })
      .expect(200, { id: ficha.id, funil: 'proposta' });
    const card = (await http().get(`/api/admin/crm?responsavel=${ap.id}`).set(comToken(superadmin.token))).body
      .cards[0];
    expect(card).toMatchObject({
      id: ficha.id,
      funil: 'proposta',
      responsavel_nome: 'Comercial Um',
      obs: 'Ligar na segunda',
    });
    // O claim de novo não volta o card de proposta para contato
    await pedirClaim(ficha).expect(201);
    expect(await fichaNoBanco(ficha.id)).toMatchObject({ funil: 'proposta' });
    const auditoria = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'clinica_mapa.funil')
      .where('recurso_id', '=', ficha.id)
      .executeTakeFirstOrThrow();
    expect(auditoria.detalhes).toEqual({ campos: ['funil', 'responsavel_id', 'obs'], funil: 'proposta' });
    const ruim = await http().put(`/api/admin/crm/${ficha.id}`).set(comToken(superadmin.token)).send({ funil: 'xyz' });
    expect(ruim.status).toBe(422);
    expect((await http().put(`/api/admin/crm/${ficha.id}`).set(comToken(superadmin.token)).send({})).status).toBe(422);
    const ninguem = await http()
      .put(`/api/admin/crm/${ficha.id}`)
      .set(comToken(superadmin.token))
      .send({ responsavel_id: '00000000-0000-4000-8000-000000000000' });
    expect(ninguem.status).toBe(422);
  });
});

describe('os dados de SEO das páginas do diretório', () => {
  it('/clinicas e /clinicas/:slug: o título do `main`, fora do índice por padrão (CLINICAS_MAPA_INDEXAR), a ficha no window.__PF', async () => {
    expect((await http().get('/api/public/seo/clinicas').expect(200)).body).toMatchObject({
      canonico: 'http://site.teste/clinicas',
      titulo: 'Clínicas de fisioterapia do Brasil — encontre a sua e assuma a ficha | PerFisio',
      indexar: false,
    });
    const ficha = await novaFicha({ nome: 'Fisio SEO' });
    const r = await http().get(`/api/public/seo/clinica-mapa/${ficha.slug}`).expect(200);
    expect(r.body).toMatchObject({
      canonico: `http://site.teste/clinicas/${ficha.slug}`,
      titulo: 'Fisio SEO — Recife - PE | PerFisio',
      descricao:
        'Fisio SEO, clínica de fisioterapia em Recife - PE. É a sua clínica? Assuma a ficha e comece a usar o PerFisio.',
      indexar: false,
      pf: { clinica: { id: ficha.id, slug: ficha.slug } },
    });
    const oculta = await novaFicha({ status: 'oculta' });
    expect((await http().get(`/api/public/seo/clinica-mapa/${oculta.slug}`)).status).toBe(404);
  });
});
