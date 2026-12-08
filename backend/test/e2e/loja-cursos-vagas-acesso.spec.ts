import { randomUUID } from 'node:crypto';
import { ModulesContainer } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { type Response } from 'supertest';
import { PLANO } from '../../src/infra/acesso/decoradores.js';
import { inventarioDasRotas } from '../../src/infra/acesso/inventario.js';
import { ClienteStripe } from '../../src/modulos/stripe/cliente-stripe.js';
import { CAPTCHA_VALIDO, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, type Equipe } from '../apoio/clinico.js';
import { emailNovo, sessaoDoBanco } from '../apoio/identidade.js';
import {
  codigoDeTeste,
  ligarPlanoCursos,
  novaCandidatura,
  novaInscricao,
  novaVaga,
  novoApresentador,
  novoCurso,
  novoProduto,
} from '../apoio/p6.js';
import { StripeDeTeste } from '../apoio/stripe.js';

// A matriz papel × ação da P6 (docs/desenho.md, 3.2, e as rotas dos
// apresentadores do `main`), rota a rota: a gestão, a recepção, o fisio, o
// gestor de outra clínica, a conta de paciente (aluno, candidato), o
// anônimo, a impersonação do superadmin e o superadmin fora dela. Cada caso
// começa com registros frescos da clínica A. E o inventário: cada rota com a
// regra declarada no handler (e o add-on de cursos no painel), e a mesma
// regra em qualquer caixa do caminho (R0).

type Ator = 'gestor' | 'recepcao' | 'fisio' | 'outraClinica' | 'conta' | 'anonimo' | 'impersonacao' | 'superadmin';
const ATORES: Ator[] = [
  'gestor',
  'recepcao',
  'fisio',
  'outraClinica',
  'conta',
  'anonimo',
  'impersonacao',
  'superadmin',
];

interface Registros {
  produto: { id: string; slug: string };
  pedido: { id: string; codigo: string };
  curso: { id: string; slug: string; encontros: string[] };
  cursoVazio: { id: string };
  inscricao: { id: string; codigo: string };
  vaga: { id: string; slug: string };
  vagaVazia: { id: string };
  candidatura: { id: string; codigo: string };
  apresentador: { id: string; slug: string; chave: string };
  demo: string;
  comissao: string;
  horario: { data: string; hora: string };
}

interface Rota {
  rota: string;
  chamar: (cabecalhos: Record<string, string>, r: Registros) => request.Test;
  esperado: Record<Ator, number>;
  /** Lista do painel: a outra clínica recebe 200, sem nenhum registro da clínica A */
  lista?: boolean;
}

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;
let superadmin: { token: string };
const stripe = new StripeDeTeste();
const http = () => request(app.getHttpServer());

function cabecalhos(ator: Ator): Record<string, string> {
  switch (ator) {
    case 'gestor':
      return de(eq.gestor);
    case 'recepcao':
      return de(eq.recepcao);
    case 'fisio':
      return de(eq.fisio);
    case 'outraClinica':
      return de(eq.outro);
    case 'conta':
      return de(eq.conta);
    case 'anonimo':
      return de(null);
    case 'impersonacao':
      return de(eq.impersonacao);
    case 'superadmin':
      return de(superadmin);
  }
}

// Os horários da agenda da Mari, um por caso: os dias úteis a partir de daqui
// a 3 dias (a agenda abre 60 dias à frente, com 3 h de antecedência)
let proximo = 0;
const HORAS = [
  '09:00',
  '09:30',
  '10:00',
  '10:30',
  '11:00',
  '11:30',
  '14:00',
  '14:30',
  '15:00',
  '15:30',
  '16:00',
  '16:30',
  '17:00',
  '17:30',
];
function diaUtil(depoisDeHoje: number): Date {
  const dia = new Date();
  dia.setUTCHours(12, 0, 0, 0);
  dia.setUTCDate(dia.getUTCDate() + 3);
  let faltam = depoisDeHoje;
  while (faltam > 0 || [0, 6].includes(dia.getUTCDay())) {
    if (![0, 6].includes(dia.getUTCDay())) faltam -= 1;
    dia.setUTCDate(dia.getUTCDate() + 1);
  }
  return dia;
}
function horarioLivre(): { data: string; hora: string } {
  const n = proximo++;
  return {
    data: diaUtil(Math.floor(n / HORAS.length))
      .toISOString()
      .slice(0, 10),
    hora: HORAS[n % HORAS.length] as string,
  };
}

/** Os registros da clínica A (e da plataforma), frescos para cada caso */
async function registros(): Promise<Registros> {
  const a = eq.clinicaA;
  const d = banco.dono;
  const produto = await novoProduto(d);
  const pedido = codigoDeTeste(app, 'PED');
  const pedidoId = randomUUID();
  await d
    .insertInto('pedidos')
    .values({
      id: pedidoId,
      codigo_hash: pedido.hash,
      codigo_cifrado: pedido.cifrado,
      clinica_id: a,
      nome: 'Comprador',
      email: 'comprador@exemplo.com.br',
      telefone: '(11) 98888-7777',
      endereco: 'Rua das Flores, 100',
      cidade: 'São Paulo/SP',
      total: 129.9,
      valor_centavos: 12990,
    })
    .execute();
  const curso = await novoCurso(d, a, { encontros: [{ data: '2030-01-10' }] });
  const cursoVazio = await novoCurso(d, a);
  const inscricao = await novaInscricao(app, d, a, curso.id);
  const vaga = await novaVaga(d, a);
  const vagaVazia = await novaVaga(d, a);
  const candidatura = await novaCandidatura(app, d, a, vaga.id);
  const apresentador = await novoApresentador(app, d);
  const demo = await d
    .insertInto('demos')
    .values({
      apresentador_id: apresentador.id,
      codigo: `DEMO-${randomUUID()
        .replace(/[^0-9]/g, '')
        .padEnd(8, '1')
        .slice(0, 8)}`,
      nome: 'Lead',
      email: 'lead@exemplo.com.br',
      whatsapp: '(11) 97777-0000',
      data: '2026-12-15',
      hora: '09:00',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const comissao = await d
    .insertInto('comissoes_indicacao')
    .values({
      apresentador_id: apresentador.id,
      clinica_id: a,
      referencia: `in_${randomUUID().replace(/-/g, '')}`,
      base: 100,
      percentual: 20,
      valor: 20,
      competencia: '2026-12-01',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return {
    produto,
    pedido: { id: pedidoId, codigo: pedido.codigo },
    curso,
    cursoVazio,
    inscricao,
    vaga,
    vagaVazia,
    candidatura,
    apresentador,
    demo: demo.id,
    comissao: comissao.id,
    horario: horarioLivre(),
  };
}

const TODOS = (status: number): Record<Ator, number> => ({
  gestor: status,
  recepcao: status,
  fisio: status,
  outraClinica: status,
  conta: status,
  anonimo: status,
  impersonacao: status,
  superadmin: status,
});
const FORA = { conta: 401, anonimo: 401 };
const SEM_VINCULO = { superadmin: 403 };
/** O painel dos cursos e das vagas: a gestão, a recepção e a impersonação; o fisio não (3.2) */
const G_R_I = (status = 200, outra = 404) => ({
  gestor: status,
  recepcao: status,
  fisio: 403,
  impersonacao: status,
  outraClinica: outra,
  ...FORA,
  ...SEM_VINCULO,
});
/** Só o superadmin, fora da impersonação */
const SO_SA = (status = 200): Record<Ator, number> => ({
  gestor: 403,
  recepcao: 403,
  fisio: 403,
  outraClinica: 403,
  impersonacao: 403,
  superadmin: status,
  ...FORA,
});
/** Só a sessão da conta de paciente (a da equipe, de outro tipo, é 401) */
const SO_CONTA: Record<Ator, number> = { ...TODOS(401), conta: 200 };

const PEDIDO = {
  nome: 'Bia Visitante',
  email: 'bia@exemplo.com.br',
  telefone: '(11) 98888-7777',
  endereco: 'Av. Paulista, 1000',
  cidade: 'São Paulo/SP',
  captcha: CAPTCHA_VALIDO,
};

const ROTAS: Rota[] = [
  // ---------- A loja (1–12) ----------
  {
    rota: 'GET /api/public/loja/produtos',
    chamar: (h) => http().get('/api/public/loja/produtos').set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/public/loja/produtos/:slug',
    chamar: (h, r) => http().get(`/api/public/loja/produtos/${r.produto.slug}`).set(h),
    esperado: TODOS(200),
  },
  { rota: 'GET /api/loja/resumo', chamar: (h) => http().get('/api/loja/resumo').set(h), esperado: TODOS(200) },
  {
    rota: 'POST /api/loja/pedidos',
    chamar: (h, r) =>
      http()
        .post('/api/loja/pedidos')
        .set(h)
        .send({ ...PEDIDO, itens: [{ id: r.produto.id, qtd: 1 }] }),
    esperado: TODOS(201),
  },
  {
    rota: 'GET /api/public/loja/pedido/:codigo',
    chamar: (h, r) => http().get(`/api/public/loja/pedido/${r.pedido.codigo}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/loja/pedidos',
    chamar: (h) => http().get('/api/loja/pedidos').set(h),
    // A loja da clínica: toda a equipe (o fisio também, S:769) e a impersonação lê
    esperado: { gestor: 200, recepcao: 200, fisio: 200, impersonacao: 200, outraClinica: 200, ...FORA, ...SEM_VINCULO },
    lista: true,
  },
  { rota: 'GET /api/admin/produtos', chamar: (h) => http().get('/api/admin/produtos').set(h), esperado: SO_SA() },
  {
    rota: 'POST /api/admin/produtos',
    chamar: (h) => http().post('/api/admin/produtos').set(h).send({ nome: 'Produto da Matriz', preco: 10 }),
    esperado: SO_SA(201),
  },
  {
    rota: 'PUT /api/admin/produtos/:id',
    chamar: (h, r) => http().put(`/api/admin/produtos/${r.produto.id}`).set(h).send({ preco: 11 }),
    esperado: SO_SA(),
  },
  {
    rota: 'DELETE /api/admin/produtos/:id',
    chamar: (h, r) => http().delete(`/api/admin/produtos/${r.produto.id}`).set(h),
    esperado: SO_SA(),
  },
  { rota: 'GET /api/admin/pedidos', chamar: (h) => http().get('/api/admin/pedidos').set(h), esperado: SO_SA() },
  {
    rota: 'PUT /api/admin/pedidos/:id',
    chamar: (h, r) => http().put(`/api/admin/pedidos/${r.pedido.id}`).set(h).send({ status: 'enviado' }),
    esperado: SO_SA(),
  },
  // ---------- Os cursos (13–24) ----------
  { rota: 'GET /api/cursos', chamar: (h) => http().get('/api/cursos').set(h), esperado: G_R_I(200, 200), lista: true },
  {
    rota: 'POST /api/cursos',
    chamar: (h) => http().post('/api/cursos').set(h).send({ titulo: 'Curso da Matriz' }),
    esperado: G_R_I(201, 201),
  },
  {
    rota: 'PUT /api/cursos/:id',
    chamar: (h, r) => http().put(`/api/cursos/${r.curso.id}`).set(h).send({ resumo: 'Novo resumo' }),
    esperado: G_R_I(),
  },
  {
    rota: 'DELETE /api/cursos/:id',
    chamar: (h, r) => http().delete(`/api/cursos/${r.cursoVazio.id}`).set(h),
    // A outra clínica recebe 200 com nada removido (a fronteira não deixa ver o curso)
    esperado: G_R_I(200, 200),
  },
  {
    rota: 'GET /api/cursos/:id/inscricoes',
    chamar: (h, r) => http().get(`/api/cursos/${r.curso.id}/inscricoes`).set(h),
    esperado: G_R_I(),
  },
  {
    rota: 'PUT /api/inscricoes/:id',
    chamar: (h, r) => http().put(`/api/inscricoes/${r.inscricao.id}`).set(h).send({ status: 'cancelada' }),
    esperado: G_R_I(),
  },
  {
    rota: 'POST /api/encontros/:id/chamada',
    chamar: (h, r) =>
      http()
        .post(`/api/encontros/${r.curso.encontros[0] as string}/chamada`)
        .set(h)
        .send({ presencas: [{ inscricao_id: r.inscricao.id, presente: true }] }),
    esperado: G_R_I(),
  },
  { rota: 'GET /api/public/cursos', chamar: (h) => http().get('/api/public/cursos').set(h), esperado: TODOS(200) },
  {
    rota: 'GET /api/public/cursos/:slug',
    chamar: (h, r) => http().get(`/api/public/cursos/${r.curso.slug}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/cursos/:slug/inscrever',
    chamar: (h, r) =>
      http()
        .post(`/api/public/cursos/${r.curso.slug}/inscrever`)
        .set(h)
        .send({ nome: 'Aluna', email: emailNovo('aluna'), telefone: '(11) 97777-1111', captcha: CAPTCHA_VALIDO }),
    // A sessão de outro tipo (a da equipe) vale como visitante (@SessaoOpcional)
    esperado: TODOS(201),
  },
  {
    rota: 'GET /api/public/inscricao/:codigo',
    chamar: (h, r) => http().get(`/api/public/inscricao/${r.inscricao.codigo}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/inscricao/:codigo/presenca',
    chamar: (h, r) =>
      http()
        .post(`/api/public/inscricao/${r.inscricao.codigo}/presenca`)
        .set(h)
        .send({ encontro_id: r.curso.encontros[0], vai: true, captcha: CAPTCHA_VALIDO }),
    esperado: TODOS(200),
  },
  // ---------- As vagas (25–34) ----------
  { rota: 'GET /api/vagas', chamar: (h) => http().get('/api/vagas').set(h), esperado: G_R_I(200, 200), lista: true },
  {
    rota: 'POST /api/vagas',
    chamar: (h) => http().post('/api/vagas').set(h).send({ titulo: 'Vaga da Matriz' }),
    esperado: G_R_I(201, 201),
  },
  {
    rota: 'PUT /api/vagas/:id',
    chamar: (h, r) => http().put(`/api/vagas/${r.vaga.id}`).set(h).send({ aberta: false }),
    esperado: G_R_I(),
  },
  {
    rota: 'DELETE /api/vagas/:id',
    chamar: (h, r) => http().delete(`/api/vagas/${r.vagaVazia.id}`).set(h),
    esperado: G_R_I(200, 200),
  },
  {
    rota: 'GET /api/vagas/:id/candidaturas',
    chamar: (h, r) => http().get(`/api/vagas/${r.vaga.id}/candidaturas`).set(h),
    esperado: G_R_I(),
  },
  {
    rota: 'PUT /api/candidaturas/:id',
    chamar: (h, r) => http().put(`/api/candidaturas/${r.candidatura.id}`).set(h).send({ status: 'triagem' }),
    esperado: G_R_I(),
  },
  { rota: 'GET /api/public/vagas', chamar: (h) => http().get('/api/public/vagas').set(h), esperado: TODOS(200) },
  {
    rota: 'GET /api/public/vagas/:slug',
    chamar: (h, r) => http().get(`/api/public/vagas/${r.vaga.slug}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/vagas/:slug/candidatar',
    chamar: (h, r) =>
      http()
        .post(`/api/public/vagas/${r.vaga.slug}/candidatar`)
        .set(h)
        .send({ nome: 'Candidata', email: emailNovo('cand'), telefone: '(11) 97777-2222', captcha: CAPTCHA_VALIDO }),
    esperado: TODOS(201),
  },
  {
    rota: 'GET /api/public/candidatura/:codigo',
    chamar: (h, r) => http().get(`/api/public/candidatura/${r.candidatura.codigo}`).set(h),
    esperado: TODOS(200),
  },
  // ---------- A Mari (35–38) ----------
  {
    rota: 'GET /api/public/mari/agenda',
    chamar: (h) => http().get('/api/public/mari/agenda').set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/mari/agendar',
    chamar: (h, r) =>
      http()
        .post('/api/public/mari/agendar')
        .set(h)
        .send({
          nome: 'Lead',
          email: emailNovo('lead'),
          whatsapp: '(11) 96666-0000',
          ...r.horario,
          captcha: CAPTCHA_VALIDO,
        }),
    esperado: TODOS(201),
  },
  { rota: 'GET /api/admin/demos', chamar: (h) => http().get('/api/admin/demos').set(h), esperado: SO_SA() },
  {
    rota: 'PUT /api/admin/demos/:id',
    chamar: (h, r) => http().put(`/api/admin/demos/${r.demo}`).set(h).send({ status: 'confirmada' }),
    esperado: SO_SA(),
  },
  // ---------- Os apresentadores (o `main`) ----------
  {
    rota: 'GET /api/public/apresentadores',
    chamar: (h) => http().get('/api/public/apresentadores').set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/public/apresentadores/:slug/agenda',
    chamar: (h, r) => http().get(`/api/public/apresentadores/${r.apresentador.slug}/agenda`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/apresentadores/:slug/agendar',
    chamar: (h, r) =>
      http()
        .post(`/api/public/apresentadores/${r.apresentador.slug}/agendar`)
        .set(h)
        .send({
          nome: 'Lead',
          email: emailNovo('lead'),
          whatsapp: '(11) 96666-0000',
          data: diaUtil(0).toISOString().slice(0, 10),
          hora: '10:00',
          captcha: CAPTCHA_VALIDO,
        }),
    esperado: TODOS(201),
  },
  {
    rota: 'GET /api/public/apresentador/:chave/painel',
    chamar: (h, r) => http().get(`/api/public/apresentador/${r.apresentador.chave}/painel`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/admin/apresentadores',
    chamar: (h) => http().get('/api/admin/apresentadores').set(h),
    esperado: SO_SA(),
  },
  {
    rota: 'POST /api/admin/apresentadores',
    chamar: (h) =>
      http()
        .post('/api/admin/apresentadores')
        .set(h)
        .send({ nome: 'Pessoa da Matriz', email: 'matriz@perfisio.com.br' }),
    esperado: SO_SA(201),
  },
  {
    rota: 'PUT /api/admin/apresentadores/:id',
    chamar: (h, r) => http().put(`/api/admin/apresentadores/${r.apresentador.id}`).set(h).send({ frase: 'Oi' }),
    esperado: SO_SA(),
  },
  {
    rota: 'DELETE /api/admin/apresentadores/:id',
    chamar: (h, r) => http().delete(`/api/admin/apresentadores/${r.apresentador.id}`).set(h),
    // Quem tem histórico (a conversa e a comissão dos registros) só se desativa
    esperado: SO_SA(409),
  },
  { rota: 'GET /api/admin/comissoes', chamar: (h) => http().get('/api/admin/comissoes').set(h), esperado: SO_SA() },
  {
    rota: 'PUT /api/admin/comissoes/:id',
    chamar: (h, r) => http().put(`/api/admin/comissoes/${r.comissao}`).set(h).send({ status: 'paga' }),
    esperado: SO_SA(),
  },
  // ---------- A conta (o pedido da P6 mantém as duas) ----------
  { rota: 'GET /api/conta/cursos', chamar: (h) => http().get('/api/conta/cursos').set(h), esperado: SO_CONTA },
  {
    rota: 'GET /api/conta/candidaturas',
    chamar: (h) => http().get('/api/conta/candidaturas').set(h),
    esperado: SO_CONTA,
  },
];

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[ClienteStripe, stripe]]);
  eq = await montarEquipe(app, banco.dono);
  // O superadmin fora da impersonação (a sessão de sempre, sem clínica)
  superadmin = { token: await sessaoDoBanco(banco.dono, eq.impersonacao.usuarioId) };
  await ligarPlanoCursos(banco.dono, eq.clinicaA);
  await ligarPlanoCursos(banco.dono, eq.clinicaB);
  await novoApresentador(app, banco.dono, { slug: 'mari' });
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  stripe.limpar();
});

describe('a matriz papel × ação da P6 (docs/desenho.md, 3.2)', () => {
  it('são as 38 rotas do desenho, as duas da conta e as 10 dos apresentadores', () => {
    expect(ROTAS).toHaveLength(50);
  });

  describe.each(ROTAS)('$rota', ({ chamar, esperado, lista }) => {
    it.each(ATORES)('%s', async (ator) => {
      const r = await registros();
      const resposta: Response = await chamar(cabecalhos(ator), r);
      expect({
        ator,
        status: resposta.status,
        corpo: resposta.status >= 400 ? resposta.body : undefined,
      }).toMatchObject({
        ator,
        status: esperado[ator],
      });
      if (esperado[ator] === 403) {
        expect(resposta.body.codigo).toMatch(/^(SEM_PERMISSAO|NAO_NA_IMPERSONACAO|sem_vinculo)$/);
      }
      if (esperado[ator] === 401) expect(resposta.body.codigo).toMatch(/^(NAO_AUTENTICADO|SESSAO_ENCERRADA)$/);
      // A outra clínica nunca vê nada da clínica A
      if (ator === 'outraClinica' && lista) {
        const corpo = JSON.stringify(resposta.body);
        for (const id of [eq.clinicaA, r.curso.id, r.inscricao.id, r.vaga.id, r.candidatura.id, r.pedido.id]) {
          expect(corpo).not.toContain(id);
        }
      }
    });
  });
});

/** A regra esperada de cada handler (o inventário): a mesma em qualquer caixa do caminho */
const REGRAS: Record<string, unknown> = {
  'LojaPublicaController.vitrine': { tipo: 'publico', escopoPublico: true },
  'LojaPublicaController.produto': { tipo: 'publico', escopoPublico: true },
  'LojaPublicaController.pedido': { tipo: 'publico', escopoPublico: false },
  'LojaController.resumo': { tipo: 'sessao-opcional', conta: 'staff' },
  'LojaController.criar': { tipo: 'sessao-opcional', conta: 'staff' },
  'LojaController.daClinica': { tipo: 'clinica', papeis: [] },
  'CursosController.listar': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'CursosController.criar': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'CursosController.alterar': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'CursosController.remover': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'CursosController.inscritos': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'InscricoesDoPainelController.mudar': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'EncontrosController.chamada': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'CursosPublicosController.listar': { tipo: 'publico', escopoPublico: true },
  'CursosPublicosController.curso': { tipo: 'publico', escopoPublico: true },
  'CursosPublicosController.inscrever': { tipo: 'sessao-opcional', conta: 'conta' },
  'InscricaoPublicaController.ler': { tipo: 'publico', escopoPublico: false },
  'InscricaoPublicaController.presenca': { tipo: 'publico', escopoPublico: false },
  'CursosDaContaController.cursos': { tipo: 'conta', verificada: false },
  'VagasController.listar': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'VagasController.criar': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'VagasController.alterar': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'VagasController.remover': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'VagasController.candidaturas': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'CandidaturasDoPainelController.mudar': { tipo: 'clinica', papeis: ['gestor', 'recepcao'] },
  'VagasPublicasController.listar': { tipo: 'publico', escopoPublico: true },
  'VagasPublicasController.vaga': { tipo: 'publico', escopoPublico: true },
  'VagasPublicasController.candidatar': { tipo: 'sessao-opcional', conta: 'conta' },
  'CandidaturaPublicaController.ler': { tipo: 'publico', escopoPublico: false },
  'CandidaturasDaContaController.candidaturasDaConta': { tipo: 'conta', verificada: false },
  'MariController.agenda': { tipo: 'publico', escopoPublico: true },
  'MariController.agendar': { tipo: 'publico', escopoPublico: true },
  'ApresentadoresPublicosController.listar': { tipo: 'publico', escopoPublico: true },
  'ApresentadoresPublicosController.agenda': { tipo: 'publico', escopoPublico: true },
  'ApresentadoresPublicosController.agendar': { tipo: 'publico', escopoPublico: true },
  'PainelDoApresentadorController.painel': { tipo: 'publico', escopoPublico: false },
};
for (const nome of [
  'AdminProdutosController.listar',
  'AdminProdutosController.criar',
  'AdminProdutosController.alterar',
  'AdminProdutosController.remover',
  'AdminPedidosController.listar',
  'AdminPedidosController.mudarStatus',
  'AdminDemosController.listar',
  'AdminDemosController.mudar',
  'AdminApresentadoresController.listar',
  'AdminApresentadoresController.criar',
  'AdminApresentadoresController.alterar',
  'AdminApresentadoresController.remover',
  'AdminComissoesController.listar',
  'AdminComissoesController.mudar',
]) {
  REGRAS[nome] = { tipo: 'plataforma' };
}

function controllerDe(nome: string): { prototype: Record<string, object> } | undefined {
  for (const modulo of app.get(ModulesContainer).values()) {
    for (const wrapper of modulo.controllers.values()) {
      const tipo = wrapper.metatype as { name: string; prototype: Record<string, object> } | undefined;
      if (tipo?.name === nome) return tipo;
    }
  }
  return undefined;
}

describe('o inventário da P6', () => {
  it('as 50 rotas com a regra do desenho; o painel dos cursos exige o add-on; todo Admin* é da plataforma', () => {
    expect(Object.keys(REGRAS)).toHaveLength(50);
    const inventario = new Map(inventarioDasRotas(app).map((r) => [r.nome, r.regra]));
    for (const [nome, regra] of Object.entries(REGRAS)) {
      expect({ nome, regra: inventario.get(nome) }).toEqual({ nome, regra });
    }
    for (const nome of ['CursosController', 'InscricoesDoPainelController', 'EncontrosController']) {
      expect({ nome, plano: Reflect.getMetadata(PLANO, controllerDe(nome) as object) }).toEqual({
        nome,
        plano: 'cursos',
      });
    }
    const doAdmin = inventarioDasRotas(app).filter((r) => r.nome.startsWith('Admin'));
    expect(doAdmin.every((r) => (r.regra as { tipo: string }).tipo === 'plataforma')).toBe(true);
  });
});

describe('a rota é a mesma em qualquer caixa, e a regra também (R0)', () => {
  it('o fisio em /API/CURSOS e /Api/Vagas, a recepção em /API/ADMIN/PRODUTOS e o gestor em /API/ADMIN/APRESENTADORES: 403', async () => {
    const r = await registros();
    expect((await http().get('/API/CURSOS').set(de(eq.fisio)).expect(403)).body.codigo).toBe('SEM_PERMISSAO');
    await http().post('/Api/Vagas').set(de(eq.fisio)).send({ titulo: 'Vaga Forjada' }).expect(403);
    await http().get('/API/ADMIN/PRODUTOS').set(de(eq.recepcao)).expect(403);
    await http()
      .post('/API/ADMIN/APRESENTADORES')
      .set(de(eq.gestor))
      .send({ nome: 'Forjado', email: 'f@x.com' })
      .expect(403);
    await http().put(`/API/ADMIN/PEDIDOS/${r.pedido.id}`).set(de(eq.impersonacao)).send({ status: 'pago' }).expect(403);
    await http().get('/API/CONTA/CURSOS').expect(401);
    // O público em caixa alta passa pelo mesmo handler, com o mesmo captcha
    const semCaptcha = await http()
      .post('/API/LOJA/PEDIDOS')
      .send({ ...PEDIDO, captcha: undefined, itens: [{ id: r.produto.id, qtd: 1 }] });
    expect(semCaptcha.status).toBe(422);
    expect(semCaptcha.body.codigo).toBe('CAPTCHA_INVALIDO');
    const forjada = await banco.dono.selectFrom('vagas').select('id').where('titulo', '=', 'Vaga Forjada').execute();
    expect(forjada).toEqual([]);
  });
});
