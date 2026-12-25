import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { type Response } from 'supertest';
import { inventarioDasRotas } from '../../src/infra/acesso/inventario.js';
import { CAPTCHA_VALIDO, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, novaSessao, type Equipe } from '../apoio/clinico.js';
import { emailNovo, sessaoDoBanco } from '../apoio/identidade.js';
import { codigoDeTeste, novoApresentador, unico } from '../apoio/p6.js';
import { contaDePaciente, daquiA, opcoesDaClinica, perfilPublico, type ContaDePaciente } from '../apoio/p7.js';

// A matriz papel × ação da P7 (docs/desenho.md, 3.2: "Avaliações",
// "Agendamento online" e o público) e do diretório do `main`, rota a rota:
// a gestão, a recepção, o fisio, o gestor de outra clínica, a conta de
// paciente verificada e a sem verificação, o anônimo, a impersonação do
// superadmin e o superadmin fora dela. Cada caso começa com registros frescos
// (a reserva, a ficha do diretório). E o inventário: cada rota com a regra no
// handler, e a mesma regra em qualquer caixa do caminho (R0).

type Ator =
  | 'gestor'
  | 'recepcao'
  | 'fisio'
  | 'outraClinica'
  | 'conta'
  | 'contaSemVerificar'
  | 'anonimo'
  | 'impersonacao'
  | 'superadmin';
const ATORES: Ator[] = [
  'gestor',
  'recepcao',
  'fisio',
  'outraClinica',
  'conta',
  'contaSemVerificar',
  'anonimo',
  'impersonacao',
  'superadmin',
];

interface Registros {
  reserva: { codigo: string; sessao: string };
  ficha: { id: string; slug: string };
  claim: string;
  hora: string;
}

interface Rota {
  rota: string;
  chamar: (cabecalhos: Record<string, string>, r: Registros) => request.Test;
  esperado: Record<Ator, number>;
}

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;
let conta: ContaDePaciente;
let superadmin: { token: string };
let perfil: { id: string; slug: string };
let slugDaClinica: string;
let apresentador: string;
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
      return de(conta);
    case 'contaSemVerificar':
      return de(eq.conta);
    case 'anonimo':
      return de(null);
    case 'impersonacao':
      return de(eq.impersonacao);
    case 'superadmin':
      return de(superadmin);
  }
}

// Um horário livre por caso (o agendamento de cada ator não choca com o do outro)
let proximo = 0;
function horarioLivre(): string {
  const n = proximo++;
  return `${String(6 + (n % 16)).padStart(2, '0')}:00`;
}

/** Os registros frescos de cada caso: a reserva com uma sessão, a ficha do diretório com um pedido de claim */
async function registros(): Promise<Registros> {
  const d = banco.dono;
  const { codigo, hash, cifrado } = codigoDeTeste(app, 'PF');
  const paciente = await d
    .insertInto('pacientes')
    .values({ clinica_id: eq.clinicaA, nome: 'Paciente do Site', conta_id: conta.id })
    .returning('id')
    .executeTakeFirstOrThrow();
  const reservaId = randomUUID();
  await d
    .insertInto('reservas')
    .values({
      id: reservaId,
      clinica_id: eq.clinicaA,
      conta_id: conta.id,
      paciente_id: paciente.id,
      fisio_id: perfil.id,
      codigo_hash: hash,
      codigo_cifrado: cifrado,
    })
    .execute();
  const sessao = await novaSessao(d, eq.clinicaA, {
    fisioId: perfil.id,
    pacienteId: paciente.id,
    data: daquiA(200),
    hora: '06:00',
  });
  await d.updateTable('agendamentos').set({ origem: 'site', reserva_id: reservaId }).where('id', '=', sessao).execute();
  const slug = unico('ficha');
  const ficha = await d
    .insertInto('clinicas_mapa')
    .values({
      place_id: `ChIJ_${slug.replace(/-/g, '_')}`,
      slug,
      nome: 'Ficha da Matriz',
      cidade: 'Recife/PE',
      uf: 'PE',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const claim = codigoDeTeste(app, 'CLI');
  await d
    .insertInto('clinicas_mapa_claims')
    .values({
      clinica_mapa_id: ficha.id,
      codigo_hash: claim.hash,
      codigo_cifrado: claim.cifrado,
      nome: 'Quem Pediu',
      email: 'pediu@x.com.br',
      telefone: '(81) 99999-0000',
    })
    .execute();
  return { reserva: { codigo, sessao }, ficha: { id: ficha.id, slug }, claim: claim.codigo, hora: horarioLivre() };
}

const TODOS = (status: number): Record<Ator, number> => ({
  gestor: status,
  recepcao: status,
  fisio: status,
  outraClinica: status,
  conta: status,
  contaSemVerificar: status,
  anonimo: status,
  impersonacao: status,
  superadmin: status,
});
/** Só a sessão da conta de paciente (a da equipe, de outro tipo, é 401) */
const SO_CONTA = (status = 200): Record<Ator, number> => ({ ...TODOS(401), conta: status, contaSemVerificar: status });
/** A conta com o e-mail verificado (R23); a sem verificação, 403 EMAIL_NAO_VERIFICADO */
const CONTA_VERIFICADA = (status = 200): Record<Ator, number> => ({ ...SO_CONTA(status), contaSemVerificar: 403 });
const SO_SA = (status = 200): Record<Ator, number> => ({
  gestor: 403,
  recepcao: 403,
  fisio: 403,
  outraClinica: 403,
  impersonacao: 403,
  superadmin: status,
  conta: 401,
  contaSemVerificar: 401,
  anonimo: 401,
});

const seo = (caminho: string): Rota => ({
  rota: `GET /api/public/seo/${caminho}`,
  chamar: (h) =>
    http()
      .get(`/api/public/seo/${caminho.replace(':slug', perfil.slug)}`)
      .set(h),
  esperado: TODOS(200),
});

const ROTAS: Rota[] = [
  // ---------- O diretório e os perfis (1–6) ----------
  { rota: 'GET /api/public/config', chamar: (h) => http().get('/api/public/config').set(h), esperado: TODOS(200) },
  { rota: 'GET /api/public/cidades', chamar: (h) => http().get('/api/public/cidades').set(h), esperado: TODOS(200) },
  {
    rota: 'GET /api/public/profissionais',
    chamar: (h) => http().get('/api/public/profissionais').set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/public/profissionais/:id',
    chamar: (h) => http().get(`/api/public/profissionais/${perfil.slug}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/public/clinicas/:id',
    chamar: (h) => http().get(`/api/public/clinicas/${eq.clinicaA}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/public/clinica-do-host',
    chamar: (h) => http().get('/api/public/clinica-do-host').set(h).set('X-Forwarded-Host', 'matriz.com.br'),
    esperado: TODOS(200),
  },
  // ---------- O agendamento online e a reserva (7–11) ----------
  {
    rota: 'GET /api/public/agenda/:fisioId',
    chamar: (h) =>
      http()
        .get(`/api/public/agenda/${perfil.slug}?from=${daquiA(1)}&to=${daquiA(30)}`)
        .set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/agendar',
    chamar: (h, r) =>
      http()
        .post('/api/public/agendar')
        .set(h)
        .send({ fisio_id: perfil.slug, data: daquiA(100), hora: r.hora }),
    esperado: CONTA_VERIFICADA(200),
  },
  {
    rota: 'GET /api/public/reserva/:codigo',
    chamar: (h, r) => http().get(`/api/public/reserva/${r.reserva.codigo}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/reserva/:codigo/remarcar',
    chamar: (h, r) =>
      http()
        .post(`/api/public/reserva/${r.reserva.codigo}/remarcar`)
        .set(h)
        .send({ sessao_id: r.reserva.sessao, data: daquiA(201), hora: r.hora, captcha: CAPTCHA_VALIDO }),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/reserva/:codigo/cancelar',
    chamar: (h, r) =>
      http()
        .post(`/api/public/reserva/${r.reserva.codigo}/cancelar`)
        .set(h)
        .send({ sessao_id: r.reserva.sessao, captcha: CAPTCHA_VALIDO }),
    esperado: TODOS(200),
  },
  // ---------- Os contatos do site (12 e 13) ----------
  {
    rota: 'POST /api/public/leads-profissional',
    chamar: (h) =>
      http()
        .post('/api/public/leads-profissional')
        .set(h)
        .send({ fisio_id: perfil.slug, nome: 'Contato', captcha: CAPTCHA_VALIDO }),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/leads',
    chamar: (h) =>
      http()
        .post('/api/public/leads')
        .set(h)
        .send({ clinica_id: eq.clinicaA, nome: 'Contato', captcha: CAPTCHA_VALIDO }),
    esperado: TODOS(200),
  },
  // ---------- As avaliações (14–17) ----------
  {
    rota: 'GET /api/public/avaliacoes/:fisio',
    chamar: (h) => http().get(`/api/public/avaliacoes/${perfil.slug}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/avaliacoes/:fisio/minha',
    chamar: (h) => http().get(`/api/avaliacoes/${perfil.slug}/minha`).set(h),
    esperado: SO_CONTA(200),
  },
  {
    rota: 'POST /api/avaliacoes',
    chamar: (h) => http().post('/api/avaliacoes').set(h).send({ fisio: perfil.slug, nota: 5 }),
    esperado: CONTA_VERIFICADA(200),
  },
  {
    rota: 'DELETE /api/avaliacoes/:fisio',
    chamar: (h) => http().delete(`/api/avaliacoes/${perfil.slug}`).set(h),
    esperado: SO_CONTA(200),
  },
  // ---------- O QR code (18 e 19) ----------
  {
    rota: 'GET /api/public/qrcode/:slug.svg',
    chamar: (h) => http().get(`/api/public/qrcode/${perfil.slug}.svg`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/public/qrcode-clinica/:slug.svg',
    chamar: (h) => http().get(`/api/public/qrcode-clinica/${eq.clinicaA}.svg`).set(h),
    esperado: TODOS(200),
  },
  // ---------- O SEO (20–29, e o apresentador do `main`) ----------
  seo('perfil/:slug'),
  seo('curto/:slug'),
  {
    rota: 'GET /api/public/seo/clinica/:slug',
    chamar: (h) => http().get(`/api/public/seo/clinica/${slugDaClinica}`).set(h),
    esperado: TODOS(200),
  },
  seo('cidade/sao-paulo-sp'),
  {
    rota: 'GET /api/public/seo/curso/:slug',
    chamar: (h) => http().get('/api/public/seo/curso/nao-existe').set(h),
    esperado: TODOS(404),
  },
  {
    rota: 'GET /api/public/seo/vaga/:slug',
    chamar: (h) => http().get('/api/public/seo/vaga/nao-existe').set(h),
    esperado: TODOS(404),
  },
  {
    rota: 'GET /api/public/seo/produto/:slug',
    chamar: (h) => http().get('/api/public/seo/produto/nao-existe').set(h),
    esperado: TODOS(404),
  },
  seo('geral'),
  {
    rota: 'GET /api/public/seo/apresentador/:slug',
    chamar: (h) => http().get(`/api/public/seo/apresentador/${apresentador}`).set(h),
    esperado: TODOS(200),
  },
  seo('sitemap'),
  seo('host?host=matriz.com.br'),
  // ---------- O diretório de clínicas (o `main`) ----------
  {
    rota: 'GET /api/public/clinicas-mapa',
    chamar: (h) => http().get('/api/public/clinicas-mapa').set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/public/clinicas-mapa/filtros',
    chamar: (h) => http().get('/api/public/clinicas-mapa/filtros?uf=PE').set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/public/clinicas-mapa/:slug',
    chamar: (h, r) => http().get(`/api/public/clinicas-mapa/${r.ficha.slug}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'POST /api/public/clinicas-mapa/:slug/claim',
    chamar: (h, r) =>
      http()
        .post(`/api/public/clinicas-mapa/${r.ficha.slug}/claim`)
        .set(h)
        .send({ nome: 'Dona', email: emailNovo('dona'), telefone: '(81) 98888-0000', captcha: CAPTCHA_VALIDO }),
    esperado: TODOS(201),
  },
  {
    rota: 'GET /api/public/claim/:codigo',
    chamar: (h, r) => http().get(`/api/public/claim/${r.claim}`).set(h),
    esperado: TODOS(200),
  },
  seo('clinicas'),
  {
    rota: 'GET /api/public/seo/clinica-mapa/:slug',
    chamar: (h, r) => http().get(`/api/public/seo/clinica-mapa/${r.ficha.slug}`).set(h),
    esperado: TODOS(200),
  },
  {
    rota: 'GET /api/admin/clinicas-mapa',
    chamar: (h) => http().get('/api/admin/clinicas-mapa').set(h),
    esperado: SO_SA(),
  },
  {
    rota: 'PUT /api/admin/clinicas-mapa/:id',
    chamar: (h, r) => http().put(`/api/admin/clinicas-mapa/${r.ficha.id}`).set(h).send({ status: 'oculta' }),
    esperado: SO_SA(),
  },
  { rota: 'GET /api/admin/crm', chamar: (h) => http().get('/api/admin/crm').set(h), esperado: SO_SA() },
  {
    rota: 'PUT /api/admin/crm/:id',
    chamar: (h, r) => http().put(`/api/admin/crm/${r.ficha.id}`).set(h).send({ funil: 'proposta', obs: 'Anotação' }),
    esperado: SO_SA(),
  },
];

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
  conta = await contaDePaciente(app, banco.dono);
  superadmin = { token: await sessaoDoBanco(banco.dono, eq.impersonacao.usuarioId) };
  perfil = await perfilPublico(banco.dono, eq.clinicaA, { fichaId: eq.fisio.fichaId as string });
  await opcoesDaClinica(banco.dono, eq.clinicaA, { visivel: true });
  await banco.dono
    .updateTable('clinicas')
    .set({ dominio: 'matriz.com.br', dominio_status: 'ativo' })
    .where('id', '=', eq.clinicaA)
    .execute();
  slugDaClinica = (
    await banco.dono.selectFrom('clinicas').select('slug').where('id', '=', eq.clinicaA).executeTakeFirstOrThrow()
  ).slug as string;
  apresentador = (await novoApresentador(app, banco.dono)).slug;
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

describe('a matriz papel × ação da P7 e do diretório (docs/desenho.md, 3.2)', () => {
  it('são as 29 rotas do desenho, a do apresentador e as 11 do diretório do `main`', () => {
    expect(ROTAS).toHaveLength(41);
  });

  describe.each(ROTAS)('$rota', ({ chamar, esperado }) => {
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
        expect(resposta.body.codigo).toMatch(/^(SEM_PERMISSAO|NAO_NA_IMPERSONACAO|sem_vinculo|EMAIL_NAO_VERIFICADO)$/);
      }
      if (esperado[ator] === 401) expect(resposta.body.codigo).toMatch(/^(NAO_AUTENTICADO|SESSAO_ENCERRADA)$/);
    });
  });
});

/** A regra esperada de cada handler (o inventário): a mesma em qualquer caixa do caminho */
const PUBLICO = { tipo: 'publico', escopoPublico: false };
const DO_PUBLICO = { tipo: 'publico', escopoPublico: true };
const REGRAS: Record<string, unknown> = {
  'DiretorioPublicoController.configuracao': PUBLICO,
  'DiretorioPublicoController.cidades': DO_PUBLICO,
  'DiretorioPublicoController.profissionais': DO_PUBLICO,
  'DiretorioPublicoController.perfil': DO_PUBLICO,
  'DiretorioPublicoController.clinica': DO_PUBLICO,
  'DiretorioPublicoController.clinicaDoHost': DO_PUBLICO,
  'QrCodesController.doPerfil': DO_PUBLICO,
  'QrCodesController.daClinica': DO_PUBLICO,
  'AgendamentoPublicoController.agenda': DO_PUBLICO,
  'AgendamentoPublicoController.agendar': { tipo: 'conta', verificada: true },
  'AgendamentoPublicoController.reserva': PUBLICO,
  'AgendamentoPublicoController.remarcar': PUBLICO,
  'AgendamentoPublicoController.cancelar': PUBLICO,
  'LeadsPublicosController.doProfissional': DO_PUBLICO,
  'LeadsPublicosController.daClinica': DO_PUBLICO,
  'AvaliacoesPublicasController.listar': DO_PUBLICO,
  'AvaliacoesDaContaController.minha': { tipo: 'conta', verificada: false },
  'AvaliacoesDaContaController.gravar': { tipo: 'conta', verificada: true },
  'AvaliacoesDaContaController.apagar': { tipo: 'conta', verificada: false },
  'SeoController.perfil': DO_PUBLICO,
  'SeoController.curto': DO_PUBLICO,
  'SeoController.clinica': DO_PUBLICO,
  'SeoController.cidade': DO_PUBLICO,
  'SeoController.curso': DO_PUBLICO,
  'SeoController.vaga': DO_PUBLICO,
  'SeoController.produto': DO_PUBLICO,
  'SeoController.geral': PUBLICO,
  'SeoController.apresentador': DO_PUBLICO,
  'SeoController.sitemap': DO_PUBLICO,
  'SeoController.host': DO_PUBLICO,
  'ClinicasMapaPublicoController.quadro': DO_PUBLICO,
  'ClinicasMapaPublicoController.filtros': DO_PUBLICO,
  'ClinicasMapaPublicoController.ficha': DO_PUBLICO,
  'ClinicasMapaPublicoController.claim': DO_PUBLICO,
  'ClaimPublicoController.ler': PUBLICO,
  'SeoDoDiretorioController.quadro': PUBLICO,
  'SeoDoDiretorioController.ficha': DO_PUBLICO,
  'AdminClinicasMapaController.listar': { tipo: 'plataforma' },
  'AdminClinicasMapaController.mudar': { tipo: 'plataforma' },
  'AdminCrmController.listar': { tipo: 'plataforma' },
  'AdminCrmController.mudar': { tipo: 'plataforma' },
};

describe('o inventário da P7', () => {
  it('as 41 rotas com a regra do desenho; todo Admin* é da plataforma', () => {
    expect(Object.keys(REGRAS)).toHaveLength(41);
    const inventario = new Map(inventarioDasRotas(app).map((r) => [r.nome, r.regra]));
    for (const [nome, regra] of Object.entries(REGRAS)) {
      expect({ nome, regra: inventario.get(nome) }).toEqual({ nome, regra });
    }
    const doAdmin = inventarioDasRotas(app).filter((r) => r.nome.startsWith('Admin'));
    expect(doAdmin.every((r) => (r.regra as { tipo: string }).tipo === 'plataforma')).toBe(true);
  });
});

describe('a rota é a mesma em qualquer caixa, e a regra também (R0)', () => {
  it('/API/ADMIN/CRM e /Api/Admin/Clinicas-Mapa: 403 para a equipe e 401 para a conta; /API/PUBLIC/AGENDAR com a conta sem verificação: 403; o público em caixa alta, com o mesmo captcha', async () => {
    const r = await registros();
    expect((await http().get('/API/ADMIN/CRM').set(de(eq.gestor)).expect(403)).body.codigo).toBe('SEM_PERMISSAO');
    await http()
      .put(`/Api/Admin/Clinicas-Mapa/${r.ficha.id}`)
      .set(de(eq.recepcao))
      .send({ status: 'oculta' })
      .expect(403);
    await http().put(`/API/ADMIN/CRM/${r.ficha.id}`).set(de(eq.impersonacao)).send({ funil: 'cliente' }).expect(403);
    await http().get('/API/ADMIN/CLINICAS-MAPA').set(de(conta)).expect(401);
    const semVerificar = await http()
      .post('/API/PUBLIC/AGENDAR')
      .set(de(eq.conta))
      .send({ fisio_id: perfil.slug, data: daquiA(100), hora: '07:00' })
      .expect(403);
    expect(semVerificar.body.codigo).toBe('EMAIL_NAO_VERIFICADO');
    await http().post('/API/AVALIACOES').set(de(eq.gestor)).send({ fisio: perfil.slug, nota: 5 }).expect(401);
    const semCaptcha = await http()
      .post('/API/PUBLIC/LEADS')
      .send({ clinica_id: eq.clinicaA, nome: 'Sem Captcha' })
      .expect(422);
    expect(semCaptcha.body.codigo).toBe('CAPTCHA_INVALIDO');
    const claimSemCaptcha = await http()
      .post(`/API/PUBLIC/CLINICAS-MAPA/${r.ficha.slug}/CLAIM`)
      .send({ nome: 'Dona', email: 'dona@x.com.br', telefone: '(81) 98888-0000' })
      .expect(422);
    expect(claimSemCaptcha.body.codigo).toBe('CAPTCHA_INVALIDO');
    const funil = await banco.dono
      .selectFrom('clinicas_mapa as m')
      .leftJoin('clinicas_mapa_funil as f', 'f.clinica_mapa_id', 'm.id')
      .select(['m.status', 'f.funil'])
      .where('m.id', '=', r.ficha.id)
      .executeTakeFirstOrThrow();
    expect(funil).toEqual({ status: 'nova', funil: null });
  });
});
