import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, novaSessao, novoPaciente, type Equipe } from '../apoio/clinico.js';
import { novoPacote, novoPagamento, pacotePeloNome, unico } from '../apoio/comercial.js';
import { cadastrar } from '../apoio/identidade.js';

// Os pacotes (docs/desenho.md, 4, P4, rotas 6–11): o catálogo com os 5 de
// exemplo de toda clínica nova, o nome único que identifica o pacote do
// paciente (R16) e os pacotes que cada profissional mostra no perfil.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;

const http = () => request(app.getHttpServer());

const CAMPOS_DO_PACOTE = ['clinica_id', 'criado_em', 'descricao', 'id', 'nome', 'sessoes', 'tipo', 'valor', 'versao'];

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

describe('os pacotes de exemplo (S:530–536)', () => {
  it('a clínica nova nasce com os 5, na ordem do antigo e com o valor em texto', async () => {
    const nova = await cadastrar(app, { clinica: 'Clínica Recém-Criada' });
    const r = await http()
      .get('/api/pacotes')
      .set(de({ token: nova.token }))
      .expect(200);
    expect(Object.keys(r.body[0] as object).sort()).toEqual(CAMPOS_DO_PACOTE);
    expect(
      (r.body as Array<Record<string, unknown>>).map(({ nome, descricao, valor, sessoes, tipo }) => ({
        nome,
        descricao,
        valor,
        sessoes,
        tipo,
      })),
    ).toEqual([
      {
        nome: 'Sessão avulsa',
        descricao: 'Fisioterapia ortopédica / esportiva',
        valor: '160',
        sessoes: 1,
        tipo: 'avulsa',
      },
      {
        nome: 'Pacote 10 sessões',
        descricao: 'R$ 140/sessão · validade 3 meses',
        valor: '1400',
        sessoes: 10,
        tipo: 'pacote',
      },
      {
        nome: 'Pacote 20 sessões',
        descricao: 'R$ 130/sessão · validade 5 meses',
        valor: '2600',
        sessoes: 20,
        tipo: 'pacote',
      },
      {
        nome: 'Mensal Pilates · 2x/semana',
        descricao: 'Turmas de até 5 alunos',
        valor: '680',
        sessoes: 8,
        tipo: 'mensal',
      },
      {
        nome: 'Atendimento domiciliar',
        descricao: 'Por sessão · deslocamento incluso',
        valor: '240',
        sessoes: 1,
        tipo: 'avulsa',
      },
    ]);
    // Cada um com o seu instante: "a avulsa mais antiga" da comissão é a Sessão avulsa
    const instantes = (r.body as Array<{ criado_em: string }>).map((p) => p.criado_em);
    expect(new Set(instantes).size).toBe(5);
  });
});

describe('POST, PUT e DELETE /api/pacotes', () => {
  it('cria com o shape do antigo (200) e audita', async () => {
    const r = await http()
      .post('/api/pacotes')
      .set(de(eq.gestor))
      .send({ nome: 'Pacote Joelho', valor: '1250.50', sessoes: 8, descricao: '', tipo: 'pacote' })
      .expect(200);
    expect(r.body).toMatchObject({
      clinica_id: eq.clinicaA,
      nome: 'Pacote Joelho',
      descricao: null,
      valor: '1250.5',
      sessoes: 8,
      tipo: 'pacote',
    });
  });

  it('o nome repetido, em qualquer caixa, dá 409 PACOTE_EM_USO (o nome identifica o pacote, R16)', async () => {
    await http()
      .post('/api/pacotes')
      .set(de(eq.gestor))
      .send({ nome: 'Plano Ouro', valor: 500, sessoes: 4 })
      .expect(200);
    const r = await http()
      .post('/api/pacotes')
      .set(de(eq.gestor))
      .send({ nome: 'PLANO OURO', valor: 600, sessoes: 4 })
      .expect(409);
    expect(r.body.codigo).toBe('PACOTE_EM_USO');
    // Outra clínica pode ter o mesmo nome
    await http()
      .post('/api/pacotes')
      .set(de(eq.outro))
      .send({ nome: 'Plano Ouro', valor: 500, sessoes: 4 })
      .expect(200);
  });

  it.each([
    ['sem valor', { sessoes: 4 }, 'valor'],
    ['sem sessões', { valor: 100 }, 'sessoes'],
    ['zero sessões', { valor: 100, sessoes: 0 }, 'sessoes'],
    ['sessões quebradas', { valor: 100, sessoes: 1.5 }, 'sessoes'],
    ['valor acima do teto', { valor: 10_000_000, sessoes: 1 }, 'valor'],
    ['tipo desconhecido', { valor: 100, sessoes: 1, tipo: 'anual' }, 'tipo'],
    ['descrição com marcação', { valor: 100, sessoes: 1, descricao: '<script>' }, 'descricao'],
  ])('%s dá 422', async (_caso, campos, campo) => {
    const r = await http()
      .post('/api/pacotes')
      .set(de(eq.gestor))
      .send({ nome: unico('Pacote'), ...campos })
      .expect(422);
    expect(r.body.campo).toBe(campo);
  });

  it('renomear o pacote mantém o paciente nele: o pacote_nome sai com o nome novo (R16)', async () => {
    const pacote = await novoPacote(banco.dono, eq.clinicaA, { nome: 'Pacote Coluna', sessoes: 10 });
    const paciente = await http()
      .post('/api/pacientes')
      .set(de(eq.gestor))
      .send({ nome: 'Rita Pacote', pacote_nome: 'pacote coluna', sessoes_total: 10 })
      .expect(200);
    expect(paciente.body).toMatchObject({ pacote_id: pacote, pacote_nome: 'Pacote Coluna' });

    await http().put(`/api/pacotes/${pacote}`).set(de(eq.gestor)).send({ nome: 'Pacote Coluna Plus' }).expect(200);
    const lista = await http().get('/api/pacientes').set(de(eq.gestor)).expect(200);
    const depois = (lista.body as Array<{ id: string; pacote_id: string; pacote_nome: string }>).find(
      (p) => p.id === paciente.body.id,
    );
    expect(depois).toMatchObject({ pacote_id: pacote, pacote_nome: 'Pacote Coluna Plus' });
    // O saldo da agenda também lê o nome novo
    const sessao = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: eq.fisio.fichaId as string,
      pacienteId: paciente.body.id as string,
    });
    const status = await http()
      .patch(`/api/sessoes/${sessao}/status`)
      .set(de(eq.gestor))
      .send({ status: 'realizada' })
      .expect(200);
    expect(status.body.creditos).toEqual({ pacote: 'Pacote Coluna Plus', total: 10, usadas: 1, saldo: 9 });
  });

  it('o PUT só muda o que veio; o nome de outro pacote dá 409; o inexistente, 404', async () => {
    const pacote = await novoPacote(banco.dono, eq.clinicaA, { valor: 900, sessoes: 6 });
    const r = await http().put(`/api/pacotes/${pacote}`).set(de(eq.gestor)).send({ valor: 950 }).expect(200);
    expect(r.body).toMatchObject({ valor: '950', sessoes: 6 });
    await http().put(`/api/pacotes/${pacote}`).set(de(eq.gestor)).send({ nome: 'Sessão avulsa' }).expect(409);
    await http().put(`/api/pacotes/${pacote}`).set(de(eq.gestor)).send({ sessoes: null }).expect(422);
    await http()
      .put('/api/pacotes/00000000-0000-4000-8000-000000000000')
      .set(de(eq.gestor))
      .send({ valor: 1 })
      .expect(404);
  });

  it('apagar o pacote solta o paciente e a cobrança, e tira o pacote dos perfis', async () => {
    const pacote = await novoPacote(banco.dono, eq.clinicaA);
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { nome: 'Paciente Solto' });
    await banco.dono.updateTable('pacientes').set({ pacote_id: pacote }).where('id', '=', paciente).execute();
    const cobranca = await novoPagamento(banco.dono, eq.clinicaA, { pacienteId: paciente });
    await banco.dono.updateTable('pagamentos').set({ pacote_id: pacote }).where('id', '=', cobranca).execute();
    await http()
      .put(`/api/fisios/${eq.fisio.fichaId}/pacotes`)
      .set(de(eq.gestor))
      .send({ ativos: [pacote] })
      .expect(200);

    await http().delete(`/api/pacotes/${pacote}`).set(de(eq.gestor)).expect(200, { ok: true });
    const p = await banco.dono
      .selectFrom('pacientes')
      .select(['pacote_id', 'clinica_id'])
      .where('id', '=', paciente)
      .executeTakeFirstOrThrow();
    expect(p).toEqual({ pacote_id: null, clinica_id: eq.clinicaA });
    const g = await banco.dono
      .selectFrom('pagamentos')
      .select('pacote_id')
      .where('id', '=', cobranca)
      .executeTakeFirstOrThrow();
    expect(g.pacote_id).toBeNull();
    const escolhas = await banco.dono
      .selectFrom('fisio_pacotes')
      .select('ativo')
      .where('pacote_id', '=', pacote)
      .execute();
    expect(escolhas).toEqual([]);
    await http().delete(`/api/pacotes/${pacote}`).set(de(eq.gestor)).expect(404);
  });
});

describe('os pacotes no perfil do profissional (rotas 10 e 11)', () => {
  it('sem escolha salva: pacote e mensal ligados, avulsa desligada (S:1646); o valor em número, por valor', async () => {
    const nova = await cadastrar(app, { clinica: 'Clínica do Perfil' });
    const r = await http()
      .get(`/api/fisios/${nova.fichaId}/pacotes`)
      .set(de({ token: nova.token }))
      .expect(200);
    expect(r.body).toEqual([
      expect.objectContaining({ nome: 'Sessão avulsa', valor: 160, ativo: false }),
      expect.objectContaining({ nome: 'Atendimento domiciliar', valor: 240, ativo: false }),
      expect.objectContaining({ nome: 'Mensal Pilates · 2x/semana', valor: 680, ativo: true }),
      expect.objectContaining({ nome: 'Pacote 10 sessões', valor: 1400, ativo: true }),
      expect.objectContaining({ nome: 'Pacote 20 sessões', valor: 2600, ativo: true }),
    ]);
    expect(Object.keys(r.body[0] as object).sort()).toEqual([
      'ativo',
      'descricao',
      'id',
      'nome',
      'sessoes',
      'tipo',
      'valor',
    ]);
  });

  it('o PUT liga os da lista e desliga o resto, numa vez: {ok, ativos, total}', async () => {
    const nova = await cadastrar(app, { clinica: 'Clínica das Escolhas' });
    const avulsa = await pacotePeloNome(banco.dono, nova.clinicaId, 'Sessão avulsa');
    const r = await http()
      .put(`/api/fisios/${nova.fichaId}/pacotes`)
      .set(de({ token: nova.token }))
      .send({ ativos: [avulsa.toUpperCase(), avulsa] })
      .expect(200);
    expect(r.body).toEqual({ ok: true, ativos: 1, total: 5 });
    const depois = await http()
      .get(`/api/fisios/${nova.fichaId}/pacotes`)
      .set(de({ token: nova.token }))
      .expect(200);
    expect((depois.body as Array<{ nome: string; ativo: boolean }>).filter((p) => p.ativo).map((p) => p.nome)).toEqual([
      'Sessão avulsa',
    ]);
    // De novo, com nada ligado: a mesma linha muda (upsert)
    await http()
      .put(`/api/fisios/${nova.fichaId}/pacotes`)
      .set(de({ token: nova.token }))
      .send({ ativos: [] })
      .expect(200, { ok: true, ativos: 0, total: 5 });
    const linhas = await banco.dono
      .selectFrom('fisio_pacotes')
      .select('ativo')
      .where('fisio_id', '=', nova.fichaId)
      .execute();
    expect(linhas).toHaveLength(5);
    expect(linhas.every((l) => !l.ativo)).toBe(true);
  });

  it('o pacote de outra clínica dá 422; a ficha de outra clínica ou excluída, 404; sem a lista, 422', async () => {
    const daB = await novoPacote(banco.dono, eq.clinicaB);
    const r = await http()
      .put(`/api/fisios/${eq.fisio.fichaId}/pacotes`)
      .set(de(eq.gestor))
      .send({ ativos: [daB] })
      .expect(422);
    expect(r.body.codigo).toBe('REFERENCIA_INVALIDA');
    await http().put(`/api/fisios/${eq.outro.fichaId}/pacotes`).set(de(eq.gestor)).send({ ativos: [] }).expect(404);
    await http().get(`/api/fisios/${eq.outro.fichaId}/pacotes`).set(de(eq.gestor)).expect(404);
    const excluida = await banco.dono
      .insertInto('fisios')
      .values({ clinica_id: eq.clinicaA, nome: 'Ficha Excluída', excluido_em: new Date() })
      .returning('id')
      .executeTakeFirstOrThrow();
    await http().get(`/api/fisios/${excluida.id}/pacotes`).set(de(eq.gestor)).expect(404);
    await http().put(`/api/fisios/${eq.fisio.fichaId}/pacotes`).set(de(eq.gestor)).send({}).expect(422);
    await http()
      .put(`/api/fisios/${eq.fisio.fichaId}/pacotes`)
      .set(de(eq.gestor))
      .send({ ativos: ['abc'] })
      .expect(422);
  });
});
