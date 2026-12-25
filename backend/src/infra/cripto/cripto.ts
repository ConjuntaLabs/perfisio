import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Token aleatório para link de e-mail ou renovação de sessão: 256 bits, seguro em URL. */
export function tokenAleatorio(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * Hash para guardar token aleatório (renovação, link de e-mail). Basta
 * SHA-256: com 256 bits de entropia, não há o que adivinhar por força bruta.
 */
export function hashDeToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function iguaisEmTempoConstante(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

const VERSAO_CIFRA = 'v1';

/**
 * Cifra simétrica com a CHAVE_CIFRAGEM do servidor (AES-256-GCM). Para o
 * segredo guardado no banco (o do 2FA, por exemplo): quem lê o banco sem a
 * chave não o usa. O GCM também autentica, então um valor adulterado não
 * decifra.
 */
export class Cifra {
  private readonly chave: Buffer;
  private readonly chaveHmac: Buffer;

  constructor(chaveBase64: string) {
    const chave = Buffer.from(chaveBase64, 'base64');
    if (chave.length !== 32) {
      throw new Error('CHAVE_CIFRAGEM precisa ter 32 bytes');
    }
    this.chave = chave;
    // Chave derivada só para HMAC: a mesma chave em dois algoritmos é má prática
    this.chaveHmac = createHmac('sha256', chave).update('perfisio:hmac').digest();
  }

  cifrar(texto: string): string {
    const iv = randomBytes(12);
    const cifrador = createCipheriv('aes-256-gcm', this.chave, iv);
    const conteudo = Buffer.concat([cifrador.update(texto, 'utf8'), cifrador.final()]);
    const etiqueta = cifrador.getAuthTag();
    return [
      VERSAO_CIFRA,
      iv.toString('base64url'),
      etiqueta.toString('base64url'),
      conteudo.toString('base64url'),
    ].join('.');
  }

  decifrar(cifrado: string): string {
    const [versao, iv, etiqueta, conteudo] = cifrado.split('.');
    if (versao !== VERSAO_CIFRA || !iv || !etiqueta || conteudo === undefined) {
      throw new Error('Valor cifrado em formato desconhecido');
    }
    const decifrador = createDecipheriv('aes-256-gcm', this.chave, Buffer.from(iv, 'base64url'));
    decifrador.setAuthTag(Buffer.from(etiqueta, 'base64url'));
    return Buffer.concat([decifrador.update(Buffer.from(conteudo, 'base64url')), decifrador.final()]).toString('utf8');
  }

  /**
   * HMAC-SHA256 com chave do servidor. Para segredo de pouca entropia que
   * precisa ser conferido (código de recuperação): sem a chave, um vazamento
   * do banco não permite testar códigos fora do ar.
   */
  hmac(texto: string): string {
    return createHmac('sha256', this.chaveHmac).update(texto, 'utf8').digest('hex');
  }
}
