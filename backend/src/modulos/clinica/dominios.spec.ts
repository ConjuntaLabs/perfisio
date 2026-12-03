import { dnsAponta, hostsDoSistema, normalizarDominio, ResolvedorDeDns } from './dominios.js';

const SISTEMA = hostsDoSistema({
  APP_URL: 'https://app.perfisio.com.br',
  SITE_URL: 'https://www.perfisio.com.br',
  CURTO_URL: 'https://perfis.io',
  DOMINIO_ALVO: 'app.perfisio.com.br',
});

describe('normalizarDominio (S:565)', () => {
  it('limpa o esquema, a porta, o caminho e o ponto final, em minúsculas', () => {
    expect(normalizarDominio(' HTTPS://Www.Clinica.com.br:8443/agenda?x#y ', SISTEMA, [])).toBe('www.clinica.com.br');
    expect(normalizarDominio('clinica.com.br.', SISTEMA, [])).toBe('clinica.com.br');
  });

  it('recusa os hosts do sistema, os subdomínios nossos, IP e o formato errado', () => {
    for (const dominio of [
      'app.perfisio.com.br',
      'perfisio.com.br',
      'qualquer.perfisio.com.br',
      'perfis.io',
      'x.perfis.io',
      'localhost',
      'a.localhost',
      'teste.traefik.me',
      '192.168.0.1',
      'semponto',
      '-comeca.com',
      'tem_sublinhado.com',
      `${'a'.repeat(64)}.com`,
    ]) {
      expect(normalizarDominio(dominio, SISTEMA, []), dominio).toBeNull();
    }
  });

  it('os domínios de teste passam (homologação), mas nunca o host do sistema que termina igual', () => {
    const hml = hostsDoSistema({
      APP_URL: 'https://app-hml.perfisio.com.br',
      SITE_URL: 'https://www-hml.perfisio.com.br',
      CURTO_URL: 'https://curto-hml.perfisio.com.br',
      DOMINIO_ALVO: 'app-hml.perfisio.com.br',
    });
    const sufixos = ['-hml.perfisio.com.br'];
    expect(normalizarDominio('movimento-hml.perfisio.com.br', hml, sufixos)).toBe('movimento-hml.perfisio.com.br');
    expect(normalizarDominio('app-hml.perfisio.com.br', hml, sufixos)).toBeNull();
    expect(normalizarDominio('www-hml.perfisio.com.br', hml, sufixos)).toBeNull();
    expect(normalizarDominio('movimento-hml.perfisio.com.br', hml, [])).toBeNull();
  });
});

class Dns extends ResolvedorDeDns {
  constructor(
    private readonly cnames: Record<string, string[]>,
    private readonly ips: Record<string, string[]>,
  ) {
    super();
  }
  async cname(host: string) {
    const r = this.cnames[host];
    if (!r) throw new Error('ENODATA');
    return r;
  }
  async ipv4(host: string) {
    const r = this.ips[host];
    if (!r) throw new Error('ENOTFOUND');
    return r;
  }
}

describe('dnsAponta (S:589)', () => {
  it('o CNAME para o alvo ativa (com ou sem o ponto final); um CNAME para outro lugar não cai no registro A', async () => {
    const alvo = 'app.perfisio.com.br';
    expect(await dnsAponta(new Dns({ 'c.com': ['APP.perfisio.com.br.'] }, {}), 'c.com', alvo)).toEqual({
      ok: true,
      via: 'CNAME',
      valor: 'app.perfisio.com.br',
    });
    const outro = new Dns({ 'c.com': ['outro.com'] }, { 'c.com': ['1.1.1.1'], [alvo]: ['1.1.1.1'] });
    expect(await dnsAponta(outro, 'c.com', alvo)).toEqual({ ok: false, via: 'CNAME', valor: 'outro.com' });
    const porA = new Dns({}, { 'c.com': ['9.9.9.9', '1.1.1.1'], [alvo]: ['1.1.1.1'] });
    expect(await dnsAponta(porA, 'c.com', alvo)).toEqual({ ok: true, via: 'A', valor: '9.9.9.9, 1.1.1.1' });
  });
});
