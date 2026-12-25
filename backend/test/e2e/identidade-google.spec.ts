import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { Ganchos } from '../../src/infra/ganchos/ganchos.js';
import { VerificadorDoGoogle } from '../../src/modulos/identidade/google.js';
import { CAPTCHA_VALIDO, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { googleDeTeste } from '../apoio/google.js';
import { cadastrar, comToken, criarClinica, criarUsuario, emailNovo, SENHA, vincular } from '../apoio/identidade.js';

// O login pelo Google (docs/desenho.md, 4, P1, rotas 2 e 15), com o ID token
// conferido no servidor contra um JWKS falso: a mesma conferência da
// produção, sem rede. O Google numa conta que ninguém verificou toma a conta
// de volta de quem a cadastrou com o e-mail alheio (R23); o superadmin entra
// só pela senha (R14).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let google: Awaited<ReturnType<typeof googleDeTeste>>;
const verificadas: string[] = [];
let sub = 0;
const subNovo = () => `google-sub-${++sub}-${Date.now()}`;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  google = await googleDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[VerificadorDoGoogle, google.verificador]]);
  app.get(Ganchos).registrar('conta-staff-verificada', async ({ email }) => {
    verificadas.push(email);
  });
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

describe('POST /api/auth/google', () => {
  it('conta nova: a clínica nasce verificada, sem senha, com o nome dado ou "Clínica de {nome}" (novo: true)', async () => {
    const email = emailNovo('google');
    const credential = await google.emitir({ sub: subNovo(), email, name: 'Gabi Prado' });
    const r = await request(app.getHttpServer()).post('/api/auth/google').send({ credential }).expect(200);
    expect(r.body).toEqual({
      novo: true,
      token: expect.stringMatching(/^pfs_/),
      usuario: {
        id: expect.any(String),
        clinica_id: expect.any(String),
        nome: 'Gabi Prado',
        email,
        perfil: 'gestor',
        fisio_id: expect.any(String),
        clinica_nome: 'Clínica de Gabi Prado',
        superadmin: false,
        email_verificado: true,
      },
    });
    const conta = await banco.dono
      .selectFrom('usuarios')
      .select(['senha_hash', 'google_sub', 'email_verificado_em'])
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(conta.senha_hash).toBeNull();
    expect(conta.email_verificado_em).not.toBeNull();
    expect(verificadas).toContain(email);
    await request(app.getHttpServer()).get('/api/me').set(comToken(r.body.token)).expect(200);

    const comNome = await request(app.getHttpServer())
      .post('/api/auth/google')
      .send({
        credential: await google.emitir({ sub: subNovo(), email: emailNovo('google'), name: 'Hugo' }),
        clinica: 'Fisio Hugo',
      })
      .expect(200);
    expect(comNome.body.usuario.clinica_nome).toBe('Fisio Hugo');
  });

  it('conta que já existe e verificou o e-mail: entra (novo: false), liga o Google e a senha continua valendo', async () => {
    const conta = await cadastrar(app);
    await banco.dono
      .updateTable('usuarios')
      .set({ email_verificado_em: new Date() })
      .where('id', '=', conta.usuarioId)
      .execute();
    const id = subNovo();
    const r = await request(app.getHttpServer())
      .post('/api/auth/google')
      .send({ credential: await google.emitir({ sub: id, email: conta.email }) })
      .expect(200);
    expect(r.body).toMatchObject({ novo: false, usuario: { id: conta.usuarioId, perfil: 'gestor' } });
    await request(app.getHttpServer()).post('/api/auth/login').send({ email: conta.email, senha: SENHA }).expect(200);
    // Da próxima vez, acha pelo google_sub, mesmo com outro e-mail no Google
    const r2 = await request(app.getHttpServer())
      .post('/api/auth/google')
      .send({ credential: await google.emitir({ sub: id, email: emailNovo('mudou') }) })
      .expect(200);
    expect(r2.body.usuario.id).toBe(conta.usuarioId);
  });

  it('pré-sequestro (R23): quem cadastrou com o e-mail alheio perde a senha e a sessão quando o dono entra pelo Google', async () => {
    const email = emailNovo('vitima');
    const intruso = await cadastrar(app, { email, senha: 'senha-do-intruso-1' });
    await request(app.getHttpServer()).get('/api/me').set(comToken(intruso.token)).expect(200);

    const dono = await request(app.getHttpServer())
      .post('/api/auth/google')
      .send({ credential: await google.emitir({ sub: subNovo(), email }) })
      .expect(200);
    expect(dono.body).toMatchObject({ novo: false, usuario: { email_verificado: true } });

    await request(app.getHttpServer()).get('/api/me').set(comToken(intruso.token)).expect(401);
    await request(app.getHttpServer()).post('/api/auth/login').send({ email, senha: 'senha-do-intruso-1' }).expect(401);
    await request(app.getHttpServer()).get('/api/me').set(comToken(dono.body.token)).expect(200);
    const trilha = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'usuario.senha_definida')
      .where('recurso_id', '=', intruso.usuarioId)
      .executeTakeFirstOrThrow();
    expect(trilha.detalhes).toMatchObject({ via: 'google_sem_verificacao', senha_apagada: true });
  });

  it('o superadmin não entra pelo Google: 403 USE_A_SENHA (R14), e a conta não muda', async () => {
    const { usuarioId, email } = await criarUsuario(banco.dono, { superadmin: true });
    const r = await request(app.getHttpServer())
      .post('/api/auth/google')
      .send({ credential: await google.emitir({ sub: subNovo(), email }) })
      .expect(403);
    expect(r.body.codigo).toBe('USE_A_SENHA');
    const conta = await banco.dono
      .selectFrom('usuarios')
      .select('google_sub')
      .where('id', '=', usuarioId)
      .executeTakeFirstOrThrow();
    expect(conta.google_sub).toBeNull();
  });

  it('o fisio com a ficha excluída não entra pelo Google (403 FICHA_EXCLUIDA), como pela senha', async () => {
    const clinicaId = await criarClinica(banco.dono);
    const { usuarioId, email } = await criarUsuario(banco.dono, { padrao: clinicaId });
    const { fichaId } = await vincular(banco.dono, { clinicaId, usuarioId, papel: 'fisio' });
    await banco.dono
      .updateTable('fisios')
      .set({ excluido_em: new Date() })
      .where('id', '=', fichaId as string)
      .execute();
    const r = await request(app.getHttpServer())
      .post('/api/auth/google')
      .send({ credential: await google.emitir({ sub: subNovo(), email }) })
      .expect(403);
    expect(r.body.codigo).toBe('FICHA_EXCLUIDA');
  });

  it('token de outro client, vencido ou com e-mail não verificado: 401 GOOGLE_INVALIDO; sem credential, 422', async () => {
    const email = emailNovo('google');
    for (const credential of [
      await google.emitir({ sub: subNovo(), email }, { aud: 'outro.apps.googleusercontent.com' }),
      await google.emitir({ sub: subNovo(), email }, { exp: Math.floor(Date.now() / 1000) - 10 }),
      await google.emitir({ sub: subNovo(), email, email_verified: false }),
      'lixo',
    ]) {
      const r = await request(app.getHttpServer()).post('/api/auth/google').send({ credential }).expect(401);
      expect(r.body.codigo).toBe('GOOGLE_INVALIDO');
    }
    expect(await banco.dono.selectFrom('usuarios').select('id').where('email', '=', email).execute()).toEqual([]);
    const r = await request(app.getHttpServer()).post('/api/auth/google').send({}).expect(422);
    expect(r.body.campo).toBe('credential');
  });

  it('30 por IP a cada 15 min; o 31º dá 429', async () => {
    for (let i = 0; i < 30; i++) {
      await request(app.getHttpServer()).post('/api/auth/google').send({ credential: 'lixo' }).expect(401);
    }
    await request(app.getHttpServer()).post('/api/auth/google').send({ credential: 'lixo' }).expect(429);
  });
});

describe('POST /api/conta/google', () => {
  it('conta nova: verificada, com a foto do Google, o token pfc_ e o shape da conta', async () => {
    const email = emailNovo('paciente');
    const r = await request(app.getHttpServer())
      .post('/api/conta/google')
      .send({
        credential: await google.emitir({
          sub: subNovo(),
          email,
          name: 'Paula Paciente',
          picture: 'https://lh3.googleusercontent.com/a/paula',
        }),
      })
      .expect(200);
    expect(r.body).toEqual({
      token: expect.stringMatching(/^pfc_/),
      conta: { id: expect.any(String), nome: 'Paula Paciente', email, telefone: null, email_verificado: true },
    });
    const conta = await banco.dono
      .selectFrom('contas')
      .select(['foto_url', 'senha_hash'])
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(conta).toEqual({ foto_url: 'https://lh3.googleusercontent.com/a/paula', senha_hash: null });
    // A conta de paciente nunca abre rota da equipe
    await request(app.getHttpServer()).get('/api/me').set(comToken(r.body.token)).expect(401);
  });

  it('pré-sequestro na conta de paciente (R23): a senha do cadastro sem verificação para de valer', async () => {
    const email = emailNovo('paciente-vitima');
    const intruso = await request(app.getHttpServer())
      .post('/api/conta/registrar')
      .send({ nome: 'Intruso', email, senha: 'senha-do-intruso-1', captcha: CAPTCHA_VALIDO })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/conta/google')
      .send({ credential: await google.emitir({ sub: subNovo(), email }) })
      .expect(200);
    await request(app.getHttpServer()).get('/api/conta/me').set(comToken(intruso.body.token)).expect(401);
    await request(app.getHttpServer())
      .post('/api/conta/login')
      .send({ email, senha: 'senha-do-intruso-1' })
      .expect(400);
  });
});
