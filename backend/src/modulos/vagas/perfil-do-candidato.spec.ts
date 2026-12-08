import { hostsDosPerfis, usernameDoLink } from './perfil-do-candidato.js';

const HOSTS = hostsDosPerfis('https://www.perfisio.com.br', 'https://perfis.io');

describe('o perfil que o candidato diz ter (L2-8, L2-12)', () => {
  it('os hosts nossos são o do site e o do link curto, com e sem www.', () => {
    expect(HOSTS.sort()).toEqual(['perfis.io', 'perfisio.com.br', 'www.perfis.io', 'www.perfisio.com.br']);
  });

  it('os três formatos do perfil, nos hosts nossos, viram username', () => {
    expect(usernameDoLink('https://www.perfisio.com.br/fisioterapeuta-pelotas-rs/ana-souza', HOSTS)).toBe('ana-souza');
    expect(usernameDoLink('https://www.perfisio.com.br/fisioterapeuta/ana-souza', HOSTS)).toBe('ana-souza');
    expect(usernameDoLink('https://perfis.io/Ana-Souza', HOSTS)).toBe('ana-souza');
    expect(usernameDoLink('http://www.perfis.io/ana-souza?utm=1', HOSTS)).toBe('ana-souza');
  });

  it('outro domínio, outro caminho, endereço reservado ou slug torto: nada (o link fica só como declarado)', () => {
    expect(usernameDoLink('https://malicioso.com/fisioterapeuta/ana-souza', HOSTS)).toBeNull();
    expect(usernameDoLink('https://perfisio.com.br.malicioso.com/ana-souza', HOSTS)).toBeNull();
    expect(usernameDoLink('https://www.perfisio.com.br/clinica/movimento', HOSTS)).toBeNull();
    expect(usernameDoLink('https://www.perfisio.com.br/vagas', HOSTS)).toBeNull();
    expect(usernameDoLink('https://perfis.io/a', HOSTS)).toBeNull();
    expect(usernameDoLink('https://perfis.io/ana--souza', HOSTS)).toBeNull();
    expect(usernameDoLink('javascript:alert(1)', HOSTS)).toBeNull();
    expect(usernameDoLink('não é link', HOSTS)).toBeNull();
  });
});
