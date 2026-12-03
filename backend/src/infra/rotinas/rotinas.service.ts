import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { BancoService } from '../banco/banco.service.js';

export interface Rotina {
  /** Nome único (vai para o log e para a trava) */
  nome: string;
  intervaloMs: number;
  /** Roda no escopo da plataforma, numa transação própria */
  executar: () => Promise<unknown>;
}

export interface ResultadoDaRotina {
  executou: boolean;
  resultado?: unknown;
}

/**
 * O estado de uma rotina nesta instância (em memória, sem tabela), para o
 * monitor externo do /api/saude acusar a rotina que parou de dar certo.
 * Recomeça a cada subida.
 */
export interface EstadoDaRotina {
  ultimoSucessoEm: string | null;
  ultimaFalhaEm: string | null;
  falhasSeguidas: number;
}

// A primeira rodada depois de a API subir: entre 30 segundos e 5 minutos
// (a folga espalha as rotinas e as instâncias), nunca depois do intervalo
// da própria rotina
const PRIMEIRA_RODADA_MS = 30_000;
const FOLGA_DA_PRIMEIRA_MS = 270_000;

/**
 * Rotinas agendadas (expurgo das repetições, limpeza de tokens…), sem
 * biblioteca: um relógio por rotina e uma trava do Postgres por execução
 * (`pg_try_advisory_xact_lock`), para que, com várias instâncias da API,
 * cada rodada aconteça numa só. A primeira rodada vem logo depois de subir
 * e as outras, a cada intervalo. Falha vai para o log e a rotina tenta de
 * novo na próxima volta. Desligadas nos testes, que chamam executarAgora.
 */
@Injectable()
export class RotinasService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly rotinas = new Map<string, Rotina>();
  private readonly relogios: NodeJS.Timeout[] = [];
  private readonly primeiras: NodeJS.Timeout[] = [];
  private readonly estados = new Map<string, EstadoDaRotina>();

  constructor(
    private readonly banco: BancoService,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('Rotinas');
  }

  registrar(rotina: Rotina): void {
    if (this.rotinas.has(rotina.nome)) throw new Error(`Rotina repetida: ${rotina.nome}`);
    this.rotinas.set(rotina.nome, rotina);
  }

  onApplicationBootstrap(): void {
    if (!this.config.ROTINAS_LIGADAS) return;
    for (const rotina of this.rotinas.values()) {
      // A falha já foi para o log em executarAgora; solta, ela viraria
      // rejeição sem tratamento e o Node derrubaria a API (numa queda de
      // conexão com o banco, por exemplo)
      const rodar = () => void this.executarAgora(rotina.nome).catch(() => undefined);
      // Esperar o intervalo inteiro a cada subida fazia a rotina diária nunca
      // rodar com a API reiniciando (deploy, troca de instância) mais de uma vez por dia
      const primeira = setTimeout(
        () => {
          rodar();
          const relogio = setInterval(rodar, rotina.intervaloMs);
          relogio.unref();
          this.relogios.push(relogio);
        },
        Math.min(rotina.intervaloMs, PRIMEIRA_RODADA_MS + Math.random() * FOLGA_DA_PRIMEIRA_MS),
      );
      primeira.unref();
      this.primeiras.push(primeira);
    }
  }

  onApplicationShutdown(): void {
    for (const primeira of this.primeiras) clearTimeout(primeira);
    for (const relogio of this.relogios) clearInterval(relogio);
  }

  /** Roda já, se nenhuma outra instância estiver rodando a mesma rotina. */
  async executarAgora(nome: string): Promise<ResultadoDaRotina> {
    const rotina = this.rotinas.get(nome);
    if (!rotina) throw new Error(`Rotina desconhecida: ${nome}`);
    let executada: ResultadoDaRotina;
    try {
      executada = await this.banco.comoPlataforma(`rotina:${nome}`, async () => {
        const trava = await sql<{ ok: boolean }>`
          select pg_try_advisory_xact_lock(hashtextextended(${`rotina:${nome}`}, 0)) as ok`.execute(this.banco.db());
        if (!trava.rows[0]?.ok) return { executou: false };
        const resultado = await rotina.executar();
        this.logger.info({ rotina: nome, resultado }, 'Rotina executada');
        return { executou: true, resultado };
      });
    } catch (erro) {
      this.logger.error({ err: erro, rotina: nome }, 'Rotina falhou');
      const estado = this.estadoDe(nome);
      this.estados.set(nome, {
        ...estado,
        ultimaFalhaEm: new Date().toISOString(),
        falhasSeguidas: estado.falhasSeguidas + 1,
      });
      throw erro;
    }
    // Depois do commit (a transação da rotina terminou bem); a rodada que
    // outra instância segurava não conta
    if (executada.executou) {
      this.estados.set(nome, { ...this.estadoDe(nome), ultimoSucessoEm: new Date().toISOString(), falhasSeguidas: 0 });
    }
    return executada;
  }

  /** O estado de cada rotina registrada nesta instância (para o /api/saude) */
  estado(): Record<string, EstadoDaRotina> {
    return Object.fromEntries([...this.rotinas.keys()].sort().map((nome) => [nome, this.estadoDe(nome)]));
  }

  private estadoDe(nome: string): EstadoDaRotina {
    return this.estados.get(nome) ?? { ultimoSucessoEm: null, ultimaFalhaEm: null, falhasSeguidas: 0 };
  }
}
