import { HttpStatus } from '@nestjs/common';
import { CampoNumero, type Presenca } from '../../infra/campos/valores.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';

// O que as rotas da P4 dividem: as recusas, a regra `dinheiro` e a
// comparação do que mudou num PUT.

/** Registro inexistente ou de outra clínica: a mesma resposta (0.4) */
export function naoEncontrado(frase: string): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', frase, HttpStatus.NOT_FOUND);
}

export function referenciaInvalida(campo: string, frase: string): ErroDeNegocio {
  return new ErroDeNegocio('REFERENCIA_INVALIDA', frase, HttpStatus.UNPROCESSABLE_ENTITY, campo);
}

/** O teto da regra `dinheiro` (0.2): numeric(12,2) */
export const DINHEIRO_MAXIMO = 9_999_999.99;

/**
 * Regra `dinheiro` (0.2): número ou texto numérico, de 0 a 9.999.999,99, com
 * até 2 casas. Opcional por padrão ("" e null valem "sem valor").
 */
export function CampoDinheiro(rotulo: string, opcoes: Presenca = {}): PropertyDecorator {
  return CampoNumero(rotulo, { minimo: 0, maximo: DINHEIRO_MAXIMO, casas: 2, ...opcoes });
}

/**
 * Os campos que o PUT muda de verdade (só os nomes, para a auditoria). O
 * `numeric` vem do banco em texto ("160.00") e chega no corpo em número
 * (160): os dois valem o mesmo.
 */
export function camposAlterados(atual: object, novo: object): string[] {
  const antes = atual as Record<string, unknown>;
  const depois = novo as Record<string, unknown>;
  return Object.keys(depois)
    .filter((campo) => depois[campo] !== undefined && !iguais(antes[campo], depois[campo]))
    .sort();
}

function iguais(a: unknown, b: unknown): boolean {
  if (typeof b === 'number' && typeof a === 'string') return Number(a) === b;
  if (a instanceof Date || b instanceof Date) return String(a) === String(b);
  return a === b;
}
