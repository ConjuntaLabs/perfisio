import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { Publico } from '../acesso/decoradores.js';
import { BancoService } from '../banco/banco.service.js';
import { SemTransacao } from '../banco/transacao.interceptor.js';
import { RotinasService } from '../rotinas/rotinas.service.js';

const LIMITE_DO_BANCO_MS = 2000;

/**
 * Para a checagem externa de disponibilidade e para o deploy conferir que
 * a versão certa subiu. Banco fora do ar responde 503, para o monitor
 * acusar em vez de ver "ok".
 *
 * `/api/saude/vivo` é o do HEALTHCHECK da imagem e não toca o banco:
 * com o banco fora, o /api/saude dá 503, e o Swarm reiniciaria a API em laço
 * se o health check fosse ele.
 */
@Controller('saude')
@Publico()
@SkipThrottle({ padrao: true })
export class SaudeController {
  constructor(
    private readonly banco: BancoService,
    @Inject(CONFIG) private readonly config: Config,
    private readonly rotinas: RotinasService,
  ) {}

  @Get()
  @SemTransacao()
  async verificar(@Res({ passthrough: true }) resposta: Response) {
    let banco: 'ok' | 'falhou' = 'ok';
    let migracao: string | null = null;
    try {
      // A última migration aplicada: o deploy confere o esquema contra a imagem
      const { rows } = await Promise.race([
        sql<{ ultima: string | null }>`select max(nome) as ultima from app.migracoes_aplicadas() as nome`.execute(
          this.banco.sistema(),
        ),
        new Promise<never>((_, rejeitar) =>
          setTimeout(() => rejeitar(new Error('tempo esgotado')), LIMITE_DO_BANCO_MS),
        ),
      ]);
      migracao = rows[0]?.ultima ?? null;
    } catch {
      banco = 'falhou';
      resposta.status(HttpStatus.SERVICE_UNAVAILABLE);
    }
    return {
      status: banco === 'ok' ? 'ok' : 'degradado',
      ambiente: this.config.AMBIENTE,
      versao: this.config.VERSAO,
      commit: this.config.COMMIT,
      banco,
      migracao,
      // Cada rotina nesta instância, em memória (recomeça a cada subida)
      rotinas: this.rotinas.estado(),
    };
  }

  @Get('vivo')
  @SemTransacao()
  vivo() {
    return { status: 'ok' };
  }
}
