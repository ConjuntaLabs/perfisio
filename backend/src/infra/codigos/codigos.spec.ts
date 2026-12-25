import { emBase32, gerarCodigo, hashDoCodigo, normalizarCodigo, referenciaCurta } from './codigos.js';

describe('códigos públicos (decisão 8, L2-7)', () => {
  it('PREFIXO-<26 base32 de Crockford>: 130 bits, sem I, L, O nem U, e cada um diferente', () => {
    const vistos = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const codigo = gerarCodigo('CUR');
      expect(codigo).toMatch(/^CUR-[0-9A-HJKMNP-TV-Z]{26}$/);
      vistos.add(codigo);
    }
    expect(vistos.size).toBe(2000);
  });

  it('a base32 lê os bits na ordem: 0xFF… vira ZZ…, 0x00… vira 00…', () => {
    expect(emBase32(Buffer.alloc(17, 0xff), 26)).toBe('Z'.repeat(26));
    expect(emBase32(Buffer.alloc(17, 0), 26)).toBe('0'.repeat(26));
    // 0b00001_00010_00011_… : os primeiros 5 bits de 0x08 são 1
    expect(emBase32(Buffer.from([0x08, 0x86, 0x42]), 4)).toBe('1234');
    expect(() => emBase32(Buffer.alloc(2), 26)).toThrow();
  });

  it('a entrada vira o código canônico: maiúsculas, sem espaço, I e L viram 1, O vira 0', () => {
    const codigo = gerarCodigo('PED');
    expect(normalizarCodigo(codigo.toLowerCase(), 'PED')).toBe(codigo);
    expect(normalizarCodigo(` ${codigo.slice(0, 8)} ${codigo.slice(8)} `, 'PED')).toBe(codigo);
    const corpo = '0123456789ABCDEFGHJKMNPQRS';
    expect(normalizarCodigo(`vag-${corpo.replace('0', 'o').replace('1', 'l')}`, 'VAG')).toBe(`VAG-${corpo}`);
    expect(normalizarCodigo(`VAG-${corpo.replace('1', 'I')}`, 'VAG')).toBe(`VAG-${corpo}`);
  });

  it('outro prefixo, tamanho errado, a letra U ou o que não é texto: null', () => {
    const codigo = gerarCodigo('CUR');
    expect(normalizarCodigo(codigo, 'VAG')).toBeNull();
    expect(normalizarCodigo(codigo.slice(0, -1), 'CUR')).toBeNull();
    expect(normalizarCodigo(`${codigo}0`, 'CUR')).toBeNull();
    expect(normalizarCodigo(`CUR-${'U'.repeat(26)}`, 'CUR')).toBeNull();
    expect(normalizarCodigo('CURABCDEFGHJKMNPQRSTVWXYZ012', 'CUR')).toBeNull();
    expect(normalizarCodigo(undefined, 'CUR')).toBeNull();
    expect(normalizarCodigo('x'.repeat(200), 'CUR')).toBeNull();
  });

  it('o hash é o SHA-256 do canônico: a busca acha o mesmo código digitado de outro jeito', () => {
    const codigo = gerarCodigo('PED');
    expect(hashDoCodigo(codigo)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDoCodigo(normalizarCodigo(codigo.toLowerCase(), 'PED') as string)).toBe(hashDoCodigo(codigo));
  });

  it('a referência curta da conversa tem 8 caracteres do mesmo alfabeto', () => {
    expect(referenciaCurta('DEMO')).toMatch(/^DEMO-[0-9A-HJKMNP-TV-Z]{8}$/);
  });
});
