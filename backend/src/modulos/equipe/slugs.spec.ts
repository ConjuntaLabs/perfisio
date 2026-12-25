import { baseDoSlugDaClinica, baseDoUsername, candidatas, slugificar, validarUsername } from './slugs.js';
import { chaveDoMunicipio } from './municipios.js';

describe('slugificar (S:471)', () => {
  it('tira acento, troca & por "e", junta o resto com hífen e corta em 70 sem hífen no fim', () => {
    expect(slugificar('Clínica São João & Filhos')).toBe('clinica-sao-joao-e-filhos');
    expect(slugificar('  --Fisio!!  Ágil-- ')).toBe('fisio-agil');
    expect(slugificar(`${'a'.repeat(69)} b`)).toBe('a'.repeat(69));
    expect(slugificar('<<>>')).toBe('');
  });
});

describe('o username', () => {
  it('validarUsername: 3 a 40, [a-z0-9-], sem hífen nas pontas nem repetido, fora dos reservados', () => {
    expect(validarUsername(' Ana-Souza ')).toEqual({ slug: 'ana-souza' });
    for (const ruim of [
      'ab',
      'a'.repeat(41),
      'ana souza',
      'ána',
      '-ana',
      'ana-',
      'ana--souza',
      'admin',
      'blog',
      'nova-senha',
    ]) {
      expect(validarUsername(ruim), ruim).toHaveProperty('erro');
    }
  });

  it('a base gerada do nome cabe o sufixo nos 40 e chega aos 3 com o nome curto', () => {
    expect(baseDoUsername('Al')).toBe('al-fisio');
    expect(baseDoUsername('!!')).toBe('fisio');
    const longa = baseDoUsername('Maria '.repeat(20));
    expect(longa.length).toBeLessThanOrEqual(36);
    expect(longa.endsWith('-')).toBe(false);
    expect(validarUsername(`${longa}-99`)).toEqual({ slug: `${longa}-99` });
    expect(baseDoSlugDaClinica('???')).toBe('clinica');
  });

  it('as candidatas: a base, depois -2, -3…', () => {
    const gerador = candidatas('ana');
    expect([gerador.next().value, gerador.next().value, gerador.next().value]).toEqual(['ana', 'ana-2', 'ana-3']);
  });
});

describe('a chave do município', () => {
  it('ignora acento, caixa e pontuação: "Olhos-d’Água" e "olhos d agua" são o mesmo', () => {
    expect(chaveDoMunicipio("Olhos-d'Água")).toBe(chaveDoMunicipio('olhos d agua'));
    expect(chaveDoMunicipio('São Paulo')).toBe('sao paulo');
  });
});
