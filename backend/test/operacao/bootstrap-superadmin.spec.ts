import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { criarSuperadmin } from '../../src/comandos/criar-superadmin.js';
import { hashDeToken } from '../../src/infra/cripto/cripto.js';
import { caixaDeSaida, configDeTeste, criarAppDeTeste, ORIGEM_DO_APP } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { cadastrar, tokenDoUltimoEmail } from '../apoio/identidade.js';

// O superadmin nasce do comando (docs/desenho.md, 3.3): `npm run
// bootstrap:superadmin -- --email … --nome …`. Ele grava como o dono do
// banco (o pf_app não grava a flag), sem senha e sem clínica, e manda o link
// de criar a senha só por e-mail. O SUPERADMIN_PASSWORD do boot antigo não
// existe mais.

let banco: BancoDeTeste;
let app: NestExpressApplication;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

describe('o comando bootstrap:superadmin', () => {
  it('cria a conta com a flag, sem senha nem clínica, e manda o link de criar a senha (7 dias) só por e-mail', async () => {
    const r = await criarSuperadmin(app, banco.dono, '  Sara@PerFisio.com.br ', 'Sara Admin');
    expect(r).toEqual({ usuarioId: expect.any(String), email: 'sara@perfisio.com.br', enviado: true });
    if ('erro' in r) throw new Error(r.erro);
    // O resultado (o que o comando imprime) não leva o link nem o token
    expect(JSON.stringify(r)).not.toMatch(/t=|nova-senha/);
    const conta = await banco.dono
      .selectFrom('usuarios')
      .select(['superadmin', 'senha_hash', 'clinica_padrao_id'])
      .where('id', '=', r.usuarioId)
      .executeTakeFirstOrThrow();
    expect(conta).toEqual({ superadmin: true, senha_hash: null, clinica_padrao_id: null });
    expect(
      await banco.dono.selectFrom('membros_clinica').select('id').where('usuario_id', '=', r.usuarioId).execute(),
    ).toEqual([]);

    const mensagem = caixaDeSaida(app).ultimoPara('sara@perfisio.com.br');
    expect(mensagem?.assunto).toBe('Crie sua senha no PerFisio');
    expect(mensagem?.html).toContain(`${ORIGEM_DO_APP}/nova-senha?t=`);
    const token = tokenDoUltimoEmail(caixaDeSaida(app), 'sara@perfisio.com.br');
    const guardado = await banco.dono
      .selectFrom('tokens_uso_unico')
      .select(['finalidade', 'expira_em', 'criado_em'])
      .where('hash', '=', hashDeToken(token))
      .executeTakeFirstOrThrow();
    expect(guardado.finalidade).toBe('criar_senha');
    expect(Math.round((guardado.expira_em.getTime() - guardado.criado_em.getTime()) / 86_400_000)).toBe(7);

    // O link cria a senha, e o superadmin entra sem clínica
    await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token, senha: 'senha-do-admin-1' })
      .expect(200, { ok: true, tipo: 'staff' });
    const entrada = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'sara@perfisio.com.br', senha: 'senha-do-admin-1' })
      .expect(200);
    expect(entrada.body.usuario).toMatchObject({
      perfil: 'superadmin',
      superadmin: true,
      clinica_id: null,
      email_verificado: true,
    });
  });

  it('o superadmin que já criou a senha não recebe outro link; o que ainda não criou, recebe', async () => {
    const r = await criarSuperadmin(app, banco.dono, 'sara@perfisio.com.br', 'Sara Admin');
    expect(r).toEqual({ erro: expect.stringMatching(/já é superadmin e já criou a senha/) });

    const pendente = await criarSuperadmin(app, banco.dono, 'teo@perfisio.com.br', 'Teo Admin');
    if ('erro' in pendente) throw new Error(pendente.erro);
    const primeiro = tokenDoUltimoEmail(caixaDeSaida(app), 'teo@perfisio.com.br');
    const outra = await criarSuperadmin(app, banco.dono, 'teo@perfisio.com.br', 'Teo Admin');
    expect(outra).toMatchObject({ usuarioId: pendente.usuarioId, enviado: true });
    const segundo = tokenDoUltimoEmail(caixaDeSaida(app), 'teo@perfisio.com.br');
    expect(segundo).not.toBe(primeiro);
    // O link anterior morreu
    await request(app.getHttpServer())
      .post('/api/auth/redefinir-senha')
      .send({ token: primeiro, senha: 'senha-do-admin-1' })
      .expect(410);
  });

  it('o e-mail de uma conta de clínica não vira superadmin; e-mail ou nome inválidos, nada é gravado', async () => {
    const gestora = await cadastrar(app);
    expect(await criarSuperadmin(app, banco.dono, gestora.email, 'Gestora')).toEqual({
      erro: expect.stringMatching(/já é a conta de uma clínica/),
    });
    const flag = await banco.dono
      .selectFrom('usuarios')
      .select('superadmin')
      .where('id', '=', gestora.usuarioId)
      .executeTakeFirstOrThrow();
    expect(flag.superadmin).toBe(false);
    expect(await criarSuperadmin(app, banco.dono, 'sem-arroba', 'Nome Bom')).toHaveProperty('erro');
    expect(await criarSuperadmin(app, banco.dono, 'ok@perfisio.com.br', '<script>')).toHaveProperty('erro');
    expect(
      await banco.dono.selectFrom('usuarios').select('id').where('email', '=', 'ok@perfisio.com.br').execute(),
    ).toEqual([]);
  });
});
