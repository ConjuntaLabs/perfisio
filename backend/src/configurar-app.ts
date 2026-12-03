import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import type { Config } from './config/config.js';
import { OrigensConfiaveis } from './infra/cors/origens-confiaveis.js';
import { idDaRequisicao } from './infra/logs/logs.js';

/** O prefixo de todas as rotas: o front chama `/api/...` com caminho relativo. */
export const PREFIXO_DA_API = 'api';

// O front chama com Bearer (o token no localStorage), sem cookie: nenhuma
// origem recebe credencial no CORS. O X-Clinica escolhe a clínica ativa de
// quem atende em mais de uma (assets/js/api.js).
const HEADERS_PERMITIDOS = [
  'Authorization',
  'Content-Type',
  'Idempotency-Key',
  'If-Match',
  'X-Clinica',
  'X-Request-Id',
];

/**
 * Tudo o que vale para a aplicação inteira e não cabe em módulo. Usado
 * pelo main.ts e pelos testes de ponta a ponta, para os testes rodarem a
 * mesma configuração da produção.
 */
export function configurarApp(app: NestExpressApplication, config: Config): void {
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();

  if (config.CONFIAR_PROXY > 0) {
    app.set('trust proxy', config.CONFIAR_PROXY);
  }

  // Primeiro de tudo: o id da requisição, para log, contexto e erro usarem o mesmo
  app.use((requisicao: Request, resposta: Response, next: NextFunction) => {
    idDaRequisicao(requisicao, resposta);
    next();
  });
  app.use(helmet());
  // Resposta da API não fica em cache por padrão: muita coisa aqui é dado
  // de paciente. Rota pública que puder ser cacheada diz isso explicitamente.
  app.use((_requisicao: Request, resposta: Response, next: NextFunction) => {
    resposta.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useBodyParser('json', { limit: '1mb' });

  const origens = app.get(OrigensConfiaveis);
  app.enableCors((requisicao: Request, responder: (erro: Error | null, opcoes: CorsOptions) => void) => {
    // Sem Origin = não é navegador (curl, outro servidor): CORS não se aplica.
    // O front servido no mesmo host da API (o /api atrás do mesmo domínio)
    // nem chega aqui com Origin de fora.
    const origem = requisicao.headers.origin;
    responder(null, {
      origin: origem !== undefined && origens.permite(origem) ? origem : false,
      credentials: false,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: HEADERS_PERMITIDOS,
      exposedHeaders: ['X-Request-Id', 'ETag'],
      maxAge: 86_400,
    });
  });

  app.setGlobalPrefix(PREFIXO_DA_API);

  if (config.NODE_ENV !== 'production') {
    const documento = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('PerFisio — API').setVersion(config.VERSAO).addBearerAuth().build(),
    );
    SwaggerModule.setup(`${PREFIXO_DA_API}/docs`, app, documento);
  }
}
