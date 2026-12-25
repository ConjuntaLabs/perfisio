import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { CAPTCHA_VALIDO, caixaDeSaida, configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comToken, criarUsuario, emailNovo, entrar, SENHA } from '../apoio/identidade.js';
import { novoApresentador } from '../apoio/p6.js';
import { evento, postarEvento } from '../apoio/stripe.js';

// A apresentação ao vivo (o desenho, 4, P6, rotas 35–38, e o `main` do
// antigo: a Mari virou o primeiro de vários apresentadores): a agenda de cada
// pessoa no fuso de São Paulo (R25), um horário por pessoa (409
// HORARIO_TOMADO) e uma conversa futura por e-mail com cada pessoa (409
// JA_TEM_CONVERSA), os e-mails escapados, o painel pelo link privado, o admin,
// a indicação no cadastro e a comissão de cada fatura paga.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let superadmin: string;
let mari: { id: string; slug: string; chave: string };
const http = () => request(app.getHttpServer());

// Quinta, 10/12/2026, 22:30 em Brasília (sexta 01:30 em UTC)
const QUINTA_NOITE = '2026-12-11T01:30:00Z';

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  const admin = await criarUsuario(banco.dono, { superadmin: true });
  superadmin = await entrar(app, admin.email);
  mari = await novoApresentador(app, banco.dono, { slug: 'mari', nome: 'Mari Souza', email: 'mari@perfisio.com.br' });
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  relogio(app).fixar(QUINTA_NOITE);
});

// O relógio fixado num teste não vaza para o beforeAll do grupo seguinte: a
// sessão criada ali nasceria na data fixada e, um mês depois, já vencida
afterEach(() => {
  relogio(app).soltar();
});

/** Marca uma conversa; os casos que não testam o limite por IP (3 por hora) o zeram antes */
function conversa(slug: string | null, corpo: Record<string, unknown> = {}, contarNoLimite = false) {
  if (!contarNoLimite) zerarLimites(app);
  return http()
    .post(slug ? `/api/public/apresentadores/${slug}/agendar` : '/api/public/mari/agendar')
    .send({
      nome: 'Rafa Fisio',
      email: emailNovo('quer-ver'),
      whatsapp: '(11) 98888-1111',
      data: '2026-12-14',
      hora: '09:00',
      captcha: CAPTCHA_VALIDO,
      ...corpo,
    });
}

describe('a agenda pública', () => {
  it('quem apresenta: só os ativos, sem o e-mail, a chave nem a comissão', async () => {
    const fora = await novoApresentador(app, banco.dono, { nome: 'Fora do Ar', ativo: false });
    const r = await http().get('/api/public/apresentadores').expect(200);
    const slugs = (r.body as Array<{ slug: string }>).map((a) => a.slug);
    expect(slugs).toContain('mari');
    expect(slugs).not.toContain(fora.slug);
    expect(r.body[0]).toEqual({
      slug: expect.any(String),
      nome: expect.any(String),
      artigo: 'a',
      papel: null,
      fisioterapeuta: false,
      foto_url: null,
      duracao: 30,
      frase: null,
      foto: null,
    });
    expect(JSON.stringify(r.body)).not.toMatch(/chave|comissao|@perfisio/);
  });

  it('a agenda de cada pessoa (= antigo): o "agora" de São Paulo com a antecedência, e só os horários tomados dela; /api/public/mari/agenda é a do MARI_SLUG', async () => {
    const outra = await novoApresentador(app, banco.dono, { nome: 'Outra Pessoa', antecedencia: 0, janela: 10 });
    await conversa(outra.slug, { data: '2026-12-15', hora: '14:00' }).expect(201);
    const daOutra = await http().get(`/api/public/apresentadores/${outra.slug}/agenda`).expect(200);
    expect(daOutra.body).toEqual({
      dias: [1, 2, 3, 4, 5],
      horas: expect.arrayContaining(['09:00', '17:30']),
      duracao: 30,
      janela: 10,
      agora: '2026-12-10 22:30',
      ocupados: [{ data: '2026-12-15', hora: '14:00' }],
    });
    const daMari = await http().get('/api/public/mari/agenda').expect(200);
    expect(daMari.body.agora).toBe('2026-12-11 01:30');
    expect(daMari.body.ocupados).not.toContainEqual({ data: '2026-12-15', hora: '14:00' });
    const intervalo = await http()
      .get('/api/public/mari/agenda')
      .query({ from: '2026-12-10', to: '2026-12-11' })
      .expect(200);
    expect(intervalo.body.ocupados).toEqual([]);
    await http().get('/api/public/mari/agenda').query({ from: '2026-12-10', to: '2026-12-01' }).expect(422);
    await http().get('/api/public/mari/agenda').query({ from: '2026-02-30' }).expect(422);
    await http().get('/api/public/apresentadores/ninguem/agenda').expect(404);
  });
});

describe('a conversa marcada', () => {
  it('201 com o .ics em UTC; o aviso para quem apresenta e a confirmação (com o Reply-To dela), com tudo escapado', async () => {
    const email = emailNovo('escapa');
    const r = await conversa('mari', {
      email,
      nome: 'Zé & "Cia"',
      obs: '<script>alert(1)</script>',
      interesse: 'Agenda & prontuário',
      origem: `/fale-com/mari${'x'.repeat(80)}`,
    }).expect(201);
    expect(r.body).toEqual({
      codigo: expect.stringMatching(/^DEMO-[0-9A-HJKMNP-TV-Z]{8}$/),
      data: '2026-12-14',
      hora: '09:00',
      duracao: 30,
      quando: 'segunda-feira, 14 de dezembro',
      inicio_utc: '20261214T120000Z',
      fim_utc: '20261214T123000Z',
    });
    const paraMari = caixaDeSaida(app).ultimoPara('mari@perfisio.com.br');
    expect(paraMari?.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(paraMari?.html).not.toContain('<script>');
    expect(paraMari?.html).toContain('Zé &amp; &quot;Cia&quot;');
    expect(paraMari?.html).toContain('Agenda &amp; prontuário');
    const confirmacao = caixaDeSaida(app).ultimoPara(email);
    expect(confirmacao).toMatchObject({
      responderPara: 'mari@perfisio.com.br',
      assunto: expect.stringContaining('Conversa com a Mari Souza marcada'),
    });
    expect(confirmacao?.html).toContain('Zé');
    const gravada = await banco.dono
      .selectFrom('demos')
      .select(['origem', 'apresentador_id', 'status'])
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(gravada).toEqual({ origem: `/fale-com/mari${'x'.repeat(46)}`, apresentador_id: mari.id, status: 'marcada' });
  });

  it('o mesmo horário com a mesma pessoa: 409 HORARIO_TOMADO; com outra pessoa, livre; cancelar libera', async () => {
    const outra = await novoApresentador(app, banco.dono, { nome: 'Thiago Vendas', artigo: 'o' });
    await conversa('mari', { data: '2026-12-16', hora: '14:00' }).expect(201);
    const tomado = await conversa('mari', { data: '2026-12-16', hora: '14:00' }).expect(409);
    expect(tomado.body.codigo).toBe('HORARIO_TOMADO');
    await conversa(outra.slug, { data: '2026-12-16', hora: '14:00' }).expect(201);
    const demo = await banco.dono
      .selectFrom('demos')
      .select('id')
      .where('apresentador_id', '=', mari.id)
      .where('data', '=', '2026-12-16')
      .executeTakeFirstOrThrow();
    await http().put(`/api/admin/demos/${demo.id}`).set(comToken(superadmin)).send({ status: 'cancelada' }).expect(200);
    await conversa('mari', { data: '2026-12-16', hora: '14:00' }).expect(201);
  });

  it('duas pessoas no mesmo horário ao mesmo tempo: uma conversa e um 409, nunca duas', async () => {
    zerarLimites(app);
    const respostas = await Promise.all([
      conversa('mari', { data: '2026-12-17', hora: '09:30' }, true),
      conversa('mari', { data: '2026-12-17', hora: '09:30' }, true),
    ]);
    expect(respostas.map((r) => r.status).sort()).toEqual([201, 409]);
    const marcadas = await banco.dono
      .selectFrom('demos')
      .select('id')
      .where('apresentador_id', '=', mari.id)
      .where('data', '=', '2026-12-17')
      .where('status', '<>', 'cancelada')
      .execute();
    expect(marcadas).toHaveLength(1);
  });

  it('o e-mail com conversa marcada no futuro com a mesma pessoa: 409 JA_TEM_CONVERSA; com outra pessoa, pode; a que já passou (pelo relógio de São Paulo) não conta', async () => {
    const email = emailNovo('insistente');
    await conversa('mari', { email, data: '2026-12-18', hora: '10:00' }).expect(201);
    const repetida = await conversa('mari', { email: email.toUpperCase(), data: '2026-12-21', hora: '10:00' }).expect(
      409,
    );
    expect(repetida.body).toMatchObject({
      codigo: 'JA_TEM_CONVERSA',
      erro: expect.stringContaining('sexta-feira, 18 de dezembro às 10:00'),
    });
    const outra = await novoApresentador(app, banco.dono, { nome: 'Pessoa Dois' });
    await conversa(outra.slug, { email, data: '2026-12-21', hora: '10:00' }).expect(201);
    // Depois da conversa (o relógio no dia 19), o e-mail marca de novo
    relogio(app).fixar('2026-12-19T12:00:00Z');
    await conversa('mari', { email, data: '2026-12-22', hora: '10:00' }).expect(201);
  });

  it('o horário inválido no fuso de São Paulo: o fim de semana, fora da lista, sem a antecedência, além da janela (422)', async () => {
    const casos: Array<[Record<string, unknown>, RegExp]> = [
      [{ data: '2026-12-12', hora: '09:00' }, /não atende nesse dia/],
      [{ data: '2026-12-14', hora: '08:00' }, /horário da agenda/],
      // Às 22:30 de quinta, com 3 h de antecedência: sexta 01:30 é o mínimo (em UTC seria sábado 04:30)
      [{ data: '2026-12-10', hora: '17:30' }, /antecedência/],
      [{ data: '2027-02-09', hora: '09:00' }, /não está aberta/],
    ];
    for (const [corpo, frase] of casos) {
      const r = await conversa('mari', corpo);
      expect({ corpo, status: r.status }).toEqual({ corpo, status: 422 });
      expect(r.body.erro).toMatch(frase);
    }
    await conversa('mari', { data: '2026-12-11', hora: '09:00' }).expect(201);
  });

  it('sem captcha 422; a quarta do mesmo IP em uma hora 429; a pessoa fora do ar 404; o endereço antigo da Mari marca com ela', async () => {
    expect((await conversa('mari', { captcha: 'x' }).expect(422)).body.codigo).toBe('CAPTCHA_INVALIDO');
    zerarLimites(app);
    const antiga = await conversa(null, { data: '2026-12-22', hora: '17:30' }, true).expect(201);
    expect(
      await banco.dono
        .selectFrom('demos')
        .select('apresentador_id')
        .where('codigo', '=', antiga.body.codigo)
        .executeTakeFirst(),
    ).toEqual({ apresentador_id: mari.id });
    await conversa('mari', { data: '2026-12-22', hora: '17:00' }, true).expect(201);
    await conversa('mari', { data: '2026-12-22', hora: '16:30' }, true).expect(201);
    expect((await conversa('mari', { data: '2026-12-22', hora: '16:00' }, true).expect(429)).body.codigo).toBe(
      'LIMITE_DE_TENTATIVAS',
    );
    zerarLimites(app);
    const fora = await novoApresentador(app, banco.dono, { ativo: false });
    await conversa(fora.slug).expect(404);
  });
});

describe('o painel de quem apresenta (/meus-resultados/<chave>)', () => {
  it('pela chave: as conversas, as clínicas indicadas e as comissões dela, e de mais ninguém; a chave errada 404, a 21ª errada 429', async () => {
    const pessoa = await novoApresentador(app, banco.dono, { nome: 'Painel Pessoa', comissao: 25, meses: 6 });
    await conversa(pessoa.slug, { nome: 'Lead do Painel', data: '2026-12-15', hora: '15:00' }).expect(201);
    await conversa('mari', { nome: 'Lead da Mari', data: '2026-12-15', hora: '15:00' }).expect(201);
    const r = await http().get(`/api/public/apresentador/${pessoa.chave}/painel`).expect(200);
    expect(r.body.apresentador).toEqual({
      nome: 'Painel Pessoa',
      artigo: 'a',
      slug: pessoa.slug,
      papel: null,
      comissao: 25,
      comissao_meses: 6,
      ativo: true,
    });
    expect(r.body.demos).toEqual([
      expect.objectContaining({
        nome: 'Lead do Painel',
        data: '2026-12-15',
        hora: '15:00',
        status: 'marcada',
        criado_em: expect.stringMatching(/Z$/),
      }),
    ]);
    expect(r.body).toMatchObject({ clinicas: [], comissoes: [], totais: { a_pagar: 0, pago: 0 } });
    for (let i = 0; i < 20; i++)
      await http()
        .get(`/api/public/apresentador/${'a'.repeat(42)}${i % 10}/painel`)
        .expect(404);
    await http().get(`/api/public/apresentador/${pessoa.chave}/painel`).expect(429);
  });
});

describe('o admin de quem apresenta, das conversas e das comissões', () => {
  it('cria como o /admin manda (números e listas em texto), com a chave do painel; o slug repetido ganha sufixo; a lista traz a chave e as contagens', async () => {
    const corpo = {
      nome: 'Thiago Vernetti',
      slug: 'Thiago',
      artigo: 'o',
      papel: 'consultor comercial',
      email: 'Thiago@PerFisio.com.br',
      whatsapp: '(51) 99999-8888',
      video_youtube: 'https://www.youtube.com/watch?v=eIho2S0ZahI',
      foto_url: '/assets/img/thiago.jpg',
      duracao: '45',
      antecedencia: '2',
      janela: '30',
      dias: '5,1,3,3',
      horas: '10:00 09:00, 09:00',
      comissao: '15.5',
      comissao_meses: '0',
      ativo: true,
    };
    const a = await http().post('/api/admin/apresentadores').set(comToken(superadmin)).send(corpo).expect(201);
    expect(a.body).toEqual({
      id: expect.any(String),
      slug: 'thiago',
      chave: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    const b = await http().post('/api/admin/apresentadores').set(comToken(superadmin)).send(corpo).expect(201);
    expect(b.body.slug).toMatch(/^thiago-[0-9a-z]{4}$/);
    const lista = await http().get('/api/admin/apresentadores').set(comToken(superadmin)).expect(200);
    const thiago = (lista.body.apresentadores as Array<Record<string, unknown>>).find((x) => x.id === a.body.id);
    expect(thiago).toMatchObject({
      slug: 'thiago',
      chave: a.body.chave,
      email: 'thiago@perfisio.com.br',
      whatsapp: '51999998888',
      video_youtube: 'eIho2S0ZahI',
      duracao: 45,
      dias: [1, 3, 5],
      horas: ['09:00', '10:00'],
      comissao: 15.5,
      comissao_meses: 0,
      conversas: 0,
      indicadas: 0,
      a_pagar: 0,
      pago: 0,
    });
    // O painel abre com a chave devolvida
    await http()
      .get(`/api/public/apresentador/${a.body.chave as string}/painel`)
      .expect(200);
    for (const ruim of [
      { email: 'sem-arroba' },
      { dias: '1,8' },
      { horas: '25:00' },
      { comissao: 120 },
      { foto_url: 'javascript:alert(1)' },
      { nome: '<b>X</b>' },
    ]) {
      const r = await http()
        .post('/api/admin/apresentadores')
        .set(comToken(superadmin))
        .send({ ...corpo, ...ruim });
      expect({ ruim, status: r.status }).toEqual({ ruim, status: 422 });
    }
  });

  it('o PUT muda a fala e a agenda, nunca o slug; o DELETE de quem tem histórico dá 409, e o de quem não tem, apaga', async () => {
    const pessoa = await novoApresentador(app, banco.dono, { nome: 'Para Mudar' });
    await http()
      .put(`/api/admin/apresentadores/${pessoa.id}`)
      .set(comToken(superadmin))
      .send({ slug: 'outro', frase: 'Oi!', ativo: false })
      .expect(200, { ok: true });
    const linha = await banco.dono
      .selectFrom('apresentadores')
      .select(['slug', 'frase', 'ativo'])
      .where('id', '=', pessoa.id)
      .executeTakeFirstOrThrow();
    expect(linha).toEqual({ slug: pessoa.slug, frase: 'Oi!', ativo: false });
    await http()
      .put('/api/admin/apresentadores/00000000-0000-4000-8000-000000000000')
      .set(comToken(superadmin))
      .send({ frase: 'x' })
      .expect(404);
    await http()
      .delete(`/api/admin/apresentadores/${pessoa.id}`)
      .set(comToken(superadmin))
      .expect(200, { removidos: 1 });
    const r = await http().delete(`/api/admin/apresentadores/${mari.id}`).set(comToken(superadmin)).expect(409);
    expect(r.body.codigo).toBe('APRESENTADOR_COM_HISTORICO');
  });

  it('as conversas: a lista com quem apresenta (e o `mari` do antigo); a situação muda; fora da lista 422', async () => {
    const marcada = await conversa('mari', { data: '2026-12-23', hora: '11:00' }).expect(201);
    const lista = await http().get('/api/admin/demos').set(comToken(superadmin)).expect(200);
    expect(lista.body.mari).toMatchObject({ nome: 'Mari Souza', duracao: 30 });
    const demo = (lista.body.demos as Array<Record<string, unknown>>).find((d) => d.codigo === marcada.body.codigo);
    expect(demo).toMatchObject({
      hora: '11:00',
      data: '2026-12-23',
      apresentador_nome: 'Mari Souza',
      apresentador_slug: 'mari',
    });
    const r = await http()
      .put(`/api/admin/demos/${demo?.id as string}`)
      .set(comToken(superadmin))
      .send({ status: 'feita' })
      .expect(200);
    expect(r.body).toEqual({ codigo: marcada.body.codigo, status: 'feita' });
    await http()
      .put(`/api/admin/demos/${demo?.id as string}`)
      .set(comToken(superadmin))
      .send({ status: 'sumiu' })
      .expect(422);
  });
});

describe('a indicação e a comissão', () => {
  async function cadastrarComRef(email: string, ref?: string) {
    const r = await http()
      .post('/api/auth/register')
      .send({
        clinica: 'Clínica Indicada',
        nome: 'Nina Gestora',
        email,
        senha: SENHA,
        captcha: CAPTCHA_VALIDO,
        ...(ref ? { ref } : {}),
      })
      .expect(200);
    return r.body.usuario.clinica_id as string;
  }

  async function indicacaoDa(clinicaId: string) {
    return banco.dono
      .selectFrom('clinicas')
      .select(['apresentador_id', 'indicada_em'])
      .where('id', '=', clinicaId)
      .executeTakeFirstOrThrow();
  }

  it('o cadastro com ?ref liga a clínica a quem apresentou; sem ref, vale a última conversa marcada com o e-mail; sem nada, nenhuma', async () => {
    relogio(app).soltar();
    const pessoa = await novoApresentador(app, banco.dono, { nome: 'Indica Muito' });
    const pelaRef = await cadastrarComRef(emailNovo('ref'), pessoa.slug.toUpperCase());
    expect(await indicacaoDa(pelaRef)).toEqual({ apresentador_id: pessoa.id, indicada_em: expect.any(Date) });

    const email = emailNovo('conversou');
    relogio(app).fixar(QUINTA_NOITE);
    await conversa('mari', { email, data: '2026-12-28', hora: '09:00' }).expect(201);
    relogio(app).soltar();
    expect((await indicacaoDa(await cadastrarComRef(email))).apresentador_id).toBe(mari.id);
    expect(
      (await indicacaoDa(await cadastrarComRef(emailNovo('ninguem'), 'slug-que-nao-existe'))).apresentador_id,
    ).toBeNull();
    const auditoria = await banco.dono
      .selectFrom('auditoria')
      .select('acao')
      .where('acao', '=', 'clinica.indicada')
      .where('recurso_id', '=', pelaRef)
      .execute();
    expect(auditoria).toHaveLength(1);
  });

  it('a fatura paga da clínica indicada vira a comissão (o percentual do que foi pago), uma vez por fatura; fora do prazo, sem indicação ou em outra moeda, nada', async () => {
    relogio(app).soltar();
    const pessoa = await novoApresentador(app, banco.dono, { nome: 'Comissionada', comissao: 20, meses: 12 });
    const clinica = await cadastrarComRef(emailNovo('paga'), pessoa.slug);
    await banco.dono
      .updateTable('clinicas')
      .set({ stripe_customer_id: 'cus_indicada1' })
      .where('id', '=', clinica)
      .execute();
    const fatura = {
      object: 'invoice',
      id: 'in_teste1',
      customer: 'cus_indicada1',
      amount_paid: 18900,
      currency: 'brl',
    };
    const e = evento('invoice.payment_succeeded', fatura);
    await postarEvento(app, e.corpo).expect(200);
    await postarEvento(app, evento('invoice.payment_succeeded', fatura).corpo).expect(200);
    const comissoes = await banco.dono
      .selectFrom('comissoes_indicacao')
      .selectAll()
      .where('clinica_id', '=', clinica)
      .execute();
    expect(comissoes).toHaveLength(1);
    expect(comissoes[0]).toMatchObject({
      apresentador_id: pessoa.id,
      referencia: 'in_teste1',
      base: '189.00',
      percentual: '20.00',
      valor: '37.80',
      status: 'a_pagar',
    });

    await postarEvento(
      app,
      evento('invoice.payment_succeeded', { ...fatura, id: 'in_teste2', currency: 'usd' }).corpo,
    ).expect(200);
    await postarEvento(
      app,
      evento('invoice.payment_succeeded', { ...fatura, id: 'in_teste3', customer: 'cus_ninguem' }).corpo,
    ).expect(200);
    // Indicada há 13 meses, com 12 de prazo: a fatura de hoje não gera
    await banco.dono
      .updateTable('clinicas')
      .set({ indicada_em: new Date(Date.now() - 400 * 86_400_000) })
      .where('id', '=', clinica)
      .execute();
    const vencida = evento('invoice.payment_succeeded', { ...fatura, id: 'in_teste4' });
    await postarEvento(app, vencida.corpo).expect(200);
    expect(
      await banco.dono
        .selectFrom('comissoes_indicacao')
        .select('referencia')
        .where('clinica_id', '=', clinica)
        .execute(),
    ).toEqual([{ referencia: 'in_teste1' }]);
    const resultado = await banco.dono
      .selectFrom('stripe_eventos')
      .select('detalhes')
      .where('id', '=', vencida.id)
      .executeTakeFirstOrThrow();
    expect(resultado.detalhes).toMatchObject({ motivo: 'prazo_vencido' });

    // O admin vê, marca como paga; o painel da pessoa mostra
    const lista = await http()
      .get('/api/admin/comissoes')
      .query({ status: 'a_pagar', apresentador: pessoa.id })
      .set(comToken(superadmin))
      .expect(200);
    expect(lista.body.comissoes).toEqual([
      expect.objectContaining({
        referencia: 'in_teste1',
        base: 189,
        percentual: 20,
        valor: 37.8,
        apresentador_nome: 'Comissionada',
        clinica_nome: 'Clínica Indicada',
      }),
    ]);
    expect(lista.body.totais).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: 'a_pagar', total: expect.any(Number) })]),
    );
    const id = lista.body.comissoes[0].id as string;
    const paga = await http()
      .put(`/api/admin/comissoes/${id}`)
      .set(comToken(superadmin))
      .send({ status: 'paga' })
      .expect(200);
    expect(paga.body).toEqual({ id, status: 'paga' });
    expect(
      (
        await banco.dono
          .selectFrom('comissoes_indicacao')
          .select('pago_em')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).pago_em,
    ).toEqual(expect.any(Date));
    await http().put(`/api/admin/comissoes/${id}`).set(comToken(superadmin)).send({ status: 'perdoada' }).expect(422);
    const painel = await http().get(`/api/public/apresentador/${pessoa.chave}/painel`).expect(200);
    expect(painel.body.totais).toEqual({ a_pagar: 0, pago: 37.8 });
    expect(painel.body.clinicas).toEqual([
      expect.objectContaining({ nome: 'Clínica Indicada', profissionais: 1, indicada_em: expect.stringMatching(/Z$/) }),
    ]);
    expect(painel.body.comissoes[0]).toMatchObject({
      valor: 37.8,
      status: 'paga',
      clinica_nome: 'Clínica Indicada',
      pago_em: expect.stringMatching(/Z$/),
    });
  });
});
