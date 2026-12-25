import { numeroComoAntes, reaisComoAntes } from './numeros.js';

describe('o numeric na saída (0.3)', () => {
  it('sai em texto, como o pg do antigo, sem os zeros do fim', () => {
    expect(numeroComoAntes('160.00')).toBe('160');
    expect(numeroComoAntes('140.50')).toBe('140.5');
    expect(numeroComoAntes('-23.550520')).toBe('-23.55052');
    expect(numeroComoAntes('-0.000000')).toBe('0');
    expect(numeroComoAntes('100')).toBe('100');
    expect(numeroComoAntes(null)).toBeNull();
  });

  it('o preço como a página pública mostrava (precoExibido)', () => {
    expect(reaisComoAntes('160.00')).toBe('R$ 160');
    expect(reaisComoAntes('1400.5')).toBe('R$ 1.400,50');
  });
});
