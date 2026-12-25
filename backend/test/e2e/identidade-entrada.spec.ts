import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import { hashDeToken } from '../../src/infra/cripto/cripto.js';
import {
  CAPTCHA_VALIDO,
  caixaDeSaida,
  configDeTeste,
  criarAppDeTeste,
  ORIGEM_DO_APP,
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
  vincular,
} from '../apoio/identidade.js';

// A entrada da equipe (docs/desenho.md, 4, P1, rotas 1, 3 e 11): o cadastro
// da clínica, o login e o /api/me, com os campos que as telas leem
// (login.html, cadastro.html, admin/index.html, assets/js/sidebar.js) e os
// erros no corpo que o front lê (`erro`, `codigo`).

let banco: BancoDeTeste;
let app: NestExpressApplication;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN_DA_EQUIPE = /^pfs_[A-Za-z0-9_-]{43}$/;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

function corpoDoCadastro(extra: Record<string, unknown> = {}) {
  return {
    clinica: 'Clínica Movimento',
    nome: 'Ana Souza',
    email: emailNovo('cadastro'),
    senha: SENHA,
    captcha: CAPTCHA_VALIDO,
    ...extra,
  };
}

describe('POST /api/auth/register', () => {
  it('cria a clínica, o gestor, a ficha e o vínculo, e devolve o shape do antigo (mais fisio_id e superadmin)', async () => {
    const corpo = corpoDoCadastro({ email: '  Ana.Souza@Exemplo.COM.br ' });
    const r = await request(app.getHttpServer()).post('/api/auth/register').send(corpo).expect(200);
    expect(r.body).toEqual({
      token: expect.stringMatching(TOKEN_DA_EQUIPE),
      usuario: {
        id: expect.stringMatching(UUID),
        clinica_id: expect.stringMatching(UUID),
        nome: 'Ana Souza',
        email: 'ana.souza@exemplo.com.br',
        perfil: 'gestor',
        fisio_id: expect.stringMatching(UUID),
        clinica_nome: 'Clínica Movimento',
        superadmin: false,
        email_verificado: false,
      },
      verificacao: { enviado: true, para: 'ana.souza@exemplo.com.br' },
    });
    const { usuario } = r.body as { usuario: { id: string; clinica_id: string; fisio_id: string } };

    const usuarioNoBanco = await banco.dono
      .selectFrom('usuarios')
      .select(['clinica_padrao_id', 'superadmin', 'email_verificado_em', 'ultimo_acesso_em', 'senha_hash'])
      .where('id', '=', usuario.id)
      .executeTakeFirstOrThrow();
    expect(usuarioNoBanco).toMatchObject({
      clinica_padrao_id: usuario.clinica_id,
      superadmin: false,
      email_verificado_em: null,
    });
    expect(usuarioNoBanco.ultimo_acesso_em).not.toBeNull();
    expect(usuarioNoBanco.senha_hash).toMatch(/^\$argon2id\$/);
    expect(
      await banco.dono
        .selectFrom('fisios')
        .select(['clinica_id', 'usuario_id', 'nome', 'cor', 'carrega_perfil'])
        .where('id', '=', usuario.fisio_id)
        .executeTakeFirstOrThrow(),
    ).toEqual({
      clinica_id: usuario.clinica_id,
      usuario_id: usuario.id,
      nome: 'Ana Souza',
      cor: '#0DA189',
      carrega_perfil: true,
    });
    expect(
      await banco.dono
        .selectFrom('membros_clinica')
        .select(['papel', 'fisio_id', 'origem'])
        .where('usuario_id', '=', usuario.id)
        .execute(),
    ).toEqual([{ papel: 'gestor', fisio_id: usuario.fisio_id, origem: 'cadastro' }]);
    const acoes = await banco.dono
      .selectFrom('auditoria')
      .select(['acao', 'usuario_id', 'clinica_id'])
      .where('acao', 'in', ['clinica.criar', 'sessao.entrar'])
      .where('usuario_id', '=', usuario.id)
      // a mesma transação: o mesmo now()
      .orderBy('acao')
      .execute();
    expect(acoes).toEqual([
      { acao: 'clinica.criar', usuario_id: usuario.id, clinica_id: usuario.clinica_id },
      { acao: 'sessao.entrar', usuario_id: usuario.id, clinica_id: usuario.clinica_id },
    ]);
  });

  it('o token já abre o /api/me e fica no banco só em hash (nunca em claro)', async () => {
    const { token, usuarioId } = await cadastrar(app);
    await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(200);
    const sessoes = await banco.dono
      .selectFrom('sessoes')
      .select(['token_hash', 'tipo'])
      .where('usuario_id', '=', usuarioId)
      .execute();
    expect(sessoes).toEqual([{ token_hash: hashDeToken(token), tipo: 'staff' }]);
    const emClaro = await sql<{ n: number }>`
      select count(*)::int as n from sessoes where token_hash = ${token}`.execute(banco.dono);
    expect(emClaro.rows[0]?.n).toBe(0);
  });

  it('manda o e-mail de confirmação com o link do APP_URL, mesmo com um Host malicioso (R21)', async () => {
    const corpo = corpoDoCadastro();
    await request(app.getHttpServer())
      .post('/api/auth/register')
      .set('Host', 'mal.example')
      .set('X-Forwarded-Host', 'mal.example')
      .send(corpo)
      .expect(200);
    const mensagem = caixaDeSaida(app).ultimoPara(corpo.email);
    expect(mensagem?.assunto).toBe('Confirme seu e-mail no PerFisio');
    expect(mensagem?.html).toContain(`${ORIGEM_DO_APP}/verificar-email?t=`);
    expect(mensagem?.html).not.toContain('mal.example');
    expect(mensagem?.html).toContain('Olá, Ana Souza!');
  });

  it('campo desconhecido é ignorado: quem manda superadmin ou perfil continua gestor comum', async () => {
    const r = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send(
        corpoDoCadastro({ superadmin: true, perfil: 'superadmin', clinica_id: '00000000-0000-4000-8000-000000000000' }),
      )
      .expect(200);
    expect(r.body.usuario).toMatchObject({ perfil: 'gestor', superadmin: false });
    expect(r.body.usuario.clinica_id).not.toBe('00000000-0000-4000-8000-000000000000');
  });

  it('a validação responde 422 com o campo e a frase em `erro`, no formato que o front lê (R20, R5)', async () => {
    const casos: Array<[Record<string, unknown>, string, string]> = [
      [{ email: 'sem-arroba.com' }, 'email', 'DADOS_INVALIDOS'],
      [{ senha: '1234abc' }, 'senha', 'SENHA_FRACA'],
      [{ senha: '1234567890' }, 'senha', 'SENHA_FRACA'],
      [{ nome: '<img src=x onerror=alert(1)>' }, 'nome', 'DADOS_INVALIDOS'],
      [{ clinica: 'A' }, 'clinica', 'DADOS_INVALIDOS'],
      [{ nome: undefined }, 'nome', 'DADOS_INVALIDOS'],
      [{ email: 'x'.repeat(250) + '@a.com' }, 'email', 'DADOS_INVALIDOS'],
    ];
    for (const [mudanca, campo, codigo] of casos) {
      const r = await request(app.getHttpServer()).post('/api/auth/register').send(corpoDoCadastro(mudanca));
      expect({ status: r.status, campo: r.body.campo, codigo: r.body.codigo }, JSON.stringify(mudanca)).toEqual({
        status: 422,
        campo,
        codigo,
      });
      expect(Object.keys(r.body).sort()).toEqual(['campo', 'codigo', 'erro', 'requestId']);
      expect(r.body.erro).toMatch(/[a-zà-ú]/);
      expect(r.body.erro).not.toMatch(/must|should/);
    }
  });

  it('sem o captcha, ou com um inválido: 422 CAPTCHA_INVALIDO no campo captcha, e nada é criado (R12)', async () => {
    for (const captcha of [undefined, 'captcha-errado']) {
      const corpo = corpoDoCadastro({ captcha });
      const r = await request(app.getHttpServer()).post('/api/auth/register').send(corpo).expect(422);
      expect(r.body).toMatchObject({ codigo: 'CAPTCHA_INVALIDO', campo: 'captcha' });
      const criado = await banco.dono.selectFrom('usuarios').select('id').where('email', '=', corpo.email).execute();
      expect(criado).toEqual([]);
    }
  });

  it('e-mail que já tem conta (em qualquer caixa): 409 EMAIL_EM_USO, com a frase', async () => {
    const { email } = await cadastrar(app);
    const r = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send(corpoDoCadastro({ email: email.toUpperCase() }))
      .expect(409);
    expect(r.body).toMatchObject({ codigo: 'EMAIL_EM_USO', campo: 'email', erro: expect.stringMatching(/Já existe/) });
  });

  it('dois cadastros com o mesmo e-mail ao mesmo tempo: um entra, o outro recebe 409 EMAIL_EM_USO (R15)', async () => {
    const email = emailNovo('corrida');
    const respostas = await Promise.all(
      [1, 2].map(() => request(app.getHttpServer()).post('/api/auth/register').send(corpoDoCadastro({ email }))),
    );
    expect(respostas.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(respostas.find((r) => r.status === 409)?.body.codigo).toBe('EMAIL_EM_USO');
    const contas = await banco.dono.selectFrom('usuarios').select('id').where('email', '=', email).execute();
    expect(contas).toHaveLength(1);
    const clinicas = await banco.dono.selectFrom('clinicas').select('id').where('email', '=', email).execute();
    expect(clinicas).toHaveLength(1);
  });

  it('5 cadastros por IP por hora; o sexto dá 429 LIMITE_DE_TENTATIVAS (R12)', async () => {
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer()).post('/api/auth/register').send(corpoDoCadastro()).expect(200);
    }
    const r = await request(app.getHttpServer()).post('/api/auth/register').send(corpoDoCadastro()).expect(429);
    expect(r.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });
});

describe('POST /api/auth/login', () => {
  it('entra com o shape do antigo: o perfil, a ficha e a clínica são os da clínica padrão', async () => {
    const conta = await cadastrar(app, { nome: 'Carla Dias', clinica: 'Fisio Carla' });
    const r = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: ` ${conta.email.toUpperCase()} `, senha: SENHA })
      .expect(200);
    expect(r.body).toEqual({
      token: expect.stringMatching(TOKEN_DA_EQUIPE),
      usuario: {
        id: conta.usuarioId,
        clinica_id: conta.clinicaId,
        nome: 'Carla Dias',
        email: conta.email,
        perfil: 'gestor',
        fisio_id: conta.fichaId,
        clinica_nome: 'Fisio Carla',
        superadmin: false,
        email_verificado: false,
      },
    });
    expect(r.body.token).not.toBe(conta.token);
  });

  it('quem é fisio na clínica padrão entra como fisio, com a ficha de lá (o login.html o manda para a agenda)', async () => {
    const clinicaId = await criarClinica(banco.dono, 'Clínica do Fisio');
    const { usuarioId, email } = await criarUsuario(banco.dono, { padrao: clinicaId });
    const { fichaId } = await vincular(banco.dono, { clinicaId, usuarioId, papel: 'fisio' });
    const r = await request(app.getHttpServer()).post('/api/auth/login').send({ email, senha: SENHA }).expect(200);
    expect(r.body.usuario).toMatchObject({ perfil: 'fisio', fisio_id: fichaId, clinica_id: clinicaId });
    const acesso = await banco.dono
      .selectFrom('usuarios')
      .select('ultimo_acesso_em')
      .where('id', '=', usuarioId)
      .executeTakeFirstOrThrow();
    expect(acesso.ultimo_acesso_em).not.toBeNull();
  });

  it('senha errada e e-mail que não existe: o mesmo 401, e a falha fica na auditoria mesmo com a requisição desfeita', async () => {
    const conta = await cadastrar(app);
    const errada = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: conta.email, senha: 'outra-senha-1' })
      .expect(401);
    const inexistente = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: emailNovo('ninguem'), senha: 'outra-senha-1' })
      .expect(401);
    const semId = ({ requestId: _r, ...resto }: Record<string, unknown>) => resto;
    expect(semId(errada.body)).toEqual({ codigo: 'CREDENCIAIS_INVALIDAS', erro: 'E-mail ou senha inválidos.' });
    expect(semId(inexistente.body)).toEqual(semId(errada.body));
    const falhas = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'detalhes', 'request_id'])
      .where('acao', '=', 'sessao.entrar_falhou')
      .where('usuario_id', '=', conta.usuarioId)
      .execute();
    expect(falhas).toHaveLength(1);
    expect(falhas[0]?.request_id).toContain(errada.body.requestId as string);
    expect(JSON.stringify(falhas)).not.toContain('outra-senha-1');
  });

  it('logins errados em paralelo não esgotam o pool: a falha é auditada sem segurar duas conexões por requisição', async () => {
    // O pool do teste tem 4 conexões: com a transação da requisição aberta
    // enquanto a auditoria pedia outra, 4 falhas ao mesmo tempo travavam
    // tudo até o prazo de espera do pool (10 s) e respondiam 503
    const conta = await cadastrar(app);
    const inicio = Date.now();
    const respostas = await Promise.all(
      Array.from({ length: 8 }, () =>
        request(app.getHttpServer()).post('/api/auth/login').send({ email: conta.email, senha: 'errada-paralela-1' }),
      ),
    );
    expect(respostas.map((r) => r.status)).toEqual(Array(8).fill(401));
    expect(Date.now() - inicio).toBeLessThan(8_000);
    const falhas = await banco.dono
      .selectFrom('auditoria')
      .select('id')
      .where('acao', '=', 'sessao.entrar_falhou')
      .where('usuario_id', '=', conta.usuarioId)
      .execute();
    expect(falhas).toHaveLength(8);
  });

  it('o superadmin entra sem clínica: perfil "superadmin", clinica_id nulo (o admin/index.html confere `superadmin`)', async () => {
    const { usuarioId, email } = await criarUsuario(banco.dono, { superadmin: true, nome: 'Sara Admin' });
    const r = await request(app.getHttpServer()).post('/api/auth/login').send({ email, senha: SENHA }).expect(200);
    expect(r.body.usuario).toEqual({
      id: usuarioId,
      clinica_id: null,
      nome: 'Sara Admin',
      email,
      perfil: 'superadmin',
      fisio_id: null,
      clinica_nome: null,
      superadmin: true,
      email_verificado: true,
    });
  });

  it('clínica desativada, conta sem clínica, ficha excluída e conta bloqueada: 403 com o código de cada um', async () => {
    const desativada = await cadastrar(app);
    await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', desativada.clinicaId).execute();
    const r1 = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: desativada.email, senha: SENHA })
      .expect(403);
    expect(r1.body.codigo).toBe('CLINICA_DESATIVADA');

    const semClinica = await criarUsuario(banco.dono);
    const r2 = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: semClinica.email, senha: SENHA })
      .expect(403);
    expect(r2.body.codigo).toBe('SEM_CLINICA');

    const clinicaId = await criarClinica(banco.dono);
    const fisio = await criarUsuario(banco.dono, { padrao: clinicaId });
    const { fichaId } = await vincular(banco.dono, { clinicaId, usuarioId: fisio.usuarioId, papel: 'fisio' });
    await banco.dono
      .updateTable('fisios')
      .set({ excluido_em: new Date() })
      .where('id', '=', fichaId as string)
      .execute();
    const r3 = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: fisio.email, senha: SENHA })
      .expect(403);
    expect(r3.body.codigo).toBe('FICHA_EXCLUIDA');

    const bloqueada = await cadastrar(app);
    await banco.dono
      .updateTable('usuarios')
      .set({ bloqueado_em: new Date() })
      .where('id', '=', bloqueada.usuarioId)
      .execute();
    const r4 = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: bloqueada.email, senha: SENHA })
      .expect(403);
    expect(r4.body.codigo).toBe('CONTA_BLOQUEADA');
  });

  it('10 tentativas por e-mail a cada 15 min; a 11ª dá 429, mesmo com a senha certa (R12)', async () => {
    const conta = await cadastrar(app);
    for (let i = 0; i < 10; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: conta.email, senha: 'errada-000' })
        .expect(401);
    }
    const r = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: conta.email, senha: SENHA })
      .expect(429);
    expect(r.body).toMatchObject({ codigo: 'LIMITE_DE_TENTATIVAS', erro: expect.stringMatching(/Tente de novo em/) });
  });

  it('30 tentativas por IP a cada 15 min, com e-mails diferentes; a 31ª dá 429', async () => {
    for (let i = 0; i < 30; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: emailNovo('chute'), senha: 'errada-000' })
        .expect(401);
    }
    await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: emailNovo('chute'), senha: 'errada-000' })
      .expect(429);
  });

  it('sem e-mail ou sem senha: 422 com o campo', async () => {
    const r = await request(app.getHttpServer()).post('/api/auth/login').send({ email: 'a@b.com' }).expect(422);
    expect(r.body).toMatchObject({ codigo: 'DADOS_INVALIDOS', campo: 'senha', erro: 'Informe a senha.' });
  });
});

describe('GET /api/me', () => {
  it('devolve o shape do antigo, mais impersonando, com o perfil da clínica ativa', async () => {
    const conta = await cadastrar(app, { nome: 'Dora Reis', clinica: 'Clínica Dora' });
    const r = await request(app.getHttpServer()).get('/api/me').set(comToken(conta.token)).expect(200);
    expect(r.body).toEqual({
      id: conta.usuarioId,
      clinica_id: conta.clinicaId,
      nome: 'Dora Reis',
      email: conta.email,
      perfil: 'gestor',
      fisio_id: conta.fichaId,
      superadmin: false,
      email_verificado: false,
      clinica_nome: 'Clínica Dora',
      clinica_origem: conta.clinicaId,
      vinculos: [
        {
          fisio_id: conta.fichaId,
          clinica_id: conta.clinicaId,
          clinica_nome: 'Clínica Dora',
          cor: '#0DA189',
          ativo: true,
          papel: 'gestor',
        },
      ],
      impersonando: false,
    });
  });

  it('gestora numa clínica e fisio noutra: o X-Clinica troca o perfil, a ficha e a clínica (a sidebar troca o menu)', async () => {
    const conta = await cadastrar(app, { clinica: 'Clínica Própria' });
    const outra = await criarClinica(banco.dono, 'Clínica Parceira');
    const { fichaId } = await vincular(banco.dono, { clinicaId: outra, usuarioId: conta.usuarioId, papel: 'fisio' });

    const r = await request(app.getHttpServer()).get('/api/me').set(comToken(conta.token, outra)).expect(200);
    expect(r.body).toMatchObject({
      clinica_id: outra,
      clinica_nome: 'Clínica Parceira',
      perfil: 'fisio',
      fisio_id: fichaId,
      clinica_origem: conta.clinicaId,
    });
    expect(r.body.vinculos.map((v: { clinica_id: string; papel: string }) => [v.clinica_id, v.papel])).toEqual([
      [conta.clinicaId, 'gestor'],
      [outra, 'fisio'],
    ]);
    // Sem o header, a de origem
    const semHeader = await request(app.getHttpServer()).get('/api/me').set(comToken(conta.token)).expect(200);
    expect(semHeader.body).toMatchObject({ clinica_id: conta.clinicaId, perfil: 'gestor' });
  });

  it('o X-Clinica de uma clínica sem vínculo dá 403 com o código `sem_vinculo` que o api.js compara', async () => {
    const conta = await cadastrar(app);
    const alheia = await criarClinica(banco.dono, 'Clínica Alheia');
    for (const clinica of [alheia, 'nao-e-uuid']) {
      const r = await request(app.getHttpServer()).get('/api/me').set(comToken(conta.token, clinica)).expect(403);
      expect(r.body).toMatchObject({ codigo: 'sem_vinculo', erro: expect.any(String) });
    }
  });

  it('o superadmin: perfil "superadmin", sem clínica e sem vínculos', async () => {
    const { usuarioId, email } = await criarUsuario(banco.dono, { superadmin: true });
    const token = await entrar(app, email);
    const r = await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(200);
    expect(r.body).toMatchObject({
      id: usuarioId,
      perfil: 'superadmin',
      clinica_id: null,
      clinica_origem: null,
      superadmin: true,
      vinculos: [],
      impersonando: false,
    });
  });

  it('sem token: 401 NAO_AUTENTICADO; token inventado, de outro formato ou vencido: 401 SESSAO_ENCERRADA (R2)', async () => {
    const sem = await request(app.getHttpServer()).get('/api/me').expect(401);
    expect(sem.body.codigo).toBe('NAO_AUTENTICADO');
    const inventados = [`pfs_${'A'.repeat(43)}`, 'qualquer-coisa', 'eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOjF9.assinatura'];
    for (const token of inventados) {
      const r = await request(app.getHttpServer()).get('/api/me').set(comToken(token)).expect(401);
      expect(r.body.codigo).toBe('SESSAO_ENCERRADA');
    }
  });
});
