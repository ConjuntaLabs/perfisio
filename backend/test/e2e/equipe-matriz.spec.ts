import { randomUUID } from 'node:crypto';
import { ModulesContainer } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { SEM_IMPERSONACAO } from '../../src/infra/acesso/decoradores.js';
import { inventarioDasRotas } from '../../src/infra/acesso/inventario.js';
import type { Papel } from '../../src/infra/contexto/contexto.js';
import { configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { montarEquipe, type Equipe } from '../apoio/equipe.js';
import { cadastrar, comToken, type Cadastrado } from '../apoio/identidade.js';

// A matriz papel × ação da P2 (docs/desenho.md, 3.2 e 4, P2): cada uma das
// 31 rotas tem a regra do desenho declarada no handler, e o guard a aplica
// pelo HTTP: o papel fora da lista recebe 403, o anônimo 401 e quem não é
// da clínica do X-Clinica 403 sem_vinculo, antes de qualquer validação ou
// consulta (R0, R4).

type Metodo = 'get' | 'post' | 'put' | 'delete';
const TODOS: Papel[] = ['gestor', 'recepcao', 'fisio'];

interface Rota {
  nome: string;
  metodo: Metodo;
  caminho: string;
  /** null = rota pública; [] = qualquer papel; 'usuario' = a própria conta */
  papeis: Papel[] | 'usuario' | null;
  semImpersonacao?: boolean;
}

const ID = randomUUID();
const ROTAS: Rota[] = [
  { nome: 'ClinicaController.ler', metodo: 'get', caminho: '/api/clinica', papeis: [] },
  { nome: 'ClinicaController.alterar', metodo: 'put', caminho: '/api/clinica', papeis: ['gestor'] },
  { nome: 'ClinicaController.trocarLogo', metodo: 'post', caminho: '/api/clinica/logo', papeis: ['gestor'] },
  { nome: 'ClinicaController.removerLogo', metodo: 'delete', caminho: '/api/clinica/logo', papeis: ['gestor'] },
  { nome: 'LogoPublicoController.logo', metodo: 'get', caminho: `/api/public/clinica-logo/${ID}`, papeis: null },
  { nome: 'UsuariosController.listar', metodo: 'get', caminho: '/api/usuarios', papeis: ['gestor', 'recepcao'] },
  {
    nome: 'UsuariosController.criar',
    metodo: 'post',
    caminho: '/api/usuarios',
    papeis: ['gestor'],
    semImpersonacao: true,
  },
  { nome: 'FisiosController.listar', metodo: 'get', caminho: '/api/fisios', papeis: [] },
  { nome: 'FisiosController.criar', metodo: 'post', caminho: '/api/fisios', papeis: ['gestor'] },
  { nome: 'FisiosController.alterar', metodo: 'put', caminho: `/api/fisios/${ID}`, papeis: ['gestor'] },
  {
    nome: 'FisiosController.excluir',
    metodo: 'delete',
    caminho: `/api/fisios/${ID}`,
    papeis: ['gestor'],
    semImpersonacao: true,
  },
  {
    nome: 'FisiosController.definirAcesso',
    metodo: 'post',
    caminho: `/api/fisios/${ID}/acesso`,
    papeis: ['gestor'],
    semImpersonacao: true,
  },
  {
    nome: 'FisiosController.removerAcesso',
    metodo: 'delete',
    caminho: `/api/fisios/${ID}/acesso`,
    papeis: ['gestor'],
    semImpersonacao: true,
  },
  {
    nome: 'FisiosController.slugDisponivel',
    metodo: 'get',
    caminho: '/api/fisios/slug-disponivel?slug=abc',
    papeis: [],
  },
  {
    nome: 'FisiosController.trocarSlug',
    metodo: 'put',
    caminho: `/api/fisios/${ID}/slug`,
    papeis: ['gestor', 'fisio'],
  },
  { nome: 'FisiosController.trocarFoto', metodo: 'post', caminho: `/api/fisios/${ID}/foto`, papeis: ['gestor'] },
  { nome: 'FisiosController.removerFoto', metodo: 'delete', caminho: `/api/fisios/${ID}/foto`, papeis: ['gestor'] },
  {
    nome: 'FisiosController.galeria',
    metodo: 'get',
    caminho: `/api/fisios/${ID}/galeria`,
    papeis: ['gestor', 'recepcao'],
  },
  {
    nome: 'FisiosController.enviarParaGaleria',
    metodo: 'post',
    caminho: `/api/fisios/${ID}/galeria`,
    papeis: ['gestor'],
  },
  { nome: 'GaleriaController.apagar', metodo: 'delete', caminho: `/api/fisio-galeria/${ID}`, papeis: ['gestor'] },
  {
    nome: 'FotosPublicasController.fotoDoPerfil',
    metodo: 'get',
    caminho: `/api/public/fisio-foto/${ID}`,
    papeis: null,
  },
  {
    nome: 'FotosPublicasController.fotoDaGaleria',
    metodo: 'get',
    caminho: `/api/public/galeria-foto/${ID}`,
    papeis: null,
  },
  {
    nome: 'ConvitesDaClinicaController.listar',
    metodo: 'get',
    caminho: '/api/fisios/convites',
    papeis: ['gestor', 'recepcao'],
  },
  { nome: 'ConvitesDaClinicaController.convidar', metodo: 'post', caminho: '/api/fisios/convites', papeis: ['gestor'] },
  {
    nome: 'ConvitesDaClinicaController.cancelar',
    metodo: 'delete',
    caminho: `/api/fisios/convites/${ID}`,
    papeis: ['gestor'],
  },
  { nome: 'ConvitesParaMimController.listar', metodo: 'get', caminho: '/api/convites', papeis: 'usuario' },
  {
    nome: 'ConvitesParaMimController.responder',
    metodo: 'post',
    caminho: `/api/convites/${ID}/aceitar`,
    papeis: 'usuario',
    semImpersonacao: true,
  },
  { nome: 'DominioController.ler', metodo: 'get', caminho: '/api/dominio', papeis: ['gestor'] },
  {
    nome: 'DominioController.definir',
    metodo: 'put',
    caminho: '/api/dominio',
    papeis: ['gestor'],
    semImpersonacao: true,
  },
  {
    nome: 'DominioController.remover',
    metodo: 'delete',
    caminho: '/api/dominio',
    papeis: ['gestor'],
    semImpersonacao: true,
  },
  { nome: 'DominioController.verificar', metodo: 'post', caminho: '/api/dominio/verificar', papeis: ['gestor'] },
];

let banco: BancoDeTeste;
let app: NestExpressApplication;
let equipe: Equipe;
let outra: Cadastrado;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  equipe = await montarEquipe(app, 'Clínica Matriz');
  outra = await cadastrar(app, { clinica: 'Clínica Vizinha' });
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

const http = () => request(app.getHttpServer());

function regraEsperada(rota: Rota): unknown {
  if (rota.papeis === null) return { tipo: 'publico', escopoPublico: true };
  if (rota.papeis === 'usuario') return { tipo: 'usuario' };
  return { tipo: 'clinica', papeis: rota.papeis };
}

describe('o inventário da P2', () => {
  it('são 31 rotas, cada uma com a regra e a marca de impersonação do desenho (4, P2)', () => {
    const inventario = new Map(inventarioDasRotas(app).map((r) => [r.nome, r.regra]));
    expect(ROTAS).toHaveLength(31);
    for (const rota of ROTAS) {
      expect({ rota: rota.nome, regra: inventario.get(rota.nome) }).toEqual({
        rota: rota.nome,
        regra: regraEsperada(rota),
      });
    }
    // A marca @SemImpersonacao, lida do handler como o guard lê
    const controllers = new Map<string, Record<string, unknown>>();
    for (const modulo of app.get(ModulesContainer).values()) {
      for (const wrapper of modulo.controllers.values()) {
        const tipo = wrapper.metatype as { name: string; prototype: Record<string, unknown> } | undefined;
        if (tipo) controllers.set(tipo.name, tipo.prototype);
      }
    }
    for (const rota of ROTAS) {
      const [controller = '', metodo = ''] = rota.nome.split('.');
      const handler = controllers.get(controller)?.[metodo] as object;
      expect({ rota: rota.nome, sem: Reflect.getMetadata(SEM_IMPERSONACAO, handler) === true }).toEqual({
        rota: rota.nome,
        sem: rota.semImpersonacao === true,
      });
    }
  });
});

describe('o guard em cada rota da P2', () => {
  it('o papel fora da lista recebe 403 SEM_PERMISSAO, antes da validação e da consulta (também com o caminho em maiúsculas)', async () => {
    const tokens: Record<Papel, string> = {
      gestor: equipe.gestora.token,
      recepcao: equipe.recepcao.token,
      fisio: equipe.fisio.token,
    };
    const recusas: string[] = [];
    for (const rota of ROTAS) {
      if (!Array.isArray(rota.papeis) || rota.papeis.length === 0) continue;
      for (const papel of TODOS.filter((p) => !(rota.papeis as Papel[]).includes(p))) {
        for (const caminho of [rota.caminho, rota.caminho.replace('/api/', '/API/')]) {
          const r = await http()[rota.metodo](caminho).set(comToken(tokens[papel])).send({});
          if (r.status !== 403 || r.body.codigo !== 'SEM_PERMISSAO') recusas.push(`${papel} ${rota.nome} ${r.status}`);
        }
      }
    }
    expect(recusas).toEqual([]);
  });

  it('sem login, toda rota que não é pública responde 401', async () => {
    const abertas: string[] = [];
    for (const rota of ROTAS.filter((r) => r.papeis !== null)) {
      const r = await http()[rota.metodo](rota.caminho).send({});
      if (r.status !== 401) abertas.push(`${rota.nome} ${r.status}`);
    }
    expect(abertas).toEqual([]);
  });

  it('o gestor de outra clínica, com o X-Clinica desta, recebe 403 sem_vinculo em toda rota de clínica', async () => {
    const passaram: string[] = [];
    for (const rota of ROTAS.filter((r) => Array.isArray(r.papeis))) {
      const r = await http()[rota.metodo](rota.caminho).set(comToken(outra.token, equipe.clinicaId)).send({});
      if (r.status !== 403 || r.body.codigo !== 'sem_vinculo') passaram.push(`${rota.nome} ${r.status}`);
    }
    expect(passaram).toEqual([]);
  });
});
