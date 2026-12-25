import { conferirSenha, exigirSenhaValida, hashSenha, problemaNaSenha } from './senhas.js';

describe('senhas', () => {
  it('grava em argon2id com os parâmetros do Domínio e confere só a senha certa', async () => {
    const guardado = await hashSenha('uma senha boa');
    expect(guardado.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(await conferirSenha('uma senha boa', guardado)).toEqual({ confere: true, precisaRegravar: false });
    expect(await conferirSenha('outra senha', guardado)).toEqual({ confere: false, precisaRegravar: false });
  });

  it('conta sem senha (só Google) ou inexistente nunca confere, e custa a mesma conferência', async () => {
    expect((await conferirSenha('qualquer', null)).confere).toBe(false);
    expect((await conferirSenha('qualquer', undefined)).confere).toBe(false);
    expect((await conferirSenha('qualquer', 'texto que não é hash')).confere).toBe(false);
  });

  it('a política: 8 a 128 caracteres e não só números (SENHA_FRACA, 422, com o campo)', () => {
    expect(problemaNaSenha('1234567a')).toBeUndefined();
    expect(problemaNaSenha('abc1234')).toMatch(/pelo menos 8/);
    expect(problemaNaSenha('x'.repeat(129))).toMatch(/no máximo 128/);
    expect(problemaNaSenha('12345678901')).toMatch(/só de números/);
    expect(() => exigirSenhaValida('curta', 'nova_senha')).toThrow(
      expect.objectContaining({ codigo: 'SENHA_FRACA', campo: 'nova_senha' }),
    );
  });
});
