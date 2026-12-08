import type { Type } from '@nestjs/common';
import { Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { AppModule } from '../../src/app.module.js';
import { CONFIG, type Config } from '../../src/config/config.js';
import { configurarApp } from '../../src/configurar-app.js';
import { Armazenamento, ArmazenamentoEmMemoria } from '../../src/infra/arquivos/armazenamento.js';
import { ArmazenamentoPublico, ArmazenamentoPublicoEmMemoria } from '../../src/infra/arquivos/armazenamento-publico.js';
import { Captcha } from '../../src/infra/captcha/captcha.js';
import { Relogio, RelogioDeTeste } from '../../src/infra/datas/relogio.js';
import { CaixaDeSaidaEmMemoria, EnvioDeEmail } from '../../src/infra/email/envio.js';
import { Limitador, LimitadorEmMemoria } from '../../src/infra/limites/limitador.js';

/** O sistema (APP_URL) nos testes: a origem dele vale no CORS */
export const ORIGEM_DO_APP = 'http://app.teste';
/** Uma origem a mais da lista ORIGENS */
export const ORIGEM_PUBLICA = 'http://localhost:3201';
export const CAPTCHA_VALIDO = 'captcha-de-teste-ok';
/** O segredo do webhook da Stripe nos testes: os eventos de teste são assinados com ele (test/apoio/stripe.ts) */
export const SEGREDO_DO_WEBHOOK_DE_TESTE = 'whsec_segredo_de_teste';
/** O GOOGLE_CLIENT_ID dos testes: o `aud` dos ID tokens do JWKS falso (test/apoio/google.ts) */
export const CLIENTE_GOOGLE_DE_TESTE = 'cliente-de-teste.apps.googleusercontent.com';

export function configDeTeste(urlApp: string, ajustes: Partial<Config> = {}): Config {
  return {
    NODE_ENV: 'test',
    AMBIENTE: 'desenvolvimento',
    PORTA: 0,
    DATABASE_URL: urlApp,
    BANCO_POOL_MAX: 4,
    DATABASE_URL_MIGRACOES: undefined,
    MIGRAR_NA_SUBIDA: false,
    ORIGENS: [ORIGEM_PUBLICA],
    CONFIAR_PROXY: 0,
    TRAEFIK_CONFIA_NA_CLOUDFLARE: false,
    LOG_NIVEL: 'silent',
    VERSAO: 'teste',
    COMMIT: 'abc1234',
    CHAVE_CIFRAGEM: Buffer.alloc(32, 7).toString('base64'),
    APP_URL: ORIGEM_DO_APP,
    SITE_URL: 'http://site.teste',
    CURTO_URL: 'http://curto.teste',
    DOMINIO_ALVO: 'app.perfisio.teste',
    DOMINIOS_DE_TESTE: ['.clinica.localhost'],
    SMTP_URL: 'smtp://localhost:1',
    EMAIL_REMETENTE: 'Teste <teste@exemplo.invalid>',
    EMAIL_SO_PARA: [],
    TURNSTILE_SECRET: '',
    TURNSTILE_SITE_KEY: '',
    GOOGLE_CLIENT_ID: CLIENTE_GOOGLE_DE_TESTE,
    SESSAO_DIAS: 30,
    IMPERSONACAO_MINUTOS: 60,
    COTA_ANEXOS_MB: 5120,
    CAMPANHAS_POR_DIA: 5,
    LOJA_DESCONTO_FISIO: 5,
    MARI_SLUG: 'mari',
    MAPBOX_TOKEN: 'pk.token-de-teste',
    CONTA_EXIGE_EMAIL_VERIFICADO: true,
    EXIGIR_AGENDA_ONLINE: true,
    COMERCIAL_EMAIL: 'comercial@perfisio.teste',
    CLINICAS_MAPA_INDEXAR: false,
    // A Stripe dos testes é a de mentira (test/apoio/stripe.ts), trocada por
    // quem precisa dela; sem chave, o cliente de verdade fica desligado (503)
    STRIPE_SECRET_KEY: '',
    STRIPE_WEBHOOK_SECRET: SEGREDO_DO_WEBHOOK_DE_TESTE,
    STRIPE_METODOS_AVULSOS: ['card', 'pix', 'boleto'],
    // os testes chamam a rotina na hora (RotinasService.executarAgora)
    ROTINAS_LIGADAS: false,
    // Os testes de HTTP usam o armazenamento em memória; o adaptador S3 tem
    // teste próprio contra um SeaweedFS de verdade (test/integracao)
    ARQUIVOS_ENDPOINT: 'http://127.0.0.1:1',
    ARQUIVOS_REGIAO: 'us-east-1',
    ARQUIVOS_BALDE: 'teste',
    ARQUIVOS_CHAVE_ID: 'teste',
    ARQUIVOS_CHAVE_SEGREDO: 'teste',
    ARQUIVOS_POR_CAMINHO: true,
    ARQUIVOS_PUBLICO_BALDE: 'teste-publico',
    ARQUIVOS_PUBLICO_URL: 'https://midia.teste/publico',
    ...ajustes,
  };
}

/** Captcha que só aceita o token combinado, para os testes provarem que ele é conferido. */
export class CaptchaDeTeste extends Captcha {
  async verificar(token: string | undefined): Promise<boolean> {
    return token === CAPTCHA_VALIDO;
  }
}

/**
 * A aplicação de verdade (AppModule + configurarApp, como no main.ts),
 * apontada para o banco do teste. E-mail vai para uma caixa em memória e o
 * captcha aceita só o token de teste. `controllers` extras servem para
 * exercitar a infraestrutura por HTTP.
 */
export async function criarAppDeTeste(
  config: Config,
  controllers: Type[] = [],
  /** Provedores trocados por versões de teste */
  substituicoes: Array<[unknown, unknown]> = [],
): Promise<NestExpressApplication> {
  @Module({ imports: [AppModule], controllers })
  class ModuloDeTeste {}

  let construtor = Test.createTestingModule({ imports: [ModuloDeTeste] })
    .overrideProvider(CONFIG)
    .useValue(config)
    .overrideProvider(EnvioDeEmail)
    .useValue(new CaixaDeSaidaEmMemoria())
    .overrideProvider(Captcha)
    .useValue(new CaptchaDeTeste())
    .overrideProvider(Armazenamento)
    .useValue(new ArmazenamentoEmMemoria())
    .overrideProvider(ArmazenamentoPublico)
    .useValue(new ArmazenamentoPublicoEmMemoria(config.ARQUIVOS_PUBLICO_URL))
    // Anda com o tempo real até um teste parar o relógio (relogio(app).fixar)
    .overrideProvider(Relogio)
    .useValue(new RelogioDeTeste());
  for (const [token, valor] of substituicoes) {
    construtor = construtor.overrideProvider(token).useValue(valor);
  }
  const modulo = await construtor.compile();
  // forceCloseConnections: o supertest deixa sockets keep-alive abertos, e o
  // app.close() esperava por eles até estourar o tempo do afterAll
  const app = modulo.createNestApplication<NestExpressApplication>({ bufferLogs: true, forceCloseConnections: true });
  configurarApp(app, config);
  // Escuta em 127.0.0.1 já aqui. Sem isso o supertest escutava em "::"
  // (todas as interfaces) e conectava em 127.0.0.1: com a porta ocupada em
  // 127.0.0.1 por outro processo da máquina, a requisição ia parar nele.
  await app.listen(0, '127.0.0.1');
  return app;
}

export function armazenamento(app: NestExpressApplication): ArmazenamentoEmMemoria {
  return app.get(Armazenamento, { strict: false }) as ArmazenamentoEmMemoria;
}

export function armazenamentoPublico(app: NestExpressApplication): ArmazenamentoPublicoEmMemoria {
  return app.get(ArmazenamentoPublico, { strict: false }) as ArmazenamentoPublicoEmMemoria;
}

/** O relógio da API no teste: fixar() para o "agora" das regras de negócio num instante escolhido. */
export function relogio(app: NestExpressApplication): RelogioDeTeste {
  return app.get(Relogio, { strict: false }) as RelogioDeTeste;
}

export function caixaDeSaida(app: NestExpressApplication): CaixaDeSaidaEmMemoria {
  return app.get(EnvioDeEmail, { strict: false }) as CaixaDeSaidaEmMemoria;
}

/**
 * Os testes fazem muitas tentativas do mesmo IP: zera os limites entre um
 * caso e outro, os da identidade (o Limitador) e o global de 300 por minuto
 * (o Throttler), que um arquivo de testes de ponta a ponta passa fácil.
 */
export function zerarLimites(app: NestExpressApplication): void {
  (app.get(Limitador, { strict: false }) as LimitadorEmMemoria).limpar();
  (app.get(ThrottlerStorage, { strict: false }) as ThrottlerStorageService).storage.clear();
}
