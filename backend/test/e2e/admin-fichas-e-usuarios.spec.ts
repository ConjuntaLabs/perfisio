import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { caixaDeSaida, configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { novaSessao } from '../apoio/clinico.js';
import { criarFicha, criarMembro } from '../apoio/equipe.js';
import { cadastrar, comToken, criarUsuario, emailNovo, entrar, SENHA, vincular } from '../apoio/identidade.js';

// As fichas e as contas de todas as clínicas no painel do superadmin
// (docs/desenho.md, 4, P5, rotas 19–26): as mesmas regras da equipe (P2)
// com a clínica da ficha no contexto da plataforma, a lista com os endereços
// prontos, a exclusão lógica com o login removido, a restauração sem perfil
// público, o username, e as contas com a senha de 8 ou mais e o perfil numa
// lista fechada (L2-15).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let admin: { token: string; usuarioId: string; email: string };
const http = () => request(app.getHttpServer());
const comoAdmin = () => comToken(admin.token);

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  const conta = await criarUsuario(banco.dono, { superadmin: true, nome: 'Sara Suporte' });
  admin = { token: await entrar(app, conta.email), usuarioId: conta.usuarioId, email: conta.email };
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

async function ficha(id: string) {
  return banco.dono.selectFrom('fisios').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

describe('a lista das fichas (rota 19)', () => {
  it('= antigo, com a clínica, as sessões agendadas de hoje (São Paulo) em diante e os endereços do SITE_URL e do CURTO_URL', async () => {
    const gestora = await cadastrar(app, { clinica: 'Clínica Lista', nome: 'Lia Lista' });
    await http()
      .put(`/api/fisios/${gestora.fichaId}`)
      .set(comToken(gestora.token))
      .send({ cidade: 'Caruaru/PE', valor_consulta: 160, comissao: 35.5 })
      .expect(200);
    const semCidade = await criarFicha(app, gestora.token, { nome: 'Sem Cidade' });
    // 07/12 22:30 em Brasília: "hoje" é 07/12 (em UTC já seria 08/12)
    relogio(app).fixar('2026-12-08T01:30:00Z');
    const fisioId = gestora.fichaId;
    await novaSessao(banco.dono, gestora.clinicaId, { fisioId, data: '2026-12-07' });
    await novaSessao(banco.dono, gestora.clinicaId, { fisioId, data: '2026-12-20' });
    await novaSessao(banco.dono, gestora.clinicaId, { fisioId, data: '2026-12-06' });
    await novaSessao(banco.dono, gestora.clinicaId, { fisioId, data: '2026-12-21', status: 'cancelada' });

    const r = await http().get('/api/admin/fisios').set(comoAdmin()).expect(200);
    const daLia = (r.body as Array<Record<string, unknown>>).find((f) => f.id === gestora.fichaId);
    expect(daLia).toMatchObject({
      clinica_id: gestora.clinicaId,
      nome: 'Lia Lista',
      cidade: 'Caruaru/PE',
      comissao: '35.5',
      valor_consulta: '160',
      preco: 'R$ 160 por consulta',
      slug: 'lia-lista',
      clinica_nome: 'Clínica Lista',
      clinica_ativa: true,
      clinica_excluida: false,
      tem_foto: false,
      excluido_em: null,
      sessoes_futuras: 2,
      url_publica: 'http://site.teste/fisioterapeuta-caruaru-pe/lia-lista',
      url_curta: 'http://curto.teste/lia-lista',
    });
    const daSem = (r.body as Array<Record<string, unknown>>).find((f) => f.id === semCidade.id);
    expect(daSem).toMatchObject({ url_publica: `http://site.teste/fisioterapeuta/${semCidade.slug as string}` });
  });
});

describe('criar e alterar (rotas 20 e 21)', () => {
  it('POST cria a ficha na clínica, com o username, auditada na trilha dela; a clínica que não existe dá 422', async () => {
    const gestora = await cadastrar(app, { clinica: 'Clínica Destino' });
    const r = await http()
      .post('/api/admin/fisios')
      .set(comoAdmin())
      .send({
        clinica_id: gestora.clinicaId,
        nome: 'Davi Domiciliar',
        domiciliar: true,
        cidade: 'recife - pe',
        preco: null,
      })
      .expect(200);
    expect(r.body).toEqual({ id: expect.any(String), nome: 'Davi Domiciliar' });
    expect(await ficha(r.body.id)).toMatchObject({
      clinica_id: gestora.clinicaId,
      domiciliar: true,
      cidade: 'Recife/PE',
      slug: 'davi-domiciliar',
      usuario_id: null,
    });
    const trilha = await banco.dono
      .selectFrom('auditoria')
      .select(['clinica_id', 'usuario_id'])
      .where('acao', '=', 'ficha.criar')
      .where('recurso_id', '=', r.body.id)
      .executeTakeFirstOrThrow();
    expect(trilha).toEqual({ clinica_id: gestora.clinicaId, usuario_id: admin.usuarioId });

    const semClinica = await http()
      .post('/api/admin/fisios')
      .set(comoAdmin())
      .send({ clinica_id: '00000000-0000-4000-8000-000000000000', nome: 'Ninguém' });
    expect(semClinica.status).toBe(422);
    expect(semClinica.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA', campo: 'clinica_id' });
    await http().post('/api/admin/fisios').set(comoAdmin()).send({ clinica_id: gestora.clinicaId }).expect(422);
    await http()
      .post('/api/admin/fisios')
      .set(comoAdmin())
      .send({ clinica_id: gestora.clinicaId, nome: 'Cida Cidade', cidade: 'Atlântida/XX' })
      .expect(422);
  });

  it('PUT: o `publico` só fica na ficha que carrega o perfil; a ficha de quem veio de outra clínica não vira um segundo perfil', async () => {
    const a = await cadastrar(app, { clinica: 'Clínica do Perfil' });
    const b = await cadastrar(app, { clinica: 'Clínica Convidada' });
    const { fichaId: deFora } = await vincular(banco.dono, {
      clinicaId: b.clinicaId,
      usuarioId: a.usuarioId,
      papel: 'fisio',
    });
    await http()
      .put(`/api/admin/fisios/${a.fichaId}`)
      .set(comoAdmin())
      .send({ publico: true, ativo: true })
      .expect(200, {
        ok: true,
      });
    await http()
      .put(`/api/admin/fisios/${deFora as string}`)
      .set(comoAdmin())
      .send({ publico: true })
      .expect(200);
    expect((await ficha(a.fichaId)).publico).toBe(true);
    expect((await ficha(deFora as string)).publico).toBe(false);
    await http()
      .put('/api/admin/fisios/00000000-0000-4000-8000-000000000000')
      .set(comoAdmin())
      .send({ nome: 'X Y' })
      .expect(404);
    await http().put(`/api/admin/fisios/${a.fichaId}`).set(comoAdmin()).send({ comissao: 101 }).expect(422);
  });
});

describe('excluir e restaurar (rotas 22 e 23)', () => {
  it('a exclusão é lógica: sai o login de fisio da ficha (as sessões caem), e o perfil passa à outra ficha da pessoa', async () => {
    const gestora = await cadastrar(app, { clinica: 'Clínica Saída' });
    const fisio = await criarMembro(app, gestora, 'fisio', { nome: 'Fred Fisio' });
    const r = await http()
      .delete(`/api/admin/fisios/${fisio.fichaId as string}`)
      .set(comoAdmin())
      .expect(200);
    expect(r.body).toEqual({ ok: true, nome: 'Fred Fisio', logins_bloqueados: 1 });
    expect(await ficha(fisio.fichaId as string)).toMatchObject({
      excluido_em: expect.any(Date),
      ativo: false,
      publico: false,
    });
    await http().get('/api/me').set(comToken(fisio.token)).expect(401);
    await http()
      .delete(`/api/admin/fisios/${fisio.fichaId as string}`)
      .set(comoAdmin())
      .expect(404);

    // A pessoa com fichas em duas clínicas: o perfil (o username) vai para a outra
    const outra = await cadastrar(app, { clinica: 'Clínica Herdeira' });
    const { fichaId: herdeira } = await vincular(banco.dono, {
      clinicaId: outra.clinicaId,
      usuarioId: gestora.usuarioId,
      papel: 'fisio',
    });
    const antes = await ficha(gestora.fichaId);
    const s = await http().delete(`/api/admin/fisios/${gestora.fichaId}`).set(comoAdmin()).expect(200);
    // A gestora continua na equipe, sem a ficha: o vínculo dela não é de fisio
    expect(s.body).toEqual({ ok: true, nome: 'Ana Souza', logins_bloqueados: 0 });
    expect(await ficha(herdeira as string)).toMatchObject({ carrega_perfil: true, slug: antes.slug });
    await http().get('/api/me').set(comToken(gestora.token)).expect(200);
  });

  it('restaurar: ativa de novo, sem o perfil público, e o login removido não volta sozinho; a viva dá 404', async () => {
    const gestora = await cadastrar(app, { clinica: 'Clínica Volta' });
    const fisio = await criarMembro(app, gestora, 'fisio', { nome: 'Vera Volta' });
    await http()
      .put(`/api/admin/fisios/${fisio.fichaId as string}`)
      .set(comoAdmin())
      .send({ publico: true })
      .expect(200);
    await http()
      .delete(`/api/admin/fisios/${fisio.fichaId as string}`)
      .set(comoAdmin())
      .expect(200);
    const r = await http()
      .post(`/api/admin/fisios/${fisio.fichaId as string}/restaurar`)
      .set(comoAdmin())
      .expect(200);
    expect(r.body).toEqual({ ok: true, nome: 'Vera Volta' });
    expect(await ficha(fisio.fichaId as string)).toMatchObject({ excluido_em: null, ativo: true, publico: false });
    const vinculo = await banco.dono
      .selectFrom('membros_clinica')
      .select('id')
      .where('fisio_id', '=', fisio.fichaId as string)
      .executeTakeFirst();
    expect(vinculo).toBeUndefined();
    await http()
      .post(`/api/admin/fisios/${fisio.fichaId as string}/restaurar`)
      .set(comoAdmin())
      .expect(404);
  });
});

describe('o username (rota 24)', () => {
  it('troca o de qualquer ficha viva, guarda o anterior como apelido; em uso, 409; inválido, 400', async () => {
    const a = await cadastrar(app, { clinica: 'Clínica Slug', nome: 'Sol Slug' });
    const b = await cadastrar(app, { clinica: 'Clínica Ocupada', nome: 'Oto Ocupado' });
    const r = await http()
      .put(`/api/admin/fisios/${a.fichaId}/slug`)
      .set(comoAdmin())
      .send({ slug: 'sol-fisio' })
      .expect(200);
    expect(r.body).toEqual({ slug: 'sol-fisio', mudou: true, anterior: 'sol-slug' });
    const apelido = await banco.dono
      .selectFrom('fisio_slugs_antigos')
      .select('fisio_id')
      .where('slug', '=', 'sol-slug')
      .executeTakeFirstOrThrow();
    expect(apelido.fisio_id).toBe(a.fichaId);
    const usado = await http()
      .put(`/api/admin/fisios/${a.fichaId}/slug`)
      .set(comoAdmin())
      .send({ slug: 'oto-ocupado' });
    expect(usado.status).toBe(409);
    expect(usado.body.codigo).toBe('SLUG_EM_USO');
    const invalido = await http().put(`/api/admin/fisios/${b.fichaId}/slug`).set(comoAdmin()).send({ slug: 'a' });
    expect(invalido.status).toBe(400);
    expect(invalido.body.codigo).toBe('SLUG_INVALIDO');
  });
});

describe('as contas (rotas 25 e 26, L2-15)', () => {
  it('POST cria a conta com a senha dada; o fisio ganha a ficha; o vínculo é de origem plataforma', async () => {
    const gestora = await cadastrar(app, { clinica: 'Clínica Contas' });
    const email = emailNovo('fisio-admin');
    const r = await http()
      .post('/api/admin/usuarios')
      .set(comoAdmin())
      .send({ clinica_id: gestora.clinicaId, nome: 'Fábio Admin', email, senha: 'pfsenha123', perfil: 'fisio' })
      .expect(200);
    expect(r.body).toEqual({ id: expect.any(String), nome: 'Fábio Admin', email });
    const vinculo = await banco.dono
      .selectFrom('membros_clinica')
      .select(['papel', 'origem', 'fisio_id'])
      .where('usuario_id', '=', r.body.id)
      .executeTakeFirstOrThrow();
    expect(vinculo).toMatchObject({ papel: 'fisio', origem: 'plataforma', fisio_id: expect.any(String) });
    expect(await ficha(vinculo.fisio_id as string)).toMatchObject({ usuario_id: r.body.id, nome: 'Fábio Admin' });
    await entrar(app, email, 'pfsenha123');
  });

  it('perfil fora da lista: 422; senha de 7: 422 SENHA_FRACA; e-mail repetido: 409 EMAIL_EM_USO; clínica que não existe: 422', async () => {
    const gestora = await cadastrar(app);
    const base = {
      clinica_id: gestora.clinicaId,
      nome: 'Nina Nova',
      email: emailNovo(),
      senha: 'pfsenha123',
      perfil: 'recepcao',
    };
    for (const perfil of ['xyz', 'superadmin', '']) {
      const r = await http()
        .post('/api/admin/usuarios')
        .set(comoAdmin())
        .send({ ...base, perfil });
      expect({ perfil, status: r.status, campo: r.body.campo }).toEqual({ perfil, status: 422, campo: 'perfil' });
    }
    const curta = await http()
      .post('/api/admin/usuarios')
      .set(comoAdmin())
      .send({ ...base, senha: '1234567' });
    expect({ status: curta.status, codigo: curta.body.codigo }).toEqual({ status: 422, codigo: 'SENHA_FRACA' });
    const dup = await http()
      .post('/api/admin/usuarios')
      .set(comoAdmin())
      .send({ ...base, email: gestora.email });
    expect({ status: dup.status, codigo: dup.body.codigo }).toEqual({ status: 409, codigo: 'EMAIL_EM_USO' });
    const semClinica = await http()
      .post('/api/admin/usuarios')
      .set(comoAdmin())
      .send({ ...base, clinica_id: '00000000-0000-4000-8000-000000000000' });
    expect(semClinica.status).toBe(422);
    await http()
      .post('/api/admin/usuarios')
      .set(comoAdmin())
      .send({ ...base, senha: undefined })
      .expect(422);
  });

  it('PUT senha: a nova vale, a antiga não, as sessões do usuário caem e o dono recebe o aviso', async () => {
    const gestora = await cadastrar(app);
    const outraSessao = await entrar(app, gestora.email);
    await http()
      .put(`/api/admin/usuarios/${gestora.usuarioId}/senha`)
      .set(comoAdmin())
      .send({ senha: 'senha-nova-789' })
      .expect(200, { ok: true });
    for (const sessao of [gestora.token, outraSessao]) {
      await http().get('/api/me').set(comToken(sessao)).expect(401);
    }
    await entrar(app, gestora.email, 'senha-nova-789');
    await expect(entrar(app, gestora.email, SENHA)).rejects.toThrow(/401/);
    expect(caixaDeSaida(app).ultimoPara(gestora.email)?.assunto).toBe('Sua senha do PerFisio foi alterada');
    const trilha = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'detalhes'])
      .where('acao', '=', 'usuario.senha_definida')
      .where('recurso_id', '=', gestora.usuarioId)
      .executeTakeFirstOrThrow();
    expect(trilha).toMatchObject({
      usuario_id: admin.usuarioId,
      detalhes: { via: 'plataforma', sessoes_revogadas: 2 },
    });
  });

  it('a senha de um superadmin: 403 CONTA_PROTEGIDA; o usuário que não existe: 404; a senha curta: 422', async () => {
    const outroAdmin = await criarUsuario(banco.dono, { superadmin: true });
    const r = await http()
      .put(`/api/admin/usuarios/${outroAdmin.usuarioId}/senha`)
      .set(comoAdmin())
      .send({ senha: 'senha-nova-789' })
      .expect(403);
    expect(r.body.codigo).toBe('CONTA_PROTEGIDA');
    await http()
      .put('/api/admin/usuarios/00000000-0000-4000-8000-000000000000/senha')
      .set(comoAdmin())
      .send({ senha: 'senha-nova-789' })
      .expect(404);
    const gestora = await cadastrar(app);
    await http()
      .put(`/api/admin/usuarios/${gestora.usuarioId}/senha`)
      .set(comoAdmin())
      .send({ senha: '123' })
      .expect(422);
  });
});
