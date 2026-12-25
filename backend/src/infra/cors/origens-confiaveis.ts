import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, origemDe, type Config } from '../../config/config.js';

/**
 * Quem pode chamar a API pelo navegador e para onde um link nosso pode
 * levar de volta: o sistema (APP_URL), o site (SITE_URL) e as origens fixas
 * da configuração (ORIGENS). O CORS e os links de e-mail usam a mesma regra;
 * um endereço de fora nunca recebe token nem código.
 *
 * Os domínios próprios das clínicas (o site da clínica no domínio dela)
 * passam no CORS pelo DominiosNoCors da P7 (lidos do banco), e nunca
 * recebem link de e-mail: o retorno é só o nosso.
 */
@Injectable()
export class OrigensConfiaveis {
  private readonly fixas: ReadonlySet<string>;

  constructor(@Inject(CONFIG) config: Config) {
    const nossas = [origemDe(config.APP_URL), origemDe(config.SITE_URL)].filter((o): o is string => o !== null);
    this.fixas = new Set([...nossas, ...config.ORIGENS]);
  }

  permite(origem: string): boolean {
    return this.fixas.has(origem);
  }

  /**
   * O endereço de volta de um link (confirmar e-mail, nova senha), sem o
   * fragmento, onde o servidor põe o token. Nulo = não é nosso.
   */
  retorno(endereco: string | undefined): URL | null {
    if (!endereco || endereco.length > 2000) return null;
    let url: URL;
    try {
      url = new URL(endereco);
    } catch {
      return null;
    }
    if (url.username || url.password || !this.permite(url.origin)) return null;
    url.hash = '';
    return url;
  }
}
