import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ContextoService } from '../contexto/contexto.js';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';
import { ESCOPO_PUBLICO, PUBLICO } from './decoradores.js';

export function naoAutenticado(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_AUTENTICADO', 'Entre na sua conta para continuar.', HttpStatus.UNAUTHORIZED);
}

export function semPermissao(): ErroDeNegocio {
  return new ErroDeNegocio('SEM_PERMISSAO', 'Você não tem permissão para isso.', HttpStatus.FORBIDDEN);
}

/**
 * O guard único de acesso, registrado como APP_GUARD (depois do limite de
 * requisições: a enxurrada para antes de custar consulta ao banco). O padrão
 * é fechado:
 *
 * 1. rota @Publico passa direto; a @DoPublico, no escopo 'publico' (o banco
 *    só entrega o que as políticas públicas liberam);
 * 2. o resto responde 401, até a parte de identidade e acesso trazer a
 *    sessão (o Bearer do front), a clínica ativa e os papéis. Ela preenche
 *    aqui o contexto (usuarioId, clinicaId, papel), que a transação leva ao
 *    Postgres para a RLS.
 *
 * Os guards rodam antes dos interceptors: o contexto definido aqui já está
 * no lugar quando o TransacaoInterceptor abre a transação.
 */
@Injectable()
export class AcessoGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly contexto: ContextoService,
  ) {}

  canActivate(execucao: ExecutionContext): boolean {
    if (execucao.getType() !== 'http') return true;
    const alvos = [execucao.getHandler(), execucao.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLICO, alvos)) {
      if (this.reflector.getAllAndOverride<boolean>(ESCOPO_PUBLICO, alvos)) {
        this.contexto.definir({ escopo: 'publico' });
      }
      return true;
    }
    throw naoAutenticado();
  }
}
