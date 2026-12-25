import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { RotinasService } from '../../src/infra/rotinas/rotinas.service.js';
import { ClienteStripe } from '../../src/modulos/stripe/cliente-stripe.js';
import { CAPTCHA_VALIDO, caixaDeSaida, configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, type Equipe } from '../apoio/clinico.js';
import { emailNovo } from '../apoio/identidade.js';
import { ligarPlanoCursos, novaConta, novaInscricao, novoCurso, sinoDa } from '../apoio/p6.js';
import { evento, postarEvento, StripeDeTeste } from '../apoio/stripe.js';

// Os cursos (docs/desenho.md, 4, P6, rotas 13–24, e os tratadores da
// Stripe): o painel com o add-on, o link online longe do público (L2-3), a
// lotação travada (L2-10), o 409 sem o código (L2-6), as referências da
// mesma clínica e do mesmo curso (L2-12), as URLs e as cores conferidas
// (L2-8), o Pix, o boleto e a sessão vencida (L2-4, L2-11), a rotina das
// pendentes e a presença pelo dia de São Paulo (R25).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;
const stripe = new StripeDeTeste();
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[ClienteStripe, stripe]]);
  eq = await montarEquipe(app, banco.dono);
  await ligarPlanoCursos(banco.dono, eq.clinicaA);
  await ligarPlanoCursos(banco.dono, eq.clinicaB);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  relogio(app).soltar();
  stripe.limpar();
});

// O relógio fixado num teste não vaza para o beforeAll do grupo seguinte: a
// sessão criada ali nasceria na data fixada e, um mês depois, já vencida
afterEach(() => {
  relogio(app).soltar();
});

const ALUNA = { nome: 'Carla Aluna', telefone: '(11) 97777-1111', crefito: '12345-F', captcha: CAPTCHA_VALIDO };

function inscrever(slug: string, email: string, token?: string) {
  const r = http().post(`/api/public/cursos/${slug}/inscrever`);
  if (token) r.set('Authorization', `Bearer ${token}`);
  return r.send({ ...ALUNA, email });
}

async function inscricaoDoBanco(codigoOuId: string) {
  return banco.dono.selectFrom('inscricoes').selectAll().where('id', '=', codigoOuId).executeTakeFirstOrThrow();
}

async function idDoCheckout(): Promise<{ id: string; sessao: string }> {
  const ultimo = stripe.ultimoAvulso();
  return { id: ultimo.dono.id, sessao: ultimo.id };
}

async function rodarPendentes() {
  return app.get(RotinasService, { strict: false }).executarAgora('inscricoes-pendentes');
}

describe('o painel (rotas 13–19)', () => {
  it('cria o curso com o link e os encontros numa transação; a lista traz o link (de curso_links), o professor e as contagens', async () => {
    const r = await http()
      .post('/api/cursos')
      .set(de(eq.gestor))
      .send({
        titulo: 'Liberação Miofascial Avançada',
        modalidade: 'online',
        link_online: 'https://meet.exemplo.com/aula',
        fisio_id: eq.fisio.fichaId,
        preco: 350,
        vagas: 20,
        cor: '#2D7DD2',
        cidade: 'São Paulo/SP',
        encontros: [
          { data: '2027-03-10', inicio: '19:00', fim: '21:00', titulo: 'Teoria' },
          { data: '2027-03-17', inicio: '', fim: '' },
        ],
      })
      .expect(201);
    expect(r.body).toEqual({ id: expect.any(String), slug: 'liberacao-miofascial-avancada' });
    const lista = await http().get('/api/cursos').set(de(eq.recepcao)).expect(200);
    expect(lista.body.clinica.nome).toBe('Clínica Movimento');
    const curso = (lista.body.cursos as Array<Record<string, unknown>>).find((c) => c.id === r.body.id);
    expect(curso).toMatchObject({
      link_online: 'https://meet.exemplo.com/aula',
      fisio_nome: 'Ficha da Pessoa',
      preco: 350,
      vagas: 20,
      publicado: false,
      inscricoes_abertas: true,
      icone: 'ideia',
      cidade: 'São Paulo/SP',
      inscritos: 0,
      confirmados: 0,
      receita: 0,
      encontros: [
        { id: expect.any(String), titulo: 'Teoria', data: '2027-03-10', inicio: '19:00', fim: '21:00', ordem: 1 },
        { id: expect.any(String), titulo: null, data: '2027-03-17', inicio: null, fim: null, ordem: 2 },
      ],
    });
    const link = await banco.dono
      .selectFrom('curso_links')
      .selectAll()
      .where('curso_id', '=', r.body.id)
      .executeTakeFirst();
    expect(link?.link_online).toBe('https://meet.exemplo.com/aula');
  });

  it('o instrutor de outra clínica, o link sem https (javascript:, http:), a cor torta, o preço negativo, o fim antes do início e 61 encontros: 422 (L2-8, L2-12)', async () => {
    const base = { titulo: 'Curso de Teste' };
    const casos: Array<[Record<string, unknown>, string]> = [
      [{ fisio_id: eq.outro.fichaId }, 'fisio_id'],
      [{ link_online: 'javascript:alert(1)' }, 'link_online'],
      [{ link_online: 'http://meet.exemplo.com' }, 'link_online'],
      [{ cor: '#zzz' }, 'cor'],
      [{ preco: -1 }, 'preco'],
      [{ icone: 'x" onload="y' }, 'icone'],
      [{ encontros: [{ data: '2027-03-10', inicio: '21:00', fim: '19:00' }] }, ''],
      [{ encontros: [{ data: '2027-02-30' }] }, 'encontros.0.data'],
      [{ encontros: Array.from({ length: 61 }, () => ({ data: '2027-03-10' })) }, 'encontros'],
      [{ titulo: 'abc' }, 'titulo'],
    ];
    for (const [corpo, campo] of casos) {
      const r = await http()
        .post('/api/cursos')
        .set(de(eq.gestor))
        .send({ ...base, ...corpo });
      expect({ corpo, status: r.status }).toEqual({ corpo, status: 422 });
      if (campo) expect(r.body.campo).toBe(campo);
    }
  });

  it('sem o add-on de cursos: 403 sem_plano_cursos', async () => {
    await ligarPlanoCursos(banco.dono, eq.clinicaA, false);
    try {
      const r = await http().get('/api/cursos').set(de(eq.gestor)).expect(403);
      expect(r.body.codigo).toBe('sem_plano_cursos');
    } finally {
      await ligarPlanoCursos(banco.dono, eq.clinicaA);
    }
  });

  it('o PUT substitui os encontros e mantém a presença dos que continuam; o link sai com null; o curso que não existe (ou de outra clínica) dá 404, não 500 (L2-16)', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA, {
      link: 'https://meet.exemplo.com/a',
      encontros: [{ data: '2027-04-01' }, { data: '2027-04-08' }],
    });
    const insc = await novaInscricao(app, banco.dono, eq.clinicaA, curso.id);
    for (const encontro of curso.encontros) {
      await banco.dono
        .insertInto('presencas')
        .values({
          clinica_id: eq.clinicaA,
          curso_id: curso.id,
          encontro_id: encontro,
          inscricao_id: insc.id,
          presente: true,
        })
        .execute();
    }
    await http()
      .put(`/api/cursos/${curso.id}`)
      .set(de(eq.gestor))
      .send({
        link_online: null,
        encontros: [{ id: curso.encontros[0], data: '2027-04-02', titulo: 'Remarcado' }, { data: '2027-04-15' }],
      })
      .expect(200, { ok: true });
    const encontros = await banco.dono
      .selectFrom('curso_encontros')
      .select(['id', 'data', 'titulo', 'ordem'])
      .where('curso_id', '=', curso.id)
      .orderBy('ordem')
      .execute();
    expect(encontros).toEqual([
      { id: curso.encontros[0], data: '2027-04-02', titulo: 'Remarcado', ordem: 1 },
      { id: expect.any(String), data: '2027-04-15', titulo: null, ordem: 2 },
    ]);
    const presencas = await banco.dono
      .selectFrom('presencas')
      .select('encontro_id')
      .where('inscricao_id', '=', insc.id)
      .execute();
    expect(presencas.map((p) => p.encontro_id)).toEqual([curso.encontros[0]]);
    expect(await banco.dono.selectFrom('curso_links').selectAll().where('curso_id', '=', curso.id).execute()).toEqual(
      [],
    );

    await http()
      .put('/api/cursos/00000000-0000-4000-8000-000000000000')
      .set(de(eq.gestor))
      .send({ titulo: 'Novo título' })
      .expect(404);
    const daOutra = await novoCurso(banco.dono, eq.clinicaB);
    await http().put(`/api/cursos/${daOutra.id}`).set(de(eq.gestor)).send({ titulo: 'Invasão' }).expect(404);
  });

  it('o DELETE com inscrição (mesmo cancelada) dá 409; sem, apaga; o curso de outra clínica não sai (L2-12)', async () => {
    const comInscrito = await novoCurso(banco.dono, eq.clinicaA);
    await novaInscricao(app, banco.dono, eq.clinicaA, comInscrito.id, { status: 'cancelada' });
    const r = await http().delete(`/api/cursos/${comInscrito.id}`).set(de(eq.gestor)).expect(409);
    expect(r.body.codigo).toBe('CURSO_COM_INSCRITOS');
    const vazio = await novoCurso(banco.dono, eq.clinicaA, { link: 'https://x.exemplo.com' });
    await http().delete(`/api/cursos/${vazio.id}`).set(de(eq.gestor)).expect(200, { removidos: 1 });
    const daOutra = await novoCurso(banco.dono, eq.clinicaB);
    await http().delete(`/api/cursos/${daOutra.id}`).set(de(eq.gestor)).expect(200, { removidos: 0 });
    expect(
      await banco.dono.selectFrom('cursos').select('id').where('id', '=', daOutra.id).executeTakeFirst(),
    ).toBeDefined();
  });

  it('a lista dos inscritos traz o código decifrado e as presenças; a clínica confirma, cancela e reativa com a vaga e o e-mail conferidos (L2-10)', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA, { vagas: 1, preco: 100 });
    const a = await novaInscricao(app, banco.dono, eq.clinicaA, curso.id, {
      status: 'pendente',
      email: 'a@exemplo.com.br',
    });
    const lista = await http().get(`/api/cursos/${curso.id}/inscricoes`).set(de(eq.recepcao)).expect(200);
    expect(lista.body.curso).toMatchObject({
      id: curso.id,
      encontros: [expect.objectContaining({ data: '2027-03-10' })],
    });
    expect(lista.body.inscricoes[0]).toMatchObject({
      id: a.id,
      codigo: a.codigo,
      status: 'pendente',
      valor: 0,
      presencas: [],
    });

    const confirmada = await http()
      .put(`/api/inscricoes/${a.id}`)
      .set(de(eq.gestor))
      .send({ status: 'confirmada' })
      .expect(200);
    expect(confirmada.body).toEqual({ codigo: a.codigo, status: 'confirmada' });
    expect(await inscricaoDoBanco(a.id)).toMatchObject({
      pagamento: 'confirmado pela clínica',
      confirmada_em: expect.any(Date),
    });
    expect(caixaDeSaida(app).ultimoPara('a@exemplo.com.br')?.assunto).toMatch(/^Inscrição confirmada/);

    await http().put(`/api/inscricoes/${a.id}`).set(de(eq.gestor)).send({ status: 'cancelada' }).expect(200);
    expect(await inscricaoDoBanco(a.id)).toMatchObject({ cancelada_motivo: 'clinica' });
    const b = await novaInscricao(app, banco.dono, eq.clinicaA, curso.id, { email: 'b@exemplo.com.br' });
    const lotado = await http()
      .put(`/api/inscricoes/${a.id}`)
      .set(de(eq.gestor))
      .send({ status: 'confirmada' })
      .expect(409);
    expect(lotado.body.codigo).toBe('CURSO_LOTADO');
    // O mesmo e-mail com outra inscrição viva não reativa
    await http().put(`/api/inscricoes/${b.id}`).set(de(eq.gestor)).send({ status: 'cancelada' }).expect(200);
    await novaInscricao(app, banco.dono, eq.clinicaA, curso.id, { status: 'pendente', email: 'a@exemplo.com.br' });
    const repetido = await http()
      .put(`/api/inscricoes/${a.id}`)
      .set(de(eq.gestor))
      .send({ status: 'pendente' })
      .expect(409);
    expect(repetido.body.codigo).toBe('JA_INSCRITO');
    await http().put(`/api/inscricoes/${a.id}`).set(de(eq.gestor)).send({ status: 'paga' }).expect(422);
    await http().get(`/api/cursos/${curso.id}/inscricoes`).set(de(eq.outro)).expect(404);
  });

  it('a chamada marca só as inscrições do mesmo curso; a de outro curso é ignorada e não conta (L2-12)', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA);
    const outroCurso = await novoCurso(banco.dono, eq.clinicaA);
    const dela = await novaInscricao(app, banco.dono, eq.clinicaA, curso.id);
    const alheia = await novaInscricao(app, banco.dono, eq.clinicaA, outroCurso.id);
    const r = await http()
      .post(`/api/encontros/${curso.encontros[0] as string}/chamada`)
      .set(de(eq.recepcao))
      .send({
        presencas: [
          { inscricao_id: dela.id, presente: true },
          { inscricao_id: alheia.id, presente: true },
        ],
      })
      .expect(200);
    expect(r.body).toEqual({ ok: true, marcados: 1 });
    const gravadas = await banco.dono
      .selectFrom('presencas')
      .select(['inscricao_id', 'presente'])
      .where('encontro_id', '=', curso.encontros[0] as string)
      .execute();
    expect(gravadas).toEqual([{ inscricao_id: dela.id, presente: true }]);
    await http()
      .post(`/api/encontros/${curso.encontros[0] as string}/chamada`)
      .set(de(eq.recepcao))
      .send({ presencas: [{ inscricao_id: dela.id, presente: null }] })
      .expect(200);
    const desfeita = await banco.dono
      .selectFrom('presencas')
      .select('presente')
      .where('inscricao_id', '=', dela.id)
      .executeTakeFirst();
    expect(desfeita?.presente).toBeNull();
    const daOutra = await novoCurso(banco.dono, eq.clinicaB);
    await http()
      .post(`/api/encontros/${daOutra.encontros[0] as string}/chamada`)
      .set(de(eq.gestor))
      .send({ presencas: [] })
      .expect(404);
  });
});

describe('o diretório (rotas 20 e 21): o link online nunca sai (L2-3)', () => {
  it('só o publicado, de clínica no ar com o plano; sem link_online; o instrutor sem perfil público mostra o nome sem o link', async () => {
    const titulo = `Diretório ${Date.now()}`;
    const publicado = await novoCurso(banco.dono, eq.clinicaA, {
      titulo,
      modalidade: 'online',
      link: 'https://segredo.exemplo.com/aula',
      fisioId: eq.fisio.fichaId,
      vagas: 10,
      cidade: 'Pelotas/RS',
    });
    await novoCurso(banco.dono, eq.clinicaA, { titulo: `${titulo} rascunho`, publicado: false });
    await novaInscricao(app, banco.dono, eq.clinicaA, publicado.id);
    await novaInscricao(app, banco.dono, eq.clinicaA, publicado.id, { status: 'cancelada' });
    const lista = await http().get('/api/public/cursos').query({ q: titulo }).expect(200);
    expect(JSON.stringify(lista.body)).not.toContain('segredo.exemplo.com');
    expect((lista.body.cursos as Array<{ titulo: string }>).map((c) => c.titulo)).toEqual([titulo]);
    expect(lista.body.cursos[0]).toMatchObject({
      inscritos: 1,
      fisio_nome: 'Ficha da Pessoa',
      clinica_nome: 'Clínica Movimento',
    });
    expect(lista.body.cursos[0]).not.toHaveProperty('link_online');
    expect(lista.body.cidades).toEqual(expect.arrayContaining([{ cidade: 'Pelotas/RS', n: expect.any(Number) }]));
    const pelaCidade = await http().get('/api/public/cursos').query({ cidade: 'pelotas-rs', q: titulo }).expect(200);
    expect(pelaCidade.body.cursos).toHaveLength(1);

    const um = await http().get(`/api/public/cursos/${publicado.slug}`).expect(200);
    expect(JSON.stringify(um.body)).not.toContain('segredo');
    expect(um.body).toMatchObject({ inscritos: 1, vagas_restantes: 9, fisio_slug: null, fisio_tem_foto: false });
    // Sem o plano, o curso sai do diretório
    await ligarPlanoCursos(banco.dono, eq.clinicaA, false);
    try {
      await http().get(`/api/public/cursos/${publicado.slug}`).expect(404);
    } finally {
      await ligarPlanoCursos(banco.dono, eq.clinicaA);
    }
    await http().get('/api/public/cursos').query({ q: '%' }).expect(200);
  });
});

describe('a inscrição (rota 22) e a página do código (rotas 23 e 24)', () => {
  it('o curso grátis: 201 confirmada, o código de 130 bits no e-mail, a clínica avisada; a página do código, sem o id, com o link da aula online', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA, {
      modalidade: 'online',
      link: 'https://aula.exemplo.com/x',
    });
    const email = emailNovo('aluna');
    const r = await inscrever(curso.slug, email).expect(201);
    expect(r.body).toEqual({
      codigo: expect.stringMatching(/^CUR-[0-9A-HJKMNP-TV-Z]{26}$/),
      status: 'confirmada',
      valor: 0,
      checkout: null,
    });
    const mensagem = caixaDeSaida(app).ultimoPara(email);
    expect(mensagem?.html).toContain(r.body.codigo as string);
    expect(mensagem?.html).toContain(`http://site.teste/inscricao/${r.body.codigo as string}`);
    expect((await sinoDa(banco.dono, eq.clinicaA))[0]).toMatchObject({
      tipo: 'inscricao',
      titulo: `Inscrição no curso Pilates clínico na prática`,
    });
    const pagina = await http()
      .get(`/api/public/inscricao/${r.body.codigo as string}`)
      .expect(200);
    expect(pagina.body).not.toHaveProperty('id');
    expect(pagina.body).toMatchObject({
      codigo: r.body.codigo,
      status: 'confirmada',
      link_online: 'https://aula.exemplo.com/x',
      encontros: [expect.objectContaining({ inicio: '19:00' })],
      presencas: [],
    });
  });

  it('o curso pago: pendente, com o Checkout de 1 hora e a vaga segura; a página do código não tem o link online enquanto não confirma (L2-3)', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA, {
      preco: 250,
      modalidade: 'online',
      link: 'https://aula.exemplo.com/pago',
    });
    const r = await inscrever(curso.slug, emailNovo('aluna')).expect(201);
    expect(r.body).toMatchObject({
      status: 'pendente',
      valor: 250,
      checkout: expect.stringMatching(/^https:\/\/checkout/),
    });
    const { id, sessao } = await idDoCheckout();
    const avulso = stripe.ultimoAvulso();
    expect(avulso.linhas).toEqual([
      {
        nome: 'Pilates clínico na prática',
        descricao: 'Inscrição · Clínica Movimento',
        centavos: 25000,
        quantidade: 1,
      },
    ]);
    expect(avulso.sucesso).toBe(`http://site.teste/inscricao/${r.body.codigo as string}?pago=1`);
    const linha = await inscricaoDoBanco(id);
    expect(linha).toMatchObject({ status: 'pendente', stripe_sessao_id: sessao, valor_centavos: 25000 });
    expect((linha.segura_vaga_ate as Date).getTime() - Date.now()).toBeGreaterThan(55 * 60_000);
    const pagina = await http()
      .get(`/api/public/inscricao/${r.body.codigo as string}`)
      .expect(200);
    expect(pagina.body.link_online).toBeNull();
    expect(JSON.stringify(pagina.body)).not.toContain('aula.exemplo.com');
  });

  it('o e-mail repetido: 409 JA_INSCRITO sem o código, que vai para a caixa (3 por dia) (L2-6)', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA);
    const email = emailNovo('repetida');
    const primeira = await inscrever(curso.slug, email).expect(201);
    const caixa = caixaDeSaida(app);
    for (let i = 0; i < 4; i++) {
      const r = await inscrever(curso.slug, email.toUpperCase()).expect(409);
      expect(r.body.codigo).toBe('JA_INSCRITO');
      expect(JSON.stringify(r.body)).not.toContain(primeira.body.codigo as string);
      expect(r.body).not.toHaveProperty('inscricao');
    }
    const reenviados = caixa.enviados.filter(
      (m) => m.para === email && m.assunto === 'Seu código de acesso no PerFisio',
    );
    expect(reenviados).toHaveLength(3);
    expect(reenviados[0]?.html).toContain(primeira.body.codigo as string);
  });

  it('cinco inscrições ao mesmo tempo num curso de três vagas terminam com três (L2-10)', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA, { vagas: 3, preco: 100 });
    const respostas = await Promise.all(
      Array.from({ length: 5 }, (_, i) => inscrever(curso.slug, `paralela${i}-${Date.now()}@exemplo.com.br`)),
    );
    expect(respostas.map((r) => r.status).sort()).toEqual([201, 201, 201, 409, 409]);
    expect(respostas.filter((r) => r.status === 409).every((r) => r.body.codigo === 'CURSO_LOTADO')).toBe(true);
    const vivas = await banco.dono
      .selectFrom('inscricoes')
      .select('id')
      .where('curso_id', '=', curso.id)
      .where('status', '<>', 'cancelada')
      .execute();
    expect(vivas).toHaveLength(3);
  });

  it('inscrições fechadas 409; sem captcha 422; o nome com < 422; a sexta do mesmo IP em uma hora 429', async () => {
    const fechado = await novoCurso(banco.dono, eq.clinicaA, { abertas: false });
    expect((await inscrever(fechado.slug, emailNovo('x')).expect(409)).body.codigo).toBe('INSCRICOES_FECHADAS');
    const curso = await novoCurso(banco.dono, eq.clinicaA);
    const semCaptcha = await http()
      .post(`/api/public/cursos/${curso.slug}/inscrever`)
      .send({ ...ALUNA, captcha: undefined, email: emailNovo('x') })
      .expect(422);
    expect(semCaptcha.body).toMatchObject({ codigo: 'CAPTCHA_INVALIDO', campo: 'captcha' });
    await http()
      .post(`/api/public/cursos/${curso.slug}/inscrever`)
      .send({ ...ALUNA, nome: '<script>x</script>', email: emailNovo('x') })
      .expect(422);
    zerarLimites(app);
    for (let i = 0; i < 5; i++) await inscrever(curso.slug, emailNovo('limite')).expect(201);
    expect((await inscrever(curso.slug, emailNovo('limite')).expect(429)).body.codigo).toBe('LIMITE_DE_TENTATIVAS');
    zerarLimites(app);
    await inscrever('curso-que-nao-existe', emailNovo('x')).expect(404);
  });

  it('a presença: grava pela fronteira da clínica; o encontro de outro curso dá 400; o cancelado e o que já passou (pelo dia de São Paulo, às 22:30) dão 409', async () => {
    // Quinta, 10/12/2026, 22:30 em Brasília (sexta 01:30 em UTC)
    relogio(app).fixar('2026-12-11T01:30:00Z');
    const curso = await novoCurso(banco.dono, eq.clinicaA, {
      encontros: [{ data: '2026-12-09' }, { data: '2026-12-10' }, { data: '2026-12-17' }],
    });
    const outro = await novoCurso(banco.dono, eq.clinicaA);
    const insc = await novaInscricao(app, banco.dono, eq.clinicaA, curso.id);
    const presenca = (encontro: string, vai: boolean | null, captcha = CAPTCHA_VALIDO) =>
      http().post(`/api/public/inscricao/${insc.codigo}/presenca`).send({ encontro_id: encontro, vai, captcha });

    // Hoje em São Paulo ainda é dia 10: o encontro de hoje vale (em UTC já seria ontem)
    expect((await presenca(curso.encontros[1] as string, true).expect(200)).body).toEqual({
      ok: true,
      encontro_id: curso.encontros[1],
      confirmada: true,
    });
    await presenca(curso.encontros[2] as string, false).expect(200);
    await presenca(curso.encontros[2] as string, null).expect(200);
    const passou = await presenca(curso.encontros[0] as string, true).expect(409);
    expect(passou.body.codigo).toBe('ENCONTRO_PASSOU');
    await presenca(outro.encontros[0] as string, true).expect(400);
    await presenca(curso.encontros[2] as string, true, 'captcha-errado').expect(422);
    const gravadas = await banco.dono
      .selectFrom('presencas')
      .select(['encontro_id', 'confirmada', 'clinica_id'])
      .where('inscricao_id', '=', insc.id)
      .orderBy('encontro_id')
      .execute();
    expect(gravadas).toEqual(
      expect.arrayContaining([
        { encontro_id: curso.encontros[1], confirmada: true, clinica_id: eq.clinicaA },
        { encontro_id: curso.encontros[2], confirmada: null, clinica_id: eq.clinicaA },
      ]),
    );
    const cancelada = await novaInscricao(app, banco.dono, eq.clinicaA, curso.id, { status: 'cancelada' });
    const r = await http()
      .post(`/api/public/inscricao/${cancelada.codigo}/presenca`)
      .send({ encontro_id: curso.encontros[2], vai: true, captcha: CAPTCHA_VALIDO })
      .expect(409);
    expect(r.body.codigo).toBe('INSCRICAO_CANCELADA');
  });

  it('a presença: 30 por código por hora; o código errado dá 404', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA, { encontros: [{ data: '2030-01-10' }] });
    const insc = await novaInscricao(app, banco.dono, eq.clinicaA, curso.id);
    for (let i = 0; i < 30; i++) {
      await http()
        .post(`/api/public/inscricao/${insc.codigo}/presenca`)
        .send({ encontro_id: curso.encontros[0], vai: i % 2 === 0, captcha: CAPTCHA_VALIDO })
        .expect(200);
    }
    await http()
      .post(`/api/public/inscricao/${insc.codigo}/presenca`)
      .send({ encontro_id: curso.encontros[0], vai: true, captcha: CAPTCHA_VALIDO })
      .expect(429);
    zerarLimites(app);
    await http()
      .get(`/api/public/inscricao/CUR-${'Z'.repeat(26)}`)
      .expect(404);
  });
});

describe('o pagamento pelo webhook (L2-4, L2-11)', () => {
  async function pendente(dados: { vagas?: number; preco?: number } = {}) {
    const curso = await novoCurso(banco.dono, eq.clinicaA, { vagas: dados.vagas ?? 0, preco: dados.preco ?? 120 });
    const email = emailNovo('pagante');
    const r = await inscrever(curso.slug, email).expect(201);
    const { id, sessao } = await idDoCheckout();
    return { curso, email, codigo: r.body.codigo as string, id, sessao };
  }

  it('o completed pago, com o valor, a moeda e a sessão: confirmada, o e-mail e o sino; o mesmo evento de novo não repete nada', async () => {
    const p = await pendente();
    const e = evento(
      'checkout.session.completed',
      stripe.sessao(p.sessao, { status: 'complete', payment_status: 'paid' }),
    );
    await postarEvento(app, e.corpo).expect(200);
    await postarEvento(app, e.corpo).expect(200);
    expect(await inscricaoDoBanco(p.id)).toMatchObject({
      status: 'confirmada',
      pagamento: `stripe:${p.sessao}`,
      segura_vaga_ate: null,
    });
    const confirmacoes = caixaDeSaida(app).enviados.filter(
      (m) => m.para === p.email && m.assunto.startsWith('Inscrição confirmada'),
    );
    expect(confirmacoes).toHaveLength(1);
    expect((await sinoDa(banco.dono, eq.clinicaA))[0]?.titulo).toMatch(/^Pagamento confirmado/);
    const pagina = await http().get(`/api/public/inscricao/${p.codigo}`).expect(200);
    expect(pagina.body.status).toBe('confirmada');
  });

  it('o valor ou a moeda que não conferem: divergente, e a inscrição continua pendente (L2-4)', async () => {
    const p = await pendente();
    const valor = evento(
      'checkout.session.completed',
      stripe.sessao(p.sessao, { payment_status: 'paid', amount_total: 100 }),
    );
    await postarEvento(app, valor.corpo).expect(200);
    const moeda = evento(
      'checkout.session.async_payment_succeeded',
      stripe.sessao(p.sessao, { amount_total: 12000, currency: 'usd' }),
    );
    await postarEvento(app, moeda.corpo).expect(200);
    expect((await inscricaoDoBanco(p.id)).status).toBe('pendente');
    const resultados = await banco.dono
      .selectFrom('stripe_eventos')
      .select(['resultado', 'detalhes'])
      .where('id', 'in', [valor.id, moeda.id])
      .execute();
    expect(resultados.map((r) => [r.resultado, (r.detalhes as { motivo: string }).motivo]).sort()).toEqual([
      ['divergente', 'moeda_nao_confere'],
      ['divergente', 'valor_nao_confere'],
    ]);
  });

  it('o Pix ou o boleto emitido seguram a vaga até o vencimento + 1 dia; o async_payment_succeeded confirma; o failed cancela', async () => {
    const p = await pendente();
    await postarEvento(
      app,
      evento('checkout.session.completed', stripe.sessao(p.sessao, { status: 'complete', payment_status: 'unpaid' }))
        .corpo,
    ).expect(200);
    const aguardando = await inscricaoDoBanco(p.id);
    expect(aguardando).toMatchObject({ status: 'pendente', pagamento: 'aguardando boleto/pix' });
    expect((aguardando.segura_vaga_ate as Date).getTime() - Date.now()).toBeGreaterThan(3.9 * 86_400_000);
    await postarEvento(
      app,
      evento('checkout.session.async_payment_succeeded', stripe.sessao(p.sessao, { payment_status: 'paid' })).corpo,
    ).expect(200);
    expect((await inscricaoDoBanco(p.id)).status).toBe('confirmada');

    const q = await pendente();
    await postarEvento(app, evento('checkout.session.async_payment_failed', stripe.sessao(q.sessao)).corpo).expect(200);
    expect(await inscricaoDoBanco(q.id)).toMatchObject({
      status: 'cancelada',
      cancelada_motivo: 'pagamento_nao_concluido',
      segura_vaga_ate: null,
    });
  });

  it('o expired libera a vaga: a segunda pessoa, barrada pela pendente, entra depois do evento', async () => {
    const p = await pendente({ vagas: 1 });
    const barrada = await inscrever(p.curso.slug, emailNovo('barrada')).expect(409);
    expect(barrada.body.codigo).toBe('CURSO_LOTADO');
    await postarEvento(
      app,
      evento('checkout.session.expired', stripe.sessao(p.sessao, { status: 'expired' })).corpo,
    ).expect(200);
    expect(await inscricaoDoBanco(p.id)).toMatchObject({ status: 'cancelada', cancelada_motivo: 'pagamento_expirado' });
    await inscrever(p.curso.slug, emailNovo('entrou')).expect(201);
  });

  it('o pagamento que chega depois do cancelamento: com vaga, reativa; sem vaga, divergente, com o reembolso apontado e o sino', async () => {
    const comVaga = await pendente({ vagas: 2 });
    await postarEvento(app, evento('checkout.session.expired', stripe.sessao(comVaga.sessao)).corpo).expect(200);
    await postarEvento(
      app,
      evento('checkout.session.async_payment_succeeded', stripe.sessao(comVaga.sessao, { payment_status: 'paid' }))
        .corpo,
    ).expect(200);
    expect(await inscricaoDoBanco(comVaga.id)).toMatchObject({ status: 'confirmada', cancelada_motivo: null });

    const semVaga = await pendente({ vagas: 1 });
    await postarEvento(app, evento('checkout.session.expired', stripe.sessao(semVaga.sessao)).corpo).expect(200);
    await inscrever(semVaga.curso.slug, emailNovo('ocupou')).expect(201);
    const tarde = evento(
      'checkout.session.async_payment_succeeded',
      stripe.sessao(semVaga.sessao, { payment_status: 'paid' }),
    );
    await postarEvento(app, tarde.corpo).expect(200);
    const linha = await inscricaoDoBanco(semVaga.id);
    expect(linha.status).toBe('cancelada');
    expect(linha.pagamento).toMatch(/reembolsar/);
    const resultado = await banco.dono
      .selectFrom('stripe_eventos')
      .select(['resultado', 'detalhes'])
      .where('id', '=', tarde.id)
      .executeTakeFirstOrThrow();
    expect(resultado).toMatchObject({ resultado: 'divergente', detalhes: { motivo: 'curso_lotado' } });
    expect((await sinoDa(banco.dono, eq.clinicaA))[0]?.titulo).toMatch(/^Pagamento sem vaga/);
  });

  it('a entrega simultânea do completed e do async da mesma sessão confirma uma vez', async () => {
    const p = await pendente();
    const a = evento('checkout.session.completed', stripe.sessao(p.sessao, { payment_status: 'paid' }));
    const b = evento('checkout.session.async_payment_succeeded', stripe.sessao(p.sessao, { payment_status: 'paid' }));
    const respostas = await Promise.all([postarEvento(app, a.corpo), postarEvento(app, b.corpo)]);
    expect(respostas.map((r) => r.status)).toEqual([200, 200]);
    const resultados = await banco.dono
      .selectFrom('stripe_eventos')
      .select('resultado')
      .where('id', 'in', [a.id, b.id])
      .execute();
    expect(resultados.map((r) => r.resultado).sort()).toEqual(['ignorado', 'processado']);
    expect(
      caixaDeSaida(app).enviados.filter((m) => m.para === p.email && m.assunto.startsWith('Inscrição confirmada')),
    ).toHaveLength(1);
  });
});

describe('a rotina inscricoes-pendentes', () => {
  it('a pendente vencida: com a sessão aberta, espera; vencida, cancela e libera a vaga; paga na Stripe (o webhook perdido), confirma', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA, { vagas: 1, preco: 90 });
    await inscrever(curso.slug, emailNovo('vencida')).expect(201);
    const vencida = await idDoCheckout();
    relogio(app).fixar(new Date(Date.now() + 61 * 60_000));
    // A vaga presa já não conta: a pendente passou do prazo
    await rodarPendentes();
    expect((await inscricaoDoBanco(vencida.id)).status).toBe('pendente');
    stripe.sessao(vencida.sessao, { status: 'expired' });
    await rodarPendentes();
    expect(await inscricaoDoBanco(vencida.id)).toMatchObject({
      status: 'cancelada',
      cancelada_motivo: 'pagamento_expirado',
    });

    relogio(app).soltar();
    const curso2 = await novoCurso(banco.dono, eq.clinicaA, { vagas: 1, preco: 90 });
    await inscrever(curso2.slug, emailNovo('perdida')).expect(201);
    const paga = await idDoCheckout();
    stripe.sessao(paga.sessao, { status: 'complete', payment_status: 'paid' });
    relogio(app).fixar(new Date(Date.now() + 61 * 60_000));
    await rodarPendentes();
    expect(await inscricaoDoBanco(paga.id)).toMatchObject({ status: 'confirmada', pagamento: `stripe:${paga.sessao}` });
  });

  it('com a vaga vencida, a próxima pessoa entra antes mesmo de a rotina rodar', async () => {
    const curso = await novoCurso(banco.dono, eq.clinicaA, { vagas: 1, preco: 90 });
    await inscrever(curso.slug, emailNovo('primeira')).expect(201);
    await inscrever(curso.slug, emailNovo('segunda')).expect(409);
    relogio(app).fixar(new Date(Date.now() + 61 * 60_000));
    await inscrever(curso.slug, emailNovo('terceira')).expect(201);
  });
});

describe('os cursos da conta (GET /api/conta/cursos): sem o furo do e-mail não verificado (L2-6)', () => {
  it('a inscrição feita logada aparece; a de outra pessoa com o mesmo e-mail só aparece com o e-mail da conta verificado', async () => {
    const email = emailNovo('conta-aluna');
    const token = await novaConta(app, email);
    const curso = await novoCurso(banco.dono, eq.clinicaA);
    const logada = await inscrever(curso.slug, emailNovo('outro-email'), token).expect(201);
    const curso2 = await novoCurso(banco.dono, eq.clinicaA);
    const pelaPorta = await novaInscricao(app, banco.dono, eq.clinicaA, curso2.id, { email });
    const antes = await http().get('/api/conta/cursos').set('Authorization', `Bearer ${token}`).expect(200);
    expect((antes.body as Array<{ codigo: string }>).map((i) => i.codigo)).toEqual([logada.body.codigo]);
    await banco.dono
      .updateTable('contas')
      .set({ email_verificado_em: new Date() })
      .where('email', '=', email)
      .execute();
    const depois = await http().get('/api/conta/cursos').set('Authorization', `Bearer ${token}`).expect(200);
    expect((depois.body as Array<{ codigo: string }>).map((i) => i.codigo).sort()).toEqual(
      [logada.body.codigo, pelaPorta.codigo].sort(),
    );
    expect(depois.body[0]).toMatchObject({
      titulo: 'Pilates clínico na prática',
      clinica_nome: 'Clínica Movimento',
      comeca: '2027-03-10',
    });
    await http().get('/api/conta/cursos').set(de(eq.gestor)).expect(401);
  });
});
