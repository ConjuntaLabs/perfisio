import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { CAPTCHA_VALIDO, caixaDeSaida, configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, type Equipe } from '../apoio/clinico.js';
import { emailNovo } from '../apoio/identidade.js';
import { novaCandidatura, novaConta, novaVaga, sinoDa } from '../apoio/p6.js';

// As vagas (docs/desenho.md, 4, P6, rotas 25–34): o painel da clínica, o
// quadro público dentro do prazo pelo dia de São Paulo (R25), a candidatura
// com o perfil só de link nosso (L2-12), as URLs conferidas (L2-8), o 409 sem
// o código (L2-6) e o quadro sem `candidatos` (L2-17).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;
let perfil: string;
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
  // Um perfil público (o da gestora da clínica A) para o link do candidato
  const ficha = await banco.dono
    .updateTable('fisios')
    .set({ publico: true })
    .where('id', '=', eq.gestor.fichaId as string)
    .returning('slug')
    .executeTakeFirstOrThrow();
  perfil = ficha.slug as string;
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  relogio(app).soltar();
});

const CANDIDATA = { nome: 'Júlia Candidata', telefone: '(53) 99999-0000', crefito: '98765-F', captcha: CAPTCHA_VALIDO };

function candidatar(slug: string, corpo: Record<string, unknown> = {}) {
  return http()
    .post(`/api/public/vagas/${slug}/candidatar`)
    .send({ ...CANDIDATA, email: emailNovo('candidata'), ...corpo });
}

describe('o painel (rotas 25–30)', () => {
  it('cria com o slug do título e da cidade normalizada; a lista traz o salário em número e as contagens', async () => {
    const corpo = {
      titulo: 'Fisioterapeuta Ortopédico',
      cidade: 'pelotas - rs',
      tipo: 'pj',
      modalidade: 'hibrido',
      salario_min: 3000,
      salario_max: 4500.5,
      salario_periodo: 'mes',
      contato_email: 'RH@Clinica.com.br',
      contato_whatsapp: '(53) 98888-7777',
      link_externo: 'https://vagas.exemplo.com/123',
      expira_em: '2027-01-31',
      publicado: true,
    };
    const a = await http().post('/api/vagas').set(de(eq.recepcao)).send(corpo).expect(201);
    expect(a.body).toEqual({ id: expect.any(String), slug: 'fisioterapeuta-ortopedico-pelotas-rs' });
    const b = await http().post('/api/vagas').set(de(eq.gestor)).send(corpo).expect(201);
    expect(b.body.slug).toMatch(/^fisioterapeuta-ortopedico-pelotas-rs-[0-9a-z]{4}$/);
    await novaCandidatura(app, banco.dono, eq.clinicaA, a.body.id as string);
    const lista = await http().get('/api/vagas').set(de(eq.gestor)).expect(200);
    const vaga = (lista.body.vagas as Array<Record<string, unknown>>).find((v) => v.id === a.body.id);
    expect(vaga).toMatchObject({
      cidade: 'Pelotas/RS',
      salario_min: 3000,
      salario_max: 4500.5,
      contato_email: 'rh@clinica.com.br',
      expira_em: '2027-01-31',
      candidatos: 1,
      novas: 1,
      entrevistas: 0,
      ultima_candidatura: expect.any(String),
    });
  });

  it('o link externo sem https, o javascript:, o e-mail de contato torto, o salário máximo menor e o tipo fora da lista: 422 (L2-8)', async () => {
    const casos: Array<Record<string, unknown>> = [
      { link_externo: 'http://vagas.exemplo.com' },
      { link_externo: 'javascript:alert(1)' },
      { link_externo: 'data:text/html,<script>' },
      { contato_email: 'sem-arroba' },
      { salario_min: 5000, salario_max: 3000 },
      { tipo: 'escravo' },
      { titulo: '<b>Vaga</b>' },
    ];
    for (const caso of casos) {
      const r = await http()
        .post('/api/vagas')
        .set(de(eq.gestor))
        .send({ titulo: 'Vaga de Teste', ...caso });
      expect({ caso, status: r.status }).toEqual({ caso, status: 422 });
    }
  });

  it('o PUT e o DELETE só na clínica ativa; a vaga com candidato não sai (409)', async () => {
    const vaga = await novaVaga(banco.dono, eq.clinicaA);
    await http()
      .put(`/api/vagas/${vaga.id}`)
      .set(de(eq.gestor))
      .send({ aberta: false, posicoes: 3 })
      .expect(200, { ok: true });
    const daOutra = await novaVaga(banco.dono, eq.clinicaB);
    await http().put(`/api/vagas/${daOutra.id}`).set(de(eq.gestor)).send({ aberta: false }).expect(404);
    await http().delete(`/api/vagas/${daOutra.id}`).set(de(eq.gestor)).expect(200, { removidos: 0 });
    await novaCandidatura(app, banco.dono, eq.clinicaA, vaga.id);
    const r = await http().delete(`/api/vagas/${vaga.id}`).set(de(eq.gestor)).expect(409);
    expect(r.body.codigo).toBe('VAGA_COM_CANDIDATOS');
    const vazia = await novaVaga(banco.dono, eq.clinicaA);
    await http().delete(`/api/vagas/${vazia.id}`).set(de(eq.gestor)).expect(200, { removidos: 1 });
  });

  it('as candidaturas da vaga: o código decifrado e o fisio_slug; abrir marca as vistas (a resposta mostra como estavam); a situação muda', async () => {
    const vaga = await novaVaga(banco.dono, eq.clinicaA);
    const k = await novaCandidatura(app, banco.dono, eq.clinicaA, vaga.id);
    const primeira = await http().get(`/api/vagas/${vaga.id}/candidaturas`).set(de(eq.recepcao)).expect(200);
    expect(primeira.body.vaga).toMatchObject({ id: vaga.id, slug: vaga.slug, tipo: 'clt' });
    expect(primeira.body.candidaturas[0]).toMatchObject({
      id: k.id,
      codigo: k.codigo,
      visto_em: null,
      fisio_slug: null,
      status: 'nova',
    });
    const segunda = await http().get(`/api/vagas/${vaga.id}/candidaturas`).set(de(eq.recepcao)).expect(200);
    expect(segunda.body.candidaturas[0].visto_em).toEqual(expect.any(String));
    await http()
      .put(`/api/candidaturas/${k.id}`)
      .set(de(eq.gestor))
      .send({ status: 'entrevista' })
      .expect(200, { ok: true });
    await http().put(`/api/candidaturas/${k.id}`).set(de(eq.gestor)).send({ status: 'contratada' }).expect(422);
    await http().put(`/api/candidaturas/${k.id}`).set(de(eq.outro)).send({ status: 'recusada' }).expect(404);
    await http().get(`/api/vagas/${vaga.id}/candidaturas`).set(de(eq.outro)).expect(404);
  });
});

describe('o quadro público (rotas 31 e 32)', () => {
  it('só a publicada, de clínica no ar, dentro do prazo; sem `candidatos` (L2-17); o tipo fora da lista é ignorado', async () => {
    const titulo = `Quadro ${Date.now()}`;
    const hoje = await novaVaga(banco.dono, eq.clinicaA, { titulo, expiraEm: '2999-12-31', cidade: 'Pelotas/RS' });
    await novaVaga(banco.dono, eq.clinicaA, { titulo: `${titulo} rascunho`, publicado: false });
    await novaVaga(banco.dono, eq.clinicaA, { titulo: `${titulo} vencida`, expiraEm: '2000-01-01' });
    await novaCandidatura(app, banco.dono, eq.clinicaA, hoje.id);
    const lista = await http().get('/api/public/vagas').query({ q: titulo }).expect(200);
    expect((lista.body.vagas as Array<{ titulo: string }>).map((v) => v.titulo)).toEqual([titulo]);
    expect(lista.body.vagas[0]).not.toHaveProperty('candidatos');
    expect(lista.body.vagas[0]).toMatchObject({ clinica_nome: 'Clínica Movimento', clinica_slug: expect.any(String) });
    expect(lista.body.cidades).toEqual(expect.arrayContaining([expect.objectContaining({ cidade: 'Pelotas/RS' })]));
    expect(lista.body.tipos).toEqual(expect.arrayContaining([expect.objectContaining({ tipo: 'clt' })]));
    const naCidade = await http()
      .get('/api/public/vagas')
      .query({ cidade: 'pelotas-rs', q: titulo, tipo: 'invalido' })
      .expect(200);
    expect(naCidade.body.vagas).toHaveLength(1);
    const pct = await http().get('/api/public/vagas').query({ q: '%' }).expect(200);
    expect(pct.body.vagas).toEqual([]);

    const uma = await http().get(`/api/public/vagas/${hoje.slug}`).expect(200);
    expect(uma.body).toMatchObject({ id: hoje.id, clinica_slug: expect.any(String), clinica_telefone: null });
  });

  it('o prazo é o dia de São Paulo (a política do banco, 2.3): a que expira hoje no fuso de Brasília segue no quadro, mesmo depois das 21h, quando o dia de UTC já virou; a de ontem sai', async () => {
    const agora = new Date();
    const hojeEmSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora);
    const vaga = await novaVaga(banco.dono, eq.clinicaA, { expiraEm: hojeEmSP });
    await http().get(`/api/public/vagas/${vaga.slug}`).expect(200);
    const ontem = new Date(`${hojeEmSP}T12:00:00Z`);
    ontem.setUTCDate(ontem.getUTCDate() - 1);
    const vencida = await novaVaga(banco.dono, eq.clinicaA, { expiraEm: ontem.toISOString().slice(0, 10) });
    await http().get(`/api/public/vagas/${vencida.slug}`).expect(404);
  });
});

describe('a candidatura (rota 33) e a página do código (rota 34)', () => {
  it('201 com o código; o perfil do link nosso vira fisio_slug; o e-mail leva o código; a clínica é avisada; a página do código = antigo', async () => {
    const vaga = await novaVaga(banco.dono, eq.clinicaA, { titulo: 'Plantonista' });
    const email = emailNovo('com-perfil');
    const r = await candidatar(vaga.slug, {
      email,
      perfil_url: `http://site.teste/fisioterapeuta-pelotas-rs/${perfil}`,
      cidade: 'pelotas, rs',
      mensagem: 'Olá!',
    }).expect(201);
    expect(r.body).toEqual({ codigo: expect.stringMatching(/^VAG-[0-9A-HJKMNP-TV-Z]{26}$/), status: 'nova' });
    const k = await banco.dono
      .selectFrom('candidaturas')
      .selectAll()
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(k).toMatchObject({ perfil_slug: perfil, cidade: 'Pelotas/RS', clinica_id: eq.clinicaA });
    expect(caixaDeSaida(app).ultimoPara(email)?.html).toContain(r.body.codigo as string);
    expect((await sinoDa(banco.dono, eq.clinicaA))[0]).toMatchObject({
      tipo: 'candidatura',
      titulo: 'Candidatura para Plantonista',
    });
    const pagina = await http()
      .get(`/api/public/candidatura/${r.body.codigo as string}`)
      .expect(200);
    expect(pagina.body).toEqual({
      codigo: r.body.codigo,
      nome: 'Júlia Candidata',
      email,
      telefone: '(53) 99999-0000',
      crefito: '98765-F',
      cidade: 'Pelotas/RS',
      mensagem: 'Olá!',
      status: 'nova',
      criado_em: expect.any(String),
      titulo: 'Plantonista',
      slug: vaga.slug,
      tipo: 'clt',
      modalidade: 'presencial',
      vaga_cidade: null,
      local: null,
      empresa: null,
      aberta: true,
      publicado: true,
      clinica_nome: 'Clínica Movimento',
    });
  });

  it('o link de outro domínio fica só como declarado; o javascript: dá 422 (L2-8, L2-12)', async () => {
    const vaga = await novaVaga(banco.dono, eq.clinicaA);
    const email = emailNovo('sem-perfil');
    await candidatar(vaga.slug, { email, perfil_url: `https://malicioso.com/fisioterapeuta/${perfil}` }).expect(201);
    const k = await banco.dono
      .selectFrom('candidaturas')
      .select(['perfil_url', 'perfil_slug'])
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(k).toEqual({ perfil_url: `https://malicioso.com/fisioterapeuta/${perfil}`, perfil_slug: null });
    await candidatar(vaga.slug, { perfil_url: 'javascript:alert(document.cookie)' }).expect(422);
  });

  it('a vaga fechada 409; o e-mail repetido 409 JA_CANDIDATO sem o código, que vai para a caixa (L2-6); sem captcha 422; a sexta em uma hora 429', async () => {
    const fechada = await novaVaga(banco.dono, eq.clinicaA, { aberta: false });
    expect((await candidatar(fechada.slug).expect(409)).body.codigo).toBe('VAGA_FECHADA');
    const vaga = await novaVaga(banco.dono, eq.clinicaA);
    const email = emailNovo('repetida');
    const primeira = await candidatar(vaga.slug, { email }).expect(201);
    const repetida = await candidatar(vaga.slug, { email }).expect(409);
    expect(repetida.body.codigo).toBe('JA_CANDIDATO');
    expect(JSON.stringify(repetida.body)).not.toContain(primeira.body.codigo as string);
    expect(caixaDeSaida(app).ultimoPara(email)).toMatchObject({
      assunto: 'Seu código de acesso no PerFisio',
      html: expect.stringContaining(primeira.body.codigo as string),
    });
    expect((await candidatar(vaga.slug, { captcha: 'errado' }).expect(422)).body.codigo).toBe('CAPTCHA_INVALIDO');
    zerarLimites(app);
    for (let i = 0; i < 5; i++) await candidatar(vaga.slug).expect(201);
    await candidatar(vaga.slug).expect(429);
    zerarLimites(app);
    const rascunho = await novaVaga(banco.dono, eq.clinicaA, { publicado: false });
    await candidatar(rascunho.slug).expect(404);
  });

  it('duas candidaturas simultâneas com o mesmo e-mail: uma 201 e um 409 JA_CANDIDATO, nunca 500', async () => {
    const vaga = await novaVaga(banco.dono, eq.clinicaA);
    const email = emailNovo('dupla');
    const respostas = await Promise.all([candidatar(vaga.slug, { email }), candidatar(vaga.slug, { email })]);
    expect(respostas.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('as candidaturas da conta (GET /api/conta/candidaturas): sem o furo do e-mail não verificado (L2-6)', () => {
  it('a candidatura de outra pessoa com o mesmo e-mail só aparece com o e-mail da conta verificado', async () => {
    const email = emailNovo('conta-candidata');
    const token = await novaConta(app, email);
    const vaga = await novaVaga(banco.dono, eq.clinicaA);
    const k = await novaCandidatura(app, banco.dono, eq.clinicaA, vaga.id, { email });
    await http().get('/api/conta/candidaturas').set('Authorization', `Bearer ${token}`).expect(200, []);
    await banco.dono
      .updateTable('contas')
      .set({ email_verificado_em: new Date() })
      .where('email', '=', email)
      .execute();
    const depois = await http().get('/api/conta/candidaturas').set('Authorization', `Bearer ${token}`).expect(200);
    expect(depois.body).toEqual([
      expect.objectContaining({
        codigo: k.codigo,
        titulo: 'Fisioterapeuta ortopédico',
        clinica_nome: 'Clínica Movimento',
      }),
    ]);
  });
});
