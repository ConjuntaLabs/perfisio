import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { BancoService } from './banco.service.js';

const SEM_TRANSACAO = 'sem-transacao';

/**
 * A rota não abre a transação da requisição: saúde, streaming e rotas que
 * não tocam o banco. Repositório chamado de dentro dela falha.
 */
export const SemTransacao = () => SetMetadata(SEM_TRANSACAO, true);

/**
 * Cada requisição roda numa transação, com o contexto de quem chama já
 * levado ao Postgres. Se o handler lançar erro, nada do que ele gravou fica.
 */
@Injectable()
export class TransacaoInterceptor implements NestInterceptor {
  constructor(
    private readonly banco: BancoService,
    private readonly reflector: Reflector,
  ) {}

  intercept(contexto: ExecutionContext, next: CallHandler): Observable<unknown> {
    const semTransacao = this.reflector.getAllAndOverride<boolean>(SEM_TRANSACAO, [
      contexto.getHandler(),
      contexto.getClass(),
    ]);
    if (semTransacao || contexto.getType() !== 'http') {
      return next.handle();
    }
    return from(this.banco.transacao(() => lastValueFrom(next.handle(), { defaultValue: undefined })));
  }
}
