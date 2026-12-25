import { HttpStatus } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';

// argon2id com os parâmetros recomendados pela OWASP: 19 MiB, 2 passadas,
// 1 thread (os padrões da biblioteca, escritos aqui para não mudarem
// sozinhos numa atualização). Os mesmos do Domínio Médico.
const OPCOES = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
const PREFIXO_ATUAL = '$argon2id$v=19$m=19456,t=2,p=1$';

// Para quem não existe (ou não tem senha) a conferência custa o mesmo: sem
// isso, o tempo de resposta do login diria quais e-mails têm conta.
let hashDeDisfarce: Promise<string> | undefined;

export interface ConferenciaDeSenha {
  confere: boolean;
  /** Hash com parâmetros velhos: regravar com os atuais */
  precisaRegravar: boolean;
}

export async function hashSenha(senha: string): Promise<string> {
  return hash(senha, OPCOES);
}

export async function conferirSenha(senha: string, guardado: string | null | undefined): Promise<ConferenciaDeSenha> {
  if (guardado?.startsWith('$argon2')) {
    const confere = await verify(guardado, senha).catch(() => false);
    return { confere, precisaRegravar: confere && !guardado.startsWith(PREFIXO_ATUAL) };
  }
  hashDeDisfarce ??= hash('disfarce-de-tempo', OPCOES);
  await verify(await hashDeDisfarce, senha).catch(() => false);
  return { confere: false, precisaRegravar: false };
}

/**
 * A política única de senha (docs/desenho.md, P1): cadastro, redefinição,
 * troca e senha definida por terceiro passam por aqui.
 */
export function problemaNaSenha(senha: string): string | undefined {
  if (senha.length < 8) return 'A senha precisa de pelo menos 8 caracteres.';
  if (senha.length > 128) return 'A senha pode ter no máximo 128 caracteres.';
  if (/^\d+$/.test(senha)) return 'Uma senha só de números é adivinhada rápido demais.';
  return undefined;
}

export function exigirSenhaValida(senha: string, campo = 'senha'): void {
  const problema = problemaNaSenha(senha);
  if (problema) {
    throw new ErroDeNegocio('SENHA_FRACA', problema, HttpStatus.UNPROCESSABLE_ENTITY, campo);
  }
}
