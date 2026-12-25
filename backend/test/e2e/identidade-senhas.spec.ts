import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import { hashDeToken } from '../../src/infra/cripto/cripto.js';
import { Ganchos } from '../../src/infra/ganchos/ganchos.js';
import {
  CAPTCHA_VALIDO,
  caixaDeSaida,
  configDeTeste,
  criarAppDeTeste,
  ORIGEM_DO_APP,
  relogio,
  zerarLimites,
} from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import {
  cadastrar,
  comToken,
  criarClinica,
  criarUsuario,
  emailNovo,
  entrar,
  SENHA,
  sessaoDoBanco,
  tokenDoUltimoEmail,
  vincular,
} from '../apoio/identidade.js';

// O e-mail e a senha da equipe (docs/desenho.md, 4, P1, rotas 4–10): a
// verificação, o "esqueci a senha", o link de nova senha, a troca da própria
// senha e a saída. O link só guarda o hash (R22), sai sempre do APP_URL
// (R21), e trocar a senha derruba as sessões (R1).

let banco: BancoDeTeste;
let app: NestExpressApplication;
const verificadas: Array<{ usuarioId: string; email: string }> = [];

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  app.get(Ganchos).registrar('conta-staff-verificada', async (dados) => {
    verificadas.push(dados);
  });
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

describe('a verificação do e-mail', () => {
  it('GET /api/auth/verificacao: o shape que a sidebar lê', async () => {
    const conta = await cadastrar(app);
    const r = await request(app.getHttpServer()).get('/api/auth/verificacao').set(comToken(conta.token)).expect(200);
    expect(r.body).toEqual({ email: conta.email, email_verificado: false, verificado_em: null, smtp: true });
  });

  it('o link do e-mail verifica a conta (sempre 200, com o estado), dispara o gancho e fica só em hash (R22)', async () => {
    const conta = await cadastrar(app);
    const token = tokenDoUltimoEmail(caixaDeSaida(app), conta.email);
    const guardados = await banco.dono
      .selectFrom('tokens_uso_unico')
      .select(['hash', 'finalidade', 'expira_em', 'criado_em'])
      .where('usuario_id', '=', conta.usuarioId)
      .execute();
    expect(guardados).toEqual([expect.objectContaining({ hash: hashDeToken(token), finalidade: 'confirmar_email' })]);
    const validade = guardados[0]!.expira_em.getTime() - guardados[0]!.criado_em.getTime();
    expect(Math.round(validade / 3_600_000)).toBe(48);
    const emClaro = await sql<{ n: number }>`
      select count(*)::int as n from tokens_uso_unico where hash = ${token}`.execute(banco.dono);
    expect(emClaro.rows[0]?.n).toBe(0);

    const r = await request(app.getHttpServer()).post('/api/auth/verificar-email').send({ token }).expect(200);
    expect(r.body).toEqual({ estado: 'ok', tipo: 'staff' });
    expect(verificadas).toContainEqual({ usuarioId: conta.usuarioId, email: conta.email });
    const situacao = await request(app.getHttpServer())
      .get('/api/auth/verificacao')
      .set(comToken(conta.token))
      .expect(200);
    expect(situacao.body).toMatchObject({ email_verificado: true });
    // timestamptz em ISO 8601 UTC com milissegundos (0.3)
    expect(situacao.body.verificado_em).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // O mesmo link de novo (o clique repetido, o antivírus do e-mail): 'ok'
    await request(app.getHttpServer())
      .post('/api/auth/verificar-email')
      .send({ token })
      .expect(200, { estado: 'ok', tipo: 'staff' });
  });

  it('o link vencido diz expirado; o inventado, inválido; nunca outro status que 200', async () => {
    const conta = await cadastrar(app);
    const token = tokenDoUltimoEmail(caixaDeSaida(app), conta.email);
    relogio(app).fixar(new Date(Date.now() + 49 * 3_600_000));
    await request(app.getHttpServer())
      .post('/api/auth/verificar-email')
      .send({ token })
      .expect(200, { estado: 'expirado', tipo: 'staff' });
    relogio(app).soltar();
    await request(app.getHttpServer())
      .post('/api/auth/verificar-email')
      .send({ token: 'inventado' })
      .expect(200, { estado: 'invalido', tipo: null });
    const r = await request(app.getHttpServer()).post('/api/auth/verificar-email').send({}).expect(422);
    expect(r.body.campo).toBe('token');
  });

  it('reenviar: um link novo (o anterior morre), 1 por minuto; depois de verificado, jaVerificado', async () => {
    const conta = await cadastrar(app);
    const primeiro = tokenDoUltimoEmail(caixaDeSaida(app), conta.email);
    const r = await request(app.getHttpServer())
      .post('/api/auth/reenviar-verificacao')
      .set(comToken(conta.token))
      .expect(200);
    expect(r.body).toEqual({ ok: true, enviado: true, para: conta.email });
    const segundo = tokenDoUltimoEmail(caixaDeSaida(app), conta.email);
    expect(segundo).not.toBe(primeiro);
    const outra = await request(app.getHttpServer())
      .post('/api/auth/reenviar-verificacao')
      .set(comToken(conta.token))
      .expect(429);
    expect(outra.body.codigo).toBe('LIMITE_DE_TENTATIVAS');

    await request(app.getHttpServer())
      .post('/api/auth/verificar-email')
      .send({ token: primeiro })
      .expect(200, { estado: 'invalido', tipo: 'staff' });
    await request(app.getHttpServer())
      .post('/api/auth/verificar-email')
      .send({ token: segundo })
      .expect(200, { estado: 'ok', tipo: 'staff' });
    zerarLimites(app);
    await request(app.getHttpServer())
      .post('/api/auth/reenviar-verificacao')
      .set(comToken(conta.token))
      .expect(200, { ok: true, jaVerificado: true });
  });

  it('sem login, reenviar e a situação dão 401', async () => {
    await request(app.getHttpServer()).post('/api/auth/reenviar-verificacao').expect(401);
    await request(app.getHttpServer()).get('/api/auth/verificacao').expect(401);
  });
});

describe('esqueci a senha e o link de nova senha', () => {
  async function pedirLink(email: string) {
    return request(app.getHttpServer())
      .post('/api/auth/esqueci-senha')
      .send({ email, captcha: CAPTCHA_VALIDO })
      .expect(202);
  }

  async function esperarEmail(email: string, assunto: string) {
    await vi.waitFor(() => expect(caixaDeSaida(app).ultimoPara(email)?.assunto).toBe(assunto));
    return tokenDoUltimoEmail(caixaDeSaida(app), email);
  }

  it('202 com a mesma resposta exista a conta ou não; o link do APP_URL vai só para quem existe', async () => {
    const conta = await cadastrar(app);
    const existe = await pedirLink(conta.email);
    const naoExiste = await pedirLink(emailNovo('fantasma'));
    expect(existe.body).toEqual({ ok: true });
    expect(naoExiste.body).toEqual(existe.body);
    await esperarEmail(conta.email, 'Redefina sua senha do PerFisio');
    expect(caixaDeSaida(app).ultimoPara(conta.email)?.html).toContain(`${ORIGEM_DO_APP}/nova-senha?t=`);
    const pedido = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'detalhes'])
      .where('acao', '=', 'usuario.redefinicao_pedida')
      .where('usuario_id', '=', conta.usuarioId)
      .execute();
    expect(pedido).toHaveLength(1);
    expect(JSON.stringify(pedido)).not.toContain(conta.email);
  });

  it('sem captcha: 422 (R12); 3 pedidos por e-mail por hora, depois a mesma resposta sem e-mail; 10 por IP, depois 429', async () => {
    const conta = await cadastrar(app);
    const semCaptcha = await request(app.getHttpServer())
      .post('/api/auth/esqueci-senha')
      .send({ email: conta.email })
      .expect(422);
    expect(semCaptcha.body).toMatchObject({ codigo: 'CAPTCHA_INVALIDO', campo: 'captcha' });

    for (let i = 0; i < 3; i++) await pedirLink(conta.email);
    await esperarEmail(conta.email, 'Redefina sua senha do PerFisio');
    const antes = caixaDeSaida(app).enviados.filter((m) => m.para === conta.email).length;
    await pedirLink(conta.email);
    await new Promise((resolver) => setTimeout(resolver, 50));
    expect(caixaDeSaida(app).enviados.filter((m) => m.para === conta.email)).toHaveLength(antes);

    // Até aqui, 5 pedidos do IP (4 com captcha, 1 sem): mais 5 completam os 10
    for (let i = 0; i < 5; i++) await pedirLink(emailNovo('outro'));
    const r = await request(app.getHttpServer())
      .post('/api/auth/esqueci-senha')
      .send({ email: emailNovo('outro'), captcha: CAPTCHA_VALIDO })
      .expect(429);
    expect(r.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });

  it('o link troca a senha, derruba todas as sessões e avisa por e-mail; usado de novo, 410 (R22)', async () => {
    const conta = await cadastrar(app);
    const outraSessao = await entrar(app, conta.email);
    await pedirLink(conta.email);
    const token = await esperarEmail(conta.email, 'Redefina sua senha do PerFisio');

    const r = await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: 'nova-senha-boa-1' })
      .expect(200);
    expect(r.body).toEqual({ ok: true, tipo: 'staff' });
    for (const sessao of [conta.token, outraSessao]) {
      const recusada = await request(app.getHttpServer()).get('/api/me').set(comToken(sessao)).expect(401);
      expect(recusada.body.codigo).toBe('SESSAO_ENCERRADA');
    }
    const motivos = await banco.dono
      .selectFrom('sessoes')
      .select('motivo_revogacao')
      .where('usuario_id', '=', conta.usuarioId)
      .execute();
    expect(motivos.map((m) => m.motivo_revogacao)).toEqual(['senha_redefinida', 'senha_redefinida']);
    expect(caixaDeSaida(app).ultimoPara(conta.email)?.assunto).toBe('Sua senha do PerFisio foi alterada');
    await request(app.getHttpServer()).post('/api/auth/login').send({ email: conta.email, senha: SENHA }).expect(401);
    await entrar(app, conta.email, 'nova-senha-boa-1');
    // Quem tem o link provou o e-mail
    const verificado = await banco.dono
      .selectFrom('usuarios')
      .select('email_verificado_em')
      .where('id', '=', conta.usuarioId)
      .executeTakeFirstOrThrow();
    expect(verificado.email_verificado_em).not.toBeNull();

    const reuso = await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: 'outra-senha-boa-2' })
      .expect(410);
    expect(reuso.body).toMatchObject({ codigo: 'LINK_EXPIRADO' });
  });

  it('a senha fraca dá 422 SENHA_FRACA sem gastar o link; o link de 1 hora vencido dá 410', async () => {
    const conta = await cadastrar(app);
    await pedirLink(conta.email);
    const token = await esperarEmail(conta.email, 'Redefina sua senha do PerFisio');
    const fraca = await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: '12345678' })
      .expect(422);
    expect(fraca.body).toMatchObject({ codigo: 'SENHA_FRACA', campo: 'senha' });

    relogio(app).fixar(new Date(Date.now() + 61 * 60_000));
    await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: 'nova-senha-boa-1' })
      .expect(410);
    relogio(app).soltar();
    await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: 'nova-senha-boa-1' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token: 'inventado', senha: 'nova-senha-boa-1' })
      .expect(410);
  });

  it('pedido às 22:30 de Brasília (o dia em UTC já virou), o link de 1 hora vale até 23:30 e não depois (R25)', async () => {
    const conta = await cadastrar(app);
    relogio(app).fixar('2027-03-10T22:30:00-03:00');
    await pedirLink(conta.email);
    const token = await esperarEmail(conta.email, 'Redefina sua senha do PerFisio');
    const guardado = await banco.dono
      .selectFrom('tokens_uso_unico')
      .select('expira_em')
      .where('hash', '=', hashDeToken(token))
      .executeTakeFirstOrThrow();
    expect(guardado.expira_em.toISOString()).toBe('2027-03-11T02:30:00.000Z');
    relogio(app).fixar('2027-03-10T23:31:00-03:00');
    await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: 'nova-senha-boa-1' })
      .expect(410);
    relogio(app).fixar('2027-03-10T23:29:00-03:00');
    await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: 'nova-senha-boa-1' })
      .expect(200);
  });

  it('o link de criar senha (conta criada pela clínica ou pelo bootstrap) também serve, e verifica o e-mail', async () => {
    const { usuarioId, email } = await criarUsuario(banco.dono, { senha: null });
    await banco.dono.updateTable('usuarios').set({ email_verificado_em: null }).where('id', '=', usuarioId).execute();
    const token = 'token-de-criar-senha-do-teste-com-256-bits-xx';
    await banco.dono
      .insertInto('tokens_uso_unico')
      .values({
        finalidade: 'criar_senha',
        usuario_id: usuarioId,
        hash: hashDeToken(token),
        expira_em: new Date(Date.now() + 7 * 86_400_000),
      })
      .execute();
    await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: 'primeira-senha-1' })
      .expect(200, { ok: true, tipo: 'staff' });
    expect(verificadas).toContainEqual({ usuarioId, email });
  });
});

describe('PUT /api/auth/senha', () => {
  it('troca com a senha atual: as outras sessões caem, esta continua, e o dono recebe o aviso', async () => {
    const conta = await cadastrar(app);
    const outra = await entrar(app, conta.email);
    await request(app.getHttpServer())
      .put('/api/auth/senha')
      .set(comToken(conta.token))
      .send({ senha_atual: SENHA, nova_senha: 'trocada-boa-123' })
      .expect(200, { ok: true });
    await request(app.getHttpServer()).get('/api/me').set(comToken(conta.token)).expect(200);
    await request(app.getHttpServer()).get('/api/me').set(comToken(outra)).expect(401);
    const outraNoBanco = await banco.dono
      .selectFrom('sessoes')
      .select('motivo_revogacao')
      .where('token_hash', '=', hashDeToken(outra))
      .executeTakeFirstOrThrow();
    expect(outraNoBanco.motivo_revogacao).toBe('senha_trocada');
    expect(caixaDeSaida(app).ultimoPara(conta.email)?.assunto).toBe('Sua senha do PerFisio foi alterada');
    await entrar(app, conta.email, 'trocada-boa-123');
  });

  it('a senha atual errada dá 401 SENHA_ATUAL_INCORRETA (no /api/auth, o front não desloga); sem ela, 422; a nova fraca, 422', async () => {
    const conta = await cadastrar(app);
    const errada = await request(app.getHttpServer())
      .put('/api/auth/senha')
      .set(comToken(conta.token))
      .send({ senha_atual: 'nao-e-esta-1', nova_senha: 'trocada-boa-123' })
      .expect(401);
    expect(errada.body).toMatchObject({ codigo: 'SENHA_ATUAL_INCORRETA', campo: 'senha_atual' });
    const sem = await request(app.getHttpServer())
      .put('/api/auth/senha')
      .set(comToken(conta.token))
      .send({ nova_senha: 'trocada-boa-123' })
      .expect(422);
    expect(sem.body.campo).toBe('senha_atual');
    const fraca = await request(app.getHttpServer())
      .put('/api/auth/senha')
      .set(comToken(conta.token))
      .send({ senha_atual: SENHA, nova_senha: 'curta' })
      .expect(422);
    expect(fraca.body).toMatchObject({ codigo: 'SENHA_FRACA', campo: 'nova_senha' });
    // A sessão continua: errar a senha atual não derruba ninguém
    await request(app.getHttpServer()).get('/api/me').set(comToken(conta.token)).expect(200);
  });

  it('5 trocas a cada 15 min por conta; a sexta dá 429', async () => {
    const conta = await cadastrar(app);
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .put('/api/auth/senha')
        .set(comToken(conta.token))
        .send({ senha_atual: 'errada-00001', nova_senha: 'trocada-boa-123' })
        .expect(401);
    }
    await request(app.getHttpServer())
      .put('/api/auth/senha')
      .set(comToken(conta.token))
      .send({ senha_atual: SENHA, nova_senha: 'trocada-boa-123' })
      .expect(429);
  });

  it('a conta só do Google cria a primeira senha sem a atual', async () => {
    const clinicaId = await criarClinica(banco.dono);
    const { usuarioId, email } = await criarUsuario(banco.dono, { senha: null, padrao: clinicaId });
    await vincular(banco.dono, { clinicaId, usuarioId, papel: 'recepcao' });
    // Sem senha não há login por senha: a sessão vem do banco, como a do Google
    const token = await sessaoDoBanco(banco.dono, usuarioId);
    await request(app.getHttpServer())
      .put('/api/auth/senha')
      .set(comToken(token))
      .send({ nova_senha: 'primeira-boa-1' })
      .expect(200, { ok: true });
    await entrar(app, email, 'primeira-boa-1');
  });
});

describe('POST /api/auth/sair', () => {
  it('encerra a sessão atual na hora; com todas, as outras também', async () => {
    const conta = await cadastrar(app);
    const outra = await entrar(app, conta.email);
    const terceira = await entrar(app, conta.email);
    await request(app.getHttpServer()).post('/api/auth/sair').set(comToken(conta.token)).expect(200, { ok: true });
    await request(app.getHttpServer()).get('/api/me').set(comToken(conta.token)).expect(401);
    await request(app.getHttpServer()).get('/api/me').set(comToken(outra)).expect(200);
    await request(app.getHttpServer())
      .post('/api/auth/sair')
      .set(comToken(outra))
      .send({ todas: true })
      .expect(200, { ok: true });
    await request(app.getHttpServer()).get('/api/me').set(comToken(terceira)).expect(401);
    const r = await request(app.getHttpServer())
      .post('/api/auth/sair')
      .set(comToken(conta.token))
      .send({ todas: 'sim' })
      .expect(401);
    expect(r.body.codigo).toBe('SESSAO_ENCERRADA');
  });

  it('sem sessão: 401', async () => {
    await request(app.getHttpServer()).post('/api/auth/sair').expect(401);
  });
});
