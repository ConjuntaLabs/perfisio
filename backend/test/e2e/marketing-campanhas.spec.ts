import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import type { MensagemDeEmail } from '../../src/infra/email/envio.js';
import { RotinasService } from '../../src/infra/rotinas/rotinas.service.js';
import { ENVIOS_POR_RODADA, RESERVA_DO_ENVIO_MS } from '../../src/modulos/marketing/envio-de-campanhas.js';
import { caixaDeSaida, configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, type Equipe } from '../apoio/clinico.js';
import { pacienteComEmail } from '../apoio/comercial.js';
import { cadastrar, emailNovo, type Cadastrado } from '../apoio/identidade.js';

// As campanhas de e-mail (docs/desenho.md, 4, P4, rotas 26–29; R18, R27): a
// requisição só põe na fila; a rotina `campanhas` manda em lotes pelo modelo
// com o rodapé de descadastro; o descadastrado sai da fila e não recebe mais.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;

const http = () => request(app.getHttpServer());
const rodada = () => app.get(RotinasService).executarAgora('campanhas');

const CAMPOS_DA_CAMPANHA = [
  'assunto',
  'clinica_id',
  'corpo',
  'criado_em',
  'enviados',
  'falhas',
  'filtro',
  'id',
  'status',
  'total',
];

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  relogio(app).soltar();
  vi.restoreAllMocks();
});

// O relógio fixado num teste não vaza para o beforeAll do grupo seguinte: a
// sessão criada ali nasceria na data fixada e, um mês depois, já vencida
afterEach(() => {
  relogio(app).soltar();
});

/** Roda a rotina até a fila esvaziar (de outros casos), com o relógio adiante para soltar as reservas */
async function esvaziarFila(): Promise<void> {
  relogio(app).fixar(new Date(Date.now() + 2 * RESERVA_DO_ENVIO_MS));
  for (let i = 0; i < 10; i++) {
    const r = await rodada();
    if ((r.resultado as { reservados: number }).reservados === 0) break;
    relogio(app).avancar(2 * RESERVA_DO_ENVIO_MS);
  }
  relogio(app).soltar();
}

async function campanha(id: string) {
  return banco.dono
    .selectFrom('campanhas')
    .select(['status', 'total', 'enviados', 'falhas'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

async function envios(campanhaId: string) {
  return banco.dono
    .selectFrom('campanha_envios')
    .select([sql<string>`email::text`.as('email'), 'status', 'tentativas', 'erro'])
    .where('campanha_id', '=', campanhaId)
    .orderBy('email')
    .execute();
}

function paraOs(emails: string[]): MensagemDeEmail[] {
  return caixaDeSaida(app).enviados.filter((m) => emails.includes(m.para));
}

describe('GET /api/marketing/status', () => {
  it('o SMTP existe em todo ambiente (o Mailpit fora da produção), com o remetente', async () => {
    const r = await http().get('/api/marketing/status').set(de(eq.recepcao)).expect(200);
    expect(r.body).toEqual({ smtp: true, from: 'Teste <teste@exemplo.invalid>' });
  });
});

describe('POST /api/campanhas/enviar', () => {
  let c: Cadastrado;
  let ana: string;
  let bruno: string;

  beforeAll(async () => {
    c = await cadastrar(app, { clinica: 'Clínica da Campanha' });
    ana = emailNovo('ana');
    bruno = emailNovo('bruno');
    await pacienteComEmail(banco.dono, c.clinicaId, { nome: 'Ana Souza', email: ana, status: 'tratamento' });
    await pacienteComEmail(banco.dono, c.clinicaId, { nome: 'Bruno Dias', email: bruno, status: 'alta' });
    // O mesmo e-mail em outro cadastro: recebe uma vez
    await pacienteComEmail(banco.dono, c.clinicaId, { nome: 'Ana de Novo', email: ana.toUpperCase() });
    // Sem e-mail, excluído e descadastrado: não entram
    await banco.dono.insertInto('pacientes').values({ clinica_id: c.clinicaId, nome: 'Sem Email' }).execute();
    await banco.dono
      .insertInto('pacientes')
      .values({ clinica_id: c.clinicaId, nome: 'Excluído', email: emailNovo('fora'), excluido_em: new Date() })
      .execute();
    const saiu = emailNovo('saiu');
    await pacienteComEmail(banco.dono, c.clinicaId, { nome: 'Saiu Antes', email: saiu });
    await banco.dono.insertInto('descadastros').values({ clinica_id: c.clinicaId, email: saiu }).execute();
  });

  it('põe na fila e responde antes de mandar: status enviando, nada saiu ainda (R27)', async () => {
    const r = await http()
      .post('/api/campanhas/enviar')
      .set(de(c))
      .send({ assunto: 'Novidades', corpo: 'Olá {{nome}}', filtro: 'todos' })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual(CAMPOS_DA_CAMPANHA);
    expect(r.body).toMatchObject({ total: 2, enviados: 0, falhas: 0, status: 'enviando', filtro: 'todos' });
    expect(paraOs([ana, bruno])).toEqual([]);
    expect((await envios(r.body.id as string)).map((e) => [e.email, e.status])).toEqual(
      [
        [ana, 'pendente'],
        [bruno, 'pendente'],
      ].sort(),
    );
    const lista = await http().get('/api/campanhas').set(de(c)).expect(200);
    expect((lista.body as Array<{ id: string }>)[0]?.id).toBe(r.body.id);
    await esvaziarFila();
  });

  it('o filtro pelo status do paciente; vazio vale todos', async () => {
    const alta = await http()
      .post('/api/campanhas/enviar')
      .set(de(c))
      .send({ assunto: 'Pós-alta', corpo: 'Como vai?', filtro: 'alta' })
      .expect(200);
    expect(alta.body.total).toBe(1);
    const semFiltro = await http()
      .post('/api/campanhas/enviar')
      .set(de(c))
      .send({ assunto: 'Geral', corpo: 'Oi', filtro: '' })
      .expect(200);
    expect(semFiltro.body).toMatchObject({ total: 2, filtro: 'todos' });
    await esvaziarFila();
  });

  it('sem destinatário: 400 SEM_DESTINATARIO (= antigo), e a cota não conta', async () => {
    for (let i = 0; i < 6; i++) {
      const r = await http()
        .post('/api/campanhas/enviar')
        .set(de(c))
        .send({ assunto: 'Reativação', corpo: 'Volte!', filtro: 'inativo' })
        .expect(400);
      expect(r.body).toMatchObject({
        codigo: 'SEM_DESTINATARIO',
        erro: 'Nenhum paciente com e-mail cadastrado nesse filtro',
      });
    }
    await http().post('/api/campanhas/enviar').set(de(c)).send({ assunto: 'Vale', corpo: 'Oi' }).expect(200);
    await esvaziarFila();
  });

  it('a cota: a 6ª campanha do dia dá 429 (CAMPANHAS_POR_DIA = 5, a proposta do desenho)', async () => {
    for (let i = 0; i < 5; i++) {
      await http()
        .post('/api/campanhas/enviar')
        .set(de(c))
        .send({ assunto: `Campanha ${i}`, corpo: 'Oi' })
        .expect(200);
    }
    const r = await http()
      .post('/api/campanhas/enviar')
      .set(de(c))
      .send({ assunto: 'A sexta', corpo: 'Oi' })
      .expect(429);
    expect(r.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
    // A cota é por clínica: a outra clínica manda
    await pacienteComEmail(banco.dono, eq.clinicaA, { email: emailNovo('daA') });
    await http().post('/api/campanhas/enviar').set(de(eq.gestor)).send({ assunto: 'Outra', corpo: 'Oi' }).expect(200);
    await esvaziarFila();
  });

  it.each([
    ['sem assunto', { corpo: 'Oi' }, 'assunto'],
    ['assunto em duas linhas', { assunto: 'Oi\nBcc: x@y.z', corpo: 'Oi' }, 'assunto'],
    ['sem mensagem', { assunto: 'Oi' }, 'corpo'],
    ['mensagem longa demais', { assunto: 'Oi', corpo: 'x'.repeat(20_001) }, 'corpo'],
    ['filtro desconhecido', { assunto: 'Oi', corpo: 'Oi', filtro: 'vip' }, 'filtro'],
  ])('%s dá 422', async (_caso, corpo, campo) => {
    const r = await http().post('/api/campanhas/enviar').set(de(c)).send(corpo).expect(422);
    expect(r.body.campo).toBe(campo);
  });
});

describe('a rotina campanhas', () => {
  it('manda pelo modelo: tudo escapado, o rodapé de descadastro, o List-Unsubscribe e a resposta para a clínica (R18)', async () => {
    await esvaziarFila();
    const c = await cadastrar(app, { clinica: 'Clínica Movimento & Cia' });
    const ze = emailNovo('ze');
    await pacienteComEmail(banco.dono, c.clinicaId, { nome: 'Zé&Co "Teste" Silva', email: ze });
    const criada = await http()
      .post('/api/campanhas/enviar')
      .set(de(c))
      .send({
        assunto: '{{nome}}, novidades da {{clinica}}',
        corpo: 'Olá {{ nome }},\n<script>alert(1)</script>\nAté, {{CLINICA}}',
      })
      .expect(200);

    const r = await rodada();
    expect(r).toMatchObject({ executou: true, resultado: { reservados: 1 } });
    const [mensagem] = paraOs([ze]);
    expect(mensagem?.assunto).toBe('Zé&Co, novidades da Clínica Movimento & Cia');
    expect(mensagem?.html).toContain(
      'Olá Zé&amp;Co,<br>&lt;script&gt;alert(1)&lt;/script&gt;<br>Até, Clínica Movimento &amp; Cia',
    );
    expect(mensagem?.html).not.toContain('<script>');
    expect(mensagem?.nomeDoRemetente).toBe('Clínica Movimento & Cia');
    expect(mensagem?.responderPara).toBe(c.email);
    const link = /^<(.+)>$/.exec(mensagem?.cabecalhos?.['List-Unsubscribe'] ?? '')?.[1] as string;
    const url = new URL(link);
    expect(`${url.origin}${url.pathname}`).toBe('http://site.teste/descadastro');
    expect(url.searchParams.get('c')).toBe(c.clinicaId);
    expect(url.searchParams.get('e')).toBe(ze);
    // O mesmo link no rodapé (no HTML, com o & escapado)
    expect(mensagem?.html).toContain(link.replaceAll('&', '&amp;'));

    expect(await campanha(criada.body.id as string)).toEqual({ status: 'enviada', total: 1, enviados: 1, falhas: 0 });
    expect(await envios(criada.body.id as string)).toEqual([
      { email: ze, status: 'enviado', tentativas: 1, erro: null },
    ]);
    // A lista da tela vê o resultado
    const lista = await http().get('/api/campanhas').set(de(c)).expect(200);
    expect(lista.body[0]).toMatchObject({ status: 'enviada', enviados: 1, total: 1 });
  });

  it(`manda em lotes de ${ENVIOS_POR_RODADA} e termina enviada`, async () => {
    await esvaziarFila();
    const c = await cadastrar(app, { clinica: 'Clínica Grande' });
    await banco.dono
      .insertInto('pacientes')
      .values(
        Array.from({ length: ENVIOS_POR_RODADA + 5 }, (_x, i) => ({
          clinica_id: c.clinicaId,
          nome: `Paciente ${i}`,
          email: `lote-${i}-${c.clinicaId.slice(0, 8)}@exemplo.com.br`,
        })),
      )
      .execute();
    const criada = await http()
      .post('/api/campanhas/enviar')
      .set(de(c))
      .send({ assunto: 'Lote', corpo: 'Oi' })
      .expect(200);
    expect(criada.body.total).toBe(ENVIOS_POR_RODADA + 5);
    const antes = caixaDeSaida(app).enviados.length;

    await rodada();
    expect(caixaDeSaida(app).enviados.length - antes).toBe(ENVIOS_POR_RODADA);
    expect(await campanha(criada.body.id as string)).toMatchObject({ status: 'enviando', enviados: ENVIOS_POR_RODADA });

    await rodada();
    expect(caixaDeSaida(app).enviados.length - antes).toBe(ENVIOS_POR_RODADA + 5);
    expect(await campanha(criada.body.id as string)).toEqual({
      status: 'enviada',
      total: ENVIOS_POR_RODADA + 5,
      enviados: ENVIOS_POR_RODADA + 5,
      falhas: 0,
    });
  });

  it('a falha volta à fila (depois da reserva) até a 3ª tentativa, e então conta em falhas', async () => {
    await esvaziarFila();
    const c = await cadastrar(app, { clinica: 'Clínica do SMTP Instável' });
    const boa = emailNovo('boa');
    const ruim = emailNovo('ruim');
    await pacienteComEmail(banco.dono, c.clinicaId, { email: boa });
    await pacienteComEmail(banco.dono, c.clinicaId, { email: ruim });
    const caixa = caixaDeSaida(app);
    const enviarDeVerdade = caixa.enviar.bind(caixa);
    vi.spyOn(caixa, 'enviar').mockImplementation(async (m) => {
      if (m.para === ruim) throw new Error('550 caixa cheia');
      await enviarDeVerdade(m);
    });
    const criada = await http()
      .post('/api/campanhas/enviar')
      .set(de(c))
      .send({ assunto: 'Oi', corpo: 'Oi' })
      .expect(200);
    const id = criada.body.id as string;

    relogio(app).fixar('2026-11-10T12:00:00Z');
    await rodada();
    expect(await campanha(id)).toEqual({ status: 'enviando', total: 2, enviados: 1, falhas: 0 });
    expect((await envios(id)).find((e) => e.email === ruim)).toMatchObject({
      status: 'pendente',
      tentativas: 1,
      erro: '550 caixa cheia',
    });
    // Dentro da reserva, a rodada seguinte não pega o mesmo envio
    await rodada();
    expect((await envios(id)).find((e) => e.email === ruim)?.tentativas).toBe(1);

    relogio(app).avancar(RESERVA_DO_ENVIO_MS + 1000);
    await rodada();
    relogio(app).avancar(RESERVA_DO_ENVIO_MS + 1000);
    await rodada();
    expect((await envios(id)).find((e) => e.email === ruim)).toMatchObject({ status: 'falhou', tentativas: 3 });
    expect(await campanha(id)).toEqual({ status: 'enviada', total: 2, enviados: 1, falhas: 1 });
    expect(paraOs([ruim])).toEqual([]);
  });
});

describe('o descadastro (POST /api/public/descadastro; R18)', () => {
  let c: Cadastrado;
  let ana: string;
  let bia: string;

  beforeAll(async () => {
    c = await cadastrar(app, { clinica: 'Clínica do Descadastro' });
    ana = emailNovo('ana');
    bia = emailNovo('bia');
    await pacienteComEmail(banco.dono, c.clinicaId, { nome: 'Ana Lima', email: ana });
    await pacienteComEmail(banco.dono, c.clinicaId, { nome: 'Bia Lima', email: bia });
  });

  /** O link do rodapé do último e-mail de campanha para `para`: c, e, h */
  function doLink(para: string): { c: string; e: string; h: string } {
    const mensagem = caixaDeSaida(app).ultimoPara(para);
    const url = new URL(/^<(.+)>$/.exec(mensagem?.cabecalhos?.['List-Unsubscribe'] ?? '')?.[1] as string);
    return {
      c: url.searchParams.get('c') as string,
      e: url.searchParams.get('e') as string,
      h: url.searchParams.get('h') as string,
    };
  }

  it('o link do e-mail descadastra; o descadastrado sai da fila e não recebe a campanha seguinte', async () => {
    await esvaziarFila();
    await http().post('/api/campanhas/enviar').set(de(c)).send({ assunto: 'Primeira', corpo: 'Oi' }).expect(200);
    await rodada();
    const link = doLink(ana);

    // Uma campanha na fila antes do descadastro: o envio dela para a Ana sai da fila
    const naFila = await http()
      .post('/api/campanhas/enviar')
      .set(de(c))
      .send({ assunto: 'Segunda', corpo: 'Oi' })
      .expect(200);
    expect(naFila.body.total).toBe(2);
    await http().post('/api/public/descadastro').send(link).expect(200, { ok: true });
    expect((await envios(naFila.body.id as string)).find((e) => e.email === ana)?.status).toBe('descadastrado');
    const antes = paraOs([ana]).length;
    await rodada();
    expect(paraOs([ana]).length).toBe(antes);
    expect(paraOs([bia]).map((m) => m.assunto)).toEqual(['Primeira', 'Segunda']);
    expect(await campanha(naFila.body.id as string)).toEqual({ status: 'enviada', total: 2, enviados: 1, falhas: 0 });

    // A campanha nova já nasce sem ela
    const terceira = await http()
      .post('/api/campanhas/enviar')
      .set(de(c))
      .send({ assunto: 'Terceira', corpo: 'Oi' })
      .expect(200);
    expect(terceira.body.total).toBe(1);
    await esvaziarFila();

    // Gravado na clínica do link, sob a fronteira dela, com a auditoria sem o e-mail
    const linha = await banco.dono
      .selectFrom('descadastros')
      .select(['clinica_id', sql<string>`email::text`.as('email')])
      .where('email', '=', ana)
      .execute();
    expect(linha).toEqual([{ clinica_id: c.clinicaId, email: ana }]);
    const aud = await banco.dono
      .selectFrom('auditoria')
      .select(['clinica_id', 'detalhes'])
      .where('acao', '=', 'descadastro.criar')
      .where('clinica_id', '=', c.clinicaId)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(aud.detalhes)).not.toContain(ana);

    // Pedir de novo responde o mesmo e não muda nada
    await http().post('/api/public/descadastro').send(link).expect(200, { ok: true });
    expect(await banco.dono.selectFrom('descadastros').select('email').where('email', '=', ana).execute()).toHaveLength(
      1,
    );
  });

  it('o HMAC trocado (ou qualquer parte errada) dá 400, a mesma resposta para tudo, e nada é gravado', async () => {
    await esvaziarFila();
    await http().post('/api/campanhas/enviar').set(de(c)).send({ assunto: 'Para o link', corpo: 'Oi' }).expect(200);
    await rodada();
    const link = doLink(bia);
    const errados = [
      { ...link, h: link.h.replace(/^./, link.h[0] === 'a' ? 'b' : 'a') },
      { ...link, e: ana },
      { ...link, c: eq.clinicaA },
      { ...link, c: 'nao-e-uuid' },
      { ...link, e: 'sem-arroba' },
      { c: link.c, e: link.e },
      {},
    ];
    const respostas = await Promise.all(errados.map((corpo) => http().post('/api/public/descadastro').send(corpo)));
    expect(respostas.map((r) => r.status)).toEqual(errados.map(() => 400));
    const corpos = new Set(respostas.map((r) => JSON.stringify({ erro: r.body.erro, codigo: r.body.codigo })));
    expect([...corpos]).toEqual([
      JSON.stringify({
        erro: 'Este link de descadastro não vale. Use o link do e-mail mais recente.',
        codigo: 'DESCADASTRO_INVALIDO',
      }),
    ]);
    const gravados = await banco.dono.selectFrom('descadastros').select('email').where('email', '=', bia).execute();
    expect(gravados).toEqual([]);
  });

  it('acima de 30 tentativas por hora do mesmo IP: 429 (R12)', async () => {
    for (let i = 0; i < 30; i++) await http().post('/api/public/descadastro').send({}).expect(400);
    const r = await http().post('/api/public/descadastro').send({}).expect(429);
    expect(r.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });
});
