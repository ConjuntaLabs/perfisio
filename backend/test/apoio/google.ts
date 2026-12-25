import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { VerificadorDoGoogleJose } from '../../src/modulos/identidade/google.js';
import { CLIENTE_GOOGLE_DE_TESTE } from './app.js';

export interface DeclaracoesDoGoogle {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export interface OpcoesDoToken {
  aud?: string;
  iss?: string;
  /** Segundos desde a época; padrão: daqui a 1 hora */
  exp?: number;
  /** Assina com outra chave (que o JWKS não conhece) */
  chaveDeFora?: boolean;
}

/**
 * Um "Google" de teste: um par de chaves RS256, o JWKS com a pública e o
 * VerificadorDoGoogleJose de verdade apontado para ele. A conferência da
 * API é a mesma da produção (assinatura, emissor, aud, prazo, e-mail
 * verificado); só as chaves vêm daqui, sem rede.
 */
export async function googleDeTeste(clientId = CLIENTE_GOOGLE_DE_TESTE) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const intrusa = await generateKeyPair('RS256');
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'chave-do-google-de-teste', alg: 'RS256', use: 'sig' };
  const verificador = new VerificadorDoGoogleJose(clientId, () => createLocalJWKSet({ keys: [jwk] }));

  async function emitir(declaracoes: DeclaracoesDoGoogle, opcoes: OpcoesDoToken = {}): Promise<string> {
    return new SignJWT({ email_verified: true, ...declaracoes })
      .setProtectedHeader({ alg: 'RS256', kid: 'chave-do-google-de-teste' })
      .setIssuer(opcoes.iss ?? 'https://accounts.google.com')
      .setAudience(opcoes.aud ?? clientId)
      .setSubject(declaracoes.sub)
      .setIssuedAt()
      .setExpirationTime(opcoes.exp ?? Math.floor(Date.now() / 1000) + 3600)
      .sign(opcoes.chaveDeFora ? intrusa.privateKey : privateKey);
  }

  return { verificador, emitir };
}
