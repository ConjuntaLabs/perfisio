import { createHash } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { RotinasService } from '../../src/infra/rotinas/rotinas.service.js';
import { CAPTCHA_VALIDO, caixaDeSaida, configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, novaSessao, novoPaciente, type Equipe } from '../apoio/clinico.js';
import { vincular } from '../apoio/identidade.js';
import { contaDePaciente, daquiA, opcoesDaClinica, perfilPublico, type ContaDePaciente } from '../apoio/p7.js';

// O agendamento online da P7 (docs/desenho.md, 4.7.1, rotas 7–11, e a rotina
// lembretes-de-sessao), pela API de verdade: a conta com o e-mail verificado
// (R23), o paciente ligado só pela conta ou pelo e-mail verificado (R8,
// L2-5), a agenda online da clínica (L2-14), a trava da pessoa (L2-10), o
// código da reserva de 130 bits com captcha e limite (R11, R12) e as datas no
// dia de São Paulo (R25).
//
// O perfil é o do fisio da clínica A; a mesma pessoa também atende na
// clínica B (outra ficha, sem o perfil).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;
let perfil: { id: string; slug: string };
let fichaNaB: string;
const http = () => request(app.getHttpServer());

const agendar = (conta: { token: string } | null, corpo: Record<string, unknown>) =>
  http()
    .post('/api/public/agendar')
    .set(conta ? { Authorization: `Bearer ${conta.token}` } : {})
    .send({ fisio_id: perfil.slug, semanas: 1, ...corpo });

/** As sessões da clínica A no dia, pelo dono */
async function sessoesDoDia(clinicaId: string, data: string) {
  return banco.dono
    .selectFrom('agendamentos')
    .selectAll()
    .where('clinica_id', '=', clinicaId)
    .where('data', '=', data)
    .where('excluido_em', 'is', null)
    .execute();
}

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
  perfil = await perfilPublico(banco.dono, eq.clinicaA, { fichaId: eq.fisio.fichaId as string, nome: 'Fábio Fisio' });
  fichaNaB = (await vincular(banco.dono, { clinicaId: eq.clinicaB, usuarioId: eq.fisio.usuarioId, papel: 'fisio' }))
    .fichaId as string;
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

describe('quem agenda (R23, docs/desenho.md, 10, item 5)', () => {
  it('sem login 401; a conta sem o e-mail verificado 403 EMAIL_NAO_VERIFICADO; o token da equipe 401; nada gravado', async () => {
    const data = daquiA(5);
    expect((await agendar(null, { data, hora: '09:00' })).status).toBe(401);
    const semVerificar = await agendar(eq.conta, { data, hora: '09:00' }).expect(403);
    expect(semVerificar.body.codigo).toBe('EMAIL_NAO_VERIFICADO');
    expect((await agendar(eq.gestor, { data, hora: '09:00' })).status).toBe(401);
    expect(await sessoesDoDia(eq.clinicaA, data)).toEqual([]);
  });
});

describe('agendar (rota 8)', () => {
  it('a reserva com o código PF- de 130 bits (só o hash e o cifrado no banco), as sessões do site, o paciente novo, o sino, o e-mail e o código no painel da gestão', async () => {
    const conta = await contaDePaciente(app, banco.dono, { nome: 'Marina Costa', telefone: '(11) 97777-1234' });
    const data = daquiA(6);
    const r = await agendar(conta, { data, hora: '10:00', semanas: 3, obs: 'Dor no ombro' }).expect(200);
    expect(r.body).toEqual({
      codigo: expect.stringMatching(/^PF-[0-9A-HJKMNP-TV-Z]{26}$/),
      hora: '10:00',
      criadas: [data, daquiA(13), daquiA(20)],
      conflitos: [],
      fisio_nome: 'Fábio Fisio',
    });
    const codigo = r.body.codigo as string;

    const reserva = await banco.dono
      .selectFrom('reservas')
      .selectAll()
      .where('conta_id', '=', conta.id)
      .executeTakeFirstOrThrow();
    expect(reserva.codigo_hash).toBe(createHash('sha256').update(codigo).digest('hex'));
    expect(reserva.codigo_cifrado).not.toContain(codigo.slice(3));
    expect(reserva.clinica_id).toBe(eq.clinicaA);
    const sessoes = await banco.dono
      .selectFrom('agendamentos')
      .selectAll()
      .where('reserva_id', '=', reserva.id)
      .orderBy('data')
      .execute();
    expect(sessoes.map((s) => [s.tipo, s.origem, s.duracao_min, s.status, s.fisio_id])).toEqual([
      ['Avaliação inicial', 'site', 50, 'agendada', perfil.id],
      ['Sessão de tratamento', 'site', 50, 'agendada', perfil.id],
      ['Sessão de tratamento', 'site', 50, 'agendada', perfil.id],
    ]);
    expect(sessoes[0]?.obs).toBe('Agendado pelo site · Dor no ombro');
    const paciente = await banco.dono
      .selectFrom('pacientes')
      .selectAll()
      .where('id', '=', reserva.paciente_id)
      .executeTakeFirstOrThrow();
    expect(paciente).toMatchObject({
      nome: 'Marina Costa',
      telefone: '(11) 97777-1234',
      email: conta.email,
      conta_id: conta.id,
      fisio_id: perfil.id,
      status: 'avaliacao',
      queixa: 'Dor no ombro',
    });

    const sino = await banco.dono
      .selectFrom('notificacoes')
      .selectAll()
      .where('clinica_id', '=', eq.clinicaA)
      .where('titulo', '=', 'Novo agendamento pelo site')
      .execute();
    expect(sino).toHaveLength(1);
    expect(sino[0]).toMatchObject({ fisio_id: perfil.id, tipo: 'agenda', link: '/app/agenda.html' });
    expect(sino[0]?.texto).toContain('(3 sessões) com Fábio Fisio');
    const email = caixaDeSaida(app).ultimoPara(conta.email);
    expect(email?.html).toContain(codigo);
    expect(email?.html).toContain(`http://site.teste/fisioterapeuta-sao-paulo-sp/${perfil.slug}`);
    const auditoria = await banco.dono
      .selectFrom('auditoria')
      .select(['acao', 'clinica_id'])
      .where('recurso_id', '=', reserva.id)
      .execute();
    expect(auditoria).toEqual([{ acao: 'reserva.criar', clinica_id: eq.clinicaA }]);

    // O painel: a gestão e a recepção veem o código na sessão (quem liga com ele); o fisio não
    const filtro = `/api/sessoes?from=${data}&to=${data}`;
    const daGestao = await http().get(filtro).set(de(eq.gestor)).expect(200);
    expect(daGestao.body.find((s: { id: string }) => s.id === sessoes[0]?.id)?.reserva).toBe(codigo);
    const daRecepcao = await http().get(filtro).set(de(eq.recepcao)).expect(200);
    expect(daRecepcao.body.find((s: { id: string }) => s.id === sessoes[0]?.id)?.reserva).toBe(codigo);
    const doFisio = await http().get(filtro).set(de(eq.fisio)).expect(200);
    expect(doFisio.body.find((s: { id: string }) => s.id === sessoes[0]?.id)?.reserva).toBeNull();
  });

  it('R8: o telefone de um paciente que existe não liga — nasce outro paciente, e o de antes continua sem conta', async () => {
    const existente = await banco.dono
      .insertInto('pacientes')
      .values({ clinica_id: eq.clinicaA, nome: 'Dona do Telefone', telefone: '(11) 96666-5555' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const conta = await contaDePaciente(app, banco.dono, { nome: 'Outra Pessoa', telefone: '(11) 96666-5555' });
    await agendar(conta, { data: daquiA(7), hora: '11:00', telefone: '11966665555' }).expect(200);
    const doTelefone = await banco.dono
      .selectFrom('pacientes')
      .select(['id', 'conta_id', 'nome'])
      .where('clinica_id', '=', eq.clinicaA)
      .where('telefone_digitos', '=', '11966665555')
      .orderBy('criado_em')
      .execute();
    expect(doTelefone).toEqual([
      { id: existente.id, conta_id: null, nome: 'Dona do Telefone' },
      { id: expect.any(String), conta_id: conta.id, nome: 'Outra Pessoa' },
    ]);
  });

  it('o e-mail verificado da conta liga o paciente sem conta com o mesmo e-mail; o agendamento seguinte usa o mesmo paciente; o telefone só preenche o novo', async () => {
    const conta = await contaDePaciente(app, banco.dono, { nome: 'Rosa Ribeiro' });
    const ficha = await banco.dono
      .insertInto('pacientes')
      .values({ clinica_id: eq.clinicaA, nome: 'Rosa Ribeiro', email: conta.email, telefone: '(11) 95555-0000' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await agendar(conta, { data: daquiA(8), hora: '08:00', telefone: '(21) 94444-1111' }).expect(200);
    await agendar(conta, { data: daquiA(9), hora: '08:00' }).expect(200);
    const daConta = await banco.dono
      .selectFrom('pacientes')
      .select(['id', 'telefone'])
      .where('conta_id', '=', conta.id)
      .execute();
    expect(daConta).toEqual([{ id: ficha.id, telefone: '(11) 95555-0000' }]);
    const ligou = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'paciente.ligar_conta')
      .where('recurso_id', '=', ficha.id)
      .execute();
    expect(ligou).toEqual([{ detalhes: { pelo: 'email_verificado' } }]);
  });

  it('a agenda online desligada na clínica: 403 AGENDA_ONLINE_DESLIGADA, nada gravado (L2-14, R28); a clínica nova nasce com ela ligada', async () => {
    const nova = await banco.dono
      .selectFrom('clinicas')
      .select('perfil')
      .where('id', '=', eq.clinicaA)
      .executeTakeFirstOrThrow();
    expect(nova.perfil).toMatchObject({ agenda_online: true });
    await opcoesDaClinica(banco.dono, eq.clinicaA, { agenda_online: false });
    try {
      const conta = await contaDePaciente(app, banco.dono);
      const data = daquiA(10);
      const r = await agendar(conta, { data, hora: '09:00' }).expect(403);
      expect(r.body.codigo).toBe('AGENDA_ONLINE_DESLIGADA');
      expect(await sessoesDoDia(eq.clinicaA, data)).toEqual([]);
      expect(await banco.dono.selectFrom('pacientes').select('id').where('conta_id', '=', conta.id).execute()).toEqual(
        [],
      );
      // O perfil mostra o local com a agenda desligada (o front esconde o botão)
      const doPerfil = await http().get(`/api/public/profissionais/${perfil.slug}`).expect(200);
      expect(doPerfil.body.locais[0]).toMatchObject({ clinica_id: eq.clinicaA, agenda_online: false });
    } finally {
      await opcoesDaClinica(banco.dono, eq.clinicaA, { agenda_online: true });
    }
  });

  it('o horário: hora fora das 06:00–22:00 e data passada pelo relógio de São Paulo (22:30 em Brasília: o amanhã de lá ainda é amanhã) dão 422', async () => {
    relogio(app).fixar('2026-12-10T22:30:00-03:00');
    const conta = await contaDePaciente(app, banco.dono);
    const antes = await agendar(conta, { data: '2026-12-11', hora: '05:30' }).expect(422);
    expect(antes.body).toMatchObject({ codigo: 'HORARIO_INVALIDO', campo: 'hora' });
    expect((await agendar(conta, { data: '2026-12-11', hora: '22:30' })).status).toBe(422);
    const passou = await agendar(conta, { data: '2026-12-10', hora: '21:00' }).expect(422);
    expect(passou.body).toMatchObject({ codigo: 'HORARIO_INVALIDO', campo: 'data' });
    expect((await agendar(conta, { data: '2026-12-09', hora: '10:00' })).status).toBe(422);
    // Em UTC já é dia 11, mas em São Paulo amanhã é dia 11: agenda
    await agendar(conta, { data: '2026-12-11', hora: '08:00' }).expect(200);
    expect((await agendar(conta, { data: daquiA(2), hora: '9h' })).status).toBe(422);
    expect((await agendar(conta, { data: daquiA(2), hora: '09:00', semanas: 13 })).status).toBe(422);
  });

  it('o choque em todas as clínicas da pessoa: a sessão da clínica B ocupa o horário; das 3 semanas, a que choca vai para os conflitos', async () => {
    const conta = await contaDePaciente(app, banco.dono);
    const segunda = daquiA(21);
    await novaSessao(banco.dono, eq.clinicaB, { fisioId: fichaNaB, data: segunda, hora: '15:30', duracaoMin: 60 });
    const r = await agendar(conta, { data: daquiA(14), hora: '16:00', semanas: 3 }).expect(200);
    expect(r.body.criadas).toEqual([daquiA(14), daquiA(28)]);
    expect(r.body.conflitos).toEqual([segunda]);
    // Todas chocam: 409, e nada fica gravado (nem o paciente)
    const outra = await contaDePaciente(app, banco.dono);
    const nada = await agendar(outra, { data: daquiA(14), hora: '16:30' }).expect(409);
    expect(nada.body.codigo).toBe('HORARIOS_OCUPADOS');
    expect(await banco.dono.selectFrom('pacientes').select('id').where('conta_id', '=', outra.id).execute()).toEqual(
      [],
    );
  });

  it('dois agendamentos no mesmo horário, ao mesmo tempo, criam um (L2-10: a pessoa fica travada)', async () => {
    const [a, b] = [await contaDePaciente(app, banco.dono), await contaDePaciente(app, banco.dono)];
    const data = daquiA(15);
    const respostas = await Promise.all([agendar(a, { data, hora: '14:00' }), agendar(b, { data, hora: '14:00' })]);
    expect(respostas.map((r) => r.status).sort()).toEqual([200, 409]);
    const doHorario = (await sessoesDoDia(eq.clinicaA, data)).filter((s) => s.hora === '14:00:00');
    expect(doHorario).toHaveLength(1);
  });

  it('o local: a ficha da outra clínica da pessoa agenda lá, com o paciente de lá; um local que não é da pessoa dá 422', async () => {
    const conta = await contaDePaciente(app, banco.dono);
    const data = daquiA(16);
    const r = await agendar(conta, { data, hora: '10:00', local: fichaNaB }).expect(200);
    const naB = await sessoesDoDia(eq.clinicaB, data);
    expect(naB.map((s) => [s.fisio_id, s.origem])).toEqual([[fichaNaB, 'site']]);
    expect(r.body.codigo).toMatch(/^PF-/);
    const paciente = await banco.dono
      .selectFrom('pacientes')
      .select('clinica_id')
      .where('conta_id', '=', conta.id)
      .execute();
    expect(paciente).toEqual([{ clinica_id: eq.clinicaB }]);
    // O choque vale entre as clínicas: o mesmo horário no perfil (clínica A) choca
    const outra = await contaDePaciente(app, banco.dono);
    expect((await agendar(outra, { data, hora: '10:20' })).status).toBe(409);
    const estranho = await agendar(outra, { data, hora: '18:00', local: eq.colega.fichaId }).expect(422);
    expect(estranho.body.codigo).toBe('LOCAL_INVALIDO');
  });

  it('o perfil que não é público (ou não existe) dá 404; o username antigo leva ao atual', async () => {
    const conta = await contaDePaciente(app, banco.dono);
    expect((await agendar(conta, { fisio_id: eq.colega.fichaId, data: daquiA(4), hora: '09:00' })).status).toBe(404);
    expect((await agendar(conta, { fisio_id: 'nao-existe', data: daquiA(4), hora: '09:00' })).status).toBe(404);
    await banco.dono
      .insertInto('fisio_slugs_antigos')
      .values({ slug: `${perfil.slug}-antigo`, clinica_id: eq.clinicaA, fisio_id: perfil.id })
      .execute();
    await agendar(conta, { fisio_id: `${perfil.slug}-antigo`, data: daquiA(4), hora: '19:00' }).expect(200);
  });

  it('o limite: 10 agendamentos por conta por dia; o 11º dá 429', async () => {
    const conta = await contaDePaciente(app, banco.dono);
    for (let i = 0; i < 10; i++) {
      const r = await agendar(conta, { data: daquiA(30 + i), hora: '07:00' });
      expect(r.status).toBe(200);
    }
    const r = await agendar(conta, { data: daquiA(41), hora: '07:00' }).expect(429);
    expect(r.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });
});

describe('a reserva pelo código (rotas 9–11; R11, R12)', () => {
  let conta: ContaDePaciente;
  let codigo: string;
  let primeira: string;

  beforeAll(async () => {
    conta = await contaDePaciente(app, banco.dono, { nome: 'Lia Lima' });
    const r = await agendar(conta, { data: daquiA(17), hora: '09:00', semanas: 2 }).expect(200);
    codigo = r.body.codigo;
    primeira = (
      await banco.dono
        .selectFrom('agendamentos')
        .select('id')
        .where('data', '=', daquiA(17))
        .where('hora', '=', '09:00')
        .where('clinica_id', '=', eq.clinicaA)
        .executeTakeFirstOrThrow()
    ).id;
  });

  it('GET: as sessões agendadas de hoje em diante (= antigo); o código em minúsculas e com O no lugar do 0 também vale', async () => {
    const r = await http().get(`/api/public/reserva/${codigo}`).expect(200);
    expect(r.body).toEqual([
      {
        id: primeira,
        data: daquiA(17),
        hora: '09:00',
        tipo: 'Avaliação inicial',
        fisio_nome: 'Fábio Fisio',
        fisio_id: perfil.id,
      },
      expect.objectContaining({ data: daquiA(24), tipo: 'Sessão de tratamento' }),
    ]);
    const digitado = codigo.toLowerCase().replace(/0/g, 'o');
    expect((await http().get(`/api/public/reserva/${digitado}`)).status).toBe(200);
  });

  it('o código errado dá 404 e conta: a 21ª errada no IP dá 429, mesmo com o código certo (L2-7)', async () => {
    for (let i = 0; i < 20; i++) {
      const errado = i % 2 ? 'PF-123' : `PF-${'0'.repeat(26)}`;
      expect((await http().get(`/api/public/reserva/${errado}`)).status).toBe(404);
    }
    const bloqueado = await http().get(`/api/public/reserva/${codigo}`).expect(429);
    expect(bloqueado.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });

  it('remarcar: sem captcha 422 CAPTCHA_INVALIDO; a sessão de outra reserva 404; o choque 409; o novo horário vale, o lembrete volta a valer e a clínica é avisada', async () => {
    const semCaptcha = await http()
      .post(`/api/public/reserva/${codigo}/remarcar`)
      .send({ sessao_id: primeira, data: daquiA(18), hora: '11:00' })
      .expect(422);
    expect(semCaptcha.body).toMatchObject({ codigo: 'CAPTCHA_INVALIDO', campo: 'captcha' });
    const alheia = await novaSessao(banco.dono, eq.clinicaA, { fisioId: perfil.id, data: daquiA(18) });
    await http()
      .post(`/api/public/reserva/${codigo}/remarcar`)
      .send({ sessao_id: alheia, data: daquiA(18), hora: '11:00', captcha: CAPTCHA_VALIDO })
      .expect(404);
    await novaSessao(banco.dono, eq.clinicaB, { fisioId: fichaNaB, data: daquiA(18), hora: '12:00' });
    const choque = await http()
      .post(`/api/public/reserva/${codigo}/remarcar`)
      .send({ sessao_id: primeira, data: daquiA(18), hora: '12:30', captcha: CAPTCHA_VALIDO })
      .expect(409);
    expect(choque.body.codigo).toBe('CHOQUE_DE_AGENDA');
    // Mudar só meia hora no mesmo dia não choca com a própria sessão
    await banco.dono
      .updateTable('agendamentos')
      .set({ lembrete_enviado_em: new Date() })
      .where('id', '=', primeira)
      .execute();
    const r = await http()
      .post(`/api/public/reserva/${codigo}/remarcar`)
      .send({ sessao_id: primeira, data: daquiA(17), hora: '09:30', captcha: CAPTCHA_VALIDO })
      .expect(200);
    expect(r.body).toEqual({ ok: true, data: daquiA(17), hora: '09:30' });
    const depois = await banco.dono
      .selectFrom('agendamentos')
      .select(['data', 'hora', 'lembrete_enviado_em'])
      .where('id', '=', primeira)
      .executeTakeFirstOrThrow();
    expect(depois).toEqual({ data: daquiA(17), hora: '09:30:00', lembrete_enviado_em: null });
    const aviso = await banco.dono
      .selectFrom('notificacoes')
      .select(['texto', 'fisio_id'])
      .where('titulo', '=', 'Paciente remarcou pelo site')
      .executeTakeFirstOrThrow();
    expect(aviso).toMatchObject({ fisio_id: perfil.id });
    expect(aviso.texto).toContain('Lia Lima');
  });

  it('cancelar: sem captcha 422; cancela, libera o horário e avisa (cancelamento); cancelada, some da reserva', async () => {
    expect((await http().post(`/api/public/reserva/${codigo}/cancelar`).send({ sessao_id: primeira })).status).toBe(
      422,
    );
    await http()
      .post(`/api/public/reserva/${codigo}/cancelar`)
      .send({ sessao_id: primeira, captcha: CAPTCHA_VALIDO })
      .expect(200, { ok: true });
    const s = await banco.dono
      .selectFrom('agendamentos')
      .select('status')
      .where('id', '=', primeira)
      .executeTakeFirstOrThrow();
    expect(s.status).toBe('cancelada');
    const aviso = await banco.dono
      .selectFrom('notificacoes')
      .select('tipo')
      .where('titulo', '=', 'Paciente cancelou pelo site')
      .executeTakeFirstOrThrow();
    expect(aviso.tipo).toBe('cancelamento');
    const r = await http().get(`/api/public/reserva/${codigo}`).expect(200);
    expect(r.body.map((x: { id: string }) => x.id)).not.toContain(primeira);
    // O horário ficou livre: outra conta agenda nele
    const outra = await contaDePaciente(app, banco.dono);
    await agendar(outra, { data: daquiA(17), hora: '09:30' }).expect(200);
  });

  it('remarcar e cancelar: 10 por IP por hora; a 11ª tentativa dá 429', async () => {
    for (let i = 0; i < 10; i++) {
      await http().post(`/api/public/reserva/${codigo}/cancelar`).send({ sessao_id: primeira });
    }
    expect((await http().post(`/api/public/reserva/${codigo}/cancelar`).send({ sessao_id: primeira })).status).toBe(
      429,
    );
  });
});

describe('a rotina lembretes-de-sessao (docs/desenho.md, 6)', () => {
  it('entre 24 h e 23 h antes da sessão do site, uma vez; a do painel não; remarcada volta a lembrar', async () => {
    const conta = await contaDePaciente(app, banco.dono, { nome: 'Nina Nunes' });
    // A sessão daqui a 19 dias, às 21:30 (dentro do prazo da sessão de login da conta, que o relógio da API confere)
    const dia = daquiA(19);
    const diaSeguinte = daquiA(22);
    const instante = (data: string, horasAntes: number) =>
      new Date(new Date(`${data}T21:30:00-03:00`).getTime() - horasAntes * 3_600_000);
    const r = await agendar(conta, { data: dia, hora: '21:30' }).expect(200);
    const doPainel = await novaSessao(banco.dono, eq.clinicaA, {
      fisioId: eq.colega.fichaId as string,
      pacienteId: await novoPaciente(banco.dono, eq.clinicaA),
      data: dia,
      hora: '21:30',
    });
    const rotinas = app.get(RotinasService, { strict: false });
    const caixa = caixaDeSaida(app);
    const lembretes = () => caixa.enviados.filter((m) => m.para === conta.email && m.assunto.startsWith('Lembrete'));
    caixa.esvaziar();
    // 25 h antes: ainda não
    relogio(app).fixar(instante(dia, 25));
    await rotinas.executarAgora('lembretes-de-sessao');
    expect(lembretes()).toEqual([]);
    // 23 h 30 antes: sai, com o código e o link do perfil; a sessão do painel não ganha lembrete
    relogio(app).fixar(instante(dia, 23.5));
    await rotinas.executarAgora('lembretes-de-sessao');
    expect(lembretes()).toHaveLength(1);
    expect(lembretes()[0]?.html).toContain(r.body.codigo);
    expect(lembretes()[0]?.html).toContain(perfil.slug);
    const painel = await banco.dono
      .selectFrom('agendamentos')
      .select('lembrete_enviado_em')
      .where('id', '=', doPainel)
      .executeTakeFirstOrThrow();
    expect(painel.lembrete_enviado_em).toBeNull();
    // Uma vez só
    await rotinas.executarAgora('lembretes-de-sessao');
    expect(lembretes()).toHaveLength(1);
    // Remarcada para outro dia, volta a valer
    const sessao = await banco.dono
      .selectFrom('agendamentos')
      .select('id')
      .where('origem', '=', 'site')
      .where('data', '=', dia)
      .where('hora', '=', '21:30')
      .executeTakeFirstOrThrow();
    await http()
      .post(`/api/public/reserva/${r.body.codigo}/remarcar`)
      .send({ sessao_id: sessao.id, data: diaSeguinte, hora: '21:30', captcha: CAPTCHA_VALIDO })
      .expect(200);
    relogio(app).fixar(instante(diaSeguinte, 23.5));
    await rotinas.executarAgora('lembretes-de-sessao');
    expect(lembretes()).toHaveLength(2);
  });
});

describe('a agenda pública (rota 7)', () => {
  it('só data, hora e duração, da pessoa em todas as clínicas; o username antigo e o uuid valem; mais de 62 dias 422; o perfil que não é público 404', async () => {
    const dia = daquiA(25);
    const paciente = await novoPaciente(banco.dono, eq.clinicaB, { nome: 'Segredo da Silva' });
    await novaSessao(banco.dono, eq.clinicaB, {
      fisioId: fichaNaB,
      pacienteId: paciente,
      data: dia,
      hora: '13:00',
      duracaoMin: 60,
    });
    const r = await http().get(`/api/public/agenda/${perfil.id}?from=${dia}&to=${dia}`).expect(200);
    expect(r.body).toEqual([{ data: dia, hora: '13:00', duracao: '1h' }]);
    expect(JSON.stringify(r.body)).not.toContain('Segredo');
    expect((await http().get(`/api/public/agenda/${perfil.slug}-antigo?from=${dia}&to=${dia}`)).status).toBe(200);
    const longe = await http()
      .get(`/api/public/agenda/${perfil.slug}?from=${daquiA(1)}&to=${daquiA(64)}`)
      .expect(422);
    expect(longe.body.codigo).toBe('INTERVALO_INVALIDO');
    expect((await http().get(`/api/public/agenda/${perfil.slug}?from=${daquiA(1)}`)).status).toBe(422);
    expect((await http().get(`/api/public/agenda/${eq.colega.fichaId}?from=${dia}&to=${dia}`)).status).toBe(404);
  });
});

describe('as decisões à espera do produto, atrás da configuração', () => {
  it('CONTA_EXIGE_EMAIL_VERIFICADO=0 deixa a conta sem verificação agendar; EXIGIR_AGENDA_ONLINE=0 ignora a opção da clínica', async () => {
    const solto = await criarAppDeTeste(
      configDeTeste(banco.urlApp, { CONTA_EXIGE_EMAIL_VERIFICADO: false, EXIGIR_AGENDA_ONLINE: false }),
    );
    try {
      await opcoesDaClinica(banco.dono, eq.clinicaA, { agenda_online: false });
      const conta = await contaDePaciente(solto, banco.dono, { verificada: false });
      await request(solto.getHttpServer())
        .post('/api/public/agendar')
        .set({ Authorization: `Bearer ${conta.token}` })
        .send({ fisio_id: perfil.slug, data: daquiA(50), hora: '10:00' })
        .expect(200);
      // E a conta sem verificação não liga paciente pelo e-mail: nasce um novo
      const pacientes = await banco.dono
        .selectFrom('pacientes')
        .select('conta_id')
        .where('conta_id', '=', conta.id)
        .execute();
      expect(pacientes).toHaveLength(1);
    } finally {
      await opcoesDaClinica(banco.dono, eq.clinicaA, { agenda_online: true });
      await solto.close();
    }
  });
});
