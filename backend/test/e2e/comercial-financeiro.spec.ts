import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import { configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, novaSessao, novoPaciente, type Equipe } from '../apoio/clinico.js';
import { novaDespesa, novoPacote, novoPagamento, pacotePeloNome, unico } from '../apoio/comercial.js';
import { cadastrar, type Cadastrado } from '../apoio/identidade.js';

// O financeiro (docs/desenho.md, 4, P4, rotas 12–25): as contas a receber
// (com a venda atômica do pacote, R15), os convênios, as contas a pagar e as
// comissões (a regra de S:2020–2047, o dinheiro arredondado só no fim, o mês
// de São Paulo, R25, e a geração que não duplica, R15, R16).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;

const http = () => request(app.getHttpServer());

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

const CAMPOS_DO_PAGAMENTO = [
  'clinica_id',
  'criado_em',
  'descricao',
  'forma',
  'id',
  'paciente_id',
  'pacote_id',
  'status',
  'valor',
  'vencimento',
  'versao',
];

async function saldo(pacienteId: string): Promise<{ sessoes_total: number; pacote_id: string | null }> {
  return banco.dono
    .selectFrom('pacientes')
    .select(['sessoes_total', 'pacote_id'])
    .where('id', '=', pacienteId)
    .executeTakeFirstOrThrow();
}

async function contarPagamentos(): Promise<number> {
  const r = await banco.dono
    .selectFrom('pagamentos')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('clinica_id', '=', eq.clinicaA)
    .executeTakeFirstOrThrow();
  return r.n;
}

describe('/api/pagamentos', () => {
  it('cria com o shape do antigo (valor em texto, a data em AAAA-MM-DD), mais o pacote_id', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const r = await http()
      .post('/api/pagamentos')
      .set(de(eq.recepcao))
      .send({
        paciente_id: paciente,
        descricao: 'Sessão avulsa',
        forma: 'Cartão de crédito',
        vencimento: '2026-10-15',
        valor: 160,
        status: 'pago',
      })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual(CAMPOS_DO_PAGAMENTO);
    expect(r.body).toMatchObject({
      paciente_id: paciente,
      forma: 'Cartão de crédito',
      vencimento: '2026-10-15',
      valor: '160',
      status: 'pago',
      pacote_id: null,
    });
  });

  it('a ordem do antigo: vencimento (sem data no fim), depois o mais novo', async () => {
    const semData = await novoPagamento(banco.dono, eq.clinicaA, { vencimento: null });
    const cedo = await novoPagamento(banco.dono, eq.clinicaA, { vencimento: '2020-01-02' });
    const maisCedo = await novoPagamento(banco.dono, eq.clinicaA, { vencimento: '2020-01-01' });
    const r = await http().get('/api/pagamentos').set(de(eq.gestor)).expect(200);
    const ids = (r.body as Array<{ id: string }>).map((p) => p.id);
    expect(ids.indexOf(maisCedo)).toBeLessThan(ids.indexOf(cedo));
    expect(ids.indexOf(cedo)).toBeLessThan(ids.indexOf(semData));
    expect(ids.at(-1)).toBe(semData);
    const pagos = await http().get('/api/pagamentos').query({ status: 'pago' }).set(de(eq.gestor)).expect(200);
    expect((pagos.body as Array<{ status: string }>).every((p) => p.status === 'pago')).toBe(true);
  });

  it('a venda do pacote numa transação só: soma as sessões no saldo e põe o pacote no paciente (R15)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 2 });
    const pacote10 = await pacotePeloNome(banco.dono, eq.clinicaA, 'Pacote 10 sessões');
    const r = await http()
      .post('/api/pagamentos')
      .set(de(eq.recepcao))
      .send({ paciente_id: paciente, pacote_id: pacote10, creditar: true, valor: 1400, status: 'pago' })
      .expect(200);
    expect(r.body.pacote_id).toBe(pacote10);
    expect(await saldo(paciente)).toEqual({ sessoes_total: 12, pacote_id: pacote10 });
    const lista = await http().get('/api/pacientes').set(de(eq.gestor)).expect(200);
    const visto = (lista.body as Array<{ id: string; pacote_nome: string }>).find((p) => p.id === paciente);
    expect(visto?.pacote_nome).toBe('Pacote 10 sessões');
  });

  it('duas vendas ao mesmo tempo somam as duas (sem a soma do navegador, que perdia uma)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const pacote10 = await pacotePeloNome(banco.dono, eq.clinicaA, 'Pacote 10 sessões');
    const venda = () =>
      http()
        .post('/api/pagamentos')
        .set(de(eq.gestor))
        .send({ paciente_id: paciente, pacote_id: pacote10, creditar: true, valor: 1400 });
    const respostas = await Promise.all([venda(), venda()]);
    expect(respostas.map((r) => r.status)).toEqual([200, 200]);
    expect((await saldo(paciente)).sessoes_total).toBe(20);
  });

  it('a venda que não cabe no saldo não grava nem a cobrança (tudo ou nada)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 99_995 });
    const pacote10 = await pacotePeloNome(banco.dono, eq.clinicaA, 'Pacote 10 sessões');
    const antes = await contarPagamentos();
    await http()
      .post('/api/pagamentos')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, pacote_id: pacote10, creditar: true, valor: 1400 })
      .expect(422);
    expect(await contarPagamentos()).toBe(antes);
    expect((await saldo(paciente)).sessoes_total).toBe(99_995);
  });

  it('creditar sem paciente ou sem pacote dá 422; sem creditar, o pacote só fica anotado', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 3 });
    const pacote10 = await pacotePeloNome(banco.dono, eq.clinicaA, 'Pacote 10 sessões');
    const semPaciente = await http()
      .post('/api/pagamentos')
      .set(de(eq.gestor))
      .send({ pacote_id: pacote10, creditar: true, valor: 1 })
      .expect(422);
    expect(semPaciente.body.campo).toBe('creditar');
    await http()
      .post('/api/pagamentos')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, creditar: true, valor: 1 })
      .expect(422);
    await http()
      .post('/api/pagamentos')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, pacote_id: pacote10, valor: 1 })
      .expect(200);
    expect(await saldo(paciente)).toEqual({ sessoes_total: 3, pacote_id: null });
  });

  it('o paciente de outra clínica dá 404; o pacote de outra clínica, 422; datas e formas fora da regra, 422', async () => {
    const daB = await novoPaciente(banco.dono, eq.clinicaB);
    await http().post('/api/pagamentos').set(de(eq.gestor)).send({ paciente_id: daB, valor: 10 }).expect(404);
    const pacoteDaB = await novoPacote(banco.dono, eq.clinicaB);
    const r = await http()
      .post('/api/pagamentos')
      .set(de(eq.gestor))
      .send({ pacote_id: pacoteDaB, valor: 10 })
      .expect(422);
    expect(r.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA', campo: 'pacote_id' });
    await http().post('/api/pagamentos').set(de(eq.gestor)).send({ valor: 10, vencimento: '2026-02-30' }).expect(422);
    await http().post('/api/pagamentos').set(de(eq.gestor)).send({ valor: 10, forma: 'Cheque' }).expect(422);
    await http().post('/api/pagamentos').set(de(eq.gestor)).send({ forma: 'Pix' }).expect(422);
  });

  it('o PUT quita e não credita de novo; o DELETE apaga (404 depois)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { sessoesTotal: 1 });
    const id = await novoPagamento(banco.dono, eq.clinicaA, { pacienteId: paciente });
    const r = await http()
      .put(`/api/pagamentos/${id}`)
      .set(de(eq.recepcao))
      .send({ status: 'pago', creditar: true })
      .expect(200);
    expect(r.body.status).toBe('pago');
    expect((await saldo(paciente)).sessoes_total).toBe(1);
    await http().delete(`/api/pagamentos/${id}`).set(de(eq.recepcao)).expect(200, { ok: true });
    await http().delete(`/api/pagamentos/${id}`).set(de(eq.recepcao)).expect(404);
  });
});

describe('/api/convenios', () => {
  it('cria (valor da sessão 0 por padrão), muda, recusa o nome repetido (409 CONVENIO_EM_USO) e apaga', async () => {
    const nome = unico('Unimed');
    const r = await http().post('/api/convenios').set(de(eq.recepcao)).send({ nome }).expect(200);
    expect(r.body).toMatchObject({ nome, valor_sessao: '0', ativo: true, clinica_id: eq.clinicaA });
    const repetido = await http()
      .post('/api/convenios')
      .set(de(eq.gestor))
      .send({ nome: nome.toUpperCase(), valor_sessao: 80 })
      .expect(409);
    expect(repetido.body.codigo).toBe('CONVENIO_EM_USO');
    const mudado = await http()
      .put(`/api/convenios/${r.body.id as string}`)
      .set(de(eq.gestor))
      .send({ ativo: false, valor_sessao: '92.5' })
      .expect(200);
    expect(mudado.body).toMatchObject({ ativo: false, valor_sessao: '92.5' });
    const lista = await http().get('/api/convenios').set(de(eq.gestor)).expect(200);
    expect((lista.body as Array<{ id: string }>).map((c) => c.id)).toContain(r.body.id);
    await http()
      .delete(`/api/convenios/${r.body.id as string}`)
      .set(de(eq.gestor))
      .expect(200, { ok: true });
    await http()
      .put(`/api/convenios/${r.body.id as string}`)
      .set(de(eq.gestor))
      .send({ ativo: true })
      .expect(404);
  });
});

describe('/api/despesas', () => {
  it('cria com o shape do antigo mais a origem (manual); a competência e a descrição seguem a regra', async () => {
    const r = await http()
      .post('/api/despesas')
      .set(de(eq.recepcao))
      .send({
        descricao: 'Aluguel de outubro',
        categoria: 'aluguel',
        competencia: '2026-10',
        valor: 3200,
        vencimento: '2026-10-05',
        status: 'aberto',
        obs: null,
      })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual([
      'categoria',
      'clinica_id',
      'competencia',
      'criado_em',
      'descricao',
      'fisio_id',
      'id',
      'obs',
      'origem',
      'status',
      'valor',
      'vencimento',
      'versao',
    ]);
    expect(r.body).toMatchObject({ valor: '3200', origem: 'manual', competencia: '2026-10' });
    for (const [campos, campo] of [
      [{ competencia: '2026-13' }, 'competencia'],
      [{ descricao: 'x' }, 'descricao'],
      [{ categoria: 'lazer' }, 'categoria'],
      [{ status: 'atrasado' }, 'status'],
    ] as const) {
      const ruim = await http()
        .post('/api/despesas')
        .set(de(eq.gestor))
        .send({ descricao: 'Despesa', valor: 10, ...campos })
        .expect(422);
      expect(ruim.body.campo).toBe(campo);
    }
    // O profissional de outra clínica não entra (R6)
    await http()
      .post('/api/despesas')
      .set(de(eq.gestor))
      .send({ descricao: 'Repasse', valor: 10, fisio_id: eq.outro.fichaId })
      .expect(422);
  });

  it('quita pelo PUT, filtra pela categoria e apaga', async () => {
    const id = await novaDespesa(banco.dono, eq.clinicaA, { categoria: 'material' });
    const r = await http().put(`/api/despesas/${id}`).set(de(eq.gestor)).send({ status: 'pago' }).expect(200);
    expect(r.body.status).toBe('pago');
    const materiais = await http().get('/api/despesas').query({ categoria: 'material' }).set(de(eq.gestor)).expect(200);
    expect((materiais.body as Array<{ id: string; categoria: string }>).every((d) => d.categoria === 'material')).toBe(
      true,
    );
    expect((materiais.body as Array<{ id: string }>).map((d) => d.id)).toContain(id);
    await http().delete(`/api/despesas/${id}`).set(de(eq.gestor)).expect(200, { ok: true });
    await http().delete(`/api/despesas/${id}`).set(de(eq.gestor)).expect(404);
  });
});

describe('as comissões (S:2020–2047)', () => {
  let c: Cadastrado;
  let zeca: string;
  let rui: string;

  async function ficha(
    nome: string,
    dados: { comissao: number; valor_consulta?: number | null; ativo?: boolean; excluida?: boolean },
  ) {
    const r = await banco.dono
      .insertInto('fisios')
      .values({
        clinica_id: c.clinicaId,
        nome,
        comissao: dados.comissao,
        valor_consulta: dados.valor_consulta ?? null,
        ativo: dados.ativo ?? true,
        excluido_em: dados.excluida ? new Date() : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return r.id;
  }

  async function sessao(fisioId: string, pacienteId: string | null, data: string, status = 'realizada') {
    return novaSessao(banco.dono, c.clinicaId, { fisioId, pacienteId, data, status });
  }

  beforeAll(async () => {
    c = await cadastrar(app, { clinica: 'Clínica das Comissões', nome: 'Gina Gestora' });
    zeca = await ficha('Zeca Valor', { comissao: 35.5, valor_consulta: 200 });
    rui = await ficha('Rui Arredonda', { comissao: 50 });
    const inativa = await ficha('Ina Inativa', { comissao: 40, ativo: false });
    const excluida = await ficha('Exa Excluída', { comissao: 40, excluida: true });

    const pacote10 = await pacotePeloNome(banco.dono, c.clinicaId, 'Pacote 10 sessões');
    const pacoteTres = await novoPacote(banco.dono, c.clinicaId, { nome: 'Pacote Três', valor: 100, sessoes: 3 });
    const comPacote = await novoPaciente(banco.dono, c.clinicaId, { nome: 'Paula Pacote' });
    await banco.dono.updateTable('pacientes').set({ pacote_id: pacote10 }).where('id', '=', comPacote).execute();
    const semPacote = await novoPaciente(banco.dono, c.clinicaId, { nome: 'Sergio Sem' });
    const doTres = await novoPaciente(banco.dono, c.clinicaId, { nome: 'Tereza Três' });
    await banco.dono.updateTable('pacientes').set({ pacote_id: pacoteTres }).where('id', '=', doTres).execute();

    // A gestora (comissão 40, sem valor de consulta): 2 × 140 (pacote) + 160 (avulsa) + 160 (bloqueio)
    await sessao(c.fichaId, comPacote, '2026-10-05');
    await sessao(c.fichaId, comPacote, '2026-10-06');
    await sessao(c.fichaId, semPacote, '2026-10-07');
    await sessao(c.fichaId, null, '2026-10-08');
    // não contam: agendada, de outro mês, excluída
    await sessao(c.fichaId, comPacote, '2026-10-09', 'agendada');
    await sessao(c.fichaId, comPacote, '2026-11-01');
    const excluidaSessao = await sessao(c.fichaId, comPacote, '2026-10-10');
    await banco.dono
      .updateTable('agendamentos')
      .set({ excluido_em: new Date() })
      .where('id', '=', excluidaSessao)
      .execute();
    // Zeca (35,5%, consulta de 200): 1 sessão sem pacote
    await sessao(zeca, semPacote, '2026-10-10');
    // Rui (50%): 2 sessões do pacote de 100 em 3 (33,333…)
    await sessao(rui, doTres, '2026-10-11');
    await sessao(rui, doTres, '2026-10-12');
    // As fichas inativa e excluída têm sessão e não aparecem
    await sessao(inativa, semPacote, '2026-10-13');
    await sessao(excluida, semPacote, '2026-10-14');
  });

  it('a regra do antigo, com o dinheiro arredondado só no fim: a base exata, e o valor dela', async () => {
    const r = await http().get('/api/financeiro/comissoes').query({ mes: '2026-10' }).set(de(c)).expect(200);
    expect(r.body).toEqual({
      mes: '2026-10',
      linhas: [
        {
          id: c.fichaId,
          nome: 'Gina Gestora',
          cor: '#0DA189',
          comissao: 40,
          sessoes: 4,
          base: 600,
          despesa_id: null,
          valor: 240,
        },
        // 2 × 33,333… = 66,666…: a base sai 66,67, e o valor sai da base exata (33,33), não da arredondada (33,34)
        {
          id: rui,
          nome: 'Rui Arredonda',
          cor: '#0DA189',
          comissao: 50,
          sessoes: 2,
          base: 66.67,
          despesa_id: null,
          valor: 33.33,
        },
        {
          id: zeca,
          nome: 'Zeca Valor',
          cor: '#0DA189',
          comissao: 35.5,
          sessoes: 1,
          base: 200,
          despesa_id: null,
          valor: 71,
        },
      ],
      total: 344.33,
    });
  });

  it('renomear o pacote não muda a comissão (o pacote é lido pelo id, R16)', async () => {
    const pacote10 = await pacotePeloNome(banco.dono, c.clinicaId, 'Pacote 10 sessões');
    await http().put(`/api/pacotes/${pacote10}`).set(de(c)).send({ nome: 'Pacote Dez' }).expect(200);
    const r = await http().get('/api/financeiro/comissoes').query({ mes: '2026-10' }).set(de(c)).expect(200);
    expect((r.body.linhas as Array<{ id: string; base: number }>).find((l) => l.id === c.fichaId)?.base).toBe(600);
    await http().put(`/api/pacotes/${pacote10}`).set(de(c)).send({ nome: 'Pacote 10 sessões' }).expect(200);
  });

  it('o mês padrão é o de hoje em São Paulo: às 22h30 do dia 31, ainda é outubro (R25)', async () => {
    relogio(app).fixar('2026-10-31T22:30:00-03:00');
    const r = await http().get('/api/financeiro/comissoes').set(de(c)).expect(200);
    expect(r.body.mes).toBe('2026-10');
    await http().get('/api/financeiro/comissoes').query({ mes: '2026-13' }).set(de(c)).expect(422);
  });

  it('gerar lança uma despesa por profissional com valor, e gerar de novo não duplica (R16)', async () => {
    const r = await http()
      .post('/api/financeiro/comissoes/gerar')
      .set(de(c))
      .send({ mes: '2026-10', vencimento: '2026-11-05' })
      .expect(200);
    expect(r.body).toEqual({ ok: true, criadas: 3 });
    const despesas = await banco.dono
      .selectFrom('despesas')
      .select(['descricao', 'categoria', 'fisio_id', 'competencia', 'valor', 'vencimento', 'status', 'origem'])
      .where('clinica_id', '=', c.clinicaId)
      .where('competencia', '=', '2026-10')
      .orderBy('valor', 'desc')
      .execute();
    expect(despesas).toEqual([
      {
        descricao: 'Comissão Gina Gestora · 2026-10 (4 sessões · 40%)',
        categoria: 'comissao',
        fisio_id: c.fichaId,
        competencia: '2026-10',
        valor: '240.00',
        vencimento: '2026-11-05',
        status: 'aberto',
        origem: 'comissao_gerada',
      },
      expect.objectContaining({ descricao: 'Comissão Zeca Valor · 2026-10 (1 sessões · 35.5%)', valor: '71.00' }),
      expect.objectContaining({ descricao: 'Comissão Rui Arredonda · 2026-10 (2 sessões · 50%)', valor: '33.33' }),
    ]);
    const depois = await http().get('/api/financeiro/comissoes').query({ mes: '2026-10' }).set(de(c)).expect(200);
    expect((depois.body.linhas as Array<{ despesa_id: string | null }>).every((l) => l.despesa_id !== null)).toBe(true);
    await http()
      .post('/api/financeiro/comissoes/gerar')
      .set(de(c))
      .send({ mes: '2026-10' })
      .expect(200, { ok: true, criadas: 0 });
  });

  it('a comissão lançada à mão conta como lançada; a linha sem valor não gera', async () => {
    await sessao(c.fichaId, null, '2026-09-10');
    await sessao(zeca, null, '2026-09-10');
    await novaDespesa(banco.dono, c.clinicaId, {
      fisioId: zeca,
      categoria: 'comissao',
      competencia: '2026-09',
      valor: 70,
    });
    const r = await http().post('/api/financeiro/comissoes/gerar').set(de(c)).send({ mes: '2026-09' }).expect(200);
    // Só a gestora: o Zeca já tem a dele (à mão), o Rui não tem sessão no mês
    expect(r.body).toEqual({ ok: true, criadas: 1 });
    // Duas despesas de comissão do Zeca no mês (outra à mão) não duplicam a linha dele (R16)
    await novaDespesa(banco.dono, c.clinicaId, {
      fisioId: zeca,
      categoria: 'comissao',
      competencia: '2026-09',
      valor: 1,
    });
    const mes = await http().get('/api/financeiro/comissoes').query({ mes: '2026-09' }).set(de(c)).expect(200);
    const ids = (mes.body.linhas as Array<{ id: string }>).map((l) => l.id);
    expect(ids.sort()).toEqual([c.fichaId, rui, zeca].sort());
    expect(
      (mes.body.linhas as Array<{ id: string; despesa_id: string | null }>).every((l) => l.id === rui || l.despesa_id),
    ).toBe(true);
  });

  it('duas gerações ao mesmo tempo criam uma despesa por profissional e mês (R15)', async () => {
    await sessao(c.fichaId, null, '2026-12-01');
    await sessao(zeca, null, '2026-12-02');
    const respostas = await Promise.all(
      [1, 2, 3].map(() => http().post('/api/financeiro/comissoes/gerar').set(de(c)).send({ mes: '2026-12' })),
    );
    expect(respostas.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(respostas.reduce((soma, r) => soma + (r.body as { criadas: number }).criadas, 0)).toBe(2);
    const geradas = await banco.dono
      .selectFrom('despesas')
      .select(['fisio_id'])
      .where('clinica_id', '=', c.clinicaId)
      .where('competencia', '=', '2026-12')
      .execute();
    expect(geradas.map((d) => d.fisio_id).sort()).toEqual([c.fichaId, zeca].sort());
  });

  it('sem a competência, ou com ela fora da regra, gerar dá 422', async () => {
    await http().post('/api/financeiro/comissoes/gerar').set(de(c)).send({}).expect(422);
    await http().post('/api/financeiro/comissoes/gerar').set(de(c)).send({ mes: '10/2026' }).expect(422);
  });
});
