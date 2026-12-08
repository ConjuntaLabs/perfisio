import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import { configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, type Equipe } from '../apoio/clinico.js';
import { novoLead } from '../apoio/comercial.js';

// O CRM (docs/desenho.md, 4, P4, rotas 1–5), com os campos que app/crm.html,
// app/dashboard.html e app/relatorios.html leem: o lead inteiro, com
// `atualizado_em`, e a conversão em paciente, que não duplica (R15).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;

const http = () => request(app.getHttpServer());

const CAMPOS_DO_LEAD = [
  'atualizado_em',
  'clinica_id',
  'col',
  'convertido_em',
  'criado_em',
  'fisio_id',
  'id',
  'interesse',
  'nome',
  'obs',
  'origem',
  'paciente_id',
  'telefone',
  'valor',
  'versao',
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

async function pacientesDaClinicaA(): Promise<number> {
  const r = await banco.dono
    .selectFrom('pacientes')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('clinica_id', '=', eq.clinicaA)
    .executeTakeFirstOrThrow();
  return r.n;
}

describe('POST /api/leads', () => {
  it('grava com o shape do antigo: valor em texto, "" vira null, campo desconhecido ignorado, coluna novo', async () => {
    const r = await http()
      .post('/api/leads')
      .set(de(eq.recepcao))
      .send({
        nome: '  Joana Prado ',
        telefone: '',
        origem: 'Instagram',
        interesse: 'Pilates clínico',
        valor: 1400.5,
        fisio_id: eq.fisio.fichaId,
        obs: 'Prefere de manhã\nliga depois das 9',
        extra: 'ignorado',
      })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual(CAMPOS_DO_LEAD);
    expect(r.body).toMatchObject({
      clinica_id: eq.clinicaA,
      nome: 'Joana Prado',
      telefone: null,
      origem: 'Instagram',
      interesse: 'Pilates clínico',
      valor: '1400.5',
      fisio_id: eq.fisio.fichaId,
      col: 'novo',
      paciente_id: null,
      convertido_em: null,
    });
    const aud = await banco.dono
      .selectFrom('auditoria')
      .select(['acao', 'clinica_id'])
      .where('recurso_id', '=', r.body.id as string)
      .executeTakeFirstOrThrow();
    expect(aud).toEqual({ acao: 'lead.criar', clinica_id: eq.clinicaA });
  });

  it('o mínimo: só o nome; valor "0"', async () => {
    const r = await http().post('/api/leads').set(de(eq.gestor)).send({ nome: 'Só Nome' }).expect(200);
    expect(r.body).toMatchObject({ valor: '0', col: 'novo', telefone: null, origem: null });
  });

  it('o nome com < e > dá 422 (R5: o nome vem também de formulário anônimo)', async () => {
    const r = await http()
      .post('/api/leads')
      .set(de(eq.gestor))
      .send({ nome: '<img src=x onerror=alert(1)>' })
      .expect(422);
    expect(r.body.campo).toBe('nome');
  });

  it.each([
    ['telefone curto', { telefone: '1234' }, 'telefone'],
    ['etapa desconhecida', { col: 'ganho' }, 'col'],
    ['valor com 3 casas', { valor: 10.555 }, 'valor'],
    ['valor negativo', { valor: -1 }, 'valor'],
    ['origem com marcação', { origem: '<b>x</b>' }, 'origem'],
    ['profissional que não é uuid', { fisio_id: 'abc' }, 'fisio_id'],
  ])('%s dá 422 (R20)', async (_caso, campos, campo) => {
    const r = await http()
      .post('/api/leads')
      .set(de(eq.gestor))
      .send({ nome: 'Lead Ruim', ...campos })
      .expect(422);
    expect(r.body.campo).toBe(campo);
  });

  it('o profissional de outra clínica dá 422 (R6)', async () => {
    const r = await http()
      .post('/api/leads')
      .set(de(eq.gestor))
      .send({ nome: 'Lead Cruzado', fisio_id: eq.outro.fichaId })
      .expect(422);
    expect(r.body.codigo).toBe('REFERENCIA_INVALIDA');
  });
});

describe('GET /api/leads', () => {
  it('os mais novos primeiro (ORDER.leads), com o filtro de igualdade do CRUD antigo', async () => {
    const primeiro = await novoLead(banco.dono, eq.clinicaA, { nome: 'Lead Antigo' });
    const segundo = await novoLead(banco.dono, eq.clinicaA, { nome: 'Lead Novo' });
    await banco.dono.updateTable('leads').set({ col: 'proposta' }).where('id', '=', segundo).execute();
    const todos = await http().get('/api/leads').set(de(eq.gestor)).expect(200);
    const ids = (todos.body as Array<{ id: string }>).map((l) => l.id);
    expect(ids.indexOf(segundo)).toBeLessThan(ids.indexOf(primeiro));
    const propostas = await http().get('/api/leads').query({ col: 'proposta' }).set(de(eq.gestor)).expect(200);
    expect((propostas.body as Array<{ id: string; col: string }>).every((l) => l.col === 'proposta')).toBe(true);
    expect((propostas.body as Array<{ id: string }>).map((l) => l.id)).toContain(segundo);
    // O filtro em outra coluna da tabela (o nome, como o CRUD antigo aceitava)
    const porNome = await http().get('/api/leads').query({ nome: 'Lead Antigo' }).set(de(eq.gestor)).expect(200);
    expect((porNome.body as Array<{ id: string }>).map((l) => l.id)).toEqual([primeiro]);
  });
});

describe('PUT e DELETE /api/leads/:id', () => {
  it('muda de coluna; o atualizado_em anda (o gatilho); o If-Match velho dá 409', async () => {
    const id = await novoLead(banco.dono, eq.clinicaA);
    const antes = await http().get('/api/leads').set(de(eq.gestor)).expect(200);
    const lido = (antes.body as Array<{ id: string; versao: string; atualizado_em: string }>).find((l) => l.id === id);
    const r = await http().put(`/api/leads/${id}`).set(de(eq.gestor)).send({ col: 'contato', _c: 'x' }).expect(200);
    expect(r.body).toMatchObject({ col: 'contato', nome: 'Lead de Teste' });
    expect(new Date(r.body.atualizado_em as string).getTime()).toBeGreaterThan(
      new Date(lido?.atualizado_em as string).getTime(),
    );
    const velho = await http()
      .put(`/api/leads/${id}`)
      .set({ ...de(eq.gestor), 'If-Match': lido?.versao as string })
      .send({ col: 'proposta' })
      .expect(409);
    expect(velho.body.codigo).toBe('VERSAO_DESATUALIZADA');
  });

  it('o nome não fica vazio nem nulo no PUT; o valor nulo volta a 0', async () => {
    const id = await novoLead(banco.dono, eq.clinicaA);
    await http().put(`/api/leads/${id}`).set(de(eq.gestor)).send({ nome: '' }).expect(422);
    await http().put(`/api/leads/${id}`).set(de(eq.gestor)).send({ nome: null }).expect(422);
    await http().put(`/api/leads/${id}`).set(de(eq.gestor)).send({ valor: 300 }).expect(200);
    const r = await http().put(`/api/leads/${id}`).set(de(eq.gestor)).send({ valor: null }).expect(200);
    expect(r.body.valor).toBe('0');
  });

  it('apaga de verdade; o inexistente dá 404', async () => {
    const id = await novoLead(banco.dono, eq.clinicaA);
    await http().delete(`/api/leads/${id}`).set(de(eq.recepcao)).expect(200, { ok: true });
    expect(await banco.dono.selectFrom('leads').select('id').where('id', '=', id).execute()).toEqual([]);
    await http().delete(`/api/leads/${id}`).set(de(eq.recepcao)).expect(404);
    await http().put(`/api/leads/${id}`).set(de(eq.recepcao)).send({ col: 'novo' }).expect(404);
  });
});

describe('POST /api/leads/:id/converter', () => {
  it('cria o paciente (nome, telefone, interesse como queixa, profissional, em avaliação) e leva o lead a convertido', async () => {
    const id = await novoLead(banco.dono, eq.clinicaA, {
      nome: 'Marcos Lima',
      telefone: '(11) 97777-6666',
      interesse: 'RPG',
      fisioId: eq.fisio.fichaId,
    });
    const r = await http().post(`/api/leads/${id}/converter`).set(de(eq.recepcao)).expect(200);
    expect(r.body.paciente).toMatchObject({
      clinica_id: eq.clinicaA,
      nome: 'Marcos Lima',
      telefone: '(11) 97777-6666',
      queixa: 'RPG',
      fisio_id: eq.fisio.fichaId,
      status: 'avaliacao',
      avaliacao: {},
    });
    const lead = await banco.dono
      .selectFrom('leads')
      .select(['col', 'paciente_id', 'convertido_em'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(lead).toMatchObject({ col: 'convertido', paciente_id: r.body.paciente.id });
    expect(lead.convertido_em).toBeInstanceOf(Date);
  });

  it('converter de novo devolve o mesmo paciente, sem criar outro (R15)', async () => {
    const id = await novoLead(banco.dono, eq.clinicaA, { nome: 'Repetido Silva' });
    const primeira = await http().post(`/api/leads/${id}/converter`).set(de(eq.gestor)).expect(200);
    const antes = await pacientesDaClinicaA();
    const segunda = await http().post(`/api/leads/${id}/converter`).set(de(eq.gestor)).expect(200);
    expect(segunda.body.paciente.id).toBe(primeira.body.paciente.id);
    expect(await pacientesDaClinicaA()).toBe(antes);
  });

  it('duas conversões ao mesmo tempo criam um paciente só e devolvem o mesmo (R15)', async () => {
    const id = await novoLead(banco.dono, eq.clinicaA, { nome: 'Paralelo Souza' });
    const antes = await pacientesDaClinicaA();
    const respostas = await Promise.all(
      [eq.gestor, eq.recepcao, eq.gestor].map((quem) => http().post(`/api/leads/${id}/converter`).set(de(quem))),
    );
    expect(respostas.map((r) => r.status)).toEqual([200, 200, 200]);
    const ids = new Set(respostas.map((r) => (r.body as { paciente: { id: string } }).paciente.id));
    expect(ids.size).toBe(1);
    expect(await pacientesDaClinicaA()).toBe(antes + 1);
    const auditadas = await banco.dono
      .selectFrom('auditoria')
      .select('id')
      .where('acao', '=', 'lead.converter')
      .where('recurso_id', '=', id)
      .execute();
    expect(auditadas).toHaveLength(1);
  });

  it('a ficha do lead excluída depois: o paciente nasce sem responsável, em vez de 422', async () => {
    const ficha = await banco.dono
      .insertInto('fisios')
      .values({ clinica_id: eq.clinicaA, nome: 'Ficha que Saiu', excluido_em: new Date() })
      .returning('id')
      .executeTakeFirstOrThrow();
    const id = await novoLead(banco.dono, eq.clinicaA, { nome: 'Sem Ficha', fisioId: ficha.id });
    const r = await http().post(`/api/leads/${id}/converter`).set(de(eq.gestor)).expect(200);
    expect(r.body.paciente.fisio_id).toBeNull();
  });

  it('o paciente da conversão foi excluído: converter de novo cria outro e liga o lead a ele', async () => {
    const id = await novoLead(banco.dono, eq.clinicaA, { nome: 'Volta Depois' });
    const primeira = await http().post(`/api/leads/${id}/converter`).set(de(eq.gestor)).expect(200);
    await http()
      .delete(`/api/pacientes/${primeira.body.paciente.id as string}`)
      .set(de(eq.gestor))
      .expect(200);
    const segunda = await http().post(`/api/leads/${id}/converter`).set(de(eq.gestor)).expect(200);
    expect(segunda.body.paciente.id).not.toBe(primeira.body.paciente.id);
    const lead = await banco.dono
      .selectFrom('leads')
      .select('paciente_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(lead.paciente_id).toBe(segunda.body.paciente.id);
  });

  it('o lead de outra clínica dá 404 e nada é criado', async () => {
    const id = await novoLead(banco.dono, eq.clinicaB, { nome: 'Lead da B' });
    await http().post(`/api/leads/${id}/converter`).set(de(eq.gestor)).expect(404);
    const lead = await banco.dono.selectFrom('leads').select('col').where('id', '=', id).executeTakeFirstOrThrow();
    expect(lead.col).toBe('novo');
  });
});
