import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { hashDeToken } from '../../src/infra/cripto/cripto.js';
import { inventarioDasRotas } from '../../src/infra/acesso/inventario.js';
import { CAPTCHA_VALIDO, caixaDeSaida, configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { ControleDeAcessoP1 } from '../apoio/controles-de-acesso.js';
import {
  cadastrar,
  comToken,
  criarClinica,
  criarUsuario,
  emailNovo,
  entrar,
  SENHA,
  tokenDoUltimoEmail,
  vincular,
} from '../apoio/identidade.js';

// O guard da P1 (docs/desenho.md, 3.1): a sessão no banco a cada requisição,
// o tipo do token, o X-Clinica, o papel do vínculo, o contexto no Postgres e
// o prazo deslizante. A regra é a do handler, em qualquer caixa (R0).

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

/** Uma clínica com a gestora (pelo cadastro), uma recepcionista e um fisio, cada um com a sua sessão */
async function equipe() {
  const gestora = await cadastrar(app);
  const recepcao = await criarUsuario(banco.dono, { padrao: gestora.clinicaId });
  await vincular(banco.dono, { clinicaId: gestora.clinicaId, usuarioId: recepcao.usuarioId, papel: 'recepcao' });
  const fisio = await criarUsuario(banco.dono, { padrao: gestora.clinicaId });
  const { fichaId } = await vincular(banco.dono, {
    clinicaId: gestora.clinicaId,
    usuarioId: fisio.usuarioId,
    papel: 'fisio',
  });
  return {
    gestora,
    recepcao: { ...recepcao, token: await entrar(app, recepcao.email) },
    fisio: { ...fisio, fichaId, token: await entrar(app, fisio.email) },
  };
}

describe('o inventário das rotas', () => {
  it('toda rota da aplicação tem uma regra de acesso declarada (a rota sem decorador quebra aqui)', () => {
    const semRegra = inventarioDasRotas(app).filter((rota) => rota.regra === undefined);
    expect(semRegra).toEqual([]);
  });

  it('as rotas da P1 têm as regras do desenho (4, P1)', () => {
    const regras = Object.fromEntries(inventarioDasRotas(app).map((r) => [r.nome, r.regra]));
    const publica = { tipo: 'publico', escopoPublico: false };
    expect(regras).toMatchObject({
      'AuthController.cadastrar': publica,
      'AuthController.google': publica,
      'AuthController.entrar': publica,
      'AuthController.verificacao': { tipo: 'usuario' },
      'AuthController.reenviarVerificacao': { tipo: 'usuario' },
      'AuthController.verificarEmail': publica,
      'AuthController.esqueciSenha': publica,
      'AuthController.redefinirSenha': publica,
      'AuthController.trocarSenha': { tipo: 'usuario' },
      'AuthController.sair': { tipo: 'usuario' },
      'MeController.eu': { tipo: 'usuario' },
      'ContaController.registrar': publica,
      'ContaController.entrar': publica,
      'ContaController.eu': { tipo: 'conta', verificada: false },
      'ContaController.google': publica,
      'ContaController.reenviarVerificacao': { tipo: 'conta', verificada: false },
      'ContaController.esqueciSenha': publica,
      'ContaController.trocarSenha': { tipo: 'conta', verificada: false },
      'ContaController.sair': { tipo: 'conta', verificada: false },
    });
  });
});

describe('a sessão e o tipo do token', () => {
  it('a regra é a do handler em qualquer caixa: /API/ME e /Api/_P1/so-gestor (R0)', async () => {
    const { gestora, fisio } = await equipe();
    await request(app.getHttpServer()).get('/API/ME').expect(401);
    await request(app.getHttpServer()).get('/API/ME').set(comToken(gestora.token)).expect(200);
    const r = await request(app.getHttpServer()).get('/Api/_P1/So-Gestor').set(comToken(fisio.token)).expect(403);
    expect(r.body.codigo).toBe('SEM_PERMISSAO');
    await request(app.getHttpServer()).get('/API/_p1/so-gestor').set(comToken(gestora.token)).expect(200);
  });

  it('o token na URL (?t=) não vale: só o header (R10)', async () => {
    const { token } = await cadastrar(app);
    await request(app.getHttpServer()).get(`/api/me?t=${token}`).expect(401);
    await request(app.getHttpServer()).get('/api/me').set('Authorization', `Basic ${token}`).expect(401);
    await request(app.getHttpServer()).get('/api/me').set('Authorization', `bearer ${token}`).expect(200);
  });

  it('o token revogado no banco cai na requisição seguinte, sem cache (R1, R26)', async () => {
    const { token } = await cadastrar(app);
    await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(200);
    await banco.dono
      .updateTable('sessoes')
      .set({ revogada_em: new Date(), motivo_revogacao: 'superadmin_revogou' })
      .where('token_hash', '=', hashDeToken(token))
      .execute();
    const r = await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(401);
    expect(r.body.codigo).toBe('SESSAO_ENCERRADA');
  });

  it('a conta bloqueada ou excluída perde as sessões na hora', async () => {
    const bloqueada = await cadastrar(app);
    const excluida = await cadastrar(app);
    await banco.dono
      .updateTable('usuarios')
      .set({ bloqueado_em: new Date() })
      .where('id', '=', bloqueada.usuarioId)
      .execute();
    await banco.dono
      .updateTable('usuarios')
      .set({ excluido_em: new Date() })
      .where('id', '=', excluida.usuarioId)
      .execute();
    await request(app.getHttpServer()).get('/api/me').set(comToken(bloqueada.token)).expect(401);
    await request(app.getHttpServer()).get('/api/me').set(comToken(excluida.token)).expect(401);
  });

  it('deslizante: 29 dias de uso contínuo mantêm a sessão; 31 dias parada a derrubam', async () => {
    const inicio = new Date('2027-03-01T12:00:00Z');
    relogio(app).fixar(inicio);
    const { token } = await cadastrar(app);
    const dia = 86_400_000;
    for (const dias of [29, 58, 87]) {
      relogio(app).fixar(new Date(inicio.getTime() + dias * dia));
      await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(200);
    }
    const sessao = await banco.dono
      .selectFrom('sessoes')
      .select('expira_em')
      .where('token_hash', '=', hashDeToken(token))
      .executeTakeFirstOrThrow();
    expect(sessao.expira_em.getTime()).toBe(inicio.getTime() + (87 + 30) * dia);
    relogio(app).fixar(new Date(inicio.getTime() + (87 + 31) * dia));
    await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(401);
  });

  it('o prazo estica no máximo uma vez por hora (o uso seguido não escreve a cada requisição)', async () => {
    const inicio = new Date('2027-05-01T12:00:00Z');
    relogio(app).fixar(inicio);
    const { token } = await cadastrar(app);
    relogio(app).fixar(new Date(inicio.getTime() + 30 * 60_000));
    await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(200);
    const depoisDeMeiaHora = await banco.dono
      .selectFrom('sessoes')
      .select('ultimo_uso_em')
      .where('token_hash', '=', hashDeToken(token))
      .executeTakeFirstOrThrow();
    expect(depoisDeMeiaHora.ultimo_uso_em.getTime()).toBe(inicio.getTime());
    relogio(app).fixar(new Date(inicio.getTime() + 61 * 60_000));
    await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(200);
    const depoisDeUmaHora = await banco.dono
      .selectFrom('sessoes')
      .select('ultimo_uso_em')
      .where('token_hash', '=', hashDeToken(token))
      .executeTakeFirstOrThrow();
    expect(depoisDeUmaHora.ultimo_uso_em.getTime()).toBe(inicio.getTime() + 61 * 60_000);
  });

  it('@SessaoOpcional: sem token ou com um inválido, visitante; com o da equipe, a sessão entra no contexto', async () => {
    const { token, usuarioId } = await cadastrar(app);
    await request(app.getHttpServer())
      .get('/api/_p1/sessao-opcional')
      .expect(200, { usuarioId: null, tipoConta: null });
    await request(app.getHttpServer())
      .get('/api/_p1/sessao-opcional')
      .set(comToken('inventado'))
      .expect(200, { usuarioId: null, tipoConta: null });
    await request(app.getHttpServer())
      .get('/api/_p1/sessao-opcional')
      .set(comToken(token))
      .expect(200, { usuarioId, tipoConta: 'staff' });
  });

  it('@DaConta({ verificada }): a conta sem o e-mail verificado recebe 403 EMAIL_NAO_VERIFICADO', async () => {
    const email = emailNovo('paciente');
    const conta = await request(app.getHttpServer())
      .post('/api/conta/registrar')
      .send({ nome: 'Paula', email, senha: SENHA, captcha: CAPTCHA_VALIDO })
      .expect(200);
    const r = await request(app.getHttpServer())
      .get('/api/_p1/conta-verificada')
      .set(comToken(conta.body.token))
      .expect(403);
    expect(r.body.codigo).toBe('EMAIL_NAO_VERIFICADO');
    await request(app.getHttpServer())
      .post('/api/auth/verificar-email')
      .send({ token: tokenDoUltimoEmail(caixaDeSaida(app), email) })
      .expect(200);
    const ok = await request(app.getHttpServer())
      .get('/api/_p1/conta-verificada')
      .set(comToken(conta.body.token))
      .expect(200);
    expect(ok.body).toMatchObject({ conta: conta.body.conta.id, staff: null, tipo: 'conta', clinica: null });
  });
});

describe('a clínica ativa e o papel do vínculo', () => {
  it('o contexto chega ao Postgres: a conta, o tipo, a clínica, o papel, a ficha e a sessão', async () => {
    const { fisio, gestora } = await equipe();
    const r = await request(app.getHttpServer()).get('/api/_p1/qualquer-papel').set(comToken(fisio.token)).expect(200);
    const sessao = await banco.dono
      .selectFrom('sessoes')
      .select('id')
      .where('token_hash', '=', hashDeToken(fisio.token))
      .executeTakeFirstOrThrow();
    expect(r.body).toEqual({
      usuario: fisio.usuarioId,
      staff: fisio.usuarioId,
      conta: null,
      tipo: 'staff',
      clinica: gestora.clinicaId,
      papel: 'fisio',
      fisio: fisio.fichaId,
      sessao: sessao.id,
      impersonando: false,
      escopo: null,
    });
  });

  it('a lista de papéis da rota: a recepção e o fisio recebem 403 SEM_PERMISSAO onde só o gestor entra (R4)', async () => {
    const { gestora, recepcao, fisio } = await equipe();
    await request(app.getHttpServer()).get('/api/_p1/so-gestor').set(comToken(gestora.token)).expect(200);
    for (const token of [recepcao.token, fisio.token]) {
      const r = await request(app.getHttpServer()).get('/api/_p1/so-gestor').set(comToken(token)).expect(403);
      expect(r.body.codigo).toBe('SEM_PERMISSAO');
      await request(app.getHttpServer()).get('/api/_p1/qualquer-papel').set(comToken(token)).expect(200);
    }
  });

  it('o X-Clinica de outra clínica onde a pessoa é fisio vale como fisio lá; sem vínculo, 403 sem_vinculo', async () => {
    const { gestora } = await equipe();
    const outra = await criarClinica(banco.dono, 'Clínica B');
    const { fichaId } = await vincular(banco.dono, { clinicaId: outra, usuarioId: gestora.usuarioId, papel: 'fisio' });
    const r = await request(app.getHttpServer())
      .get('/api/_p1/qualquer-papel')
      .set(comToken(gestora.token, outra))
      .expect(200);
    expect(r.body).toMatchObject({ clinica: outra, papel: 'fisio', fisio: fichaId });
    await request(app.getHttpServer()).get('/api/_p1/so-gestor').set(comToken(gestora.token, outra)).expect(403);

    const alheia = await criarClinica(banco.dono, 'Clínica C');
    for (const rota of ['/api/_p1/qualquer-papel', '/api/me']) {
      const recusada = await request(app.getHttpServer()).get(rota).set(comToken(gestora.token, alheia)).expect(403);
      expect(recusada.body.codigo).toBe('sem_vinculo');
    }
  });

  it('pela API, a conta da A não lê nem grava na B: o X-Clinica dela dá sem_vinculo, e o serviço sem filtro só alcança a A', async () => {
    const a = await cadastrar(app, { clinica: 'Clínica A' });
    const b = await cadastrar(app, { clinica: 'Clínica B' });
    for (const [metodo, rota] of [
      ['get', '/api/_p1/qualquer-papel'],
      ['post', '/api/_p1/acao-auditada'],
    ] as const) {
      const r = await request(app.getHttpServer())[metodo](rota).set(comToken(a.token, b.clinicaId)).expect(403);
      expect(r.body.codigo).toBe('sem_vinculo');
    }
    const naB = await banco.dono
      .selectFrom('auditoria')
      .select('id')
      .where('clinica_id', '=', b.clinicaId)
      .where('acao', '=', 'teste.acao')
      .execute();
    expect(naB).toEqual([]);

    // O vínculo do gestor da B não é alcançado pela A, mesmo com o serviço sem o filtro da clínica
    const r = await request(app.getHttpServer())
      .delete(`/api/_p1/acesso-sem-filtro/${b.usuarioId}`)
      .set(comToken(a.token))
      .expect(200);
    expect(r.body).toEqual({ removido: 0 });
    await request(app.getHttpServer()).get('/api/_p1/so-gestor').set(comToken(b.token)).expect(200);
  });

  it('a clínica desativada recusa a próxima requisição com 403 CLINICA_DESATIVADA; a excluída, com 401 (R7)', async () => {
    const { gestora, fisio } = await equipe();
    await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', gestora.clinicaId).execute();
    for (const token of [gestora.token, fisio.token]) {
      const r = await request(app.getHttpServer()).get('/api/_p1/qualquer-papel').set(comToken(token)).expect(403);
      expect(r.body.codigo).toBe('CLINICA_DESATIVADA');
    }
    const me = await request(app.getHttpServer()).get('/api/me').set(comToken(gestora.token)).expect(403);
    expect(me.body.codigo).toBe('CLINICA_DESATIVADA');
    await banco.dono
      .updateTable('clinicas')
      .set({ excluida_em: new Date() })
      .where('id', '=', gestora.clinicaId)
      .execute();
    const r = await request(app.getHttpServer())
      .get('/api/_p1/qualquer-papel')
      .set(comToken(gestora.token))
      .expect(401);
    expect(r.body.codigo).toBe('SESSAO_ENCERRADA');
  });

  it('o fisio com a ficha excluída perde o acesso à clínica (401, como o antigo)', async () => {
    const { fisio } = await equipe();
    await banco.dono
      .updateTable('fisios')
      .set({ excluido_em: new Date() })
      .where('id', '=', fisio.fichaId as string)
      .execute();
    await request(app.getHttpServer()).get('/api/_p1/qualquer-papel').set(comToken(fisio.token)).expect(401);
  });

  it('sem o X-Clinica, a clínica padrão; se o vínculo dela sumiu, a mais antiga no ar passa a ser a padrão', async () => {
    const pessoa = await criarUsuario(banco.dono);
    const primeira = await criarClinica(banco.dono, 'Primeira');
    const segunda = await criarClinica(banco.dono, 'Segunda');
    await vincular(banco.dono, { clinicaId: primeira, usuarioId: pessoa.usuarioId, papel: 'gestor' });
    await vincular(banco.dono, { clinicaId: segunda, usuarioId: pessoa.usuarioId, papel: 'recepcao' });
    await banco.dono
      .updateTable('usuarios')
      .set({ clinica_padrao_id: segunda })
      .where('id', '=', pessoa.usuarioId)
      .execute();
    const token = await entrar(app, pessoa.email);
    const r1 = await request(app.getHttpServer()).get('/api/_p1/qualquer-papel').set(comToken(token)).expect(200);
    expect(r1.body).toMatchObject({ clinica: segunda, papel: 'recepcao' });

    await banco.dono
      .deleteFrom('membros_clinica')
      .where('usuario_id', '=', pessoa.usuarioId)
      .where('clinica_id', '=', segunda)
      .execute();
    const r2 = await request(app.getHttpServer()).get('/api/_p1/qualquer-papel').set(comToken(token)).expect(200);
    expect(r2.body).toMatchObject({ clinica: primeira, papel: 'gestor' });
    const regravada = await banco.dono
      .selectFrom('usuarios')
      .select('clinica_padrao_id')
      .where('id', '=', pessoa.usuarioId)
      .executeTakeFirstOrThrow();
    expect(regravada.clinica_padrao_id).toBe(primeira);
  });
});
