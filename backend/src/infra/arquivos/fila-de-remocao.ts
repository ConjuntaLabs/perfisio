import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { BancoService } from '../banco/banco.service.js';
import { RotinasService } from '../rotinas/rotinas.service.js';
import { Armazenamento } from './armazenamento.js';
import { ArmazenamentoPublico } from './armazenamento-publico.js';

export type BaldeDaFila = 'publico' | 'privado';

const HORA = 3_600_000;
/** Até quantas chaves a rotina tira por rodada */
export const POR_RODADA = 500;
/** Depois de tantas falhas, a chave fica só no log (e na tabela) para alguém olhar */
export const TENTATIVAS_MAXIMAS = 10;

/**
 * A fila dos objetos do S3 que saíram de uso (docs/desenho.md, arquivos_a_remover).
 * Quem troca ou apaga uma imagem põe a chave antiga na fila, na mesma
 * transação: se a troca for desfeita, a chave não entra. Depois do commit, o
 * objeto sai do balde na hora; o que falhar, a rotina `arquivos-a-remover`
 * tenta de novo (de hora em hora, até 10 vezes). O anexo de paciente nunca
 * entra aqui (a CHECK da tabela recusa): o prontuário fica.
 */
@Injectable()
export class FilaDeRemocao implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly rotinas: RotinasService,
    private readonly publico: ArmazenamentoPublico,
    private readonly privado: Armazenamento,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext('FilaDeRemocao');
  }

  onModuleInit(): void {
    this.rotinas.registrar({ nome: 'arquivos-a-remover', intervaloMs: HORA, executar: () => this.rodada() });
  }

  /**
   * Põe a chave na fila (na transação da requisição) e a tira do balde depois
   * do commit. Cada chave sai de uso uma vez só (o envio gera uma nova); o
   * insert é simples porque o ON CONFLICT pediria a leitura da fila, que só
   * a plataforma tem.
   */
  async enfileirar(balde: BaldeDaFila, chave: string, motivo: string): Promise<void> {
    await this.banco.db().insertInto('arquivos_a_remover').values({ balde, chave, motivo }).execute();
    await this.banco.depoisDoCommit(() => this.remover(balde, chave));
  }

  /**
   * A rodada da rotina, no escopo da plataforma: as chaves pendentes (as mais
   * antigas primeiro). O S3 só depois do commit da rodada, e cada resultado
   * numa transação própria (docs/desenho.md, 6).
   */
  async rodada(): Promise<{ pendentes: number }> {
    const pendentes = await this.banco
      .db()
      .selectFrom('arquivos_a_remover')
      .select(['balde', 'chave'])
      .where('removido_em', 'is', null)
      .where('tentativas', '<', TENTATIVAS_MAXIMAS)
      .orderBy('criado_em')
      .limit(POR_RODADA)
      .execute();
    await this.banco.depoisDoCommit(async () => {
      for (const { balde, chave } of pendentes) await this.remover(balde as BaldeDaFila, chave);
    });
    return { pendentes: pendentes.length };
  }

  /** Apaga o objeto (o 404 conta como apagado) e marca a linha; a falha conta uma tentativa. */
  private async remover(balde: BaldeDaFila, chave: string): Promise<void> {
    try {
      await (balde === 'publico' ? this.publico : this.privado).apagar(chave);
    } catch (erro) {
      const linha = await this.banco.emTransacaoPropria('arquivo-nao-removido', (db) =>
        db
          .updateTable('arquivos_a_remover')
          .set({ tentativas: sql<number>`tentativas + 1` })
          .where('balde', '=', balde)
          .where('chave', '=', chave)
          .returning('tentativas')
          .executeTakeFirst(),
      );
      const nivel = (linha?.tentativas ?? 0) >= TENTATIVAS_MAXIMAS ? 'error' : 'warn';
      this.logger[nivel]({ err: erro, balde, tentativas: linha?.tentativas }, 'Objeto não saiu do balde');
      return;
    }
    await this.banco.emTransacaoPropria('arquivo-removido', (db) =>
      db
        .updateTable('arquivos_a_remover')
        .set({ removido_em: sql<Date>`now()` })
        .where('balde', '=', balde)
        .where('chave', '=', chave)
        .execute(),
    );
  }
}
