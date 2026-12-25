import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Params } from 'nestjs-pino';
import type { Config } from '../../config/config.js';

const ID_ACEITAVEL = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Id da requisição: o que veio no X-Request-Id (se tiver formato seguro)
 * ou um novo. É o mesmo id no log, no contexto, no erro e no registro de
 * acesso, e volta no header da resposta.
 */
export function idDaRequisicao(requisicao: IncomingMessage, resposta?: ServerResponse): string {
  const comId = requisicao as IncomingMessage & { id?: unknown };
  if (typeof comId.id === 'string') return comId.id;
  const recebido = requisicao.headers['x-request-id'];
  const id = typeof recebido === 'string' && ID_ACEITAVEL.test(recebido) ? recebido : randomUUID();
  comId.id = id;
  resposta?.setHeader('X-Request-Id', id);
  return id;
}

/**
 * Log da aplicação: sem IP, sem query string (pode levar token de link de
 * e-mail), sem corpo e sem os headers de credencial. O IP fica só no
 * registro de acesso.
 */
export function configurarLogs(config: Config): Params {
  return {
    pinoHttp: {
      level: config.LOG_NIVEL,
      genReqId: (requisicao, resposta) => idDaRequisicao(requisicao, resposta),
      autoLogging: { ignore: (requisicao) => (requisicao.url ?? '').startsWith('/api/saude') },
      serializers: {
        req: (requisicao: { id?: string; method?: string; url?: string }) => ({
          id: requisicao.id,
          metodo: requisicao.method,
          rota: (requisicao.url ?? '').split('?')[0],
        }),
        res: (resposta: { statusCode?: number }) => ({ status: resposta.statusCode }),
      },
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          '*.senha',
          '*.password',
          '*.token',
        ],
        censor: '[removido]',
      },
      ...(config.NODE_ENV === 'development'
        ? { transport: { target: 'pino-pretty', options: { singleLine: true, translateTime: 'SYS:HH:MM:ss' } } }
        : {}),
    },
  };
}
