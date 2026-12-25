import type { Config } from '../../config/config.js';

// Os links dos e-mails, montados só pelo servidor, sempre do APP_URL (a
// equipe) ou do SITE_URL (a conta de paciente), nunca do Host da requisição
// (R21). As páginas leem o `t` da URL e mandam o token no corpo de um POST
// (o front da P7 serve /verificar-email; nova-senha.html é a página nova da
// seção 8): a API nunca recebe o token numa query.

function base(url: string): string {
  return url.replace(/\/+$/, '');
}

export const links = {
  verificarEmailDaEquipe: (config: Config, token: string) =>
    `${base(config.APP_URL)}/verificar-email?t=${encodeURIComponent(token)}`,
  verificarEmailDaConta: (config: Config, token: string) =>
    `${base(config.SITE_URL)}/verificar-email?t=${encodeURIComponent(token)}`,
  novaSenhaDaEquipe: (config: Config, token: string) =>
    `${base(config.APP_URL)}/nova-senha?t=${encodeURIComponent(token)}`,
  novaSenhaDaConta: (config: Config, token: string) =>
    `${base(config.SITE_URL)}/nova-senha?t=${encodeURIComponent(token)}`,
};
