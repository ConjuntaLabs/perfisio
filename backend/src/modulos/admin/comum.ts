import { HttpStatus } from '@nestjs/common';
import type { BancoService } from '../../infra/banco/banco.service.js';
import type { ContextoService } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';

// O que as rotas do admin dividem: a clínica no contexto da plataforma e as
// recusas.

/**
 * Roda `fn` com a clínica no contexto, sem sair do escopo da plataforma: os
 * serviços da equipe (P2), que gravam "na clínica ativa", servem ao admin
 * com as mesmas regras, e a auditoria sai na trilha daquela clínica, com o
 * superadmin como autor. Com erro, a transação é desfeita e só o contexto em
 * memória volta (a do banco pode estar abortada).
 */
export async function naClinica<T>(
  banco: BancoService,
  contexto: ContextoService,
  clinicaId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const antes = contexto.atual().clinicaId;
  await banco.atualizarContexto({ clinicaId });
  let resultado: T;
  try {
    resultado = await fn();
  } catch (erro) {
    contexto.definir({ clinicaId: antes });
    throw erro;
  }
  await banco.atualizarContexto({ clinicaId: antes });
  return resultado;
}

export function clinicaNaoEncontrada(frase = 'Clínica não encontrada.'): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', frase, HttpStatus.NOT_FOUND);
}

export function fichaNaoEncontrada(frase = 'Profissional não encontrado.'): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', frase, HttpStatus.NOT_FOUND);
}

export function usuarioNaoEncontrado(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Usuário não encontrado.', HttpStatus.NOT_FOUND);
}

/** A clínica do corpo que não existe (a referência, não a rota) */
export function clinicaDesconhecida(): ErroDeNegocio {
  return new ErroDeNegocio(
    'REFERENCIA_INVALIDA',
    'Clínica não encontrada.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    'clinica_id',
  );
}

/** O superadmin não tem a senha trocada por outro superadmin: só pelo próprio dono (o link de e-mail) */
export function senhaDeSuperadmin(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CONTA_PROTEGIDA',
    'A senha de um superadmin só muda pelo próprio dono ("Esqueci a senha").',
    HttpStatus.FORBIDDEN,
  );
}
