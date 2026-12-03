import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { RotinasService } from '../../src/infra/rotinas/rotinas.service.js';
import { caixaDeSaida, configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { ControleDeAcessoP1 } from '../apoio/controles-de-acesso.js';
import { montarEquipe } from '../apoio/equipe.js';
import {
  cadastrar,
  comToken,
  criarUsuario,
  emailNovo,
  entrar,
  tokenDoUltimoEmail,
  type Cadastrado,
} from '../apoio/identidade.js';

// Os convites entre clínicas (docs/desenho.md, 4, P2, rotas 23–27): a
// resposta não diz se o e-mail tem conta (R18); o convite espera a conta ser
// criada e verificada; só o convidado aceita, no prazo; aceitar cria a ficha
// e o vínculo `fisio` na clínica que convidou, sem levar o perfil público.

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

const http = () => request(app.getHttpServer());

/** Uma clínica com a pessoa (gestora dela, e-mail verificado) que outra clínica vai convidar */
async function profissionalVerificada(clinica = 'Clínica Casa'): Promise<Cadastrado> {
  const pessoa = await cadastrar(app, { clinica, nome: 'Vera Verificada' });
  await banco.dono
    .updateTable('usuarios')
    .set({ email_verificado_em: new Date() })
    .where('id', '=', pessoa.usuarioId)
    .execute();
  return pessoa;
}

function convidar(clinica: { token: string }, email: string) {
  return http().post('/api/fisios/convites').set(comToken(clinica.token)).send({ email });
}

describe('R18: o convite não revela a conta', () => {
  it('a mesma resposta com e sem conta; o e-mail sai nos dois casos (o texto muda); o convite só se liga à conta verificada', async () => {
    const convidante = await cadastrar(app, { clinica: 'Clínica Convidante' });
    const comConta = await profissionalVerificada();
    const semConta = emailNovo('ninguem');
    const naoVerificada = await cadastrar(app);
    const respostas = [];
    for (const email of [comConta.email, semConta, naoVerificada.email]) {
      const r = await convidar(convidante, email.toUpperCase());
      respostas.push({ status: r.status, corpo: { ...r.body, id: typeof r.body.id } });
    }
    const esperado = { status: 200, corpo: { ok: true, id: 'string', nome: null, email_enviado: true } };
    expect(respostas).toEqual([esperado, esperado, esperado]);

    expect(caixaDeSaida(app).ultimoPara(comConta.email)?.assunto).toBe(
      'Clínica Convidante convidou você para a equipe no PerFisio',
    );
    expect(caixaDeSaida(app).ultimoPara(comConta.email)?.html).toContain('http://app.teste/login.html');
    expect(caixaDeSaida(app).ultimoPara(semConta)?.html).toContain('crie sua conta');
    const linhas = await banco.dono
      .selectFrom('convites_clinica')
      .select(['email', 'usuario_id', 'expira_em', 'criado_em'])
      .where('clinica_id', '=', convidante.clinicaId)
      .execute();
    const porEmail = Object.fromEntries(linhas.map((l) => [l.email, l.usuario_id]));
    expect(porEmail).toEqual({
      [comConta.email]: comConta.usuarioId,
      [semConta]: null,
      [naoVerificada.email]: null,
    });
    const prazo = linhas[0] ? linhas[0].expira_em.getTime() - linhas[0].criado_em.getTime() : 0;
    expect(Math.round(prazo / 86_400_000)).toBe(30);
  });

  it('a conta criada e verificada depois recebe o convite que esperava por ela (o gancho conta-staff-verificada)', async () => {
    const convidante = await cadastrar(app, { clinica: 'Clínica Espera' });
    const email = emailNovo('futura');
    await convidar(convidante, email).expect(200);
    const nova = await cadastrar(app, { email });
    await http().get('/api/convites').set(comToken(nova.token)).expect(200, []);
    const token = tokenDoUltimoEmail(caixaDeSaida(app), email);
    await http().post('/api/auth/verificar-email').send({ token }).expect(200);
    const convites = await http().get('/api/convites').set(comToken(nova.token)).expect(200);
    expect(convites.body).toEqual([
      {
        id: expect.any(String),
        criado_em: expect.any(String),
        clinica_nome: 'Clínica Espera',
        clinica_endereco: null,
        convidado_por: 'Ana Souza',
      },
    ]);
  });
});

describe('aceitar e recusar', () => {
  it('aceitar cria a ficha (os dados do perfil, nunca pública, sem levar o perfil) e o vínculo fisio na clínica que convidou', async () => {
    const pessoa = await profissionalVerificada('Clínica Primeira');
    await http()
      .put(`/api/fisios/${pessoa.fichaId}`)
      .set(comToken(pessoa.token))
      .send({ crefito: '999-F', esp: 'Neuro', cidade: 'Pelotas/RS', bairro: 'Centro', publico: true, domiciliar: true })
      .expect(200);
    const convidante = await cadastrar(app, { clinica: 'Clínica Segunda' });
    await http().put('/api/clinica').set(comToken(convidante.token)).send({ endereco: 'Rua B, 2' }).expect(200);
    const convite = await convidar(convidante, pessoa.email).expect(200);
    const lista = await http().get('/api/convites').set(comToken(pessoa.token)).expect(200);
    expect(lista.body).toEqual([expect.objectContaining({ id: convite.body.id, clinica_endereco: 'Rua B, 2' })]);

    const r = await http().post(`/api/convites/${convite.body.id}/aceitar`).set(comToken(pessoa.token)).expect(200);
    expect(r.body).toEqual({
      ok: true,
      clinica_id: convidante.clinicaId,
      clinica_nome: 'Clínica Segunda',
      fisio_id: expect.any(String),
    });
    const ficha = await banco.dono
      .selectFrom('fisios')
      .select([
        'clinica_id',
        'usuario_id',
        'nome',
        'crefito',
        'esp',
        'cidade',
        'bairro',
        'domiciliar',
        'publico',
        'carrega_perfil',
      ])
      .where('id', '=', r.body.fisio_id)
      .executeTakeFirstOrThrow();
    expect(ficha).toEqual({
      clinica_id: convidante.clinicaId,
      usuario_id: pessoa.usuarioId,
      nome: 'Vera Verificada',
      crefito: '999-F',
      esp: 'Neuro',
      cidade: 'Pelotas/RS',
      bairro: 'Centro',
      domiciliar: true,
      publico: false,
      carrega_perfil: false,
    });
    const vinculo = await banco.dono
      .selectFrom('membros_clinica')
      .select(['papel', 'fisio_id', 'origem'])
      .where('clinica_id', '=', convidante.clinicaId)
      .where('usuario_id', '=', pessoa.usuarioId)
      .executeTakeFirstOrThrow();
    expect(vinculo).toEqual({ papel: 'fisio', fisio_id: r.body.fisio_id, origem: 'convite' });

    // A pessoa vê as duas clínicas; é gestora numa e fisio na outra
    const me = await http().get('/api/me').set(comToken(pessoa.token, convidante.clinicaId)).expect(200);
    expect(me.body).toMatchObject({ perfil: 'fisio', fisio_id: r.body.fisio_id, clinica_origem: pessoa.clinicaId });
    expect(me.body.vinculos.map((v: { clinica_nome: string; papel: string }) => [v.clinica_nome, v.papel])).toEqual([
      ['Clínica Primeira', 'gestor'],
      ['Clínica Segunda', 'fisio'],
    ]);
    // A clínica que convidou: o login é o de fora, o perfil é o da outra clínica; o convite sai aceito, com o nome
    const fichas = await http().get('/api/fisios').set(comToken(convidante.token)).expect(200);
    expect(fichas.body.find((f: { id: string }) => f.id === r.body.fisio_id)).toMatchObject({
      login_de_fora: pessoa.email,
      ficha_do_perfil: false,
      clinica_do_perfil: 'Clínica Primeira',
      outras_clinicas: 1,
    });
    const usuarios = await http().get('/api/usuarios').set(comToken(convidante.token)).expect(200);
    expect(usuarios.body.map((u: { id: string }) => u.id)).not.toContain(pessoa.usuarioId);
    const daClinica = await http().get('/api/fisios/convites').set(comToken(convidante.token)).expect(200);
    expect(daClinica.body).toEqual([
      {
        id: convite.body.id,
        email: pessoa.email,
        status: 'aceito',
        criado_em: expect.any(String),
        respondido_em: expect.any(String),
        nome: 'Vera Verificada',
      },
    ]);
    const trilha = await banco.dono
      .selectFrom('auditoria')
      .select(['clinica_id', 'usuario_id'])
      .where('acao', '=', 'convite.aceitar')
      .where('recurso_id', '=', convite.body.id)
      .executeTakeFirstOrThrow();
    expect(trilha).toEqual({ clinica_id: convidante.clinicaId, usuario_id: pessoa.usuarioId });
    // Respondido: não se aceita de novo
    await http().post(`/api/convites/${convite.body.id}/aceitar`).set(comToken(pessoa.token)).expect(404);
  });

  it('recusar muda só o estado; o pendente mostra o nome nulo (R18) e o recusado aparece na lista da clínica', async () => {
    const pessoa = await profissionalVerificada();
    const convidante = await cadastrar(app);
    const convite = await convidar(convidante, pessoa.email).expect(200);
    const pendente = await http().get('/api/fisios/convites').set(comToken(convidante.token)).expect(200);
    expect(pendente.body[0]).toMatchObject({ status: 'pendente', nome: null, respondido_em: null });
    const r = await http().post(`/api/convites/${convite.body.id}/recusar`).set(comToken(pessoa.token)).expect(200);
    expect(r.body).toEqual({
      ok: true,
      clinica_id: convidante.clinicaId,
      clinica_nome: 'Clínica Movimento',
      fisio_id: null,
    });
    const lista = await http().get('/api/fisios/convites').set(comToken(convidante.token)).expect(200);
    expect(lista.body[0]).toMatchObject({ status: 'recusado', nome: null });
    const vinculos = await banco.dono
      .selectFrom('membros_clinica')
      .select('id')
      .where('clinica_id', '=', convidante.clinicaId)
      .where('usuario_id', '=', pessoa.usuarioId)
      .execute();
    expect(vinculos).toEqual([]);
    await http().post(`/api/convites/${convite.body.id}/talvez`).set(comToken(pessoa.token)).expect(404);
  });

  it('só o convidado aceita: outra conta recebe 404; o cancelado e o de outra pessoa não se aceitam', async () => {
    const pessoa = await profissionalVerificada();
    const intrusa = await profissionalVerificada();
    const convidante = await cadastrar(app);
    const convite = await convidar(convidante, pessoa.email).expect(200);
    await http().post(`/api/convites/${convite.body.id}/aceitar`).set(comToken(intrusa.token)).expect(404);
    await http().post(`/api/convites/${convite.body.id}/recusar`).set(comToken(intrusa.token)).expect(404);
    await http().get('/api/convites').set(comToken(intrusa.token)).expect(200, []);
    await http().delete(`/api/fisios/convites/${convite.body.id}`).set(comToken(convidante.token)).expect(200, {
      ok: true,
    });
    await http().delete(`/api/fisios/convites/${convite.body.id}`).set(comToken(convidante.token)).expect(404);
    await http().post(`/api/convites/${convite.body.id}/aceitar`).set(comToken(pessoa.token)).expect(404);
    // Um convite cujo dono foi trocado no banco para outra conta (e-mail diferente) não vale para ela
    const outro = await convidar(convidante, pessoa.email).expect(200);
    await banco.dono
      .updateTable('convites_clinica')
      .set({ usuario_id: intrusa.usuarioId })
      .where('id', '=', outro.body.id)
      .execute();
    await http().get('/api/convites').set(comToken(intrusa.token)).expect(200, []);
    await http().post(`/api/convites/${outro.body.id}/aceitar`).set(comToken(intrusa.token)).expect(404);
  });

  it('o prazo: vencido dá 409 CONVITE_VENCIDO; a rotina convites-vencidos o marca; a lista da clínica já o mostra vencido', async () => {
    const pessoa = await profissionalVerificada();
    const convidante = await cadastrar(app);
    const convite = await convidar(convidante, pessoa.email).expect(200);
    // O prazo de 30 dias passou (a sessão, deslizante, continua)
    await banco.dono
      .updateTable('convites_clinica')
      .set({ expira_em: new Date(Date.now() - 60_000) })
      .where('id', '=', convite.body.id)
      .execute();
    const r = await http().post(`/api/convites/${convite.body.id}/aceitar`).set(comToken(pessoa.token)).expect(409);
    expect(r.body.codigo).toBe('CONVITE_VENCIDO');
    await http().get('/api/convites').set(comToken(pessoa.token)).expect(200, []);
    const lista = await http().get('/api/fisios/convites').set(comToken(convidante.token)).expect(200);
    expect(lista.body[0]).toMatchObject({ id: convite.body.id, status: 'vencido' });
    // O vencido não segura o e-mail: convidar de novo vale
    const rodada = await app.get(RotinasService).executarAgora('convites-vencidos');
    expect(rodada).toMatchObject({ executou: true, resultado: { vencidos: expect.any(Number) } });
    const linha = await banco.dono
      .selectFrom('convites_clinica')
      .select('status')
      .where('id', '=', convite.body.id)
      .executeTakeFirstOrThrow();
    expect(linha.status).toBe('vencido');
    await convidar(convidante, pessoa.email).expect(200);
  });
});

describe('as regras do envio', () => {
  it('quem já está na equipe dá 409 JA_NA_EQUIPE; o pendente repetido, 409 CONVITE_PENDENTE; o 21º do dia, 429', async () => {
    const { gestora, fisio } = await montarEquipe(app);
    const r = await convidar(gestora, fisio.email).expect(409);
    expect(r.body.codigo).toBe('JA_NA_EQUIPE');
    const email = emailNovo('repetido');
    await convidar(gestora, email).expect(200);
    const repetido = await convidar(gestora, email.toUpperCase()).expect(409);
    expect(repetido.body.codigo).toBe('CONVITE_PENDENTE');
    // Já foram 3 tentativas; mais 17 cabem no dia
    for (let i = 0; i < 17; i++) await convidar(gestora, emailNovo('lote')).expect(200);
    const limite = await convidar(gestora, emailNovo('demais')).expect(429);
    expect(limite.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
    const invalido = await http().post('/api/fisios/convites').set(comToken(gestora.token)).send({ email: 'x' });
    expect(invalido.status).toBe(422);
  });

  it('a recepção lê a lista, mas não convida nem cancela; o fisio nada; a impersonação não aceita por ninguém', async () => {
    const { gestora, recepcao, fisio, clinicaId } = await montarEquipe(app);
    const convite = await convidar(gestora, emailNovo()).expect(200);
    await http().get('/api/fisios/convites').set(comToken(recepcao.token)).expect(200);
    await http().post('/api/fisios/convites').set(comToken(recepcao.token)).send({ email: emailNovo() }).expect(403);
    await http().delete(`/api/fisios/convites/${convite.body.id}`).set(comToken(recepcao.token)).expect(403);
    await http().get('/api/fisios/convites').set(comToken(fisio.token)).expect(403);
    await http().get('/api/fisios/convites').expect(401);
    await http().get('/api/convites').expect(401);
    const admin = await criarUsuario(banco.dono, { superadmin: true });
    const imp = await http()
      .post(`/api/_p1/impersonar/${clinicaId}`)
      .set(comToken(await entrar(app, admin.email)))
      .expect(200);
    const r = await http()
      .post(`/api/convites/${convite.body.id}/aceitar`)
      .set(comToken(imp.body.token as string))
      .expect(403);
    expect(r.body.codigo).toBe('NAO_NA_IMPERSONACAO');
  });
});
