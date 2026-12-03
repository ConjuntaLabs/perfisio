import { HttpStatus } from '@nestjs/common';
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';

const CHAVES_DO_GOOGLE = new URL('https://www.googleapis.com/oauth2/v3/certs');
const EMISSORES = ['https://accounts.google.com', 'accounts.google.com'];

/** O que o login usa do ID token do Google */
export interface IdentidadeGoogle {
  sub: string;
  email: string;
  nome: string;
  /** O avatar (só https) */
  foto: string | null;
}

export function googleDesligado(): ErroDeNegocio {
  return new ErroDeNegocio(
    'INTEGRACAO_DESLIGADA',
    'Entrar com o Google ainda não está configurado. Use e-mail e senha.',
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

export function googleInvalido(): ErroDeNegocio {
  return new ErroDeNegocio(
    'GOOGLE_INVALIDO',
    'Não foi possível validar sua conta Google. Tente de novo.',
    HttpStatus.UNAUTHORIZED,
  );
}

function googleIndisponivel(): ErroDeNegocio {
  return new ErroDeNegocio(
    'GOOGLE_INDISPONIVEL',
    'O Google não respondeu agora. Tente de novo em instantes ou use e-mail e senha.',
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/**
 * Confere o ID token que o botão do Google entrega ao navegador. Os testes
 * trocam as chaves por um JWKS falso (a conferência é a mesma).
 */
export abstract class VerificadorDoGoogle {
  abstract verificar(credential: string): Promise<IdentidadeGoogle>;
}

/**
 * A conferência no servidor (docs/desenho.md, P1): a assinatura pelas chaves
 * públicas do Google (JWKS, com cache), o emissor, o `aud` igual ao
 * GOOGLE_CLIENT_ID, o prazo e o e-mail verificado pelo Google. Sem o client
 * configurado, 503.
 */
export class VerificadorDoGoogleJose extends VerificadorDoGoogle {
  private chaves: JWTVerifyGetKey | undefined;

  constructor(
    private readonly clientId: string,
    private readonly obterChaves: () => JWTVerifyGetKey = () =>
      createRemoteJWKSet(CHAVES_DO_GOOGLE, { timeoutDuration: 5000 }),
  ) {
    super();
  }

  async verificar(credential: string): Promise<IdentidadeGoogle> {
    if (!this.clientId) throw googleDesligado();
    this.chaves ??= this.obterChaves();
    const { payload } = await jwtVerify(credential, this.chaves, {
      issuer: EMISSORES,
      audience: this.clientId,
      algorithms: ['RS256'],
    }).catch((erro: unknown) => {
      throw erro instanceof errors.JWKSTimeout ? googleIndisponivel() : googleInvalido();
    });
    if (typeof payload.sub !== 'string' || !payload.sub || typeof payload.email !== 'string') throw googleInvalido();
    // O e-mail só serve para achar a conta se o Google o verificou
    if (payload.email_verified !== true) throw googleInvalido();
    const foto = typeof payload.picture === 'string' && payload.picture.startsWith('https://') ? payload.picture : null;
    return {
      sub: payload.sub,
      email: payload.email.trim().toLowerCase(),
      nome: typeof payload.name === 'string' ? payload.name : '',
      foto: foto && foto.length <= 500 ? foto : null,
    };
  }
}

/**
 * Um nome que cabe na regra `nome` (2 a 120, sem < > nem controle), do que o
 * Google mandou, ou da parte local do e-mail.
 */
export function nomeDoGoogle(identidade: IdentidadeGoogle): string {
  const limpar = (texto: string) =>
    texto
      .replace(/[<>\p{Cc}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)
      .trim();
  const nome = limpar(identidade.nome);
  if (nome.length >= 2) return nome;
  const local = limpar(identidade.email.split('@')[0] ?? '');
  return local.length >= 2 ? local : 'Profissional';
}
