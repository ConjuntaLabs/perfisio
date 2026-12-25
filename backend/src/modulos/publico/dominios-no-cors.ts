import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Limitador, MINUTO } from '../../infra/limites/limitador.js';
import { hostsDoSistema } from '../clinica/dominios.js';

/** O cache dos domínios: até 1.000 hosts por 60 segundos, inclusive a resposta negativa (L2-13, R26) */
export const HOSTS_NO_CACHE = 1000;
const CACHE_MS = 60_000;
/**
 * As consultas ao banco por origem nova: até 600 por minuto na instância. O
 * CORS roda antes do limite por IP; sem isto, origens inventadas a cada
 * requisição virariam uma consulta cada. Passou, a origem nova não passa
 * (e nada fica no cache).
 */
export const CONSULTAS_DO_CORS = { limite: 600, janelaMs: MINUTO };

/**
 * Os domínios próprios das clínicas no CORS (o site da clínica no domínio
 * dela chamando a API): a origem passa quando o host é o domínio ativo de
 * uma clínica no ar, lido no escopo público, e nunca um host do sistema. Em
 * produção e na homologação, só https e sem porta; no desenvolvimento e nos
 * testes, também http com porta (o `front` local em :3300). A resposta fica
 * num cache de tamanho fixo: um domínio desativado para de valer em até 60 s,
 * e dez mil origens diferentes não passam de mil entradas; as consultas ao
 * banco têm teto por minuto (o CORS roda antes do limite por IP).
 */
@Injectable()
export class DominiosNoCors {
  private readonly cache = new Map<string, { permitido: boolean; ate: number }>();
  private readonly sistema: ReadonlySet<string>;

  constructor(
    private readonly banco: BancoService,
    private readonly limitador: Limitador,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('DominiosNoCors');
    this.sistema = hostsDoSistema(config);
  }

  async permite(origem: string): Promise<boolean> {
    const host = hostDaOrigem(origem, this.sistema, this.config.NODE_ENV === 'production');
    if (!host) return false;
    const agora = Date.now();
    const guardado = this.cache.get(host);
    if (guardado && guardado.ate > agora) {
      // Vai para o fim: usado agora
      this.cache.delete(host);
      this.cache.set(host, guardado);
      return guardado.permitido;
    }
    const consultas = await this.limitador.registrar('cors:dominios:consultas', CONSULTAS_DO_CORS);
    if (!consultas.permitido) return false;
    let permitido: boolean;
    try {
      permitido = await this.banco.lerComoPublico(async (db) => {
        const clinica = await db
          .selectFrom('clinicas')
          .select('id')
          .where('dominio', '=', host)
          .where('dominio_status', '=', 'ativo')
          .executeTakeFirst();
        return clinica !== undefined;
      });
    } catch (erro) {
      // Banco fora: a origem não passa e nada fica no cache
      this.logger.warn({ err: erro }, 'Não deu para conferir o domínio da origem no CORS');
      return false;
    }
    this.cache.delete(host);
    this.cache.set(host, { permitido, ate: agora + CACHE_MS });
    while (this.cache.size > HOSTS_NO_CACHE) this.cache.delete(this.cache.keys().next().value as string);
    return permitido;
  }

  /** Quantos hosts estão no cache (os testes) */
  tamanho(): number {
    return this.cache.size;
  }

  /** Esquece o cache (os testes) */
  limpar(): void {
    this.cache.clear();
  }
}

/**
 * O host da origem que pode ser de clínica; null = nem pergunta ao banco. A
 * origem é só esquema, host e porta; `deVerdade` (a homologação e a
 * produção): só https e sem porta.
 */
export function hostDaOrigem(origem: string, sistema: ReadonlySet<string>, deVerdade: boolean): string | null {
  if (origem.length > 300) return null;
  let url: URL;
  try {
    url = new URL(origem);
  } catch {
    return null;
  }
  if (url.origin !== origem) return null;
  if (url.protocol !== 'https:' && (deVerdade || url.protocol !== 'http:')) return null;
  if (deVerdade && url.port) return null;
  const host = url.hostname.toLowerCase();
  if (sistema.has(host) || !/^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(host)) return null;
  return host;
}
