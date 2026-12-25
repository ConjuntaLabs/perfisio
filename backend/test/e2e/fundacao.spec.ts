import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Injectable,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request } from 'express';
import { IsString, MaxLength } from 'class-validator';
import { sql } from 'kysely';
import request from 'supertest';
import { Publico } from '../../src/infra/acesso/decoradores.js';
import { AuditoriaService } from '../../src/infra/auditoria/auditoria.service.js';
import { BancoService } from '../../src/infra/banco/banco.service.js';
import { ContextoService } from '../../src/infra/contexto/contexto.js';
import { EmailService, type ModeloDeEmail } from '../../src/infra/email/email.service.js';
import { ErroDeNegocio } from '../../src/infra/erros/erro-de-negocio.js';
import { caixaDeSaida, configDeTeste, criarAppDeTeste, ORIGEM_DO_APP, ORIGEM_PUBLICA } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

class DtoDeTeste {
  @IsString({ message: 'Informe o nome.' })
  @MaxLength(20, { message: 'Nome longo demais.' })
  nome!: string;
}

/**
 * Faz as vezes da sessão (que chega com a parte de identidade e acesso): o
 * usuário vem do cabeçalho do teste. Roda depois do AcessoGuard global e
 * antes dos interceptors, como a sessão vai rodar.
 */
@Injectable()
class UsuarioDoCabecalho implements CanActivate {
  constructor(private readonly contexto: ContextoService) {}

  canActivate(execucao: ExecutionContext): boolean {
    const usuarioId = execucao.switchToHttp().getRequest<Request>().headers['x-usuario-teste'];
    if (typeof usuarioId === 'string') this.contexto.definir({ usuarioId });
    return true;
  }
}

let contagemDeGravacoes = 0;

// Rotas só deste teste, para exercitar a infraestrutura por HTTP sem
// depender de módulo de negócio. Públicas: o acesso tem teste próprio.
@Controller('_teste')
@Publico()
@UseGuards(UsuarioDoCabecalho)
class ControleDeTeste {
  constructor(
    private readonly banco: BancoService,
    private readonly auditoria: AuditoriaService,
    private readonly email: EmailService,
  ) {}

  @Post('desfaz')
  async desfaz(@Body() corpo: { acao: string }) {
    await this.auditoria.registrar({ acao: corpo.acao, recurso: 'teste' });
    throw new ErroDeNegocio('PROPOSITAL', 'Falhou depois de gravar.');
  }

  @Post('check')
  async check() {
    // detalhes precisa ser um objeto (auditoria_detalhes_objeto)
    await this.banco
      .db()
      .insertInto('auditoria')
      .values({ acao: 'check', recurso: 'teste', detalhes: JSON.stringify(['lista']) })
      .execute();
  }

  @Get('contexto')
  async contexto() {
    const r = await sql<{ id: string | null }>`select app.request_id_atual() as id`.execute(this.banco.db());
    return { requestIdNoBanco: r.rows[0]?.id };
  }

  @Post('validacao')
  validacao(@Body() corpo: DtoDeTeste) {
    return { recebido: corpo.nome, campos: Object.keys(corpo) };
  }

  @Post('grava')
  async grava(@Body() corpo: { acao: string }) {
    contagemDeGravacoes++;
    await this.auditoria.registrar({ acao: corpo.acao, recurso: 'teste' });
    return { gravacao: contagemDeGravacoes };
  }

  @Post('outra')
  outra() {
    return { ok: true };
  }

  @Post('email')
  async enviarEmail(@Body() corpo: { para: string; desfazer?: boolean }) {
    // O modelo 'teste' só existe neste teste (criado pelo dono)
    await this.email.enviarModelo('teste' as ModeloDeEmail, corpo.para, { Nome: '<Ana>' });
    if (corpo.desfazer) throw new ErroDeNegocio('PROPOSITAL', 'Desfeito depois de agendar o e-mail.');
    return { ok: true };
  }
}

let banco: BancoDeTeste;
let app: NestExpressApplication;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [ControleDeTeste]);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

describe('saúde', () => {
  it('responde ambiente, versão, commit e banco ok, sem cache e com o id da requisição', async () => {
    const r = await request(app.getHttpServer()).get('/api/saude').expect(200);
    expect(r.body).toEqual({
      status: 'ok',
      ambiente: 'desenvolvimento',
      versao: 'teste',
      commit: 'abc1234',
      banco: 'ok',
      // a última migration aplicada e as rotinas desta instância
      migracao: expect.stringMatching(/^\d{4}_[a-z0-9_]+$/),
      rotinas: expect.objectContaining({
        'expurgo-de-repeticoes': { ultimoSucessoEm: null, ultimaFalhaEm: null, falhasSeguidas: 0 },
      }),
    });
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-request-id']).toMatch(/^[A-Za-z0-9-]{8,64}$/);
  });

  it('/api/saude/vivo responde 200 sem login e sem tocar o banco', async () => {
    const r = await request(app.getHttpServer()).get('/api/saude/vivo').expect(200);
    expect(r.body).toEqual({ status: 'ok' });
  });

  it('com o banco fora do ar responde 503, para o monitor acusar; o vivo continua 200', async () => {
    const semBanco = await criarAppDeTeste(configDeTeste('postgres://pf_app:pf_app@127.0.0.1:1/nada'));
    try {
      const r = await request(semBanco.getHttpServer()).get('/api/saude').expect(503);
      expect(r.body).toMatchObject({ status: 'degradado', banco: 'falhou' });
      await request(semBanco.getHttpServer()).get('/api/saude/vivo').expect(200);
    } finally {
      await semBanco.close();
    }
  });

  it('o prefixo é /api: sem ele, a rota não existe', async () => {
    await request(app.getHttpServer()).get('/saude/vivo').expect(404);
  });
});

describe('transação por requisição', () => {
  it('erro depois de gravar desfaz a gravação', async () => {
    const acao = `nao-pode-ficar-${Date.now()}`;
    const r = await request(app.getHttpServer()).post('/api/_teste/desfaz').send({ acao }).expect(422);
    expect(r.body).toMatchObject({ codigo: 'PROPOSITAL', erro: 'Falhou depois de gravar.' });
    const ficou = await banco.dono.selectFrom('auditoria').select('id').where('acao', '=', acao).execute();
    expect(ficou).toEqual([]);
  });

  it('o contexto chega ao Postgres: o id da requisição é o mesmo no banco e na resposta', async () => {
    const r = await request(app.getHttpServer())
      .get('/api/_teste/contexto')
      .set('X-Request-Id', 'teste-contexto-123')
      .expect(200);
    expect(r.headers['x-request-id']).toBe('teste-contexto-123');
    expect(r.body).toEqual({ requestIdNoBanco: 'teste-contexto-123' });
  });

  it('id de requisição malformado é trocado por um novo, não vai para o log', async () => {
    const r = await request(app.getHttpServer()).get('/api/_teste/contexto').set('X-Request-Id', 'x').expect(200);
    expect(r.headers['x-request-id']).not.toBe('x');
    expect(r.body.requestIdNoBanco).toBe(r.headers['x-request-id']);
  });
});

describe('erros e validação', () => {
  it('regra do banco violada chega em português, com o id da requisição', async () => {
    const r = await request(app.getHttpServer()).post('/api/_teste/check').send({}).expect(422);
    expect(r.body).toMatchObject({
      codigo: 'DADOS_INVALIDOS',
      erro: 'Os detalhes da auditoria precisam ser um objeto.',
    });
    expect(r.body.requestId).toBe(r.headers['x-request-id']);
  });

  it('campo que o DTO não declara é ignorado: não dá erro e não chega ao handler (desenho 0.1)', async () => {
    const r = await request(app.getHttpServer())
      .post('/api/_teste/validacao')
      .send({ nome: 'Ana', papel: 'gestor', preco: null })
      .expect(201);
    expect(r.body).toEqual({ recebido: 'Ana', campos: ['nome'] });
  });

  it('regra do DTO responde com a mensagem do DTO e o campo', async () => {
    const r = await request(app.getHttpServer())
      .post('/api/_teste/validacao')
      .send({ nome: 'x'.repeat(30) })
      .expect(422);
    expect(r.body).toMatchObject({ codigo: 'DADOS_INVALIDOS', erro: 'Nome longo demais.', campo: 'nome' });
  });

  it('rota inexistente responde em português', async () => {
    const r = await request(app.getHttpServer()).get('/api/nao-existe').expect(404);
    expect(r.body).toMatchObject({ codigo: 'NAO_ENCONTRADO', erro: 'Não encontrado.' });
  });

  it('corpo acima do limite de 1 MB responde 413 em português, não o 500 de falha interna', async () => {
    // O body-parser recusa antes da rota, com um erro que o Nest não converte
    // (só converte o JSON quebrado): sem a tradução, virava 500 e ia para o log
    const r = await request(app.getHttpServer())
      .post('/api/_teste/validacao')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ nome: 'x'.repeat(1_100_000) }))
      .expect(413);
    expect(r.body).toMatchObject({ codigo: 'CONTEUDO_GRANDE_DEMAIS', erro: 'O conteúdo enviado é grande demais.' });
    expect(r.body.requestId).toBe(r.headers['x-request-id']);
  });
});

describe('CORS', () => {
  it('o sistema (APP_URL) e as ORIGENS recebem o header, sem credencial; origem estranha, não', async () => {
    for (const origem of [ORIGEM_DO_APP, ORIGEM_PUBLICA]) {
      const r = await request(app.getHttpServer()).get('/api/saude/vivo').set('Origin', origem);
      expect(r.headers['access-control-allow-origin']).toBe(origem);
      expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    }
    const estranha = await request(app.getHttpServer())
      .get('/api/saude/vivo')
      .set('Origin', 'https://site-malicioso.example');
    expect(estranha.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('o preflight libera o Authorization (o Bearer do front), o X-Clinica e o Idempotency-Key', async () => {
    const r = await request(app.getHttpServer())
      .options('/api/_teste/grava')
      .set('Origin', ORIGEM_DO_APP)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type,idempotency-key')
      .expect(204);
    expect(r.headers['access-control-allow-headers']).toMatch(/Authorization/);
    expect(r.headers['access-control-allow-headers']).toMatch(/Idempotency-Key/);
    expect(r.headers['access-control-allow-headers']).toMatch(/X-Clinica/);
  });
});

describe('registro de acesso (Marco Civil, art. 15)', () => {
  it('grava IP, rota sem query string, status e o id da requisição', async () => {
    const r = await request(app.getHttpServer()).get('/api/nao-existe?token=segredo-de-link').expect(404);
    const requestId = String(r.headers['x-request-id']);

    // O registro é gravado depois da resposta; espera ele aparecer
    let linha: { ip: string; metodo: string; rota: string; status: number } | undefined;
    for (let i = 0; i < 50 && !linha; i++) {
      linha = await banco.dono
        .selectFrom('registros_acesso')
        .select([sql<string>`host(ip)`.as('ip'), 'metodo', 'rota', 'status'])
        .where('request_id', '=', requestId)
        .executeTakeFirst();
      if (!linha) await new Promise((resolver) => setTimeout(resolver, 20));
    }
    expect(linha).toMatchObject({ metodo: 'GET', rota: '/api/nao-existe', status: 404 });
    expect(linha?.ip).toBeTruthy();
    expect(linha?.rota).not.toContain('segredo');
  });

  it('a checagem de saúde não entra no registro', async () => {
    const r = await request(app.getHttpServer()).get('/api/saude').expect(200);
    await new Promise((resolver) => setTimeout(resolver, 100));
    const linhas = await banco.dono
      .selectFrom('registros_acesso')
      .select('id')
      .where('request_id', '=', String(r.headers['x-request-id']))
      .execute();
    expect(linhas).toEqual([]);
  });
});

describe('Idempotency-Key', () => {
  const usuario = '55555555-5555-4555-8555-555555555555';

  it('a repetição com a mesma chave devolve a resposta da primeira vez, sem gravar de novo', async () => {
    const enviar = () =>
      request(app.getHttpServer())
        .post('/api/_teste/grava')
        .set('X-Usuario-Teste', usuario)
        .set('Idempotency-Key', 'chave-de-repeticao-1')
        .send({ acao: 'gravado-uma-vez' });
    const primeira = await enviar().expect(201);
    const segunda = await enviar().expect(201);
    expect(segunda.body).toEqual(primeira.body);
    expect(segunda.headers['idempotency-replayed']).toBe('true');
    const linhas = await banco.dono
      .selectFrom('auditoria')
      .select('id')
      .where('acao', '=', 'gravado-uma-vez')
      .execute();
    expect(linhas).toHaveLength(1);
  });

  it('a mesma chave noutra rota é recusada; sem usuário no contexto, a chave é ignorada', async () => {
    const r = await request(app.getHttpServer())
      .post('/api/_teste/outra')
      .set('X-Usuario-Teste', usuario)
      .set('Idempotency-Key', 'chave-de-repeticao-1')
      .expect(422);
    expect(r.body).toMatchObject({ codigo: 'CHAVE_DE_IDEMPOTENCIA_REUSADA' });
    const anonimo = () =>
      request(app.getHttpServer())
        .post('/api/_teste/grava')
        .set('Idempotency-Key', 'chave-sem-usuario-1')
        .send({ acao: 'sem-usuario' });
    await anonimo().expect(201);
    const repetida = await anonimo().expect(201);
    expect(repetida.headers['idempotency-replayed']).toBeUndefined();
  });

  it('chave curta demais: 400', async () => {
    const r = await request(app.getHttpServer())
      .post('/api/_teste/grava')
      .set('X-Usuario-Teste', usuario)
      .set('Idempotency-Key', 'curta')
      .send({ acao: 'x' })
      .expect(400);
    expect(r.body).toMatchObject({ codigo: 'CHAVE_DE_IDEMPOTENCIA_INVALIDA' });
  });
});

describe('e-mail pelo modelo', () => {
  beforeAll(async () => {
    await banco.dono
      .insertInto('modelos_email')
      .values({
        chave: 'teste',
        nome: 'Teste',
        assunto: 'Olá, {{ .Nome }}',
        corpo: '<p>Oi {{ .Nome }}, entre em {{ .SiteURL }}</p>',
        assunto_padrao: 'Olá',
        corpo_padrao: '<p>Oi</p>',
      })
      .execute();
  });

  it('sai depois do commit, renderizado, com o valor escapado e o endereço do sistema', async () => {
    caixaDeSaida(app).esvaziar();
    await request(app.getHttpServer()).post('/api/_teste/email').send({ para: 'ana@exemplo.invalid' }).expect(201);
    expect(caixaDeSaida(app).ultimoPara('ana@exemplo.invalid')).toEqual({
      para: 'ana@exemplo.invalid',
      assunto: 'Olá, <Ana>',
      html: `<p>Oi &lt;Ana&gt;, entre em ${ORIGEM_DO_APP}</p>`,
    });
  });

  it('a ação desfeita não manda o e-mail', async () => {
    caixaDeSaida(app).esvaziar();
    await request(app.getHttpServer())
      .post('/api/_teste/email')
      .send({ para: 'bia@exemplo.invalid', desfazer: true })
      .expect(422);
    expect(caixaDeSaida(app).enviados).toEqual([]);
  });
});
