import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { DonoDaSessao } from '../../infra/acesso/sessoes.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { hashDeToken, tokenAleatorio } from '../../infra/cripto/cripto.js';
import { Relogio } from '../../infra/datas/relogio.js';

export type FinalidadeDoToken = 'confirmar_email' | 'redefinir_senha' | 'criar_senha';

const HORA = 3_600_000;

/** Quanto vale cada link (docs/desenho.md, tokens_uso_unico) */
export const VALIDADE: Record<FinalidadeDoToken, number> = {
  confirmar_email: 48 * HORA,
  redefinir_senha: HORA,
  criar_senha: 7 * 24 * HORA,
};

export interface TokenLido {
  id: string;
  finalidade: FinalidadeDoToken;
  dono: DonoDaSessao;
  expiraEm: Date;
  usadoEm: Date | null;
}

interface LinhaDoToken {
  id: string;
  finalidade: FinalidadeDoToken;
  usuario_id: string | null;
  conta_id: string | null;
  expira_em: Date;
  usado_em: Date | null;
}

/**
 * Os links de e-mail de uso único (R22): o token de 256 bits vai no e-mail e
 * nunca é guardado, só o SHA-256. Um token novo da mesma finalidade invalida
 * os anteriores. Tudo na transação da requisição.
 */
@Injectable()
export class TokensDeEmailService {
  constructor(
    private readonly banco: BancoService,
    private readonly relogio: Relogio,
  ) {}

  /**
   * Emite um token para o dono. O contexto precisa ser o do dono (a política
   * `propria`) ou o da plataforma.
   */
  async emitir(dono: DonoDaSessao, finalidade: FinalidadeDoToken): Promise<string> {
    const db = this.banco.db();
    const agora = this.relogio.agora();
    let anteriores = db
      .updateTable('tokens_uso_unico')
      .set({ usado_em: sql<Date>`now()` })
      .where('finalidade', '=', finalidade)
      .where('usado_em', 'is', null);
    anteriores =
      dono.tipo === 'staff'
        ? anteriores.where('usuario_id', '=', dono.usuarioId)
        : anteriores.where('conta_id', '=', dono.contaId);
    await anteriores.execute();
    const token = tokenAleatorio(32);
    await db
      .insertInto('tokens_uso_unico')
      .values({
        finalidade,
        usuario_id: dono.tipo === 'staff' ? dono.usuarioId : null,
        conta_id: dono.tipo === 'conta' ? dono.contaId : null,
        hash: hashDeToken(token),
        expira_em: new Date(agora.getTime() + VALIDADE[finalidade]),
      })
      .execute();
    return token;
  }

  /** O token do link, pelo hash (app.token_de_email, antes de haver contexto). */
  async ler(token: string): Promise<TokenLido | undefined> {
    if (!token || token.length > 200) return undefined;
    const { rows } = await sql<LinhaDoToken>`
      select * from app.token_de_email(${hashDeToken(token)})`.execute(this.banco.db());
    const linha = rows[0];
    if (!linha) return undefined;
    const dono: DonoDaSessao | undefined = linha.usuario_id
      ? { tipo: 'staff', usuarioId: linha.usuario_id }
      : linha.conta_id
        ? { tipo: 'conta', contaId: linha.conta_id }
        : undefined;
    if (!dono) return undefined;
    return {
      id: linha.id,
      finalidade: linha.finalidade,
      dono,
      expiraEm: linha.expira_em,
      usadoEm: linha.usado_em,
    };
  }

  /** O token ainda vale agora (nem usado nem vencido)? */
  vigente(token: TokenLido): boolean {
    return !token.usadoEm && token.expiraEm.getTime() > this.relogio.agora().getTime();
  }

  /**
   * Gasta o token: só uma requisição consegue (a outra, ao mesmo tempo, não
   * acha linha). O contexto já é o do dono. Devolve se gastou.
   */
  async gastar(token: TokenLido): Promise<boolean> {
    const r = await this.banco
      .db()
      .updateTable('tokens_uso_unico')
      .set({ usado_em: sql<Date>`now()` })
      .where('id', '=', token.id)
      .where('usado_em', 'is', null)
      .where('expira_em', '>', this.relogio.agora())
      .executeTakeFirst();
    return r.numUpdatedRows > 0n;
  }
}
