import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';
import { BancoService } from '../banco/banco.service.js';
import type { ContextoRequisicao } from '../contexto/contexto.js';

// A saúde (e a batida do HEALTHCHECK a cada 10 s, que não pode tocar o banco)
const IGNORAR = new Set(['/api/saude', '/api/saude/vivo']);

/**
 * Registro de acesso exigido pelo Marco Civil (art. 15): IP, data e hora
 * de cada requisição, e quem era, quando houver login. Gravado depois da
 * resposta, fora da transação da requisição (que já terminou), numa tabela
 * em que a API só insere. Fica separado do log da aplicação, que não leva IP.
 */
@Injectable()
export class RegistroDeAcessoMiddleware implements NestMiddleware {
  constructor(
    private readonly banco: BancoService,
    private readonly cls: ClsService,
  ) {}

  use(requisicao: Request & { id?: string }, resposta: Response, next: NextFunction): void {
    const rota = (requisicao.originalUrl ?? requisicao.url).split('?')[0] ?? '/';
    if (IGNORAR.has(rota)) {
      next();
      return;
    }
    // O objeto do contexto, não uma cópia: o guard de acesso preenche o
    // usuário depois, e é esse estado final que interessa.
    const store = this.cls.isActive() ? (this.cls.get() as { contexto?: ContextoRequisicao } | undefined) : undefined;

    // O 'close' sem 'finish' é a resposta que não terminou (o cliente caiu, o download interrompido):
    // fica registrada também, com o status 499 (o cliente fechou antes do fim). Uma linha por requisição
    let registrada = false;
    const registrar = () => {
      if (registrada) return;
      registrada = true;
      const contexto = store?.contexto;
      const ip = requisicao.ip ?? requisicao.socket.remoteAddress;
      if (!ip) return;
      // Rastreada pelo BancoService: o desligamento espera o registro
      this.banco.emSegundoPlano('registro-de-acesso', (db) =>
        db
          .insertInto('registros_acesso')
          .values({
            ip,
            metodo: requisicao.method,
            rota: rota.slice(0, 300),
            status: resposta.writableFinished ? resposta.statusCode : 499,
            usuario_id: contexto?.usuarioId ?? null,
            request_id: requisicao.id ?? null,
          })
          .execute(),
      );
    };
    resposta.on('finish', registrar);
    resposta.on('close', registrar);
    next();
  }
}
