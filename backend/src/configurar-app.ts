import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json, raw, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import type { Config } from './config/config.js';
import { LIMITE_DO_CORPO_COM_FOTO } from './infra/arquivos/imagem-em-base64.js';
import { OrigensConfiaveis } from './infra/cors/origens-confiaveis.js';
import { idDaRequisicao } from './infra/logs/logs.js';
import { LIMITE_DO_CORPO_DO_ANEXO } from './modulos/clinico/anexos.service.js';
import { DominiosNoCors } from './modulos/publico/dominios-no-cors.js';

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
 * As rotas que recebem arquivo em base64 no corpo JSON, com o limite próprio
 * (docs/desenho.md, 0.1), lido antes do parser geral de 1 MB: o corpo que
 * esse parser já leu, o geral não lê de novo. O caminho casa em qualquer
 * caixa, como o roteamento.
 */
export const CORPOS_COM_ARQUIVO: ReadonlyArray<{ caminhos: string[]; limite: string }> = [
  {
    // a foto e a galeria do perfil, o logo da clínica (P2)
    caminhos: ['clinica/logo', 'fisios/:id/foto', 'fisios/:id/galeria'].map((c) => `/${PREFIXO_DA_API}/${c}`),
    limite: LIMITE_DO_CORPO_COM_FOTO,
  },
  {
    // a imagem do post das redes sociais, que o superadmin cria (P4): até 4 MB, como a foto
    caminhos: [`/${PREFIXO_DA_API}/admin/social`],
    limite: LIMITE_DO_CORPO_COM_FOTO,
  },
  {
    // o anexo do paciente (P3): até 8 MB de arquivo, que em base64 passam de 10 MB
    caminhos: [`/${PREFIXO_DA_API}/anexos`],
    limite: LIMITE_DO_CORPO_DO_ANEXO,
  },
];

/**
 * O webhook da Stripe (P5): o corpo cru, em bytes (Buffer em `req.body`),
 * lido antes de qualquer parser de JSON. A assinatura é o HMAC dos bytes que
 * chegaram; o JSON relido e reescrito já não confere (R3).
 */
export const CORPO_CRU = { caminhos: [`/${PREFIXO_DA_API}/stripe/webhook`], limite: '1mb' };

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
  app.use(CORPO_CRU.caminhos, raw({ type: () => true, limit: CORPO_CRU.limite }));
  for (const { caminhos, limite } of CORPOS_COM_ARQUIVO) app.use(caminhos, json({ limit: limite }));
  app.useBodyParser('json', { limit: '1mb' });

  const origens = app.get(OrigensConfiaveis);
  // Os domínios próprios das clínicas (P7): o domínio ativo de uma clínica no ar, lido do banco
  const dominios = app.get(DominiosNoCors, { strict: false });
  app.enableCors((requisicao: Request, responder: (erro: Error | null, opcoes: CorsOptions) => void) => {
    // Sem Origin = não é navegador (curl, outro servidor): CORS não se aplica.
    // O front servido no mesmo host da API (o /api atrás do mesmo domínio)
    // nem chega aqui com Origin de fora.
    const origem = requisicao.headers.origin;
    const opcoes = (permitida: boolean): CorsOptions => ({
      origin: permitida && origem !== undefined ? origem : false,
      credentials: false,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: HEADERS_PERMITIDOS,
      exposedHeaders: ['X-Request-Id', 'ETag'],
      maxAge: 86_400,
    });
    if (origem === undefined || origens.permite(origem)) {
      responder(null, opcoes(origem !== undefined));
      return;
    }
    dominios.permite(origem).then(
      (permitida) => responder(null, opcoes(permitida)),
      () => responder(null, opcoes(false)),
    );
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
