import { Injectable } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import { PacotesDoPaciente } from '../../src/modulos/clinico/pacotes-do-paciente.js';
import { configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, membro, montarEquipe, novaSessao, novoPaciente, type Equipe } from '../apoio/clinico.js';

// /api/pacientes (docs/desenho.md, 4, P3, rotas 1–4), com os campos que
// app/pacientes.html, app/agenda.html, app/prontuarios.html e
// app/dashboard.html leem: o paciente inteiro, com `pacote_nome`,
// `sessoes_total`, `sessoes_feitas` e `avaliacao: {}` como o antigo.

/** O catálogo de pacotes da P4, de mentira: dois pacotes da clínica */
@Injectable()
class CatalogoDeTeste extends PacotesDoPaciente {
  static readonly PACOTE_10 = '0b6a7f6e-0000-4000-8000-000000000010';
  async idPeloNome(nome: string): Promise<string | null> {
    return nome.toLowerCase() === 'pacote 10 sessões' ? CatalogoDeTeste.PACOTE_10 : null;
  }
  async nomes(ids: readonly string[]): Promise<Map<string, string>> {
    return new Map(ids.filter((id) => id === CatalogoDeTeste.PACOTE_10).map((id) => [id, 'Pacote 10 sessões']));
  }
}

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;

const http = () => request(app.getHttpServer());

const CAMPOS_DO_PACIENTE = [
  'avaliacao',
  'clinica_id',
  'conta_id',
  'convenio',
  'cpf',
  'criado_em',
  'email',
  'endereco',
  'fisio_id',
  'id',
  'nascimento',
  'nome',
  'obs',
  'pacote_id',
  'pacote_nome',
  'queixa',
  'sessoes_feitas',
  'sessoes_total',
  'sexo',
  'status',
  'telefone',
  'versao',
];

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[PacotesDoPaciente, new CatalogoDeTeste()]]);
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

describe('POST /api/pacientes', () => {
  it('cadastra com o shape do antigo: CPF em dígitos, "" vira null, campo desconhecido ignorado, 200', async () => {
    const r = await http()
      .post('/api/pacientes')
      .set(de(eq.gestor))
      .send({
        nome: '  Maria Silva ',
        nascimento: '1980-03-15',
        cpf: '123.456.789-09',
        telefone: '(11) 91234-5678',
        email: 'Maria@Exemplo.com',
        endereco: '',
        sexo: 'Feminino',
        convenio: 'Unimed',
        queixa: 'Dor no ombro',
        obs: null,
        fisio_id: eq.fisio.fichaId,
        status: 'tratamento',
        pacote_nome: 'Pacote 10 sessões',
        sessoes_total: 10,
        sessoes_feitas: 2,
        // do front: o jsonb antigo e o marcador da agenda somada
        avaliacao: { historia: 'x' },
        _c: 'qualquer',
      })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual(CAMPOS_DO_PACIENTE);
    expect(r.body).toMatchObject({
      clinica_id: eq.clinicaA,
      nome: 'Maria Silva',
      nascimento: '1980-03-15',
      cpf: '12345678909',
      telefone: '(11) 91234-5678',
      email: 'maria@exemplo.com',
      endereco: null,
      sexo: 'Feminino',
      convenio: 'Unimed',
      queixa: 'Dor no ombro',
      obs: null,
      fisio_id: eq.fisio.fichaId,
      status: 'tratamento',
      pacote_nome: 'Pacote 10 sessões',
      pacote_id: CatalogoDeTeste.PACOTE_10,
      sessoes_total: 10,
      sessoes_feitas: 2,
      avaliacao: {},
      conta_id: null,
    });
    expect(r.body.criado_em).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // A auditoria leva ids, nunca o conteúdo
    const aud = await banco.dono
      .selectFrom('auditoria')
      .select(['acao', 'recurso_id', 'detalhes', 'clinica_id'])
      .where('acao', '=', 'paciente.criar')
      .where('recurso_id', '=', r.body.id as string)
      .executeTakeFirstOrThrow();
    expect(aud).toEqual({
      acao: 'paciente.criar',
      recurso_id: r.body.id,
      detalhes: { fisio_id: eq.fisio.fichaId },
      clinica_id: eq.clinicaA,
    });
  });

  it('o mínimo: só o nome; convênio Particular, status avaliacao, sem pacote', async () => {
    const r = await http().post('/api/pacientes').set(de(eq.recepcao)).send({ nome: 'João Lima' }).expect(200);
    expect(r.body).toMatchObject({
      convenio: 'Particular',
      status: 'avaliacao',
      pacote_nome: null,
      pacote_id: null,
      sessoes_total: 0,
      sessoes_feitas: 0,
      fisio_id: null,
    });
  });

  it.each([
    ['nome com marcação', { nome: '<img src=x onerror=alert(1)>' }, 'nome'],
    ['nome curto', { nome: 'A' }, 'nome'],
    ['sem nome', {}, 'nome'],
    ['CPF curto', { nome: 'Ana Paula', cpf: '123.456' }, 'cpf'],
    ['CPF com letra', { nome: 'Ana Paula', cpf: '1234567890a' }, 'cpf'],
    ['e-mail sem @', { nome: 'Ana Paula', email: 'ana.exemplo.com' }, 'email'],
    ['telefone curto', { nome: 'Ana Paula', telefone: '1234' }, 'telefone'],
    ['data que não existe', { nome: 'Ana Paula', nascimento: '2026-02-30' }, 'nascimento'],
    ['sexo fora da lista', { nome: 'Ana Paula', sexo: 'F' }, 'sexo'],
    ['status fora da lista', { nome: 'Ana Paula', status: 'ativo' }, 'status'],
    ['sessões negativas', { nome: 'Ana Paula', sessoes_total: -1 }, 'sessoes_total'],
    ['convênio com marcação', { nome: 'Ana Paula', convenio: '<b>x</b>' }, 'convenio'],
    ['queixa longa demais', { nome: 'Ana Paula', queixa: 'x'.repeat(2001) }, 'queixa'],
  ])('%s: 422 com o campo, em português', async (_caso, corpo, campo) => {
    const r = await http().post('/api/pacientes').set(de(eq.gestor)).send(corpo).expect(422);
    expect(r.body).toMatchObject({ codigo: 'DADOS_INVALIDOS', campo });
    expect(r.body.erro).not.toMatch(/\b(must|should)\b/);
  });

  it('pacote desconhecido dá 422 (R16: o pacote é guardado por id, não por nome)', async () => {
    const r = await http()
      .post('/api/pacientes')
      .set(de(eq.gestor))
      .send({ nome: 'Lia Souza', pacote_nome: 'Pacote que não existe' })
      .expect(422);
    expect(r.body).toMatchObject({ codigo: 'PACOTE_DESCONHECIDO', campo: 'pacote_nome' });
  });

  it('ficha de outra clínica (ou excluída) dá 422 REFERENCIA_INVALIDA (R6)', async () => {
    const r = await http()
      .post('/api/pacientes')
      .set(de(eq.gestor))
      .send({ nome: 'Lia Souza', fisio_id: eq.outro.fichaId })
      .expect(422);
    expect(r.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA', campo: 'fisio_id' });
  });

  it('CPF repetido na mesma clínica dá 409 CPF_EM_USO; noutra clínica, e depois de excluir, vale', async () => {
    await http().post('/api/pacientes').set(de(eq.gestor)).send({ nome: 'Cris Um', cpf: '98765432100' }).expect(200);
    const dup = await http()
      .post('/api/pacientes')
      .set(de(eq.gestor))
      .send({ nome: 'Cris Dois', cpf: '987.654.321-00' })
      .expect(409);
    expect(dup.body).toMatchObject({ codigo: 'CPF_EM_USO' });
    await http().post('/api/pacientes').set(de(eq.outro)).send({ nome: 'Cris B', cpf: '98765432100' }).expect(200);
  });

  it('o fisio cadastra sempre no nome dele e sem mexer em pacote (docs/desenho.md, 3.3)', async () => {
    const r = await http()
      .post('/api/pacientes')
      .set(de(eq.fisio))
      .send({
        nome: 'Paciente do Fábio',
        fisio_id: eq.colega.fichaId,
        pacote_nome: 'Pacote 10 sessões',
        sessoes_total: 10,
        sessoes_feitas: 5,
      })
      .expect(200);
    expect(r.body).toMatchObject({ fisio_id: eq.fisio.fichaId, pacote_id: null, sessoes_total: 0, sessoes_feitas: 0 });
  });
});

describe('GET /api/pacientes', () => {
  it('lista na ordem de cadastro, com os filtros de igualdade do antigo; os excluídos não aparecem', async () => {
    const primeiro = await novoPaciente(banco.dono, eq.clinicaA, {
      nome: 'Filtro Primeiro',
      fisioId: eq.colega.fichaId,
    });
    const segundo = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Filtro Segundo', fisioId: eq.colega.fichaId });
    const excluido = await novoPaciente(banco.dono, eq.clinicaA, {
      nome: 'Filtro Excluído',
      fisioId: eq.colega.fichaId,
    });
    await banco.dono.updateTable('pacientes').set({ excluido_em: new Date() }).where('id', '=', excluido).execute();
    const r = await http()
      .get('/api/pacientes')
      .query({ fisio_id: eq.colega.fichaId, status: 'avaliacao' })
      .set(de(eq.gestor))
      .expect(200);
    expect(r.body.map((p: { id: string }) => p.id)).toEqual([primeiro, segundo]);
    expect(Object.keys(r.body[0]).sort()).toEqual(CAMPOS_DO_PACIENTE);
    // Filtro com o tipo errado: 422, não 500
    await http().get('/api/pacientes').query({ sessoes_total: 'muitas' }).set(de(eq.gestor)).expect(422);
    await http().get('/api/pacientes').query({ status: 'xyz' }).set(de(eq.gestor)).expect(422);
  });

  it('o fisio vê só os pacientes dele: os da ficha dele e os que já tiveram sessão com ele', async () => {
    const daFicha = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Da Ficha', fisioId: eq.fisio.fichaId });
    const comSessao = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Com Sessão', fisioId: eq.colega.fichaId });
    await novaSessao(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId as string, pacienteId: comSessao });
    const alheio = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Alheio', fisioId: eq.colega.fichaId });
    const r = await http().get('/api/pacientes').set(de(eq.fisio)).expect(200);
    const ids = r.body.map((p: { id: string }) => p.id);
    expect(ids).toEqual(expect.arrayContaining([daFicha, comSessao]));
    expect(ids).not.toContain(alheio);
    // O filtro adulterado não abre o alheio
    const filtrado = await http().get('/api/pacientes').query({ fisio_id: eq.colega.fichaId }).set(de(eq.fisio));
    expect(filtrado.body.map((p: { id: string }) => p.id)).not.toContain(alheio);
  });

  it('outra clínica não vê os pacientes desta (a fronteira)', async () => {
    const daA = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Só da A' });
    const r = await http().get('/api/pacientes').set(de(eq.outro)).expect(200);
    expect(r.body.map((p: { id: string }) => p.id)).not.toContain(daA);
    expect(r.body.every((p: { clinica_id: string }) => p.clinica_id === eq.clinicaB)).toBe(true);
  });

  it('passou de 5.000, a lista é cortada e a resposta diz X-Lista-Cortada: 1', async () => {
    const clinica = await banco.dono
      .insertInto('clinicas')
      .values({ nome: 'Clínica Grande' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await sql`insert into pacientes (clinica_id, nome)
              select ${clinica.id}, 'Paciente ' || n from generate_series(1, 5001) n`.execute(banco.dono);
    const gestora = await membro(app, banco.dono, clinica.id, 'gestor');
    const r = await http().get('/api/pacientes').set(de(gestora)).expect(200);
    expect(r.headers['x-lista-cortada']).toBe('1');
    expect(r.body).toHaveLength(5000);
    const curta = await http().get('/api/pacientes').set(de(eq.outro)).expect(200);
    expect(curta.headers['x-lista-cortada']).toBeUndefined();
  });
});

describe('PUT /api/pacientes/:id', () => {
  it('altera só o que veio; "" limpa; o convênio vazio volta a Particular; a auditoria leva só os nomes dos campos', async () => {
    const id = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Pedro Alves' });
    await banco.dono
      .updateTable('pacientes')
      .set({ telefone: '11 99999-0000', convenio: 'Unimed' })
      .where('id', '=', id)
      .execute();
    const r = await http()
      .put(`/api/pacientes/${id}`)
      .set(de(eq.recepcao))
      .send({ telefone: '', convenio: null, queixa: 'Dor no joelho' })
      .expect(200);
    expect(r.body).toMatchObject({
      nome: 'Pedro Alves',
      telefone: null,
      convenio: 'Particular',
      queixa: 'Dor no joelho',
    });
    const aud = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'paciente.alterar')
      .where('recurso_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(aud.detalhes).toEqual({ campos: ['convenio', 'queixa', 'telefone'] });
  });

  it('o nome não pode ir vazio nem nulo; ausente, fica', async () => {
    const id = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Nome Fica' });
    await http().put(`/api/pacientes/${id}`).set(de(eq.gestor)).send({ nome: '' }).expect(422);
    await http().put(`/api/pacientes/${id}`).set(de(eq.gestor)).send({ nome: null }).expect(422);
    const r = await http().put(`/api/pacientes/${id}`).set(de(eq.gestor)).send({ obs: 'só a obs' }).expect(200);
    expect(r.body.nome).toBe('Nome Fica');
  });

  it('o fisio altera o paciente dele sem mexer no responsável nem no pacote (S:928–929); o alheio dá 404', async () => {
    const dele = await novoPaciente(banco.dono, eq.clinicaA, {
      nome: 'Paciente Dele',
      fisioId: eq.fisio.fichaId,
      sessoesTotal: 10,
      sessoesFeitas: 3,
    });
    const r = await http()
      .put(`/api/pacientes/${dele}`)
      .set(de(eq.fisio))
      .send({
        telefone: '11 98888-1111',
        fisio_id: eq.colega.fichaId,
        pacote_nome: 'Pacote 10 sessões',
        sessoes_total: 99,
        sessoes_feitas: 0,
      })
      .expect(200);
    expect(r.body).toMatchObject({
      telefone: '11 98888-1111',
      fisio_id: eq.fisio.fichaId,
      pacote_id: null,
      sessoes_total: 10,
      sessoes_feitas: 3,
    });
    const alheio = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Do Colega', fisioId: eq.colega.fichaId });
    const negado = await http().put(`/api/pacientes/${alheio}`).set(de(eq.fisio)).send({ obs: 'x' }).expect(404);
    expect(negado.body).toMatchObject({ codigo: 'NAO_ENCONTRADO' });
  });

  it('com If-Match velho, 409 VERSAO_DESATUALIZADA (a escrita do meio não some); sem ele, grava', async () => {
    const id = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Versão' });
    const lido = await http().put(`/api/pacientes/${id}`).set(de(eq.gestor)).send({}).expect(200);
    await http().put(`/api/pacientes/${id}`).set(de(eq.recepcao)).send({ obs: 'primeira' }).expect(200);
    const r = await http()
      .put(`/api/pacientes/${id}`)
      .set({ ...de(eq.gestor), 'If-Match': lido.body.versao as string })
      .send({ obs: 'segunda' })
      .expect(409);
    expect(r.body).toMatchObject({ codigo: 'VERSAO_DESATUALIZADA' });
  });

  it('de outra clínica, ou id que não é uuid: 404 e 400', async () => {
    const daB = await novoPaciente(banco.dono, eq.clinicaB, { nome: 'Da B' });
    await http().put(`/api/pacientes/${daB}`).set(de(eq.gestor)).send({ obs: 'x' }).expect(404);
    await http().put('/api/pacientes/nao-e-uuid').set(de(eq.gestor)).send({ obs: 'x' }).expect(400);
  });
});

describe('DELETE /api/pacientes/:id', () => {
  it('exclusão lógica (R9): some da lista e fica no banco; as sessões futuras saem da agenda, as passadas ficam', async () => {
    // 22:30 de 04/10 em Brasília: em UTC já é 05/10, e o "hoje" é 04/10
    relogio(app).fixar('2026-10-05T01:30:00Z');
    const id = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Vai Sair' });
    const fisio = eq.fisio.fichaId as string;
    const passada = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: fisio,
      pacienteId: id,
      data: '2026-10-01',
      status: 'realizada',
    });
    const deHoje = await novaSessao(banco.dono, eq.clinicaA, { fisioId: fisio, pacienteId: id, data: '2026-10-04' });
    const futura = await novaSessao(banco.dono, eq.clinicaA, { fisioId: fisio, pacienteId: id, data: '2026-10-20' });
    await http().delete(`/api/pacientes/${id}`).set(de(eq.gestor)).expect(200, { ok: true });

    const lista = await http().get('/api/pacientes').set(de(eq.gestor)).expect(200);
    expect(lista.body.map((p: { id: string }) => p.id)).not.toContain(id);
    const linha = await banco.dono
      .selectFrom('pacientes')
      .select(['excluido_em', 'excluido_por'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(linha.excluido_em).not.toBeNull();
    expect(linha.excluido_por).toBe(eq.gestor.usuarioId);
    const sessoes = await banco.dono
      .selectFrom('agendamentos')
      .select(['id', 'excluido_em'])
      .where('paciente_id', '=', id)
      .execute();
    const excluida = (s: string) => sessoes.find((x) => x.id === s)?.excluido_em !== null;
    expect([excluida(passada), excluida(deHoje), excluida(futura)]).toEqual([false, true, true]);
    // De novo: 404 (já não existe para a clínica)
    await http().delete(`/api/pacientes/${id}`).set(de(eq.gestor)).expect(404);
  });

  it('só o gestor exclui: a recepção e o fisio recebem 403', async () => {
    const id = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Fica', fisioId: eq.fisio.fichaId });
    await http().delete(`/api/pacientes/${id}`).set(de(eq.recepcao)).expect(403);
    await http().delete(`/api/pacientes/${id}`).set(de(eq.fisio)).expect(403);
  });
});
