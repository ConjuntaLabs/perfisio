import {
  type CallHandler,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { BancoService } from '../banco/banco.service.js';
import { ContextoService } from '../contexto/contexto.js';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';

const SEGUROS = new Set(['GET', 'HEAD', 'OPTIONS']);
const VALIDADE_MS = 24 * 3_600_000;
const SEM_IDEMPOTENCIA = 'idempotencia:desligada';

/**
 * Rota cuja resposta não pode ir para a tabela de idempotência (que guarda
 * o corpo por 24 h): prontuário, dado clínico. Ou que não pode rodar dentro
 * de uma transação aberta pelo interceptor (upload). Essas rotas são
 * idempotentes por conta própria (id do navegador, If-Match).
 */
export const SemIdempotencia = () => SetMetadata(SEM_IDEMPOTENCIA, true);

/**
 * Idempotency-Key: o front repete uma requisição que caiu na rede com a
 * mesma chave, e a API devolve a resposta da primeira vez em vez de gravar
 * de novo. Vale para quem tem usuário no contexto (a tabela é por conta, com
 * RLS: cada conta só vê as próprias respostas).
 *
 * A chave é gravada na mesma transação da escrita. Duas requisições
 * simultâneas com a mesma chave se enfileiram na chave primária: a segunda
 * espera a primeira terminar e devolve a resposta dela. Se a primeira falhar,
 * a transação desfaz a chave junto, e a repetição grava de verdade.
 */
@Injectable()
export class IdempotenciaInterceptor implements NestInterceptor {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly reflector: Reflector,
  ) {}

  intercept(execucao: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (execucao.getType() !== 'http') return next.handle();
    const requisicao = execucao.switchToHttp().getRequest<Request>();
    const resposta = execucao.switchToHttp().getResponse<Response>();
    const chave = requisicao.headers['idempotency-key'];
    const { usuarioId } = this.contexto.atual();
    if (typeof chave !== 'string' || SEGUROS.has(requisicao.method) || !usuarioId) {
      return next.handle();
    }
    if (this.reflector.getAllAndOverride<boolean>(SEM_IDEMPOTENCIA, [execucao.getHandler(), execucao.getClass()])) {
      return next.handle();
    }
    if (chave.length < 8 || chave.length > 128) {
      throw new ErroDeNegocio('CHAVE_DE_IDEMPOTENCIA_INVALIDA', 'Chave de repetição inválida.', HttpStatus.BAD_REQUEST);
    }
    const rota = (requisicao.originalUrl ?? requisicao.url).split('?')[0] ?? '/';
    const status =
      this.reflector.get<number | undefined>(HTTP_CODE_METADATA, execucao.getHandler()) ??
      (requisicao.method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);

    return from(
      this.banco.transacao(async () => {
        const db = this.banco.db();
        await db
          .deleteFrom('idempotencia')
          .where('usuario_id', '=', usuarioId)
          .where('chave', '=', chave)
          .where('criado_em', '<', new Date(Date.now() - VALIDADE_MS))
          .execute();
        const nova = await db
          .insertInto('idempotencia')
          .values({ usuario_id: usuarioId, chave, metodo: requisicao.method, rota })
          .onConflict((oc) => oc.columns(['usuario_id', 'chave']).doNothing())
          .returning('chave')
          .executeTakeFirst();

        if (!nova) {
          const anterior = await db
            .selectFrom('idempotencia')
            .select(['metodo', 'rota', 'status', 'corpo'])
            .where('usuario_id', '=', usuarioId)
            .where('chave', '=', chave)
            .executeTakeFirstOrThrow();
          if (anterior.metodo !== requisicao.method || anterior.rota !== rota) {
            throw new ErroDeNegocio(
              'CHAVE_DE_IDEMPOTENCIA_REUSADA',
              'Esta chave de repetição já foi usada em outra operação.',
              HttpStatus.UNPROCESSABLE_ENTITY,
            );
          }
          resposta.status(anterior.status ?? status);
          resposta.setHeader('Idempotency-Replayed', 'true');
          return anterior.corpo ?? undefined;
        }

        const resultado = await lastValueFrom(next.handle(), { defaultValue: undefined });
        await db
          .updateTable('idempotencia')
          .set({ status, corpo: resultado === undefined ? null : JSON.stringify(resultado) })
          .where('usuario_id', '=', usuarioId)
          .where('chave', '=', chave)
          .execute();
        return resultado;
      }),
    );
  }
}
