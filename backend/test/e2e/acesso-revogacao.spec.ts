import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { hashDeToken } from '../../src/infra/cripto/cripto.js';
import { RotinasService } from '../../src/infra/rotinas/rotinas.service.js';
import { configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { ControleDeAcessoP1 } from '../apoio/controles-de-acesso.js';
import { cadastrar, comToken, criarUsuario, entrar, vincular } from '../apoio/identidade.js';

// Quando a sessão cai (docs/desenho.md, 3.1): o acesso removido (R1), a
// clínica tirada do ar (R7), o superadmin rebaixado (R14), a impersonação
// (marcada, auditada, com prazo e sem poderes da plataforma) e as rotinas
// que limpam o que venceu.

let banco: BancoDeTeste;
let app: NestExpressApplication;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [ControleDeAcessoP1]);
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

async function superadmin() {
  const conta = await criarUsuario(banco.dono, { superadmin: true, nome: 'Sara Admin' });
  return { ...conta, token: await entrar(app, conta.email) };
}

describe('o acesso removido (R1)', () => {
  it('a clínica que tirou o acesso fica fechada na hora (sem_vinculo); a última derruba todas as sessões (401)', async () => {
    const clinicaA = await cadastrar(app, { clinica: 'Clínica A' });
    const clinicaB = await cadastrar(app, { clinica: 'Clínica B' });
    const fisio = await criarUsuario(banco.dono, { padrao: clinicaA.clinicaId });
    await vincular(banco.dono, { clinicaId: clinicaA.clinicaId, usuarioId: fisio.usuarioId, papel: 'fisio' });
    await vincular(banco.dono, { clinicaId: clinicaB.clinicaId, usuarioId: fisio.usuarioId, papel: 'fisio' });
    const token = await entrar(app, fisio.email);
    const outraSessao = await entrar(app, fisio.email);

    const r1 = await request(app.getHttpServer())
      .delete(`/api/_p1/acesso/${fisio.usuarioId}`)
      .set(comToken(clinicaA.token))
      .expect(200);
    expect(r1.body).toEqual({ removido: 1, revogadas: 0 });
    const fechada = await request(app.getHttpServer())
      .get('/api/_p1/qualquer-papel')
      .set(comToken(token, clinicaA.clinicaId))
      .expect(403);
    expect(fechada.body.codigo).toBe('sem_vinculo');
    // A outra clínica continua, e sem o header a padrão passa a ser ela
    await request(app.getHttpServer())
      .get('/api/_p1/qualquer-papel')
      .set(comToken(token, clinicaB.clinicaId))
      .expect(200);
    const semHeader = await request(app.getHttpServer())
      .get('/api/_p1/qualquer-papel')
      .set(comToken(token))
      .expect(200);
    expect(semHeader.body.clinica).toBe(clinicaB.clinicaId);

    const r2 = await request(app.getHttpServer())
      .delete(`/api/_p1/acesso/${fisio.usuarioId}`)
      .set(comToken(clinicaB.token))
      .expect(200);
    expect(r2.body).toEqual({ removido: 1, revogadas: 2 });
    for (const sessao of [token, outraSessao]) {
      const r = await request(app.getHttpServer()).get('/api/me').set(comToken(sessao)).expect(401);
      expect(r.body.codigo).toBe('SESSAO_ENCERRADA');
    }
    const motivos = await banco.dono
      .selectFrom('sessoes')
      .select('motivo_revogacao')
      .where('usuario_id', '=', fisio.usuarioId)
      .execute();
    expect(motivos.map((m) => m.motivo_revogacao)).toEqual(['acesso_removido', 'acesso_removido']);
  });

  it('o último gestor não sai: 409 ULTIMO_GESTOR, e nada muda', async () => {
    const gestora = await cadastrar(app);
    const r = await request(app.getHttpServer())
      .delete(`/api/_p1/acesso/${gestora.usuarioId}`)
      .set(comToken(gestora.token))
      .expect(409);
    expect(r.body).toMatchObject({ codigo: 'ULTIMO_GESTOR', erro: 'A clínica precisa de pelo menos um gestor.' });
    await request(app.getHttpServer()).get('/api/me').set(comToken(gestora.token)).expect(200);
  });
});

describe('a clínica tirada do ar (R7)', () => {
  it('caem as sessões de quem só tinha vínculo com ela; quem atende em outra clínica no ar continua', async () => {
    const admin = await superadmin();
    const desativada = await cadastrar(app, { clinica: 'Clínica Fechada' });
    const outra = await cadastrar(app, { clinica: 'Clínica Aberta' });
    const fisio = await criarUsuario(banco.dono, { padrao: desativada.clinicaId });
    await vincular(banco.dono, { clinicaId: desativada.clinicaId, usuarioId: fisio.usuarioId, papel: 'fisio' });
    await vincular(banco.dono, { clinicaId: outra.clinicaId, usuarioId: fisio.usuarioId, papel: 'fisio' });
    const tokenDoFisio = await entrar(app, fisio.email);

    // A P5 desativa (PATCH ativa:false); o guard já recusa a clínica na próxima requisição
    await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', desativada.clinicaId).execute();
    const r = await request(app.getHttpServer())
      .get('/api/_p1/qualquer-papel')
      .set(comToken(desativada.token))
      .expect(403);
    expect(r.body.codigo).toBe('CLINICA_DESATIVADA');

    const revogacao = await request(app.getHttpServer())
      .post(`/api/_p1/tirar-do-ar/${desativada.clinicaId}`)
      .set(comToken(admin.token))
      .expect(200);
    expect(revogacao.body).toEqual({ revogadas: 1 });
    await request(app.getHttpServer()).get('/api/me').set(comToken(desativada.token)).expect(401);
    // O fisio atende na outra clínica: a sessão continua, e a clínica padrão passa a ser a que está no ar
    const me = await request(app.getHttpServer()).get('/api/me').set(comToken(tokenDoFisio)).expect(200);
    expect(me.body.clinica_id).toBe(outra.clinicaId);
    expect(me.body.vinculos.map((v: { clinica_id: string }) => v.clinica_id)).toEqual([outra.clinicaId]);
  });

  it('só a plataforma tira uma clínica do ar: o gestor recebe 403', async () => {
    const gestora = await cadastrar(app);
    await request(app.getHttpServer())
      .post(`/api/_p1/tirar-do-ar/${gestora.clinicaId}`)
      .set(comToken(gestora.token))
      .expect(403);
  });
});

describe('o superadmin (R14)', () => {
  it('as rotas da plataforma leem a flag a cada requisição: rebaixado no banco, a próxima dá 403', async () => {
    const admin = await superadmin();
    const r = await request(app.getHttpServer()).get('/api/_p1/plataforma').set(comToken(admin.token)).expect(200);
    expect(r.body).toMatchObject({ escopo: 'plataforma', staff: admin.usuarioId, clinica: null, papel: null });
    await banco.dono.updateTable('usuarios').set({ superadmin: false }).where('id', '=', admin.usuarioId).execute();
    const rebaixado = await request(app.getHttpServer())
      .get('/api/_p1/plataforma')
      .set(comToken(admin.token))
      .expect(403);
    expect(rebaixado.body.codigo).toBe('SEM_PERMISSAO');
  });

  it('um gestor comum não entra na plataforma; o superadmin não entra numa clínica (sem_vinculo)', async () => {
    const gestora = await cadastrar(app);
    await request(app.getHttpServer()).get('/api/_p1/plataforma').set(comToken(gestora.token)).expect(403);
    const admin = await superadmin();
    const r = await request(app.getHttpServer())
      .get('/api/_p1/qualquer-papel')
      .set(comToken(admin.token, gestora.clinicaId))
      .expect(403);
    expect(r.body.codigo).toBe('sem_vinculo');
    await request(app.getHttpServer()).get('/api/_p1/qualquer-papel').set(comToken(admin.token)).expect(403);
  });
});

describe('a impersonação', () => {
  it('o superadmin entra como gestor da clínica, por uma sessão própria, marcada e auditada com o motivo', async () => {
    const admin = await superadmin();
    const clinica = await cadastrar(app, { clinica: 'Clínica Suporte' });
    const r = await request(app.getHttpServer())
      .post(`/api/_p1/impersonar/${clinica.clinicaId}`)
      .set(comToken(admin.token))
      .send({ motivo: 'chamado 123' })
      .expect(200);
    expect(r.body).toEqual({
      token: expect.stringMatching(/^pfs_/),
      usuario: {
        id: admin.usuarioId,
        clinica_id: clinica.clinicaId,
        nome: 'Sara Admin',
        email: admin.email,
        perfil: 'gestor',
        fisio_id: null,
        clinica_nome: 'Clínica Suporte',
        superadmin: false,
        email_verificado: true,
        impersonando: true,
      },
    });
    const token = r.body.token as string;

    const me = await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(200);
    expect(me.body).toMatchObject({
      id: admin.usuarioId,
      clinica_id: clinica.clinicaId,
      perfil: 'gestor',
      fisio_id: null,
      impersonando: true,
      superadmin: false,
    });
    const noBanco = await request(app.getHttpServer()).get('/api/_p1/so-gestor').set(comToken(token)).expect(200);
    expect(noBanco.body).toMatchObject({
      staff: admin.usuarioId,
      clinica: clinica.clinicaId,
      papel: 'gestor',
      impersonando: true,
    });

    // Toda ação dentro dela sai na auditoria com impersonacao = true e o id do superadmin
    await request(app.getHttpServer()).post('/api/_p1/acao-auditada').set(comToken(token)).expect(200);
    const acao = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'clinica_id', 'impersonacao', 'sessao_id'])
      .where('acao', '=', 'teste.acao')
      .executeTakeFirstOrThrow();
    const sessao = await banco.dono
      .selectFrom('sessoes')
      .select(['id', 'impersonacao_clinica_id', 'impersonacao_motivo', 'expira_em', 'criado_em'])
      .where('token_hash', '=', hashDeToken(token))
      .executeTakeFirstOrThrow();
    expect(acao).toEqual({
      usuario_id: admin.usuarioId,
      clinica_id: clinica.clinicaId,
      impersonacao: true,
      sessao_id: sessao.id,
    });
    expect(sessao).toMatchObject({ impersonacao_clinica_id: clinica.clinicaId, impersonacao_motivo: 'chamado 123' });
    const inicio = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'clinica_id', 'detalhes'])
      .where('acao', '=', 'impersonacao.iniciar')
      .where('recurso_id', '=', sessao.id)
      .executeTakeFirstOrThrow();
    expect(inicio).toMatchObject({
      usuario_id: admin.usuarioId,
      clinica_id: clinica.clinicaId,
      detalhes: { motivo: 'chamado 123', minutos: 60 },
    });
  });

  it('não abre a plataforma, a troca de senha (@SemImpersonacao) nem outra clínica; vence em 60 minutos', async () => {
    const inicio = new Date('2027-06-01T10:00:00Z');
    relogio(app).fixar(inicio);
    const admin = await superadmin();
    const clinica = await cadastrar(app);
    const outra = await cadastrar(app);
    const r = await request(app.getHttpServer())
      .post(`/api/_p1/impersonar/${clinica.clinicaId}`)
      .set(comToken(admin.token))
      .expect(200);
    const token = r.body.token as string;

    for (const [metodo, rota] of [
      ['get', '/api/_p1/plataforma'],
      ['put', '/api/auth/senha'],
      ['post', '/api/_p1/so-fora-da-impersonacao'],
    ] as const) {
      const recusa = await request(app.getHttpServer())
        [metodo](rota)
        .set(comToken(token))
        .send({ nova_senha: 'qualquer-coisa-1' })
        .expect(403);
      expect(recusa.body.codigo).toBe('NAO_NA_IMPERSONACAO');
    }
    const outraClinica = await request(app.getHttpServer())
      .get('/api/_p1/qualquer-papel')
      .set(comToken(token, outra.clinicaId))
      .expect(403);
    expect(outraClinica.body.codigo).toBe('sem_vinculo');
    // O superadmin segue com a sessão dele, que abre a plataforma
    await request(app.getHttpServer()).get('/api/_p1/plataforma').set(comToken(admin.token)).expect(200);

    relogio(app).fixar(new Date(inicio.getTime() + 59 * 60_000));
    await request(app.getHttpServer()).get('/api/_p1/so-gestor').set(comToken(token)).expect(200);
    // O uso não estica a impersonação
    relogio(app).fixar(new Date(inicio.getTime() + 61 * 60_000));
    await request(app.getHttpServer()).get('/api/_p1/so-gestor').set(comToken(token)).expect(401);

    // A rotina fecha na trilha a que venceu sem sair
    const rodada = await app.get(RotinasService).executarAgora('impersonacoes-vencidas');
    // Esta e as que os casos anteriores deixaram abertas (o relógio está meses à frente)
    expect(rodada).toMatchObject({ executou: true, resultado: { encerradas: expect.any(Number) } });
    expect((rodada.resultado as { encerradas: number }).encerradas).toBeGreaterThanOrEqual(1);
    const fim = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'clinica_id', 'detalhes'])
      .where('acao', '=', 'impersonacao.encerrar')
      .where('clinica_id', '=', clinica.clinicaId)
      .executeTakeFirstOrThrow();
    expect(fim).toMatchObject({ usuario_id: admin.usuarioId, detalhes: { motivo: 'vencida' } });
    const sessao = await banco.dono
      .selectFrom('sessoes')
      .select('motivo_revogacao')
      .where('token_hash', '=', hashDeToken(token))
      .executeTakeFirstOrThrow();
    expect(sessao.motivo_revogacao).toBe('impersonacao_encerrada');
  });

  it('sair encerra só a impersonação, na trilha; a flag tirada derruba a impersonação; clínica fora do ar: 409', async () => {
    const admin = await superadmin();
    const clinica = await cadastrar(app);
    const primeira = await request(app.getHttpServer())
      .post(`/api/_p1/impersonar/${clinica.clinicaId}`)
      .set(comToken(admin.token))
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/auth/sair')
      .set(comToken(primeira.body.token))
      .send({ todas: true })
      .expect(200, { ok: true });
    await request(app.getHttpServer()).get('/api/me').set(comToken(primeira.body.token)).expect(401);
    await request(app.getHttpServer()).get('/api/_p1/plataforma').set(comToken(admin.token)).expect(200);
    const saida = await banco.dono
      .selectFrom('auditoria')
      .select(['detalhes', 'impersonacao'])
      .where('acao', '=', 'impersonacao.encerrar')
      .where('clinica_id', '=', clinica.clinicaId)
      .executeTakeFirstOrThrow();
    expect(saida).toEqual({ detalhes: { motivo: 'saiu' }, impersonacao: true });

    const segunda = await request(app.getHttpServer())
      .post(`/api/_p1/impersonar/${clinica.clinicaId}`)
      .set(comToken(admin.token))
      .expect(200);
    await banco.dono.updateTable('usuarios').set({ superadmin: false }).where('id', '=', admin.usuarioId).execute();
    await request(app.getHttpServer()).get('/api/_p1/so-gestor').set(comToken(segunda.body.token)).expect(401);
    await banco.dono.updateTable('usuarios').set({ superadmin: true }).where('id', '=', admin.usuarioId).execute();

    await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', clinica.clinicaId).execute();
    const inativa = await request(app.getHttpServer())
      .post(`/api/_p1/impersonar/${clinica.clinicaId}`)
      .set(comToken(admin.token))
      .expect(409);
    expect(inativa.body.codigo).toBe('CLINICA_INATIVA');
    await request(app.getHttpServer())
      .post('/api/_p1/impersonar/00000000-0000-4000-8000-000000000000')
      .set(comToken(admin.token))
      .expect(404);
  });

  it('a clínica desativada derruba a impersonação aberta nela', async () => {
    const admin = await superadmin();
    const clinica = await cadastrar(app);
    const r = await request(app.getHttpServer())
      .post(`/api/_p1/impersonar/${clinica.clinicaId}`)
      .set(comToken(admin.token))
      .expect(200);
    await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', clinica.clinicaId).execute();
    await request(app.getHttpServer())
      .post(`/api/_p1/tirar-do-ar/${clinica.clinicaId}`)
      .set(comToken(admin.token))
      .expect(200);
    const sessao = await banco.dono
      .selectFrom('sessoes')
      .select('motivo_revogacao')
      .where('token_hash', '=', hashDeToken(r.body.token as string))
      .executeTakeFirstOrThrow();
    expect(sessao.motivo_revogacao).toBe('clinica_desativada');
  });
});

describe('as rotinas da identidade', () => {
  it('limpeza: sessões vencidas ou revogadas há mais de 30 dias e links usados ou vencidos há mais de 7 dias', async () => {
    const conta = await cadastrar(app);
    const velha = await entrar(app, conta.email);
    const dia = 86_400_000;
    await banco.dono
      .updateTable('sessoes')
      .set({ revogada_em: new Date(Date.now() - 31 * dia), motivo_revogacao: 'saiu' })
      .where('token_hash', '=', hashDeToken(velha))
      .execute();
    await banco.dono
      .updateTable('tokens_uso_unico')
      .set({ usado_em: new Date(Date.now() - 8 * dia) })
      .where('usuario_id', '=', conta.usuarioId)
      .execute();
    const rodada = await app.get(RotinasService).executarAgora('limpeza-da-identidade');
    expect(rodada).toEqual({ executou: true, resultado: { sessoes: 1, tokens: 1 } });
    // A sessão viva fica
    await request(app.getHttpServer()).get('/api/me').set(comToken(conta.token)).expect(200);
  });

  it('o registro de acesso (Marco Civil) fica 6 meses e sai depois', async () => {
    await banco.dono
      .insertInto('registros_acesso')
      .values([
        { ip: '203.0.113.9', metodo: 'GET', rota: '/api/velha', status: 200, quando: new Date('2020-01-01T00:00:00Z') },
        { ip: '203.0.113.9', metodo: 'GET', rota: '/api/nova', status: 200 },
      ])
      .execute();
    const rodada = await app.get(RotinasService).executarAgora('expurgo-do-registro-de-acesso');
    expect(rodada).toEqual({ executou: true, resultado: { registros: 1 } });
    const restam = await banco.dono
      .selectFrom('registros_acesso')
      .select('rota')
      .where('ip', '=', '203.0.113.9')
      .execute();
    expect(restam).toEqual([{ rota: '/api/nova' }]);
  });
});
