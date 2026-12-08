import { randomUUID } from 'node:crypto';
import { Controller, Get } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { ComPlano, DaClinica, PLANO, SEM_IMPERSONACAO } from '../../src/infra/acesso/decoradores.js';
import { inventarioDasRotas } from '../../src/infra/acesso/inventario.js';
import type { Papel } from '../../src/infra/contexto/contexto.js';
import { ClienteStripe } from '../../src/modulos/stripe/cliente-stripe.js';
import { CAPTCHA_VALIDO, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { montarEquipe, type Equipe } from '../apoio/equipe.js';
import { cadastrar, comToken, criarUsuario, emailNovo, entrar, SENHA, type Cadastrado } from '../apoio/identidade.js';
import { StripeDeTeste } from '../apoio/stripe.js';

// A matriz papel × ação da P5 (docs/desenho.md, 3.2 e 4, P5): cada uma das
// 26 rotas com a regra declarada no handler, e o guard aplicando-a pelo HTTP
// antes de qualquer validação ou chamada à Stripe. A conta da clínica nunca
// chega a /api/admin/*, nem com o caminho em maiúsculas (R0, R14); a
// impersonação não chega ao admin nem mexe na assinatura; as rotas de posts
// que não tinham tela saíram (R28). E o @ComPlano, que a P6 usa nos cursos.

type Metodo = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Rota {
  nome: string;
  metodo: Metodo;
  caminho: string;
  /** null = @Publico; [] = qualquer papel; 'plataforma' = @DaPlataforma */
  papeis: Papel[] | 'plataforma' | null;
  semImpersonacao?: boolean;
}

const ID = randomUUID();
const ROTAS: Rota[] = [
  { nome: 'PlanosPublicosController.planos', metodo: 'get', caminho: '/api/public/planos', papeis: null },
  { nome: 'BillingController.ler', metodo: 'get', caminho: '/api/billing', papeis: ['gestor'] },
  ...(['checkout', 'portal', 'licencas', 'social', 'cursos', 'sincronizar'] as const).map((acao) => ({
    nome: `BillingController.${acao}`,
    metodo: 'post' as const,
    caminho: `/api/billing/${acao}`,
    papeis: ['gestor'] as Papel[],
    semImpersonacao: true,
  })),
  { nome: 'WebhookController.receber', metodo: 'post', caminho: '/api/stripe/webhook', papeis: null },
  { nome: 'AdminClinicasController.listar', metodo: 'get', caminho: '/api/admin/clinicas', papeis: 'plataforma' },
  { nome: 'AdminClinicasController.metricas', metodo: 'get', caminho: '/api/admin/metricas', papeis: 'plataforma' },
  { nome: 'AdminClinicasController.criar', metodo: 'post', caminho: '/api/admin/clinicas', papeis: 'plataforma' },
  {
    nome: 'AdminClinicasController.detalhe',
    metodo: 'get',
    caminho: `/api/admin/clinicas/${ID}`,
    papeis: 'plataforma',
  },
  {
    nome: 'AdminClinicasController.alterar',
    metodo: 'put',
    caminho: `/api/admin/clinicas/${ID}`,
    papeis: 'plataforma',
  },
  {
    nome: 'AdminClinicasController.mudarAtiva',
    metodo: 'patch',
    caminho: `/api/admin/clinicas/${ID}`,
    papeis: 'plataforma',
  },
  {
    nome: 'AdminClinicasController.excluir',
    metodo: 'delete',
    caminho: `/api/admin/clinicas/${ID}`,
    papeis: 'plataforma',
  },
  {
    nome: 'AdminClinicasController.restaurar',
    metodo: 'post',
    caminho: `/api/admin/clinicas/${ID}/restaurar`,
    papeis: 'plataforma',
  },
  {
    nome: 'AdminClinicasController.impersonar',
    metodo: 'post',
    caminho: `/api/admin/clinicas/${ID}/impersonar`,
    papeis: 'plataforma',
  },
  { nome: 'AdminFichasController.listar', metodo: 'get', caminho: '/api/admin/fisios', papeis: 'plataforma' },
  { nome: 'AdminFichasController.criar', metodo: 'post', caminho: '/api/admin/fisios', papeis: 'plataforma' },
  { nome: 'AdminFichasController.alterar', metodo: 'put', caminho: `/api/admin/fisios/${ID}`, papeis: 'plataforma' },
  { nome: 'AdminFichasController.excluir', metodo: 'delete', caminho: `/api/admin/fisios/${ID}`, papeis: 'plataforma' },
  {
    nome: 'AdminFichasController.restaurar',
    metodo: 'post',
    caminho: `/api/admin/fisios/${ID}/restaurar`,
    papeis: 'plataforma',
  },
  {
    nome: 'AdminFichasController.trocarSlug',
    metodo: 'put',
    caminho: `/api/admin/fisios/${ID}/slug`,
    papeis: 'plataforma',
  },
  { nome: 'AdminUsuariosController.criar', metodo: 'post', caminho: '/api/admin/usuarios', papeis: 'plataforma' },
  {
    nome: 'AdminUsuariosController.trocarSenha',
    metodo: 'put',
    caminho: `/api/admin/usuarios/${ID}/senha`,
    papeis: 'plataforma',
  },
];

const ADMIN = ROTAS.filter((r) => r.papeis === 'plataforma');
const DA_CLINICA = ROTAS.filter((r) => Array.isArray(r.papeis));

/** Uma rota de cursos, de teste: o @ComPlano que a P6 põe nas rotas dela */
@Controller('_p5')
class ControleDoPlano {
  @Get('cursos')
  @DaClinica()
  @ComPlano('cursos')
  cursos() {
    return { ok: true };
  }

  @Get('social')
  @DaClinica('gestor')
  @ComPlano('social')
  social() {
    return { ok: true };
  }
}

let banco: BancoDeTeste;
let app: NestExpressApplication;
let equipe: Equipe;
let outra: Cadastrado;
let superadmin: string;
let impersonacao: string;
let conta: string;
const stripe = new StripeDeTeste();
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [ControleDoPlano], [[ClienteStripe, stripe]]);
  equipe = await montarEquipe(app, 'Clínica Matriz P5');
  outra = await cadastrar(app, { clinica: 'Clínica Vizinha' });
  const admin = await criarUsuario(banco.dono, { superadmin: true });
  superadmin = await entrar(app, admin.email);
  const r = await http().post(`/api/admin/clinicas/${equipe.clinicaId}/impersonar`).set(comToken(superadmin));
  impersonacao = r.body.token as string;
  const paciente = await http()
    .post('/api/conta/registrar')
    .send({ nome: 'Paulo Paciente', email: emailNovo('paciente'), senha: SENHA, captcha: CAPTCHA_VALIDO });
  conta = paciente.body.token as string;
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  stripe.limpar();
});

function regraEsperada(rota: Rota): unknown {
  if (rota.papeis === null) return { tipo: 'publico', escopoPublico: false };
  if (rota.papeis === 'plataforma') return { tipo: 'plataforma' };
  return { tipo: 'clinica', papeis: rota.papeis };
}

function metadadoDoHandler(nome: string, chave: string): unknown {
  const [controller = '', metodo = ''] = nome.split('.');
  for (const modulo of app.get(ModulesContainer).values()) {
    for (const wrapper of modulo.controllers.values()) {
      const tipo = wrapper.metatype as { name: string; prototype: Record<string, object> } | undefined;
      if (tipo?.name === controller) return Reflect.getMetadata(chave, tipo.prototype[metodo] as object);
    }
  }
  return undefined;
}

const maiusculas = (caminho: string) => caminho.replace('/api/', '/API/').replace('/admin/', '/ADMIN/');

describe('o inventário da P5', () => {
  it('são 26 rotas, cada uma com a regra e a marca de impersonação do desenho (4, P5)', () => {
    expect(ROTAS).toHaveLength(26);
    const inventario = new Map(inventarioDasRotas(app).map((r) => [r.nome, r.regra]));
    for (const rota of ROTAS) {
      expect({ rota: rota.nome, regra: inventario.get(rota.nome) }).toEqual({
        rota: rota.nome,
        regra: regraEsperada(rota),
      });
      expect({ rota: rota.nome, sem: metadadoDoHandler(rota.nome, SEM_IMPERSONACAO) === true }).toEqual({
        rota: rota.nome,
        sem: rota.semImpersonacao === true,
      });
    }
    // Todo /api/admin/* de verdade é da plataforma (a P4 e a P6 acrescentam os delas com a mesma regra)
    const doAdmin = inventarioDasRotas(app).filter((r) => r.nome.startsWith('Admin'));
    expect(doAdmin.every((r) => (r.regra as { tipo: string }).tipo === 'plataforma')).toBe(true);
  });
});

describe('o guard em cada rota da P5', () => {
  it('a conta da clínica (gestor, recepção, fisio) nunca chega a /api/admin/*: 403 SEM_PERMISSAO, também em maiúsculas (R0, R14)', async () => {
    const tokens = [equipe.gestora.token, equipe.recepcao.token, equipe.fisio.token, outra.token];
    const passaram: string[] = [];
    for (const rota of ADMIN) {
      for (const token of tokens) {
        for (const caminho of [rota.caminho, maiusculas(rota.caminho)]) {
          const r = await http()[rota.metodo](caminho).set(comToken(token)).send({});
          if (r.status !== 403 || r.body.codigo !== 'SEM_PERMISSAO')
            passaram.push(`${rota.nome} ${caminho} ${r.status}`);
        }
      }
    }
    expect(passaram).toEqual([]);
  });

  it('a recepção e o fisio recebem 403 SEM_PERMISSAO na assinatura, antes de qualquer chamada à Stripe', async () => {
    const recusas: string[] = [];
    for (const rota of DA_CLINICA) {
      for (const token of [equipe.recepcao.token, equipe.fisio.token]) {
        for (const caminho of [rota.caminho, maiusculas(rota.caminho)]) {
          const r = await http()[rota.metodo](caminho).set(comToken(token)).send({});
          if (r.status !== 403 || r.body.codigo !== 'SEM_PERMISSAO') recusas.push(`${rota.nome} ${r.status}`);
        }
      }
    }
    expect(recusas).toEqual([]);
    expect(stripe.chamadas).toEqual([]);
  });

  it('sem login, e com a sessão de paciente, toda rota que não é pública responde 401', async () => {
    const abertas: string[] = [];
    for (const rota of ROTAS.filter((r) => r.papeis !== null)) {
      for (const cabecalhos of [{}, comToken(conta)]) {
        const r = await http()[rota.metodo](rota.caminho).set(cabecalhos).send({});
        if (r.status !== 401) abertas.push(`${rota.nome} ${r.status}`);
      }
    }
    expect(abertas).toEqual([]);
  });

  it('o superadmin fora da impersonação não tem clínica: 403 sem_vinculo na assinatura', async () => {
    const passaram: string[] = [];
    for (const rota of DA_CLINICA) {
      const r = await http()[rota.metodo](rota.caminho).set(comToken(superadmin)).send({});
      if (r.status !== 403 || r.body.codigo !== 'sem_vinculo') passaram.push(`${rota.nome} ${r.status}`);
    }
    expect(passaram).toEqual([]);
  });

  it('o gestor de outra clínica, com o X-Clinica desta, recebe 403 sem_vinculo', async () => {
    const passaram: string[] = [];
    for (const rota of DA_CLINICA) {
      const r = await http()[rota.metodo](rota.caminho).set(comToken(outra.token, equipe.clinicaId)).send({});
      if (r.status !== 403 || r.body.codigo !== 'sem_vinculo') passaram.push(`${rota.nome} ${r.status}`);
    }
    expect(passaram).toEqual([]);
  });

  it('a impersonação: 403 NAO_NA_IMPERSONACAO em /api/admin/* e nas escritas da assinatura; lê o painel', async () => {
    const passaram: string[] = [];
    for (const rota of [...ADMIN, ...DA_CLINICA.filter((r) => r.semImpersonacao)]) {
      const r = await http()[rota.metodo](rota.caminho).set(comToken(impersonacao)).send({});
      if (r.status !== 403 || r.body.codigo !== 'NAO_NA_IMPERSONACAO') passaram.push(`${rota.nome} ${r.status}`);
    }
    expect(passaram).toEqual([]);
    await http().get('/api/billing').set(comToken(impersonacao)).expect(200);
    expect(stripe.chamadas).toEqual([]);
  });
});

describe('as rotas sem tela saíram (R28)', () => {
  it('as 6 rotas de posts do blog dão 404, para o superadmin e para o anônimo', async () => {
    const mortas: Array<[Metodo, string]> = [
      ['get', '/api/admin/posts'],
      ['post', '/api/admin/posts'],
      ['put', `/api/admin/posts/${ID}`],
      ['delete', `/api/admin/posts/${ID}`],
      ['get', '/api/public/posts'],
      ['get', '/api/public/posts/um-post'],
    ];
    for (const [metodo, caminho] of mortas) {
      await http()[metodo](caminho).set(comToken(superadmin)).send({}).expect(404);
      await http()[metodo](caminho).send({}).expect(404);
    }
  });
});

describe('o add-on exigido pela rota (@ComPlano, para os cursos da P6)', () => {
  it('sem o plano: 403 sem_plano_cursos (o código que o front compara) e SEM_PLANO_SOCIAL; ligado pela plataforma, passa na hora', async () => {
    const semCursos = await http().get('/api/_p5/cursos').set(comToken(equipe.fisio.token)).expect(403);
    expect(semCursos.body.codigo).toBe('sem_plano_cursos');
    const semSocial = await http().get('/api/_p5/social').set(comToken(equipe.gestora.token)).expect(403);
    expect(semSocial.body.codigo).toBe('SEM_PLANO_SOCIAL');
    // O papel vem antes do plano: a recepção na rota só do gestor é 403 SEM_PERMISSAO
    const papel = await http().get('/api/_p5/social').set(comToken(equipe.recepcao.token)).expect(403);
    expect(papel.body.codigo).toBe('SEM_PERMISSAO');

    await http()
      .put(`/api/admin/clinicas/${equipe.clinicaId}`)
      .set(comToken(superadmin))
      .send({ plano_cursos: true, plano_social: true })
      .expect(200);
    await http().get('/api/_p5/cursos').set(comToken(equipe.fisio.token)).expect(200);
    await http().get('/api/_p5/social').set(comToken(equipe.gestora.token)).expect(200);
    // A impersonação vê os planos da clínica dela
    await http().get('/api/_p5/cursos').set(comToken(impersonacao)).expect(200);
    expect(metadadoDoHandler('ControleDoPlano.cursos', PLANO)).toBe('cursos');
  });
});
