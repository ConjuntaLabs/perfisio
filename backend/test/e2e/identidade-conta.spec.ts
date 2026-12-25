import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { hashDeToken } from '../../src/infra/cripto/cripto.js';
import { CAPTCHA_VALIDO, caixaDeSaida, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { cadastrar, comToken, emailNovo, SENHA, tokenDoUltimoEmail } from '../apoio/identidade.js';

// A conta de paciente, aluno e candidato (docs/desenho.md, 4, P1, rotas
// 12–19), com os campos que assets/js/conta.js lê (`token`, `conta`, `erro`).
// É outra tabela e outro tipo de sessão: o token dela (pfc_) não abre rota
// da equipe, e o da equipe não abre as dela.

let banco: BancoDeTeste;
let app: NestExpressApplication;

const SITE = 'http://site.teste';

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

async function registrar(dados: Record<string, unknown> = {}) {
  const email = (dados.email as string | undefined) ?? emailNovo('paciente');
  const r = await request(app.getHttpServer())
    .post('/api/conta/registrar')
    .send({
      nome: 'Paulo Paciente',
      email,
      telefone: '(11) 98888-7777',
      senha: SENHA,
      captcha: CAPTCHA_VALIDO,
      ...dados,
    })
    .expect(200);
  return { token: r.body.token as string, id: r.body.conta.id as string, email, corpo: r.body };
}

describe('POST /api/conta/registrar', () => {
  it('cria a conta com o shape do antigo (mais email_verificado) e manda o link do SITE_URL', async () => {
    const { corpo, email } = await registrar();
    expect(corpo).toEqual({
      token: expect.stringMatching(/^pfc_[A-Za-z0-9_-]{43}$/),
      conta: {
        id: expect.any(String),
        nome: 'Paulo Paciente',
        email,
        telefone: '(11) 98888-7777',
        email_verificado: false,
      },
    });
    const mensagem = caixaDeSaida(app).ultimoPara(email);
    expect(mensagem?.html).toContain(`${SITE}/verificar-email?t=`);
    const linha = await banco.dono
      .selectFrom('contas')
      .select(['telefone_digitos', 'senha_hash'])
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(linha.telefone_digitos).toBe('11988887777');
    expect(linha.senha_hash).toMatch(/^\$argon2id\$/);
  });

  it('telefone vazio vira null; telefone inválido, e-mail sem @ e senha curta dão 422 com o campo; sem captcha, 422', async () => {
    const { corpo } = await registrar({ telefone: '' });
    expect(corpo.conta.telefone).toBeNull();
    const casos: Array<[Record<string, unknown>, string]> = [
      [{ telefone: '1234' }, 'telefone'],
      [{ telefone: 'abc11988887777' }, 'telefone'],
      [{ email: 'sem-arroba' }, 'email'],
      [{ senha: 'curta' }, 'senha'],
      [{ nome: 'x>' }, 'nome'],
      [{ captcha: undefined }, 'captcha'],
    ];
    for (const [mudanca, campo] of casos) {
      const r = await request(app.getHttpServer())
        .post('/api/conta/registrar')
        .send({ nome: 'Paulo', email: emailNovo('p'), senha: SENHA, captcha: CAPTCHA_VALIDO, ...mudanca });
      expect({ status: r.status, campo: r.body.campo }, JSON.stringify(mudanca)).toEqual({ status: 422, campo });
    }
  });

  it('e-mail repetido: 409 EMAIL_EM_USO; o mesmo e-mail da equipe pode ter conta de paciente (tabelas separadas)', async () => {
    const { email } = await registrar();
    const r = await request(app.getHttpServer())
      .post('/api/conta/registrar')
      .send({ nome: 'Outro', email, senha: SENHA, captcha: CAPTCHA_VALIDO })
      .expect(409);
    expect(r.body).toMatchObject({ codigo: 'EMAIL_EM_USO', erro: expect.any(String) });
    const daEquipe = await cadastrar(app);
    await registrar({ email: daEquipe.email });
  });
});

describe('os limites das rotas anônimas da conta (R12)', () => {
  it('5 cadastros por IP por hora; o sexto dá 429', async () => {
    for (let i = 0; i < 5; i++) await registrar();
    const r = await request(app.getHttpServer())
      .post('/api/conta/registrar')
      .send({ nome: 'Sexto', email: emailNovo('sexto'), senha: SENHA, captcha: CAPTCHA_VALIDO })
      .expect(429);
    expect(r.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });

  it('o "esqueci a senha" da conta: 10 por IP por hora; o 11º dá 429', async () => {
    for (let i = 0; i < 10; i++) {
      await request(app.getHttpServer())
        .post('/api/conta/esqueci-senha')
        .send({ email: emailNovo('esqueci'), captcha: CAPTCHA_VALIDO })
        .expect(202);
    }
    await request(app.getHttpServer())
      .post('/api/conta/esqueci-senha')
      .send({ email: emailNovo('esqueci'), captcha: CAPTCHA_VALIDO })
      .expect(429);
  });
});

describe('POST /api/conta/login e GET /api/conta/me', () => {
  it('entra e lê a conta ({conta: …}, que o conta.js guarda)', async () => {
    const { id, email } = await registrar();
    const r = await request(app.getHttpServer()).post('/api/conta/login').send({ email, senha: SENHA }).expect(200);
    expect(r.body).toEqual({
      token: expect.stringMatching(/^pfc_/),
      conta: { id, nome: 'Paulo Paciente', email, telefone: '(11) 98888-7777', email_verificado: false },
    });
    const me = await request(app.getHttpServer()).get('/api/conta/me').set(comToken(r.body.token)).expect(200);
    expect(me.body).toEqual({ conta: r.body.conta });
  });

  it('senha errada: 401; conta só do Google: 400 CONTA_SO_GOOGLE (= antigo)', async () => {
    const { email } = await registrar();
    const r = await request(app.getHttpServer())
      .post('/api/conta/login')
      .send({ email, senha: 'errada-0001' })
      .expect(401);
    expect(r.body.codigo).toBe('CREDENCIAIS_INVALIDAS');
    await banco.dono.updateTable('contas').set({ senha_hash: null }).where('email', '=', email).execute();
    const google = await request(app.getHttpServer())
      .post('/api/conta/login')
      .send({ email, senha: SENHA })
      .expect(400);
    expect(google.body.codigo).toBe('CONTA_SO_GOOGLE');
  });

  it('o token da equipe não abre a conta, e o da conta não abre a equipe (401)', async () => {
    const equipe = await cadastrar(app);
    const conta = await registrar();
    await request(app.getHttpServer()).get('/api/conta/me').set(comToken(equipe.token)).expect(401);
    await request(app.getHttpServer()).get('/api/me').set(comToken(conta.token)).expect(401);
    await request(app.getHttpServer()).get('/api/auth/verificacao').set(comToken(conta.token)).expect(401);
    await request(app.getHttpServer()).get('/api/conta/me').expect(401);
  });

  it('a conta bloqueada perde a sessão na próxima requisição', async () => {
    const conta = await registrar();
    await banco.dono.updateTable('contas').set({ bloqueado_em: new Date() }).where('id', '=', conta.id).execute();
    const r = await request(app.getHttpServer()).get('/api/conta/me').set(comToken(conta.token)).expect(401);
    expect(r.body.codigo).toBe('SESSAO_ENCERRADA');
  });
});

describe('o e-mail e a senha da conta', () => {
  it('o link do cadastro verifica a conta (tipo conta); reenviar dá jaVerificado depois', async () => {
    const conta = await registrar();
    const token = tokenDoUltimoEmail(caixaDeSaida(app), conta.email);
    await request(app.getHttpServer())
      .post('/api/conta/reenviar-verificacao')
      .set(comToken(conta.token))
      .expect(200, { ok: true, enviado: true, para: conta.email });
    const novo = tokenDoUltimoEmail(caixaDeSaida(app), conta.email);
    expect(novo).not.toBe(token);
    await request(app.getHttpServer())
      .post('/api/auth/verificar-email')
      .send({ token: novo })
      .expect(200, { estado: 'ok', tipo: 'conta' });
    const me = await request(app.getHttpServer()).get('/api/conta/me').set(comToken(conta.token)).expect(200);
    expect(me.body.conta.email_verificado).toBe(true);
    zerarLimites(app);
    await request(app.getHttpServer())
      .post('/api/conta/reenviar-verificacao')
      .set(comToken(conta.token))
      .expect(200, { ok: true, jaVerificado: true });
  });

  it('esqueci a senha (202, link do SITE_URL), o link troca a senha e derruba as sessões da conta', async () => {
    const conta = await registrar();
    await request(app.getHttpServer())
      .post('/api/conta/esqueci-senha')
      .send({ email: conta.email, captcha: CAPTCHA_VALIDO })
      .expect(202, { ok: true });
    await vi.waitFor(() => expect(caixaDeSaida(app).ultimoPara(conta.email)?.html).toContain(`${SITE}/nova-senha?t=`));
    const token = tokenDoUltimoEmail(caixaDeSaida(app), conta.email);
    expect(
      await banco.dono
        .selectFrom('tokens_uso_unico')
        .select('finalidade')
        .where('hash', '=', hashDeToken(token))
        .executeTakeFirstOrThrow(),
    ).toEqual({ finalidade: 'redefinir_senha' });
    await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: 'nova-da-conta-1' })
      .expect(200, { ok: true, tipo: 'conta' });
    await request(app.getHttpServer()).get('/api/conta/me').set(comToken(conta.token)).expect(401);
    await request(app.getHttpServer())
      .post('/api/conta/login')
      .send({ email: conta.email, senha: 'nova-da-conta-1' })
      .expect(200);
    const semCaptcha = await request(app.getHttpServer())
      .post('/api/conta/esqueci-senha')
      .send({ email: conta.email })
      .expect(422);
    expect(semCaptcha.body.codigo).toBe('CAPTCHA_INVALIDO');
  });

  it('PUT /api/conta/senha: com a atual, as outras sessões caem; a errada dá 401', async () => {
    const conta = await registrar();
    const outra = await request(app.getHttpServer())
      .post('/api/conta/login')
      .send({ email: conta.email, senha: SENHA })
      .expect(200);
    await request(app.getHttpServer())
      .put('/api/conta/senha')
      .set(comToken(conta.token))
      .send({ senha_atual: 'errada-0001', nova_senha: 'trocada-boa-1' })
      .expect(401);
    await request(app.getHttpServer())
      .put('/api/conta/senha')
      .set(comToken(conta.token))
      .send({ senha_atual: SENHA, nova_senha: 'trocada-boa-1' })
      .expect(200, { ok: true });
    await request(app.getHttpServer()).get('/api/conta/me').set(comToken(conta.token)).expect(200);
    await request(app.getHttpServer()).get('/api/conta/me').set(comToken(outra.body.token)).expect(401);
  });

  it('POST /api/conta/sair encerra a sessão na hora', async () => {
    const conta = await registrar();
    await request(app.getHttpServer()).post('/api/conta/sair').set(comToken(conta.token)).expect(200, { ok: true });
    await request(app.getHttpServer()).get('/api/conta/me').set(comToken(conta.token)).expect(401);
    await request(app.getHttpServer()).post('/api/conta/sair').expect(401);
  });
});
