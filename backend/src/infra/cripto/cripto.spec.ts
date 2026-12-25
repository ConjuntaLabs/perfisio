import { Cifra, hashDeToken, iguaisEmTempoConstante, tokenAleatorio } from './cripto.js';

const CHAVE = Buffer.alloc(32, 1).toString('base64');

describe('cifra do servidor', () => {
  it('cifra e decifra, com IV novo a cada vez', () => {
    const cifra = new Cifra(CHAVE);
    const a = cifra.cifrar('JBSWY3DPEHPK3PXP');
    const b = cifra.cifrar('JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(b);
    expect(cifra.decifrar(a)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('valor adulterado ou de outra chave não decifra', () => {
    const cifra = new Cifra(CHAVE);
    const cifrado = cifra.cifrar('segredo');
    const partes = cifrado.split('.');
    const adulterado = [partes[0], partes[1], partes[2], Buffer.from('outra coisa').toString('base64url')].join('.');
    expect(() => cifra.decifrar(adulterado)).toThrow();
    expect(() => new Cifra(Buffer.alloc(32, 2).toString('base64')).decifrar(cifrado)).toThrow();
  });

  it('recusa chave que não tem 32 bytes', () => {
    expect(() => new Cifra(Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
  });

  it('o HMAC depende da chave: sem ela, não dá para testar códigos vazados', () => {
    const a = new Cifra(CHAVE);
    const b = new Cifra(Buffer.alloc(32, 2).toString('base64'));
    expect(a.hmac('abcd-2345')).toBe(a.hmac('abcd-2345'));
    expect(a.hmac('abcd-2345')).not.toBe(b.hmac('abcd-2345'));
  });
});

describe('tokens aleatórios', () => {
  it('têm 256 bits, são únicos e o hash não é o token', () => {
    const token = tokenAleatorio();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(tokenAleatorio()).not.toBe(token);
    expect(hashDeToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDeToken(token)).not.toContain(token);
  });

  it('comparação em tempo constante', () => {
    expect(iguaisEmTempoConstante('abc', 'abc')).toBe(true);
    expect(iguaisEmTempoConstante('abc', 'abd')).toBe(false);
    expect(iguaisEmTempoConstante('abc', 'abcd')).toBe(false);
  });
});
