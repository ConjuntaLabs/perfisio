import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';

/**
 * O papel de quem chama na clínica ativa. A parte de identidade e acesso
 * confirma a lista (hoje, no sistema antigo: o gestor e o fisioterapeuta).
 */
export type Papel = 'gestor' | 'fisio';
export const PAPEIS: readonly Papel[] = ['gestor', 'fisio'];
/**
 * 'plataforma' = lê várias clínicas de propósito: o superadmin, um comando
 * ou uma rotina agendada.
 * 'publico' = rota sem login que lê dado das clínicas: só o que as políticas
 * públicas do banco liberam (perfil publicado, por exemplo).
 */
export type Escopo = 'plataforma' | 'publico';

/**
 * Quem está fazendo a requisição. O guard de acesso preenche a partir do
 * token; a transação leva ao Postgres o que a RLS e a auditoria precisam
 * (src/infra/banco/contexto-postgres.ts).
 */
export interface ContextoRequisicao {
  requestId: string;
  ip?: string;
  usuarioId?: string;
  clinicaId?: string;
  papel?: Papel;
  escopo?: Escopo;
}

const CHAVE = 'contexto';

@Injectable()
export class ContextoService {
  constructor(private readonly cls: ClsService) {}

  atual(): ContextoRequisicao {
    const contexto = this.cls.isActive() ? this.cls.get<ContextoRequisicao>(CHAVE) : undefined;
    return contexto ?? { requestId: this.cls.isActive() ? this.cls.getId() : 'fora-de-requisicao' };
  }

  /**
   * Muda o contexto no lugar (o mesmo objeto). O registro de acesso guarda a
   * referência no começo da requisição e lê o estado final depois da
   * resposta; trocar o objeto o deixaria olhando para o contexto vazio.
   */
  definir(parcial: Partial<ContextoRequisicao>): void {
    const atual = this.cls.isActive() ? this.cls.get<ContextoRequisicao>(CHAVE) : undefined;
    if (atual) {
      Object.assign(atual, parcial);
    } else {
      this.cls.set(CHAVE, { ...this.atual(), ...parcial });
    }
  }

  /**
   * A clínica da requisição, validada pelo guard. Repositório de dado de
   * clínica chama isto: consulta sem escopo de clínica não chega ao banco.
   */
  clinicaObrigatoria(): string {
    const { clinicaId } = this.atual();
    if (!clinicaId) {
      throw new Error('Consulta de dado de clínica sem clínica no contexto');
    }
    return clinicaId;
  }

  usuarioObrigatorio(): string {
    const { usuarioId } = this.atual();
    if (!usuarioId) {
      throw new Error('Operação de conta sem usuário no contexto');
    }
    return usuarioId;
  }
}
