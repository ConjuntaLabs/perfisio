import type { Config } from '../../config/config.js';
import { OrigensConfiaveis } from './origens-confiaveis.js';

const origens = new OrigensConfiaveis({
  APP_URL: 'https://app.perfisio.com.br/entrar',
  SITE_URL: 'https://www.perfisio.com.br',
  ORIGENS: ['https://perfisio.com.br'],
} as Config);

describe('origens confiáveis', () => {
  it('o sistema, o site e as da configuração passam; a mesma com outra porta, esquema ou subdomínio, não', () => {
    expect(origens.permite('https://app.perfisio.com.br')).toBe(true);
    expect(origens.permite('https://www.perfisio.com.br')).toBe(true);
    expect(origens.permite('https://perfisio.com.br')).toBe(true);
    expect(origens.permite('http://app.perfisio.com.br')).toBe(false);
    expect(origens.permite('https://app.perfisio.com.br:8443')).toBe(false);
    expect(origens.permite('https://perfisio.com.br.golpe.example')).toBe(false);
    expect(origens.permite('null')).toBe(false);
  });

  it('o endereço de volta de um link: só o nosso, sem fragmento e sem usuário na URL', () => {
    expect(origens.retorno('https://app.perfisio.com.br/nova-senha#x')?.toString()).toBe(
      'https://app.perfisio.com.br/nova-senha',
    );
    expect(origens.retorno('https://site-malicioso.example/nova-senha')).toBeNull();
    expect(origens.retorno('https://usuario:senha@app.perfisio.com.br/')).toBeNull();
    expect(origens.retorno('não é url')).toBeNull();
    expect(origens.retorno(undefined)).toBeNull();
    expect(origens.retorno(`https://app.perfisio.com.br/${'x'.repeat(2000)}`)).toBeNull();
  });
});
