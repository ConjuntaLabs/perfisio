import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { RotinasService } from '../../infra/rotinas/rotinas.service.js';

const MINUTO = 60_000;
const DIA = 86_400_000;

/**
 * As rotinas da P1 (docs/desenho.md, 6). Rodam no escopo da plataforma,
 * numa transação, uma instância por vez (RotinasService). O "agora" é o do
 * relógio da API, que os testes param.
 */
@Injectable()
export class RotinasDaIdentidade implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly rotinas: RotinasService,
    private readonly auditoria: AuditoriaService,
    private readonly relogio: Relogio,
  ) {}

  onModuleInit(): void {
    this.rotinas.registrar({
      nome: 'expurgo-do-registro-de-acesso',
      intervaloMs: DIA,
      executar: () => this.expurgarRegistroDeAcesso(),
    });
    this.rotinas.registrar({ nome: 'limpeza-da-identidade', intervaloMs: DIA, executar: () => this.limpar() });
    this.rotinas.registrar({
      nome: 'impersonacoes-vencidas',
      intervaloMs: 15 * MINUTO,
      executar: () => this.encerrarImpersonacoesVencidas(),
    });
  }

  /** O registro de acesso fica 6 meses (Marco Civil, art. 15), e não mais. */
  async expurgarRegistroDeAcesso(): Promise<{ registros: number }> {
    const r = await this.banco
      .db()
      .deleteFrom('registros_acesso')
      .where('quando', '<', sql<Date>`${this.relogio.agora()}::timestamptz - interval '6 months'`)
      .executeTakeFirst();
    return { registros: Number(r.numDeletedRows) };
  }

  /** As sessões vencidas ou revogadas há mais de 30 dias e os links usados ou vencidos há mais de 7. */
  async limpar(): Promise<{ sessoes: number; tokens: number }> {
    const agora = this.relogio.agora();
    const db = this.banco.db();
    const sessoes = await db
      .deleteFrom('sessoes')
      .where((eb) =>
        eb.or([
          eb('expira_em', '<', new Date(agora.getTime() - 30 * DIA)),
          eb('revogada_em', '<', new Date(agora.getTime() - 30 * DIA)),
        ]),
      )
      .executeTakeFirst();
    const tokens = await db
      .deleteFrom('tokens_uso_unico')
      .where((eb) =>
        eb.or([
          eb('usado_em', '<', new Date(agora.getTime() - 7 * DIA)),
          eb('expira_em', '<', new Date(agora.getTime() - 7 * DIA)),
        ]),
      )
      .executeTakeFirst();
    return { sessoes: Number(sessoes.numDeletedRows), tokens: Number(tokens.numDeletedRows) };
  }

  /**
   * A impersonação que passou do prazo sem sair: o acesso já parava no
   * prazo (o guard confere expira_em); aqui ela fecha na trilha.
   */
  async encerrarImpersonacoesVencidas(): Promise<{ encerradas: number }> {
    const vencidas = await this.banco
      .db()
      .updateTable('sessoes')
      .set({ revogada_em: sql<Date>`now()`, motivo_revogacao: 'impersonacao_encerrada' })
      .where('impersonacao_clinica_id', 'is not', null)
      .where('revogada_em', 'is', null)
      .where('expira_em', '<=', this.relogio.agora())
      .returning(['id', 'usuario_id', 'impersonacao_clinica_id'])
      .execute();
    for (const sessao of vencidas) {
      await this.auditoria.registrar({
        acao: 'impersonacao.encerrar',
        recurso: 'sessao',
        recursoId: sessao.id,
        ...(sessao.usuario_id ? { usuarioId: sessao.usuario_id } : {}),
        ...(sessao.impersonacao_clinica_id ? { clinicaId: sessao.impersonacao_clinica_id } : {}),
        detalhes: { motivo: 'vencida' },
      });
    }
    return { encerradas: vencidas.length };
  }
}
