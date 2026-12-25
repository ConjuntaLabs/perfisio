import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { type Response } from 'supertest';
import { configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import {
  de,
  montarEquipe,
  novaEvolucao,
  novaSessao,
  novoAnexo,
  novoPaciente,
  novoTratamento,
  pdf,
  type Equipe,
} from '../apoio/clinico.js';

// A matriz papel × ação da P3 (docs/desenho.md, 3.2), rota a rota: a gestão,
// a recepção, o fisio, o gestor de outra clínica, a conta de paciente, o
// anônimo e a impersonação do superadmin. Cada caso começa com os registros
// frescos de um paciente do fisio na clínica A, para que o "pode" responda
// pelo papel, e não pelo estado deixado por outro caso.

type Ator = 'gestor' | 'recepcao' | 'fisio' | 'outraClinica' | 'conta' | 'anonimo' | 'impersonacao';
const ATORES: Ator[] = ['gestor', 'recepcao', 'fisio', 'outraClinica', 'conta', 'anonimo', 'impersonacao'];

interface Registros {
  paciente: string;
  tratamento: string;
  sessao: string;
  evolucao: string;
  anexo: string;
}

interface Rota {
  rota: string;
  chamar: (cabecalhos: Record<string, string>, r: Registros) => request.Test;
  esperado: Record<Ator, number>;
  /** Lista: a outra clínica recebe 200, sem nenhum registro da clínica A */
  lista?: boolean;
}

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;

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
  }
}

/** Os registros de um paciente do fisio na clínica A, frescos para cada caso */
async function registros(): Promise<Registros> {
  const fisio = eq.fisio.fichaId as string;
  const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: fisio, nome: 'Paciente da Matriz' });
  const tratamento = await novoTratamento(banco.dono, eq.clinicaA, paciente, { fisioId: fisio });
  const sessao = await novaSessao(banco.dono, eq.clinicaA, {
    fisioId: fisio,
    pacienteId: paciente,
    tratamentoId: tratamento,
    data: '2027-02-10',
  });
  const evolucao = await novaEvolucao(banco.dono, eq.clinicaA, paciente, eq.fisio.usuarioId, {
    tratamentoId: tratamento,
  });
  const anexo = await novoAnexo(banco.dono, eq.clinicaA, paciente, eq.fisio.usuarioId);
  return { paciente, tratamento, sessao, evolucao, anexo: anexo.id };
}

const TODOS_200 = { gestor: 200, recepcao: 200, fisio: 200, impersonacao: 200 };
const FORA = { conta: 401, anonimo: 401 };

const ROTAS: Rota[] = [
  // ---------- pacientes ----------
  {
    rota: 'GET /api/pacientes',
    chamar: (h) => http().get('/api/pacientes').set(h),
    esperado: { ...TODOS_200, outraClinica: 200, ...FORA },
    lista: true,
  },
  {
    rota: 'POST /api/pacientes',
    chamar: (h) => http().post('/api/pacientes').set(h).send({ nome: 'Novo Paciente', fisio_id: eq.fisio.fichaId }),
    esperado: { ...TODOS_200, outraClinica: 422, ...FORA },
  },
  {
    rota: 'PUT /api/pacientes/:id',
    chamar: (h, r) => http().put(`/api/pacientes/${r.paciente}`).set(h).send({ obs: 'alterado' }),
    esperado: { ...TODOS_200, outraClinica: 404, ...FORA },
  },
  {
    rota: 'DELETE /api/pacientes/:id',
    chamar: (h, r) => http().delete(`/api/pacientes/${r.paciente}`).set(h),
    esperado: { gestor: 200, recepcao: 403, fisio: 403, impersonacao: 200, outraClinica: 404, ...FORA },
  },
  // ---------- agenda ----------
  {
    rota: 'GET /api/sessoes',
    chamar: (h) => http().get('/api/sessoes').query({ from: '2027-02-01', to: '2027-02-28' }).set(h),
    esperado: { ...TODOS_200, outraClinica: 200, ...FORA },
    lista: true,
  },
  {
    rota: 'POST /api/sessoes',
    chamar: (h, r) =>
      http()
        .post('/api/sessoes')
        .set(h)
        .send({ paciente_id: r.paciente, fisio_id: eq.fisio.fichaId, data: '2027-02-11', hora: '10:00' }),
    esperado: { ...TODOS_200, outraClinica: 422, ...FORA },
  },
  {
    rota: 'PUT /api/sessoes/:id',
    chamar: (h, r) => http().put(`/api/sessoes/${r.sessao}`).set(h).send({ hora: '11:00' }),
    esperado: { gestor: 200, recepcao: 200, fisio: 403, impersonacao: 200, outraClinica: 404, ...FORA },
  },
  {
    rota: 'DELETE /api/sessoes/:id',
    chamar: (h, r) => http().delete(`/api/sessoes/${r.sessao}`).set(h),
    esperado: { gestor: 200, recepcao: 200, fisio: 403, impersonacao: 200, outraClinica: 404, ...FORA },
  },
  {
    rota: 'GET /api/sessoes/ocupadas',
    chamar: (h) => http().get('/api/sessoes/ocupadas').query({ from: '2027-02-01', to: '2027-02-28' }).set(h),
    esperado: { ...TODOS_200, outraClinica: 200, ...FORA },
  },
  {
    rota: 'PATCH /api/sessoes/:id/status',
    chamar: (h, r) => http().patch(`/api/sessoes/${r.sessao}/status`).set(h).send({ status: 'realizada' }),
    esperado: { gestor: 200, recepcao: 200, fisio: 403, impersonacao: 200, outraClinica: 404, ...FORA },
  },
  // ---------- tratamentos ----------
  {
    rota: 'GET /api/tratamentos',
    chamar: (h, r) => http().get('/api/tratamentos').query({ paciente_id: r.paciente }).set(h),
    esperado: { ...TODOS_200, outraClinica: 200, ...FORA },
    lista: true,
  },
  {
    rota: 'POST /api/tratamentos',
    chamar: (h, r) => http().post('/api/tratamentos').set(h).send({ paciente_id: r.paciente, titulo: 'Joelho D' }),
    esperado: { gestor: 200, recepcao: 403, fisio: 200, impersonacao: 403, outraClinica: 404, ...FORA },
  },
  {
    rota: 'PUT /api/tratamentos/:id',
    chamar: (h, r) => http().put(`/api/tratamentos/${r.tratamento}`).set(h).send({ titulo: 'Joelho E' }),
    esperado: { gestor: 200, recepcao: 403, fisio: 200, impersonacao: 403, outraClinica: 404, ...FORA },
  },
  {
    rota: 'DELETE /api/tratamentos/:id',
    chamar: (h, r) => http().delete(`/api/tratamentos/${r.tratamento}`).set(h),
    esperado: { gestor: 200, recepcao: 403, fisio: 403, impersonacao: 403, outraClinica: 404, ...FORA },
  },
  // ---------- evoluções ----------
  {
    rota: 'GET /api/evolucoes',
    chamar: (h, r) => http().get('/api/evolucoes').query({ paciente_id: r.paciente }).set(h),
    esperado: { gestor: 200, recepcao: 403, fisio: 200, impersonacao: 403, outraClinica: 200, ...FORA },
    lista: true,
  },
  {
    rota: 'POST /api/evolucoes',
    chamar: (h, r) => http().post('/api/evolucoes').set(h).send({ paciente_id: r.paciente, s: 'Evoluiu bem' }),
    esperado: { gestor: 200, recepcao: 403, fisio: 200, impersonacao: 403, outraClinica: 404, ...FORA },
  },
  {
    rota: 'PUT /api/evolucoes/:id',
    chamar: (h, r) => http().put(`/api/evolucoes/${r.evolucao}`).set(h).send({ s: 'Corrigido' }),
    esperado: { gestor: 200, recepcao: 403, fisio: 200, impersonacao: 403, outraClinica: 404, ...FORA },
  },
  {
    rota: 'DELETE /api/evolucoes/:id',
    chamar: (h, r) => http().delete(`/api/evolucoes/${r.evolucao}`).set(h),
    esperado: { gestor: 200, recepcao: 403, fisio: 200, impersonacao: 403, outraClinica: 404, ...FORA },
  },
  // ---------- anexos ----------
  {
    rota: 'GET /api/anexos',
    chamar: (h, r) => http().get('/api/anexos').query({ paciente_id: r.paciente }).set(h),
    esperado: { gestor: 200, recepcao: 403, fisio: 200, impersonacao: 403, outraClinica: 404, ...FORA },
  },
  {
    rota: 'POST /api/anexos',
    chamar: (h, r) =>
      http()
        .post('/api/anexos')
        .set(h)
        .send({ paciente_id: r.paciente, nome: 'exame.pdf', mime: 'application/pdf', dados: pdf().toString('base64') }),
    esperado: { gestor: 200, recepcao: 403, fisio: 200, impersonacao: 403, outraClinica: 404, ...FORA },
  },
  {
    rota: 'GET /api/anexos/:id/arquivo',
    chamar: (h, r) => http().get(`/api/anexos/${r.anexo}/arquivo`).set(h),
    esperado: { gestor: 302, recepcao: 403, fisio: 302, impersonacao: 403, outraClinica: 404, ...FORA },
  },
  {
    rota: 'DELETE /api/anexos/:id',
    chamar: (h, r) => http().delete(`/api/anexos/${r.anexo}`).set(h),
    esperado: { gestor: 200, recepcao: 403, fisio: 200, impersonacao: 403, outraClinica: 404, ...FORA },
  },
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

beforeEach(() => zerarLimites(app));

describe('a matriz papel × ação da P3 (docs/desenho.md, 3.2)', () => {
  it('são as 22 rotas da P3 (4, P3)', () => {
    expect(ROTAS).toHaveLength(22);
  });

  describe.each(ROTAS)('$rota', ({ chamar, esperado, lista }) => {
    it.each(ATORES)('%s', async (ator) => {
      const r = await registros();
      const resposta: Response = await chamar(cabecalhos(ator), r);
      expect({ ator, status: resposta.status }).toEqual({ ator, status: esperado[ator] });
      if (esperado[ator] === 403) expect(resposta.body.codigo).toMatch(/^(SEM_PERMISSAO|NAO_NA_IMPERSONACAO)$/);
      if (esperado[ator] === 401) expect(resposta.body.codigo).toMatch(/^(NAO_AUTENTICADO|SESSAO_ENCERRADA)$/);
      // A outra clínica nunca vê nada da clínica A
      if (ator === 'outraClinica' && lista) {
        expect(JSON.stringify(resposta.body)).not.toContain(eq.clinicaA);
        expect(JSON.stringify(resposta.body)).not.toContain(r.paciente);
      }
    });
  });
});

describe('a rota é a mesma em qualquer caixa, e a regra também (R0)', () => {
  it('o fisio em DELETE /API/PACIENTES/:id e a recepção em GET /API/Evolucoes recebem 403', async () => {
    const r = await registros();
    await http().delete(`/API/PACIENTES/${r.paciente}`).set(de(eq.fisio)).expect(403);
    await http().get('/API/Evolucoes').query({ paciente_id: r.paciente }).set(de(eq.recepcao)).expect(403);
    await http().patch(`/Api/Sessoes/${r.sessao}/STATUS`).set(de(eq.fisio)).send({ status: 'realizada' }).expect(403);
    const paciente = await banco.dono
      .selectFrom('pacientes')
      .select('excluido_em')
      .where('id', '=', r.paciente)
      .executeTakeFirstOrThrow();
    expect(paciente.excluido_em).toBeNull();
  });
});
