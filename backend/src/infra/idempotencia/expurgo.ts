import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { BancoService } from '../banco/banco.service.js';
import { RotinasService } from '../rotinas/rotinas.service.js';

const DIA = 86_400_000;

/**
 * A resposta guardada para a repetição vale 24 h; depois disso a linha só
 * guardaria o corpo da resposta (nomes, valores, textos). A mesma chave da
 * mesma conta apaga a linha velha, mas o resto ficaria para sempre: a rotina
 * diária tira o que passou da validade (no escopo da plataforma, que a
 * política da tabela deixa apagar de todos).
 */
@Injectable()
export class ExpurgoDeRepeticoes implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly rotinas: RotinasService,
  ) {}

  onModuleInit(): void {
    this.rotinas.registrar({ nome: 'expurgo-de-repeticoes', intervaloMs: DIA, executar: () => this.expurgar() });
  }

  async expurgar(): Promise<{ repeticoes: number }> {
    const r = await this.banco
      .db()
      .deleteFrom('idempotencia')
      .where('criado_em', '<', sql<Date>`now() - interval '24 hours'`)
      .executeTakeFirst();
    return { repeticoes: Number(r.numDeletedRows) };
  }
}
