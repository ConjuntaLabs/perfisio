import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { hashDeToken } from '../../src/infra/cripto/cripto.js';
import { caixaDeSaida, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { ControleDeAcessoP1 } from '../apoio/controles-de-acesso.js';
import { criarFicha, criarMembro, montarEquipe } from '../apoio/equipe.js';
import {
  cadastrar,
  comToken,
  criarUsuario,
  emailNovo,
  entrar,
  SENHA,
  tokenDoUltimoEmail,
  vincular,
} from '../apoio/identidade.js';

// As contas e os acessos da equipe (docs/desenho.md, 4, P2, rotas 6, 7, 12 e
// 13): só o gestor cria conta e mexe em acesso, fora da impersonação (R4);
// a senha nunca volta na resposta (R22); o acesso removido derruba a
// próxima requisição (R1).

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

beforeEach(() => zerarLimites(app));

const http = () => request(app.getHttpServer());

async function impersonar(clinicaId: string): Promise<string> {
  const admin = await criarUsuario(banco.dono, { superadmin: true });
  const r = await http()
    .post(`/api/_p1/impersonar/${clinicaId}`)
    .set(comToken(await entrar(app, admin.email)))
    .expect(200);
  return r.body.token as string;
}

describe('GET /api/usuarios', () => {
  it('lista os vínculos da clínica no shape do antigo, ao gestor e à recepção; o fisio recebe 403', async () => {
    const { gestora, recepcao, fisio } = await montarEquipe(app, 'Clínica Usuários');
    const r = await http().get('/api/usuarios').set(comToken(gestora.token)).expect(200);
    expect(r.body).toEqual([
      {
        id: gestora.usuarioId,
        nome: 'Ana Souza',
        email: gestora.email,
        perfil: 'gestor',
        fisio_id: gestora.fichaId,
        fisio_nome: 'Ana Souza',
        ultimo_acesso: expect.any(String),
        criado_em: expect.any(String),
      },
      {
        id: recepcao.usuarioId,
        nome: 'Rita Recepção',
        email: recepcao.email,
        perfil: 'recepcao',
        fisio_id: null,
        fisio_nome: null,
        ultimo_acesso: expect.any(String),
        criado_em: expect.any(String),
      },
      {
        id: fisio.usuarioId,
        nome: 'Fábio Fisio',
        email: fisio.email,
        perfil: 'fisio',
        fisio_id: fisio.fichaId,
        fisio_nome: 'Fábio Fisio',
        ultimo_acesso: expect.any(String),
        criado_em: expect.any(String),
      },
    ]);
    await http().get('/api/usuarios').set(comToken(recepcao.token)).expect(200);
    await http().get('/api/usuarios').set(comToken(fisio.token)).expect(403);
    await http().get('/api/usuarios').expect(401);
  });
});

describe('POST /api/usuarios', () => {
  it('cria a conta com o papel, nunca devolve a senha; a conta é da clínica, sem e-mail verificado, e entra pelo login', async () => {
    const gestora = await cadastrar(app);
    const email = emailNovo('recepcao');
    const r = await http()
      .post('/api/usuarios')
      .set(comToken(gestora.token))
      .send({ nome: 'Rosa Recepção', email: email.toUpperCase(), senha: SENHA, perfil: 'recepcao', extra: 1 })
      .expect(200);
    expect(r.body).toEqual({
      id: expect.any(String),
      nome: 'Rosa Recepção',
      email,
      perfil: 'recepcao',
      fisio_id: null,
    });
    expect(JSON.stringify(r.body)).not.toContain(SENHA);
    const conta = await banco.dono
      .selectFrom('usuarios')
      .select(['criado_por_clinica_id', 'clinica_padrao_id', 'email_verificado_em', 'superadmin'])
      .where('id', '=', r.body.id)
      .executeTakeFirstOrThrow();
    expect(conta).toEqual({
      criado_por_clinica_id: gestora.clinicaId,
      clinica_padrao_id: gestora.clinicaId,
      email_verificado_em: null,
      superadmin: false,
    });
    const token = await entrar(app, email);
    const me = await http().get('/api/me').set(comToken(token)).expect(200);
    expect(me.body).toMatchObject({ perfil: 'recepcao', clinica_id: gestora.clinicaId });
  });

  it('o fisio sem ficha ganha uma (com username), ligada à conta; sem senha, sai o e-mail de criar a senha, que confirma o e-mail', async () => {
    const gestora = await cadastrar(app);
    const email = emailNovo('fisio');
    const r = await http()
      .post('/api/usuarios')
      .set(comToken(gestora.token))
      .send({ nome: 'Bia Bobath', email, perfil: 'fisio' })
      .expect(200);
    expect(r.body).toEqual({
      id: expect.any(String),
      nome: 'Bia Bobath',
      email,
      perfil: 'fisio',
      fisio_id: expect.any(String),
      fisio_criado: true,
    });
    const ficha = await banco.dono
      .selectFrom('fisios')
      .select(['usuario_id', 'clinica_id', 'slug', 'carrega_perfil'])
      .where('id', '=', r.body.fisio_id)
      .executeTakeFirstOrThrow();
    expect(ficha).toEqual({
      usuario_id: r.body.id,
      clinica_id: gestora.clinicaId,
      slug: expect.stringMatching(/^bia-bobath(-\d+)?$/),
      carrega_perfil: true,
    });
    const mensagem = caixaDeSaida(app).ultimoPara(email);
    expect(mensagem?.html).toContain('http://app.teste/nova-senha?t=');
    const token = tokenDoUltimoEmail(caixaDeSaida(app), email);
    await http().post('/api/auth/redefinir-senha').send({ token, senha: 'senha-nova-123' }).expect(200);
    const verificada = await banco.dono
      .selectFrom('usuarios')
      .select('email_verificado_em')
      .where('id', '=', r.body.id)
      .executeTakeFirstOrThrow();
    expect(verificada.email_verificado_em).not.toBeNull();
    const tokenDoFisio = await entrar(app, email, 'senha-nova-123');
    const me = await http().get('/api/me').set(comToken(tokenDoFisio)).expect(200);
    expect(me.body).toMatchObject({ perfil: 'fisio', fisio_id: r.body.fisio_id });
  });

  it('liga a conta a uma ficha sem login; a ficha de outra clínica dá 422 e a que já tem login dá 409 (R6)', async () => {
    const { gestora, fisio } = await montarEquipe(app);
    const outra = await cadastrar(app);
    const livre = await criarFicha(app, gestora.token, { nome: 'Lia Livre' });
    const r = await http()
      .post('/api/usuarios')
      .set(comToken(gestora.token))
      .send({ nome: 'Lia Livre', email: emailNovo(), senha: SENHA, perfil: 'gestor', fisio_id: livre.id.toUpperCase() })
      .expect(200);
    expect(r.body).toMatchObject({ perfil: 'gestor', fisio_id: livre.id });
    const daOutra = await http()
      .post('/api/usuarios')
      .set(comToken(gestora.token))
      .send({ nome: 'Roubo', email: emailNovo(), senha: SENHA, perfil: 'fisio', fisio_id: outra.fichaId })
      .expect(422);
    expect(daOutra.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA', campo: 'fisio_id' });
    const comLogin = await http()
      .post('/api/usuarios')
      .set(comToken(gestora.token))
      .send({ nome: 'Dupla', email: emailNovo(), senha: SENHA, perfil: 'fisio', fisio_id: fisio.fichaId })
      .expect(409);
    expect(comLogin.body.codigo).toBe('FICHA_JA_TEM_LOGIN');
    const outraFicha = await banco.dono
      .selectFrom('fisios')
      .select('usuario_id')
      .where('id', '=', outra.fichaId)
      .executeTakeFirstOrThrow();
    expect(outraFicha.usuario_id).toBe(outra.usuarioId);
  });

  it('o e-mail que já tem conta (de qualquer clínica) dá 409 EMAIL_EM_USO, sem criar nada: a pessoa vem pelo convite', async () => {
    const gestora = await cadastrar(app);
    const deOutra = await cadastrar(app);
    const antes = await banco.dono.selectFrom('membros_clinica').select('id').execute();
    const r = await http()
      .post('/api/usuarios')
      .set(comToken(gestora.token))
      .send({ nome: 'Copia', email: deOutra.email, senha: SENHA, perfil: 'fisio' })
      .expect(409);
    expect(r.body).toMatchObject({ codigo: 'EMAIL_EM_USO', erro: expect.stringContaining('Convidar') });
    const depois = await banco.dono.selectFrom('membros_clinica').select('id').execute();
    expect(depois).toHaveLength(antes.length);
  });

  it('R4: a recepção e o fisio recebem 403 (também com /API em maiúsculas); perfil fora da lista dá 422; a impersonação, 403', async () => {
    const { gestora, recepcao, fisio, clinicaId } = await montarEquipe(app);
    const corpo = { nome: 'Novo Gestor', email: emailNovo(), senha: SENHA, perfil: 'gestor' };
    for (const membro of [recepcao, fisio]) {
      const r = await http().post('/api/usuarios').set(comToken(membro.token)).send(corpo).expect(403);
      expect(r.body.codigo).toBe('SEM_PERMISSAO');
      await http().post('/API/usuarios').set(comToken(membro.token)).send(corpo).expect(403);
    }
    for (const perfil of ['superadmin', 'xyz', 'GESTOR', null]) {
      const r = await http()
        .post('/api/usuarios')
        .set(comToken(gestora.token))
        .send({ ...corpo, perfil })
        .expect(422);
      expect(r.body.campo).toBe('perfil');
    }
    const fraca = await http()
      .post('/api/usuarios')
      .set(comToken(gestora.token))
      .send({ ...corpo, senha: '1234567' })
      .expect(422);
    expect(fraca.body.codigo).toBe('SENHA_FRACA');
    const imp = await http()
      .post('/api/usuarios')
      .set(comToken(await impersonar(clinicaId)))
      .send(corpo)
      .expect(403);
    expect(imp.body.codigo).toBe('NAO_NA_IMPERSONACAO');
    const criadas = await banco.dono.selectFrom('usuarios').select('id').where('email', '=', corpo.email).execute();
    expect(criadas).toEqual([]);
  });
});

describe('POST /api/fisios/:id/acesso', () => {
  it('a ficha sem login ganha conta e vínculo fisio, sem a senha na resposta (R22)', async () => {
    const gestora = await cadastrar(app);
    const ficha = await criarFicha(app, gestora.token, { nome: 'Caio Cinesio' });
    const email = emailNovo('caio');
    const r = await http()
      .post(`/api/fisios/${ficha.id}/acesso`)
      .set(comToken(gestora.token))
      .send({ email, senha: SENHA })
      .expect(200);
    expect(r.body).toEqual({
      criado: true,
      usuario_id: expect.any(String),
      email,
      senha: null,
      perfil: 'fisio',
      convite_enviado: false,
    });
    const token = await entrar(app, email);
    const me = await http().get('/api/me').set(comToken(token)).expect(200);
    expect(me.body).toMatchObject({ perfil: 'fisio', fisio_id: ficha.id });
  });

  it('R4: na ficha do gestor dá 403 CONTA_PROTEGIDA, e a senha e o e-mail dele continuam', async () => {
    const { gestora, recepcao } = await montarEquipe(app);
    const r = await http()
      .post(`/api/fisios/${gestora.fichaId}/acesso`)
      .set(comToken(gestora.token))
      .send({ email: emailNovo('tomada'), senha: 'senha-do-ladrao-1' })
      .expect(403);
    expect(r.body.codigo).toBe('CONTA_PROTEGIDA');
    await entrar(app, gestora.email);
    await http()
      .post(`/api/fisios/${gestora.fichaId}/acesso`)
      .set(comToken(recepcao.token))
      .send({ email: emailNovo() })
      .expect(403);
  });

  it('a conta que a clínica criou e nunca entrou muda de e-mail (link novo; o antigo morre); depois de entrar, só o dono', async () => {
    const gestora = await cadastrar(app);
    const ficha = await criarFicha(app, gestora.token, { nome: 'Nina Nunca' });
    const primeiro = emailNovo('nina');
    const novo = await http()
      .post(`/api/fisios/${ficha.id}/acesso`)
      .set(comToken(gestora.token))
      .send({ email: primeiro })
      .expect(200);
    expect(novo.body).toMatchObject({ criado: true, convite_enviado: true });
    const tokenAntigo = tokenDoUltimoEmail(caixaDeSaida(app), primeiro);
    const segundo = emailNovo('nina-certo');
    const r = await http()
      .post(`/api/fisios/${ficha.id}/acesso`)
      .set(comToken(gestora.token))
      .send({ email: segundo })
      .expect(200);
    expect(r.body).toMatchObject({
      criado: false,
      email: segundo,
      senha: null,
      perfil: 'fisio',
      convite_enviado: true,
    });
    await http().post('/api/auth/redefinir-senha').send({ token: tokenAntigo, senha: 'senha-nova-123' }).expect(410);
    const tokenNovo = tokenDoUltimoEmail(caixaDeSaida(app), segundo);
    await http().post('/api/auth/redefinir-senha').send({ token: tokenNovo, senha: 'senha-nova-123' }).expect(200);
    await entrar(app, segundo, 'senha-nova-123');
    // Entrou uma vez: a clínica não troca mais nada (só o mesmo e-mail, sem senha, passa sem mudar)
    const protegida = await http()
      .post(`/api/fisios/${ficha.id}/acesso`)
      .set(comToken(gestora.token))
      .send({ email: segundo, senha: 'outra-senha-9' })
      .expect(403);
    expect(protegida.body.codigo).toBe('CONTA_PROTEGIDA');
    await http()
      .post(`/api/fisios/${ficha.id}/acesso`)
      .set(comToken(gestora.token))
      .send({ email: segundo })
      .expect(200, {
        criado: false,
        usuario_id: r.body.usuario_id,
        email: segundo,
        senha: null,
        perfil: 'fisio',
        convite_enviado: false,
      });
    await entrar(app, segundo, 'senha-nova-123');
  });

  it('o e-mail de outra conta dá 409; a ficha de outra clínica, 404; quem atende em outra clínica, 400', async () => {
    const { gestora, fisio } = await montarEquipe(app);
    const outra = await cadastrar(app);
    const ficha = await criarFicha(app, gestora.token);
    const r = await http()
      .post(`/api/fisios/${ficha.id}/acesso`)
      .set(comToken(gestora.token))
      .send({ email: outra.email })
      .expect(409);
    expect(r.body.codigo).toBe('EMAIL_EM_USO');
    await http()
      .post(`/api/fisios/${outra.fichaId}/acesso`)
      .set(comToken(gestora.token))
      .send({ email: emailNovo() })
      .expect(404);
    // O fisio passa a atender também na outra clínica: o login é dele, não desta
    await vincular(banco.dono, { clinicaId: outra.clinicaId, usuarioId: fisio.usuarioId, papel: 'fisio' });
    const fora = await http()
      .post(`/api/fisios/${fisio.fichaId}/acesso`)
      .set(comToken(gestora.token))
      .send({ email: emailNovo() })
      .expect(400);
    expect(fora.body.codigo).toBe('ATENDE_EM_OUTRA_CLINICA');
  });
});

describe('DELETE /api/fisios/:id/acesso', () => {
  it('apaga o vínculo; sem vínculo nenhum, a próxima requisição da pessoa dá 401 (R1); o mesmo e-mail devolve o acesso', async () => {
    const { gestora, fisio } = await montarEquipe(app);
    const outraSessao = await entrar(app, fisio.email);
    await http().get('/api/me').set(comToken(fisio.token)).expect(200);
    const r = await http().delete(`/api/fisios/${fisio.fichaId}/acesso`).set(comToken(gestora.token)).expect(200);
    expect(r.body).toEqual({ ok: true, removido: true });
    for (const token of [fisio.token, outraSessao]) {
      const negado = await http().get('/api/me').set(comToken(token)).expect(401);
      expect(negado.body.codigo).toBe('SESSAO_ENCERRADA');
    }
    const sessoes = await banco.dono
      .selectFrom('sessoes')
      .select('motivo_revogacao')
      .where('usuario_id', '=', fisio.usuarioId)
      .execute();
    expect(new Set(sessoes.map((s) => s.motivo_revogacao))).toEqual(new Set(['acesso_removido']));
    // A ficha continua da pessoa: o mesmo e-mail devolve o acesso
    await http()
      .delete(`/api/fisios/${fisio.fichaId}/acesso`)
      .set(comToken(gestora.token))
      .expect(200, { ok: true, removido: false });
    const volta = await http()
      .post(`/api/fisios/${fisio.fichaId}/acesso`)
      .set(comToken(gestora.token))
      .send({ email: fisio.email })
      .expect(200);
    expect(volta.body).toMatchObject({ criado: true, usuario_id: fisio.usuarioId, convite_enviado: false });
    await http()
      .get('/api/me')
      .set(comToken(await entrar(app, fisio.email)))
      .expect(200);
  });

  it('quem atende em outra clínica perde só esta clínica: 403 sem_vinculo nela, e a outra continua', async () => {
    const { gestora, fisio, clinicaId } = await montarEquipe(app);
    const outra = await cadastrar(app);
    await vincular(banco.dono, { clinicaId: outra.clinicaId, usuarioId: fisio.usuarioId, papel: 'fisio' });
    // Como o antigo: daqui ele sai pela exclusão da ficha, que mantém o acesso às outras
    const r = await http().delete(`/api/fisios/${fisio.fichaId}/acesso`).set(comToken(gestora.token)).expect(400);
    expect(r.body.codigo).toBe('ATENDE_EM_OUTRA_CLINICA');
    await http().delete(`/api/fisios/${fisio.fichaId}`).set(comToken(gestora.token)).expect(200);
    const fechada = await http().get('/api/me').set(comToken(fisio.token, clinicaId)).expect(403);
    expect(fechada.body.codigo).toBe('sem_vinculo');
    const aberta = await http().get('/api/me').set(comToken(fisio.token, outra.clinicaId)).expect(200);
    expect(aberta.body.clinica_id).toBe(outra.clinicaId);
  });

  it('nunca o próprio acesso nem o de um gestor; a recepção e a impersonação não removem acesso', async () => {
    const { gestora, recepcao, fisio, clinicaId } = await montarEquipe(app);
    const proprio = await http()
      .delete(`/api/fisios/${gestora.fichaId}/acesso`)
      .set(comToken(gestora.token))
      .expect(400);
    expect(proprio.body.codigo).toBe('PROPRIO_ACESSO');
    const outroGestor = await criarMembro(app, gestora, 'gestor', { nome: 'Gil Gestor' });
    const fichaDoGil = await criarFicha(app, gestora.token, { nome: 'Gil Gestor' });
    await banco.dono
      .updateTable('fisios')
      .set({ usuario_id: outroGestor.usuarioId })
      .where('id', '=', fichaDoGil.id)
      .execute();
    await banco.dono
      .updateTable('membros_clinica')
      .set({ fisio_id: fichaDoGil.id })
      .where('usuario_id', '=', outroGestor.usuarioId)
      .execute();
    const deGestor = await http()
      .delete(`/api/fisios/${fichaDoGil.id}/acesso`)
      .set(comToken(gestora.token))
      .expect(400);
    expect(deGestor.body.codigo).toBe('ACESSO_DE_GESTOR');
    await http().delete(`/api/fisios/${fisio.fichaId}/acesso`).set(comToken(recepcao.token)).expect(403);
    const imp = await http()
      .delete(`/api/fisios/${fisio.fichaId}/acesso`)
      .set(comToken(await impersonar(clinicaId)))
      .expect(403);
    expect(imp.body.codigo).toBe('NAO_NA_IMPERSONACAO');
    await http().get('/api/me').set(comToken(fisio.token)).expect(200);
    // A sessão do fisio nunca foi tocada
    const viva = await banco.dono
      .selectFrom('sessoes')
      .select('revogada_em')
      .where('token_hash', '=', hashDeToken(fisio.token))
      .executeTakeFirstOrThrow();
    expect(viva.revogada_em).toBeNull();
  });
});
