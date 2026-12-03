import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { traduzirErro } from './traduzir-erro.js';

/**
 * Todo erro sai no mesmo formato: { erro, codigo, campo?, detalhes?, requestId }.
 * O requestId é o que o suporte pede ao usuário para achar o caso no log.
 */
@Catch()
export class FiltroDeErros implements ExceptionFilter {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext('FiltroDeErros');
  }

  catch(erro: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const resposta = http.getResponse<Response>();
    const requisicao = http.getRequest<Request & { id?: string }>();
    const traduzido = traduzirErro(erro);

    if (traduzido.interno) {
      this.logger.error({ err: erro, codigo: traduzido.corpo.codigo }, 'Falha ao atender a requisição');
    }
    if (resposta.headersSent) {
      return;
    }
    resposta.status(traduzido.status).json({ ...traduzido.corpo, requestId: requisicao.id });
  }
}
