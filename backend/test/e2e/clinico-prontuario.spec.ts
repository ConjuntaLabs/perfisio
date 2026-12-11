import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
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

// O prontuário (docs/desenho.md, 4, P3, rotas 11–18): tratamentos e
// evoluções, com os campos que app/prontuarios.html e app/agenda.html leem.
// Nunca apagado de verdade (R9), com o histórico de cada versão e a leitura
// auditada; o paciente de uma linha não muda e as referências são do mesmo
// paciente (R13); a recepção e a impersonação não leem conteúdo clínico.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;

const http = () => request(app.getHttpServer());

const CAMPOS_DO_TRATAMENTO = [
  'alta',
  'avaliacao',
  'clinica_id',
  'criado_em',
  'descricao',
  'fisio_id',
  'id',
  'inicio',
  'paciente_id',
  'regiao',
  'status',
  'titulo',
  'versao',
];
const CAMPOS_DA_EVOLUCAO = [
  'a',
  'clinica_id',
  'criado_em',
  'criado_por',
  'data',
  'eva',
  'fisio_id',
  'id',
  'o',
  'p',
  'paciente_id',
  's',
  'sessao_id',
  'tratamento_id',
  'versao',
];

const AVALIACAO = {
  diag_clinico: 'Hérnia L4-L5',
  diag_fisio: 'Disfunção lombar',
  queixa: 'Dor ao sentar',
  hma: 'Há 3 meses',
  hmp: '',
  exame: 'Lasègue +',
  sinais_vitais: 'PA 12x8',
  observacoes: '',
  conduta: 'Cinesioterapia',
};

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
});

// O relógio fixado num teste não vaza para o beforeAll do grupo seguinte: a
// sessão criada ali nasceria na data fixada e, um mês depois, já vencida
afterEach(() => {
  relogio(app).soltar();
});

async function leituras(pacienteId: string, itens: string): Promise<number> {
  const r = await banco.dono
    .selectFrom('auditoria')
    .select('id')
    .where('acao', '=', 'prontuario.ler')
    .where('recurso', '=', 'paciente')
    .where('recurso_id', '=', pacienteId)
    .where('detalhes', '=', JSON.stringify({ itens }))
    .execute();
  return r.length;
}

async function historico(recursoId: string) {
  return banco.dono
    .selectFrom('prontuario_historico')
    .select(['recurso', 'acao', 'versao', 'alterado_por', 'paciente_id'])
    .where('recurso_id', '=', recursoId)
    .orderBy('alterado_em')
    .execute();
}

describe('tratamentos (as ocorrências)', () => {
  it('POST: o shape do antigo; o início padrão é o hoje de São Paulo (22:30 em Brasília); a avaliação só com as chaves da tela', async () => {
    relogio(app).fixar('2026-10-05T01:30:00Z');
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const r = await http()
      .post('/api/tratamentos')
      .set(de(eq.fisio))
      .send({
        paciente_id: paciente,
        titulo: 'Tendinite no ombro D',
        regiao: 'ombro',
        descricao: 'Dor ao elevar o braço',
        fisio_id: eq.fisio.fichaId,
        status: 'ativo',
        inicio: '',
        avaliacao: { ...AVALIACAO, historia: 'chave antiga', conduta: 'Gelo' },
      })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual(CAMPOS_DO_TRATAMENTO);
    expect(r.body).toMatchObject({
      paciente_id: paciente,
      titulo: 'Tendinite no ombro D',
      regiao: 'ombro',
      inicio: '2026-10-04',
      alta: null,
      status: 'ativo',
      avaliacao: { ...AVALIACAO, conduta: 'Gelo' },
    });
    expect(r.body.avaliacao).not.toHaveProperty('historia');
  });

  it('GET: a recepção e a impersonação leem sem a avaliação; o fisio, só dos pacientes dele; filtrado por paciente, a leitura fica na auditoria', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.colega.fichaId });
    const id = await novoTratamento(banco.dono, eq.clinicaA, paciente, { avaliacao: AVALIACAO });
    const doGestor = await http()
      .get('/api/tratamentos')
      .query({ paciente_id: paciente })
      .set(de(eq.gestor))
      .expect(200);
    expect(doGestor.body).toEqual([expect.objectContaining({ id, avaliacao: AVALIACAO })]);
    expect(Object.keys(doGestor.body[0]).sort()).toEqual(CAMPOS_DO_TRATAMENTO);
    const daRecepcao = await http()
      .get('/api/tratamentos')
      .query({ paciente_id: paciente })
      .set(de(eq.recepcao))
      .expect(200);
    expect(daRecepcao.body).toEqual([expect.objectContaining({ id, avaliacao: {} })]);
    const daImpersonacao = await http()
      .get('/api/tratamentos')
      .query({ paciente_id: paciente })
      .set(de(eq.impersonacao))
      .expect(200);
    expect(daImpersonacao.body).toEqual([expect.objectContaining({ id, avaliacao: {} })]);
    const doFisio = await http().get('/api/tratamentos').query({ paciente_id: paciente }).set(de(eq.fisio)).expect(200);
    expect(doFisio.body).toEqual([]);
    expect(await leituras(paciente, 'tratamentos')).toBe(4);
    // Sem o paciente (a agenda carrega todos): sem a linha de leitura de um paciente
    const antes = await banco.dono.selectFrom('auditoria').select('id').where('acao', '=', 'prontuario.ler').execute();
    await http().get('/api/tratamentos').set(de(eq.gestor)).expect(200);
    const depois = await banco.dono.selectFrom('auditoria').select('id').where('acao', '=', 'prontuario.ler').execute();
    expect(depois.length).toBe(antes.length);
  });

  it('PUT: grava a versão anterior no histórico; o paciente não muda (422 PACIENTE_IMUTAVEL, R13)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const outro = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const id = await novoTratamento(banco.dono, eq.clinicaA, paciente, { titulo: 'Antes' });
    const r = await http()
      .put(`/api/tratamentos/${id}`)
      .set(de(eq.fisio))
      .send({ titulo: 'Depois', avaliacao: AVALIACAO, paciente_id: paciente })
      .expect(200);
    expect(r.body).toMatchObject({ titulo: 'Depois', avaliacao: AVALIACAO });
    const versoes = await historico(id);
    expect(versoes).toEqual([
      expect.objectContaining({
        recurso: 'tratamento',
        acao: 'alteracao',
        alterado_por: eq.fisio.usuarioId,
        paciente_id: paciente,
      }),
    ]);
    expect(versoes[0]?.versao).toMatchObject({ titulo: 'Antes', avaliacao: {} });
    const imutavel = await http()
      .put(`/api/tratamentos/${id}`)
      .set(de(eq.gestor))
      .send({ paciente_id: outro })
      .expect(422);
    expect(imutavel.body).toMatchObject({ codigo: 'PACIENTE_IMUTAVEL' });
    // Dar alta (app/prontuarios.html:606)
    const alta = await http()
      .put(`/api/tratamentos/${id}`)
      .set(de(eq.fisio))
      .send({ status: 'concluido', alta: '2026-10-10' })
      .expect(200);
    expect(alta.body).toMatchObject({ status: 'concluido', alta: '2026-10-10' });
  });

  it.each([
    ['título curto', { titulo: 'A' }, 'titulo'],
    ['região fora da lista', { regiao: 'braço' }, 'regiao'],
    ['status fora da lista', { status: 'pausado' }, 'status'],
    ['data de alta inválida', { alta: '2026-13-01' }, 'alta'],
    ['avaliação que não é objeto', { avaliacao: 'texto' }, 'avaliacao'],
    ['campo da avaliação longo demais', { avaliacao: { hma: 'x'.repeat(10_001) } }, 'avaliacao.hma'],
  ])('PUT com %s: 422 no campo', async (_caso, corpo, campo) => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const id = await novoTratamento(banco.dono, eq.clinicaA, paciente);
    const r = await http().put(`/api/tratamentos/${id}`).set(de(eq.gestor)).send(corpo).expect(422);
    expect(r.body).toMatchObject({ campo });
  });

  it('a alta antes do início dá 422 com a frase em português (a CHECK do banco)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const id = await novoTratamento(banco.dono, eq.clinicaA, paciente);
    const r = await http().put(`/api/tratamentos/${id}`).set(de(eq.gestor)).send({ alta: '2026-08-01' }).expect(422);
    expect(r.body).toMatchObject({
      codigo: 'DADOS_INVALIDOS',
      erro: 'A alta não pode ser antes do início da ocorrência.',
    });
  });

  it('criar e editar: o gestor e o fisio (dos pacientes dele); a recepção 403, a impersonação 403, o paciente alheio 404', async () => {
    const dele = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const alheio = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.colega.fichaId });
    const corpo = (paciente: string) => ({ paciente_id: paciente, titulo: 'Joelho' });
    await http().post('/api/tratamentos').set(de(eq.recepcao)).send(corpo(dele)).expect(403);
    const imp = await http().post('/api/tratamentos').set(de(eq.impersonacao)).send(corpo(dele)).expect(403);
    expect(imp.body.codigo).toBe('NAO_NA_IMPERSONACAO');
    await http().post('/api/tratamentos').set(de(eq.fisio)).send(corpo(alheio)).expect(404);
    await http().post('/api/tratamentos').set(de(eq.gestor)).send(corpo(alheio)).expect(200);
    const doColega = await novoTratamento(banco.dono, eq.clinicaA, alheio);
    await http().put(`/api/tratamentos/${doColega}`).set(de(eq.fisio)).send({ titulo: 'Outro' }).expect(404);
  });

  it('DELETE: só o gestor; exclusão lógica com o histórico da exclusão', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const id = await novoTratamento(banco.dono, eq.clinicaA, paciente);
    await http().delete(`/api/tratamentos/${id}`).set(de(eq.fisio)).expect(403);
    await http().delete(`/api/tratamentos/${id}`).set(de(eq.recepcao)).expect(403);
    await http().delete(`/api/tratamentos/${id}`).set(de(eq.gestor)).expect(200, { ok: true });
    const lista = await http().get('/api/tratamentos').query({ paciente_id: paciente }).set(de(eq.gestor));
    expect(lista.body).toEqual([]);
    expect((await historico(id)).map((v) => v.acao)).toEqual(['exclusao']);
    const linha = await banco.dono
      .selectFrom('tratamentos')
      .select('excluido_por')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(linha.excluido_por).toBe(eq.gestor.usuarioId);
  });
});

describe('evoluções (SOAP)', () => {
  it('POST: o shape do antigo (sessao_id), mais o autor; a data e o profissional padrão são o hoje de SP e a ficha de quem escreve', async () => {
    relogio(app).fixar('2026-10-05T01:30:00Z');
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const tratamento = await novoTratamento(banco.dono, eq.clinicaA, paciente);
    const sessao = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: eq.fisio.fichaId as string,
      pacienteId: paciente,
      tratamentoId: tratamento,
    });
    const r = await http()
      .post('/api/evolucoes')
      .set(de(eq.fisio))
      .send({
        paciente_id: paciente,
        tratamento_id: tratamento,
        sessao_id: sessao,
        s: 'Melhorou',
        o: 'ADM 90°',
        a: null,
        p: '',
        eva: 3,
      })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual(CAMPOS_DA_EVOLUCAO);
    expect(r.body).toMatchObject({
      paciente_id: paciente,
      tratamento_id: tratamento,
      sessao_id: sessao,
      fisio_id: eq.fisio.fichaId,
      data: '2026-10-04',
      s: 'Melhorou',
      o: 'ADM 90°',
      a: null,
      p: null,
      eva: 3,
      criado_por: eq.fisio.usuarioId,
    });
    // A auditoria leva ids, nunca o texto clínico
    const aud = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'evolucao.criar')
      .where('recurso_id', '=', r.body.id as string)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(aud.detalhes)).not.toContain('Melhorou');
  });

  it('a ocorrência ou a sessão de outro paciente dá 422 REFERENCIA_INVALIDA (R13); EVA 11, 422', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const outro = await novoPaciente(banco.dono, eq.clinicaA);
    const tratamentoDoOutro = await novoTratamento(banco.dono, eq.clinicaA, outro);
    const sessaoDoOutro = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: eq.colega.fichaId as string,
      pacienteId: outro,
    });
    const t = await http()
      .post('/api/evolucoes')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, tratamento_id: tratamentoDoOutro, s: 'x' })
      .expect(422);
    expect(t.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA', campo: 'tratamento_id' });
    const s = await http()
      .post('/api/evolucoes')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, sessao_id: sessaoDoOutro, s: 'x' })
      .expect(422);
    expect(s.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA', campo: 'sessao_id' });
    const eva = await http()
      .post('/api/evolucoes')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, eva: 11 })
      .expect(422);
    expect(eva.body).toMatchObject({ campo: 'eva' });
    await http().post('/api/evolucoes').set(de(eq.gestor)).send({ paciente_id: paciente, eva: 2.5 }).expect(422);
  });

  it('GET: a lista do paciente (mais nova primeiro), a leitura na auditoria; o fisio, só dos pacientes dele', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.colega.fichaId });
    const velha = await novaEvolucao(banco.dono, eq.clinicaA, paciente, eq.gestor.usuarioId);
    await banco.dono.updateTable('evolucoes').set({ data: '2026-09-01' }).where('id', '=', velha).execute();
    const nova = await novaEvolucao(banco.dono, eq.clinicaA, paciente, eq.gestor.usuarioId);
    const r = await http().get('/api/evolucoes').query({ paciente_id: paciente }).set(de(eq.gestor)).expect(200);
    expect(r.body.map((e: { id: string }) => e.id)).toEqual([nova, velha]);
    expect(await leituras(paciente, 'evolucoes')).toBe(1);
    const doFisio = await http().get('/api/evolucoes').query({ paciente_id: paciente }).set(de(eq.fisio)).expect(200);
    expect(doFisio.body).toEqual([]);
  });

  it('PUT e DELETE: o autor (fisio) ou o gestor; o colega que alcança o paciente recebe 403; o histórico guarda cada versão', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    // O colega também alcança o paciente (teve sessão com ele)
    await novaSessao(banco.dono, eq.clinicaA, { fisioId: eq.colega.fichaId as string, pacienteId: paciente });
    const id = await novaEvolucao(banco.dono, eq.clinicaA, paciente, eq.fisio.usuarioId, { s: 'Original' });
    const doColega = await http().put(`/api/evolucoes/${id}`).set(de(eq.colega)).send({ s: 'Mexido' }).expect(403);
    expect(doColega.body.codigo).toBe('SEM_PERMISSAO');
    await http().delete(`/api/evolucoes/${id}`).set(de(eq.colega)).expect(403);
    await http().put(`/api/evolucoes/${id}`).set(de(eq.fisio)).send({ s: 'Corrigido' }).expect(200);
    await http().put(`/api/evolucoes/${id}`).set(de(eq.gestor)).send({ o: 'Revisado pela gestão' }).expect(200);
    const outro = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const imutavel = await http()
      .put(`/api/evolucoes/${id}`)
      .set(de(eq.fisio))
      .send({ paciente_id: outro })
      .expect(422);
    expect(imutavel.body.codigo).toBe('PACIENTE_IMUTAVEL');
    await http()
      .delete(`/api/evolucoes/${id}`)
      .query({ motivo: 'Registrada no paciente errado' })
      .set(de(eq.fisio))
      .expect(200, { ok: true });
    const versoes = await historico(id);
    expect(versoes.map((v) => [v.acao, (v.versao as { s: string }).s])).toEqual([
      ['alteracao', 'Original'],
      ['alteracao', 'Corrigido'],
      ['exclusao', 'Corrigido'],
    ]);
    const linha = await banco.dono
      .selectFrom('evolucoes')
      .select(['excluido_em', 'motivo_exclusao'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(linha.excluido_em).not.toBeNull();
    expect(linha.motivo_exclusao).toBe('Registrada no paciente errado');
    await http().get('/api/evolucoes').query({ paciente_id: paciente }).set(de(eq.gestor)).expect(200, []);
  });

  it('a recepção e a impersonação não chegam às evoluções (403)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    for (const quem of [eq.recepcao, eq.impersonacao]) {
      await http().get('/api/evolucoes').query({ paciente_id: paciente }).set(de(quem)).expect(403);
      await http().post('/api/evolucoes').set(de(quem)).send({ paciente_id: paciente, s: 'x' }).expect(403);
    }
  });
});
