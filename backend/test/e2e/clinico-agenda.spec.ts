import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import {
  de,
  montarEquipe,
  novaEvolucao,
  novaSessao,
  novoPaciente,
  novoTratamento,
  type Equipe,
} from '../apoio/clinico.js';
import { comToken, criarUsuario, entrar, vincular } from '../apoio/identidade.js';

// /api/sessoes, a agenda (docs/desenho.md, 4, P3, rotas 5–10), com os campos
// que app/agenda.html, app/dashboard.html e app/prontuarios.html leem: o
// choque com as outras clínicas da pessoa, as ocupadas, a recorrência feita
// pelo navegador e o saldo do pacote (R6, R15, R16).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;
/** A pessoa que atende nas duas clínicas: fisio na A, gestora na B (o papel é do vínculo) */
let dupla: { token: string; usuarioId: string; fichaA: string; fichaB: string };

const http = () => request(app.getHttpServer());

const CAMPOS_DA_SESSAO = [
  'clinica_id',
  'criado_em',
  'data',
  'duracao',
  'fisio_id',
  'hora',
  'id',
  'obs',
  'paciente_id',
  'reserva',
  'status',
  'tipo',
  'titulo',
  'tratamento_id',
  'versao',
];

async function pessoaEmDuasClinicas(): Promise<typeof dupla> {
  const { usuarioId, email } = await criarUsuario(banco.dono, { nome: 'Dora Dupla', padrao: eq.clinicaA });
  const { fichaId } = await vincular(banco.dono, { clinicaId: eq.clinicaA, usuarioId, papel: 'fisio' });
  const fichaB = await banco.dono
    .insertInto('fisios')
    .values({ clinica_id: eq.clinicaB, usuario_id: usuarioId, nome: 'Dora Dupla', carrega_perfil: false })
    .returning('id')
    .executeTakeFirstOrThrow();
  await banco.dono
    .insertInto('membros_clinica')
    .values({
      clinica_id: eq.clinicaB,
      usuario_id: usuarioId,
      papel: 'gestor',
      fisio_id: fichaB.id,
      origem: 'plataforma',
    })
    .execute();
  return { token: await entrar(app, email), usuarioId, fichaA: fichaId as string, fichaB: fichaB.id };
}

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
  dupla = await pessoaEmDuasClinicas();
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

/** A dupla, numa das clínicas (o X-Clinica do front) */
const naA = () => comToken(dupla.token, eq.clinicaA);
const naB = () => comToken(dupla.token, eq.clinicaB);

async function saldo(pacienteId: string): Promise<number> {
  const p = await banco.dono
    .selectFrom('pacientes')
    .select('sessoes_feitas')
    .where('id', '=', pacienteId)
    .executeTakeFirstOrThrow();
  return p.sessoes_feitas;
}

describe('POST /api/sessoes', () => {
  it('marca a sessão com o shape do antigo: hora HH:MM, duração em texto, reserva nula, 200', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.colega.fichaId });
    const tratamento = await novoTratamento(banco.dono, eq.clinicaA, paciente);
    const r = await http()
      .post('/api/sessoes')
      .set(de(eq.recepcao))
      .send({
        paciente_id: paciente,
        tratamento_id: tratamento,
        titulo: null,
        fisio_id: eq.colega.fichaId,
        tipo: 'Avaliação inicial',
        data: '2026-11-03',
        hora: '14:30',
        duracao: '1h',
        obs: '',
      })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual(CAMPOS_DA_SESSAO);
    expect(r.body).toMatchObject({
      clinica_id: eq.clinicaA,
      paciente_id: paciente,
      tratamento_id: tratamento,
      fisio_id: eq.colega.fichaId,
      titulo: null,
      tipo: 'Avaliação inicial',
      data: '2026-11-03',
      hora: '14:30',
      duracao: '1h',
      obs: null,
      status: 'agendada',
      reserva: null,
    });
    const outra = await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ fisio_id: eq.colega.fichaId, titulo: 'Bloqueio', data: '2026-11-03', hora: '07:00', duracao: '30 min' })
      .expect(200);
    expect(outra.body).toMatchObject({
      paciente_id: null,
      titulo: 'Bloqueio',
      duracao: '30 min',
      tipo: 'Sessão de tratamento',
    });
  });

  it.each([
    ['hora 25:00', { hora: '25:00' }, 'hora'],
    ['hora sem zero', { hora: '9:00' }, 'hora'],
    ['data que não existe', { data: '2026-02-30' }, 'data'],
    ['duração de 9h', { duracao: '9h' }, 'duracao'],
    ['duração de 3 min', { duracao: '3 min' }, 'duracao'],
    ['tipo fora da lista', { tipo: 'Consulta' }, 'tipo'],
    ['status fora da lista', { status: 'feita' }, 'status'],
    ['obs longa demais', { obs: 'x'.repeat(501) }, 'obs'],
  ])('%s: 422 com o campo', async (_caso, mudanca, campo) => {
    const r = await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ fisio_id: eq.colega.fichaId, data: '2026-11-04', hora: '09:00', ...mudanca })
      .expect(422);
    expect(r.body).toMatchObject({ codigo: 'DADOS_INVALIDOS', campo });
  });

  it('as referências: sem profissional, profissional ou paciente de outra clínica, ocorrência de outro paciente (R6, R13)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const outroPaciente = await novoPaciente(banco.dono, eq.clinicaA);
    const tratamentoDoOutro = await novoTratamento(banco.dono, eq.clinicaA, outroPaciente);
    const daB = await novoPaciente(banco.dono, eq.clinicaB);
    const base = { data: '2026-11-05', hora: '09:00' };
    const semFisio = await http().post('/api/sessoes').set(de(eq.gestor)).send(base).expect(422);
    expect(semFisio.body).toMatchObject({ codigo: 'CAMPO_OBRIGATORIO', campo: 'fisio_id' });
    const fichaDeB = await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ ...base, fisio_id: eq.outro.fichaId })
      .expect(422);
    expect(fichaDeB.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA', campo: 'fisio_id' });
    await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ ...base, fisio_id: eq.colega.fichaId, paciente_id: daB })
      .expect(404);
    const tratamento = await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ ...base, fisio_id: eq.colega.fichaId, paciente_id: paciente, tratamento_id: tratamentoDoOutro })
      .expect(422);
    expect(tratamento.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA', campo: 'tratamento_id' });
    const semPaciente = await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ ...base, fisio_id: eq.colega.fichaId, tratamento_id: tratamentoDoOutro })
      .expect(422);
    expect(semPaciente.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA' });
  });

  it('o fisio marca sempre no nome dele: paciente dele, ou nenhum (bloqueio); o alheio dá 404', async () => {
    const dele = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const alheio = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.colega.fichaId });
    const r = await http()
      .post('/api/sessoes')
      .set(de(eq.fisio))
      .send({ paciente_id: dele, fisio_id: eq.colega.fichaId, data: '2026-11-06', hora: '10:00' })
      .expect(200);
    expect(r.body.fisio_id).toBe(eq.fisio.fichaId);
    await http()
      .post('/api/sessoes')
      .set(de(eq.fisio))
      .send({ titulo: 'Almoço', data: '2026-11-06', hora: '12:00' })
      .expect(200);
    await http()
      .post('/api/sessoes')
      .set(de(eq.fisio))
      .send({ paciente_id: alheio, data: '2026-11-06', hora: '11:00' })
      .expect(404);
  });
});

describe('GET /api/sessoes', () => {
  it('o período, os filtros e a ordem (data, hora); as excluídas não aparecem; o intervalo vai até 400 dias', async () => {
    const f = eq.colega.fichaId as string;
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const tratamento = await novoTratamento(banco.dono, eq.clinicaA, paciente);
    const tarde = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: f,
      pacienteId: paciente,
      tratamentoId: tratamento,
      data: '2027-01-10',
      hora: '15:00',
    });
    const manha = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: f,
      pacienteId: paciente,
      tratamentoId: tratamento,
      data: '2027-01-10',
      hora: '08:00',
    });
    const antes = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: f,
      pacienteId: paciente,
      tratamentoId: tratamento,
      data: '2027-01-09',
      hora: '18:00',
    });
    const fora = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: f,
      pacienteId: paciente,
      tratamentoId: tratamento,
      data: '2027-02-01',
    });
    const excluida = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: f,
      pacienteId: paciente,
      tratamentoId: tratamento,
      data: '2027-01-10',
    });
    await banco.dono.updateTable('agendamentos').set({ excluido_em: new Date() }).where('id', '=', excluida).execute();
    const r = await http()
      .get('/api/sessoes')
      .query({ from: '2027-01-01', to: '2027-01-31' })
      .set(de(eq.gestor))
      .expect(200);
    expect(r.body.map((s: { id: string }) => s.id)).toEqual([antes, manha, tarde]);
    // A ocorrência inteira, sem período (app/prontuarios.html:475)
    const daOcorrencia = await http()
      .get('/api/sessoes')
      .query({ tratamento_id: tratamento })
      .set(de(eq.gestor))
      .expect(200);
    expect(daOcorrencia.body.map((s: { id: string }) => s.id)).toEqual([antes, manha, tarde, fora]);
    const intervalo = await http()
      .get('/api/sessoes')
      .query({ from: '2026-01-01', to: '2027-02-06' })
      .set(de(eq.gestor))
      .expect(422);
    expect(intervalo.body).toMatchObject({ codigo: 'INTERVALO_INVALIDO' });
    await http().get('/api/sessoes').query({ from: '2027-01-31', to: '2027-01-01' }).set(de(eq.gestor)).expect(422);
  });

  it('o fisio vê só a agenda dele, mesmo pedindo a do colega (S:926)', async () => {
    const minha = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: eq.fisio.fichaId as string,
      data: '2027-03-01',
    });
    const doColega = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: eq.colega.fichaId as string,
      data: '2027-03-01',
    });
    const r = await http()
      .get('/api/sessoes')
      .query({ from: '2027-03-01', to: '2027-03-01', fisio_id: eq.colega.fichaId })
      .set(de(eq.fisio))
      .expect(200);
    const ids = r.body.map((s: { id: string }) => s.id);
    expect(ids).toContain(minha);
    expect(ids).not.toContain(doColega);
  });
});

describe('o choque com as outras clínicas da pessoa (S:818–830)', () => {
  it('a sessão noutra clínica que encosta no horário dá 409 CHOQUE_DE_AGENDA com a frase e o horário; a que não encosta passa', async () => {
    await http()
      .post('/api/sessoes')
      .set(naB())
      .send({ fisio_id: dupla.fichaB, titulo: 'Na B', data: '2026-12-01', hora: '10:00', duracao: '50 min' })
      .expect(200);
    const choque = await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ fisio_id: dupla.fichaA, data: '2026-12-01', hora: '10:30' })
      .expect(409);
    expect(choque.body).toEqual({
      codigo: 'CHOQUE_DE_AGENDA',
      erro: 'O profissional já tem atendimento em outra clínica em 01/12/2026 perto das 10:30. Escolha outro horário.',
      detalhes: { data: '2026-12-01', hora: '10:30' },
      requestId: expect.any(String),
    });
    // Começa antes e termina dentro: também choca
    await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ fisio_id: dupla.fichaA, data: '2026-12-01', hora: '09:30', duracao: '1h' })
      .expect(409);
    // Encostada no fim (10:50) e terminando no começo (09:10 + 50): passam
    await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ fisio_id: dupla.fichaA, data: '2026-12-01', hora: '10:50' })
      .expect(200);
    await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ fisio_id: dupla.fichaA, data: '2026-12-01', hora: '09:10' })
      .expect(200);
  });

  it('dentro da mesma clínica, o encaixe duplo continua permitido (a recepção decide)', async () => {
    const corpo = { fisio_id: eq.colega.fichaId, data: '2026-12-02', hora: '10:00' };
    await http().post('/api/sessoes').set(de(eq.recepcao)).send(corpo).expect(200);
    await http().post('/api/sessoes').set(de(eq.recepcao)).send(corpo).expect(200);
  });

  it('a cancelada e a excluída noutra clínica não ocupam o horário; a sessão cancelada nasce sem conferir', async () => {
    const cancelada = await novaSessao(banco.dono, eq.clinicaB, {
      fisioId: dupla.fichaB,
      data: '2026-12-03',
      hora: '10:00',
      status: 'cancelada',
    });
    const excluida = await novaSessao(banco.dono, eq.clinicaB, {
      fisioId: dupla.fichaB,
      data: '2026-12-03',
      hora: '14:00',
    });
    await banco.dono.updateTable('agendamentos').set({ excluido_em: new Date() }).where('id', '=', excluida).execute();
    expect(cancelada).toBeTruthy();
    await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ fisio_id: dupla.fichaA, data: '2026-12-03', hora: '10:00' })
      .expect(200);
    await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ fisio_id: dupla.fichaA, data: '2026-12-03', hora: '14:00' })
      .expect(200);
    await novaSessao(banco.dono, eq.clinicaB, { fisioId: dupla.fichaB, data: '2026-12-03', hora: '16:00' });
    await http()
      .post('/api/sessoes')
      .set(de(eq.gestor))
      .send({ fisio_id: dupla.fichaA, data: '2026-12-03', hora: '16:00', status: 'cancelada' })
      .expect(200);
  });

  it('dois agendamentos ao mesmo tempo, em clínicas diferentes, no mesmo horário da pessoa: só um passa', async () => {
    for (let rodada = 0; rodada < 3; rodada++) {
      const data = `2026-12-1${rodada}`;
      const [a, b] = await Promise.all([
        http().post('/api/sessoes').set(de(eq.gestor)).send({ fisio_id: dupla.fichaA, data, hora: '08:00' }),
        http().post('/api/sessoes').set(naB()).send({ fisio_id: dupla.fichaB, data, hora: '08:20' }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const gravadas = await banco.dono
        .selectFrom('agendamentos')
        .select('id')
        .where('data', '=', data)
        .where('fisio_id', 'in', [dupla.fichaA, dupla.fichaB])
        .execute();
      expect(gravadas).toHaveLength(1);
    }
  });

  it('a recorrência do navegador (2x por semana, um POST por data): o dia ocupado noutra clínica não derruba os outros', async () => {
    // app/agenda.html:666-677: +3, 7, 10, 14... a partir da data inicial
    await novaSessao(banco.dono, eq.clinicaB, { fisioId: dupla.fichaB, data: '2027-04-08', hora: '17:00' });
    const passos = [0, 3, 7, 10, 14, 17, 21, 24, 28];
    const datas = passos.map((p) => {
      const d = new Date(Date.UTC(2027, 3, 1 + p));
      return d.toISOString().slice(0, 10);
    });
    const respostas = [];
    for (const data of datas) {
      respostas.push(
        await http().post('/api/sessoes').set(de(eq.gestor)).send({ fisio_id: dupla.fichaA, data, hora: '17:00' }),
      );
    }
    const falhas = respostas.flatMap((r, i) => (r.status === 200 ? [] : [[datas[i], r.status]]));
    expect(falhas).toEqual([['2027-04-08', 409]]);
    expect(respostas.filter((r) => r.status === 200)).toHaveLength(datas.length - 1);
  });
});

describe('PUT e DELETE /api/sessoes/:id', () => {
  it('arrastar (data e hora): 200 e a sessão no lugar novo; o choque vale também; o fisio recebe 403', async () => {
    const id = await novaSessao(banco.dono, eq.clinicaA, { fisioId: dupla.fichaA, data: '2027-05-03', hora: '08:00' });
    const r = await http()
      .put(`/api/sessoes/${id}`)
      .set(de(eq.recepcao))
      .send({ data: '2027-05-04', hora: '09:15' })
      .expect(200);
    expect(r.body).toMatchObject({ data: '2027-05-04', hora: '09:15', duracao: '50 min' });
    await novaSessao(banco.dono, eq.clinicaB, { fisioId: dupla.fichaB, data: '2027-05-05', hora: '09:00' });
    const choque = await http()
      .put(`/api/sessoes/${id}`)
      .set(de(eq.recepcao))
      .send({ data: '2027-05-05', hora: '09:15' })
      .expect(409);
    expect(choque.body.codigo).toBe('CHOQUE_DE_AGENDA');
    // Só a obs: o horário não muda, nada a conferir
    await http().put(`/api/sessoes/${id}`).set(de(eq.recepcao)).send({ obs: 'trazer exames' }).expect(200);
    await http().put(`/api/sessoes/${id}`).set(de(eq.fisio)).send({ obs: 'x' }).expect(403);
  });

  it('excluir é lógico: some da agenda e fica no banco; a evolução que a cita continua citando', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const id = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: eq.colega.fichaId as string,
      pacienteId: paciente,
      data: '2027-05-10',
    });
    const evolucao = await novaEvolucao(banco.dono, eq.clinicaA, paciente, eq.gestor.usuarioId, { agendamentoId: id });
    await http().delete(`/api/sessoes/${id}`).set(de(eq.recepcao)).expect(200, { ok: true });
    const lista = await http().get('/api/sessoes').query({ from: '2027-05-10', to: '2027-05-10' }).set(de(eq.gestor));
    expect(lista.body.map((s: { id: string }) => s.id)).not.toContain(id);
    const linha = await banco.dono
      .selectFrom('agendamentos')
      .select(['excluido_em', 'excluido_por'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(linha.excluido_por).toBe(eq.recepcao.usuarioId);
    const ev = await banco.dono
      .selectFrom('evolucoes')
      .select('agendamento_id')
      .where('id', '=', evolucao)
      .executeTakeFirstOrThrow();
    expect(ev.agendamento_id).toBe(id);
    await http().delete(`/api/sessoes/${id}`).set(de(eq.recepcao)).expect(404);
  });

  it('trocar o paciente de uma sessão com evolução dá 409 (a evolução não muda de paciente, R13)', async () => {
    const um = await novoPaciente(banco.dono, eq.clinicaA);
    const outro = await novoPaciente(banco.dono, eq.clinicaA);
    const id = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: eq.colega.fichaId as string,
      pacienteId: um,
      data: '2027-05-11',
    });
    await novaEvolucao(banco.dono, eq.clinicaA, um, eq.gestor.usuarioId, { agendamentoId: id });
    const r = await http().put(`/api/sessoes/${id}`).set(de(eq.recepcao)).send({ paciente_id: outro }).expect(409);
    expect(r.body).toMatchObject({ codigo: 'SESSAO_COM_EVOLUCAO' });
  });
});

describe('os créditos do pacote (R15, R16)', () => {
  let fisio: string;
  beforeAll(() => {
    fisio = eq.colega.fichaId as string;
  });

  it('PATCH realizada soma 1 e devolve a sessão com os créditos (= antigo); repetir não soma; sair de realizada devolve', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 10, sessoesFeitas: 4 });
    const id = await novaSessao(banco.dono, eq.clinicaA, { fisioId: fisio, pacienteId: paciente, data: '2027-06-01' });
    const r = await http()
      .patch(`/api/sessoes/${id}/status`)
      .set(de(eq.recepcao))
      .send({ status: 'realizada' })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual([...CAMPOS_DA_SESSAO, 'creditos'].sort());
    expect(r.body).toMatchObject({
      id,
      status: 'realizada',
      creditos: { pacote: null, total: 10, usadas: 5, saldo: 5 },
    });
    await http().patch(`/api/sessoes/${id}/status`).set(de(eq.recepcao)).send({ status: 'realizada' }).expect(200);
    expect(await saldo(paciente)).toBe(5);
    const falta = await http()
      .patch(`/api/sessoes/${id}/status`)
      .set(de(eq.gestor))
      .send({ status: 'falta' })
      .expect(200);
    expect(falta.body.creditos).toEqual({ pacote: null, total: 10, usadas: 4, saldo: 6 });
    // Sem paciente (bloqueio), sem créditos
    const bloqueio = await novaSessao(banco.dono, eq.clinicaA, { fisioId: fisio, data: '2027-06-01', hora: '12:00' });
    const semPaciente = await http()
      .patch(`/api/sessoes/${bloqueio}/status`)
      .set(de(eq.gestor))
      .send({ status: 'realizada' })
      .expect(200);
    expect(semPaciente.body.creditos).toBeNull();
  });

  it('o contador nunca fica abaixo de 0', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 5, sessoesFeitas: 0 });
    const id = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: fisio,
      pacienteId: paciente,
      status: 'realizada',
      data: '2027-06-02',
    });
    const r = await http()
      .patch(`/api/sessoes/${id}/status`)
      .set(de(eq.gestor))
      .send({ status: 'agendada' })
      .expect(200);
    expect(r.body.creditos).toMatchObject({ usadas: 0, saldo: 5 });
  });

  it('dois cliques "realizada" ao mesmo tempo contam uma vez (a sessão travada, R15)', async () => {
    for (let rodada = 0; rodada < 3; rodada++) {
      const paciente = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 10 });
      const id = await novaSessao(banco.dono, eq.clinicaA, {
        fisioId: fisio,
        pacienteId: paciente,
        data: '2027-06-03',
      });
      const respostas = await Promise.all(
        [1, 2, 3].map(() =>
          http().patch(`/api/sessoes/${id}/status`).set(de(eq.recepcao)).send({ status: 'realizada' }),
        ),
      );
      expect(respostas.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(await saldo(paciente)).toBe(1);
    }
  });

  it('excluir uma sessão realizada devolve o crédito (R16)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 10, sessoesFeitas: 3 });
    const id = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: fisio,
      pacienteId: paciente,
      status: 'realizada',
      data: '2027-06-04',
    });
    await http().delete(`/api/sessoes/${id}`).set(de(eq.recepcao)).expect(200);
    expect(await saldo(paciente)).toBe(2);
  });

  it('o PUT que troca o status, e o que troca o paciente de uma realizada, ajustam os dois lados', async () => {
    const um = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 10, sessoesFeitas: 2 });
    const outro = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 10, sessoesFeitas: 7 });
    const id = await novaSessao(banco.dono, eq.clinicaA, { fisioId: fisio, pacienteId: um, data: '2027-06-05' });
    await http().put(`/api/sessoes/${id}`).set(de(eq.recepcao)).send({ status: 'realizada' }).expect(200);
    expect(await saldo(um)).toBe(3);
    await http().put(`/api/sessoes/${id}`).set(de(eq.recepcao)).send({ paciente_id: outro }).expect(200);
    expect([await saldo(um), await saldo(outro)]).toEqual([2, 8]);
    // Agendar já realizada também conta
    await http()
      .post('/api/sessoes')
      .set(de(eq.recepcao))
      .send({ paciente_id: um, fisio_id: fisio, data: '2027-06-06', hora: '08:00', status: 'realizada' })
      .expect(200);
    expect(await saldo(um)).toBe(3);
  });

  it('o check-in nunca mexe no paciente de outra clínica (o furo antigo do R6)', async () => {
    const daB = await novoPaciente(banco.dono, eq.clinicaB, { sessoesTotal: 10, sessoesFeitas: 4 });
    // Uma sessão da A não aponta paciente da B: a FK composta recusa (o antigo aceitava e mexia no saldo da B)
    await expect(
      novaSessao(banco.dono, eq.clinicaA, { fisioId: fisio, pacienteId: daB, data: '2027-06-07' }),
    ).rejects.toMatchObject({ code: '23503' });
    await http()
      .post('/api/sessoes')
      .set(de(eq.recepcao))
      .send({ paciente_id: daB, fisio_id: fisio, data: '2027-06-07', hora: '08:00', status: 'realizada' })
      .expect(404);
    // A sessão da B, pelo id, a partir da A: 404, e o saldo da B fica
    const daSessaoB = await novaSessao(banco.dono, eq.clinicaB, {
      fisioId: eq.outro.fichaId as string,
      pacienteId: daB,
      data: '2027-06-07',
    });
    await http()
      .patch(`/api/sessoes/${daSessaoB}/status`)
      .set(de(eq.recepcao))
      .send({ status: 'realizada' })
      .expect(404);
    expect(await saldo(daB)).toBe(4);
  });

  it('reativar uma cancelada cujo horário foi tomado noutra clínica dá 409', async () => {
    const id = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: dupla.fichaA,
      data: '2027-06-08',
      hora: '10:00',
      status: 'cancelada',
    });
    await novaSessao(banco.dono, eq.clinicaB, { fisioId: dupla.fichaB, data: '2027-06-08', hora: '10:00' });
    const r = await http()
      .patch(`/api/sessoes/${id}/status`)
      .set(de(eq.gestor))
      .send({ status: 'agendada' })
      .expect(409);
    expect(r.body.codigo).toBe('CHOQUE_DE_AGENDA');
  });

  it('o status fora da lista dá 422; sessão inexistente, 404', async () => {
    const id = await novaSessao(banco.dono, eq.clinicaA, { fisioId: fisio, data: '2027-06-09' });
    await http().patch(`/api/sessoes/${id}/status`).set(de(eq.gestor)).send({ status: 'feita' }).expect(422);
    await http().patch(`/api/sessoes/${randomUUID()}/status`).set(de(eq.gestor)).send({ status: 'falta' }).expect(404);
  });
});

describe('GET /api/sessoes/ocupadas', () => {
  it('os horários da equipe nas outras clínicas: só data, hora e duração, com a ficha daqui; sem o nome da outra clínica para quem não é a pessoa', async () => {
    const pacienteB = await novoPaciente(banco.dono, eq.clinicaB, { nome: 'Segredo da B' });
    await novaSessao(banco.dono, eq.clinicaB, {
      fisioId: dupla.fichaB,
      pacienteId: pacienteB,
      data: '2027-07-01',
      hora: '08:00',
      duracaoMin: 60,
    });
    await novaSessao(banco.dono, eq.clinicaB, {
      fisioId: dupla.fichaB,
      data: '2027-07-02',
      hora: '09:00',
      status: 'cancelada',
    });
    await novaSessao(banco.dono, eq.clinicaA, { fisioId: dupla.fichaA, data: '2027-07-01', hora: '11:00' });
    const r = await http()
      .get('/api/sessoes/ocupadas')
      .query({ from: '2027-07-01', to: '2027-07-31' })
      .set(de(eq.gestor))
      .expect(200);
    expect(r.body).toEqual([{ fisio_id: dupla.fichaA, data: '2027-07-01', hora: '08:00', duracao: '1h' }]);
    // A própria pessoa vê onde está ocupada
    const propria = await http()
      .get('/api/sessoes/ocupadas')
      .query({ from: '2027-07-01', to: '2027-07-31' })
      .set(naA())
      .expect(200);
    expect(propria.body).toEqual([
      { fisio_id: dupla.fichaA, data: '2027-07-01', hora: '08:00', duracao: '1h', clinica_nome: 'Clínica Outra' },
    ]);
  });

  it('o fisio só vê os dele; sem período, 400; mais de 62 dias, 422', async () => {
    await novaSessao(banco.dono, eq.clinicaB, { fisioId: dupla.fichaB, data: '2027-08-01', hora: '08:00' });
    const fisio = await http()
      .get('/api/sessoes/ocupadas')
      .query({ from: '2027-08-01', to: '2027-08-31', fisio_id: dupla.fichaA })
      .set(de(eq.fisio))
      .expect(200);
    expect(fisio.body).toEqual([]);
    const semPeriodo = await http().get('/api/sessoes/ocupadas').set(de(eq.gestor)).expect(400);
    expect(semPeriodo.body).toMatchObject({ codigo: 'PERIODO_OBRIGATORIO' });
    await http()
      .get('/api/sessoes/ocupadas')
      .query({ from: '2027-08-01', to: '2027-10-03' })
      .set(de(eq.gestor))
      .expect(422);
  });
});

describe('a agenda de quem atende em mais de uma clínica (2.6)', () => {
  it('o papel é o do vínculo em cada clínica: gestora na B vê a agenda toda; fisio na A, só a dela', async () => {
    const daBDeOutro = await novaSessao(banco.dono, eq.clinicaB, {
      fisioId: eq.outro.fichaId as string,
      data: '2027-09-01',
    });
    const daADeOutro = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: eq.colega.fichaId as string,
      data: '2027-09-01',
    });
    const minhaNaA = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: dupla.fichaA,
      data: '2027-09-01',
      hora: '15:00',
    });
    const periodo = { from: '2027-09-01', to: '2027-09-01' };
    const naClinicaB = await http().get('/api/sessoes').query(periodo).set(naB()).expect(200);
    expect(naClinicaB.body.map((s: { id: string }) => s.id)).toContain(daBDeOutro);
    const naClinicaA = await http().get('/api/sessoes').query(periodo).set(naA()).expect(200);
    const ids = naClinicaA.body.map((s: { id: string }) => s.id);
    expect(ids).toContain(minhaNaA);
    expect(ids).not.toContain(daADeOutro);
    // Na A, como fisio, não altera a agenda; na B, como gestora, sim
    await http().put(`/api/sessoes/${minhaNaA}`).set(naA()).send({ obs: 'x' }).expect(403);
    await http().put(`/api/sessoes/${daBDeOutro}`).set(naB()).send({ obs: 'x' }).expect(200);
  });

  it('o X-Clinica de uma clínica sem vínculo dá 403 sem_vinculo', async () => {
    const r = await http().get('/api/sessoes').set(comToken(eq.fisio.token, eq.clinicaB)).expect(403);
    expect(r.body.codigo).toBe('sem_vinculo');
  });
});
