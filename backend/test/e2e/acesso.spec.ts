import { Controller, Get, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import { DoPublico, Publico } from '../../src/infra/acesso/decoradores.js';
import { inventarioDasRotas } from '../../src/infra/acesso/inventario.js';
import { BancoService } from '../../src/infra/banco/banco.service.js';
import { CAPTCHA_VALIDO, configDeTeste, criarAppDeTeste } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

// O acesso é fechado por padrão: a rota sem decorador de acesso responde
// 401, mesmo que alguém esqueça de pôr a regra de quem pode, e mesmo com uma
// sessão válida. O inventário das rotas aponta a esquecida.

let rodouAFechada = false;

/** Sem decorador nenhum: a rota que alguém esqueceu de proteger */
@Controller('_fechada')
class ControleSemDecorador {
  @Get()
  ler() {
    rodouAFechada = true;
    return { segredo: 'não pode sair' };
  }

  @Post()
  gravar() {
    rodouAFechada = true;
    return { ok: true };
  }

  @Get('aberta')
  @Publico()
  aberta() {
    return { ok: true };
  }
}

@Controller('_escopo')
class ControleDoEscopo {
  constructor(private readonly banco: BancoService) {}

  @Get('publico')
  @DoPublico()
  async publico() {
    return this.escopoNoBanco();
  }

  @Get('livre')
  @Publico()
  async livre() {
    return this.escopoNoBanco();
  }

  private async escopoNoBanco() {
    const r = await sql<{ escopo: string | null }>`select app.escopo_atual() as escopo`.execute(this.banco.db());
    return { escopo: r.rows[0]?.escopo ?? null };
  }
}

let banco: BancoDeTeste;
let app: NestExpressApplication;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [ControleSemDecorador, ControleDoEscopo]);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

describe('o acesso fechado por padrão', () => {
  it('a rota sem @Publico responde 401 em português, sem rodar o handler, em qualquer método', async () => {
    const leitura = await request(app.getHttpServer()).get('/api/_fechada').expect(401);
    expect(leitura.body).toEqual({
      codigo: 'NAO_AUTENTICADO',
      erro: 'Entre na sua conta para continuar.',
      requestId: leitura.headers['x-request-id'],
    });
    await request(app.getHttpServer()).post('/api/_fechada').send({}).expect(401);
    expect(rodouAFechada).toBe(false);
  });

  it('nem uma sessão válida abre a rota sem decorador', async () => {
    await request(app.getHttpServer()).get('/api/_fechada').set('Authorization', 'Bearer qualquer-coisa').expect(401);
    const cadastro = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({
        clinica: 'Clínica',
        nome: 'Ana Souza',
        email: 'ana@fechada.com',
        senha: 'senha-boa-123',
        captcha: CAPTCHA_VALIDO,
      })
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/_fechada')
      .set('Authorization', `Bearer ${cadastro.body.token as string}`)
      .expect(401);
    expect(rodouAFechada).toBe(false);
  });

  it('o inventário das rotas aponta a que ficou sem decorador (e só ela)', () => {
    const semRegra = inventarioDasRotas(app)
      .filter((rota) => rota.regra === undefined)
      .map((rota) => rota.nome);
    expect(semRegra).toEqual(['ControleSemDecorador.gravar', 'ControleSemDecorador.ler']);
  });

  it('@Publico no handler abre só ele; o resto do controller continua fechado', async () => {
    await request(app.getHttpServer()).get('/api/_fechada/aberta').expect(200, { ok: true });
  });

  it('/api/saude/vivo é público', async () => {
    await request(app.getHttpServer()).get('/api/saude/vivo').expect(200, { status: 'ok' });
  });
});

describe('o escopo das rotas públicas no Postgres', () => {
  it('@DoPublico leva o escopo "publico" à transação (as políticas públicas decidem o que sai); @Publico, nenhum', async () => {
    await request(app.getHttpServer()).get('/api/_escopo/publico').expect(200, { escopo: 'publico' });
    await request(app.getHttpServer()).get('/api/_escopo/livre').expect(200, { escopo: null });
  });
});
