import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Cifra } from '../../infra/cripto/cripto.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { EmailService } from '../../infra/email/email.service.js';
import { RotinasService } from '../../infra/rotinas/rotinas.service.js';
import { assuntoDaCampanha, corpoDaCampanhaEmHtml, linkDeDescadastro, primeiroNome } from './texto-da-campanha.js';

/** Quantos e-mails a rodada reserva e manda (docs/desenho.md, 6) */
export const ENVIOS_POR_RODADA = 200;
/** A rodada roda a cada minuto */
export const INTERVALO_DAS_CAMPANHAS_MS = 60_000;
/** O envio reservado que não terminou (a API caiu no meio) volta à fila depois disto */
export const RESERVA_DO_ENVIO_MS = 10 * 60_000;
/** Depois de tantas tentativas que falharam, o envio fica como `falhou` */
export const TENTATIVAS_DO_ENVIO = 3;

interface EnvioReservado {
  id: string;
  campanha_id: string;
  clinica_id: string;
  email: string;
  tentativas: number;
  assunto: string;
  corpo: string;
  paciente_nome: string;
  clinica_nome: string;
  clinica_email: string | null;
}

/**
 * A rotina `campanhas` (docs/desenho.md, 6; R27): a cada minuto, no escopo
 * da plataforma e numa instância só, ela
 *
 * 1. tira da fila quem pediu descadastro depois de a campanha entrar nela
 *    (R18) e fecha como `enviada` a campanha sem nada pendente;
 * 2. reserva até 200 envios pendentes (`for update skip locked`, com a
 *    marca `tentado_em`: outra rodada não pega o mesmo envio enquanto este
 *    manda);
 * 3. depois do commit, manda um por um, pelo modelo `campanha` (o rodapé
 *    com o link de descadastro, e o cabeçalho List-Unsubscribe), e grava
 *    cada resultado numa transação própria: enviado (soma em `enviados`),
 *    ou a falha, que volta à fila até a 3ª tentativa e então conta em
 *    `falhas`. A campanha fecha quando a fila dela esvazia.
 */
@Injectable()
export class EnvioDeCampanhas implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly rotinas: RotinasService,
    private readonly email: EmailService,
    private readonly relogio: Relogio,
    private readonly cifra: Cifra,
    @Inject(CONFIG) private readonly config: Config,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext('Campanhas');
  }

  onModuleInit(): void {
    this.rotinas.registrar({
      nome: 'campanhas',
      intervaloMs: INTERVALO_DAS_CAMPANHAS_MS,
      executar: () => this.rodada(),
    });
  }

  /** Uma rodada, na transação da rotina (escopo da plataforma). */
  async rodada(): Promise<{ descadastrados: number; reservados: number; fechadas: number }> {
    const db = this.banco.db();
    const agora = this.relogio.agora();
    const descadastrados = await db
      .updateTable('campanha_envios as e')
      .set({ status: 'descadastrado' })
      .where('e.status', '=', 'pendente')
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom('descadastros as d')
            .select('d.email')
            .whereRef('d.clinica_id', '=', 'e.clinica_id')
            .whereRef('d.email', '=', 'e.email'),
        ),
      )
      .executeTakeFirst();
    const fechadas = await this.fecharSemFila(db);

    const reservados = await sql<EnvioReservado>`
      with lote as (
        select e.id
          from campanha_envios e
         where e.status = 'pendente'
           and (e.tentado_em is null or e.tentado_em < ${new Date(agora.getTime() - RESERVA_DO_ENVIO_MS)})
         order by e.criado_em, e.id
         limit ${ENVIOS_POR_RODADA}
           for update skip locked
      ),
      reservado as (
        update campanha_envios e
           set tentativas = e.tentativas + 1, tentado_em = ${agora}
          from lote
         where e.id = lote.id
        returning e.id, e.campanha_id, e.clinica_id, e.paciente_id, e.email, e.tentativas, e.criado_em
      )
      select r.id, r.campanha_id, r.clinica_id, r.email::text as email, r.tentativas,
             c.assunto, c.corpo, p.nome as paciente_nome, cl.nome as clinica_nome, cl.email::text as clinica_email
        from reservado r
        join campanhas c on c.clinica_id = r.clinica_id and c.id = r.campanha_id
        join pacientes p on p.clinica_id = r.clinica_id and p.id = r.paciente_id
        join clinicas cl on cl.id = r.clinica_id
       order by r.criado_em, r.id`.execute(db);

    await this.banco.depoisDoCommit(async () => {
      for (const envio of reservados.rows) await this.enviar(envio);
    });
    return {
      descadastrados: Number(descadastrados.numUpdatedRows),
      reservados: reservados.rows.length,
      fechadas,
    };
  }

  /** Manda um e grava o resultado (numa transação própria); a falha de um não para os outros. */
  private async enviar(envio: EnvioReservado): Promise<void> {
    const valores = { nome: primeiroNome(envio.paciente_nome), clinica: envio.clinica_nome };
    const descadastro = linkDeDescadastro(this.config, this.cifra, envio.clinica_id, envio.email);
    let erro: string | null = null;
    let definitivo = false;
    try {
      const montado = await this.email.montarModelo(
        'campanha',
        envio.email,
        {
          Assunto: assuntoDaCampanha(envio.assunto, valores),
          Clinica: envio.clinica_nome,
          Nome: valores.nome,
          DescadastroURL: descadastro,
        },
        { Corpo: corpoDaCampanhaEmHtml(envio.corpo, valores) },
      );
      if ('retido' in montado) {
        // O modelo desligado, ou o destino fora do EMAIL_SO_PARA: não adianta tentar de novo
        erro = `não enviado: ${montado.retido}`;
        definitivo = true;
      } else {
        await this.email.enviarJa(
          {
            ...montado.mensagem,
            nomeDoRemetente: envio.clinica_nome,
            ...(envio.clinica_email ? { responderPara: envio.clinica_email } : {}),
            cabecalhos: { 'List-Unsubscribe': `<${descadastro}>` },
          },
          'campanha',
        );
      }
    } catch (falha) {
      erro = (falha instanceof Error ? falha.message : String(falha)) || 'falha no envio';
      this.logger.warn({ err: falha, tentativas: envio.tentativas }, 'E-mail de campanha não saiu');
    }
    try {
      await this.registrar(envio, erro, definitivo || envio.tentativas >= TENTATIVAS_DO_ENVIO);
    } catch (falha) {
      // O envio fica pendente e reservado; volta à fila depois da reserva
      this.logger.error({ err: falha }, 'Resultado do envio de campanha não gravado');
    }
  }

  /** O resultado do envio e os contadores da campanha, que fecha quando a fila dela esvazia */
  private async registrar(envio: EnvioReservado, erro: string | null, ultimaTentativa: boolean): Promise<void> {
    await this.banco.emTransacaoPropria('resultado-da-campanha', async (db) => {
      if (erro !== null && !ultimaTentativa) {
        await db
          .updateTable('campanha_envios')
          .set({ erro: erro.slice(0, 300) })
          .where('id', '=', envio.id)
          .where('status', '=', 'pendente')
          .execute();
        return;
      }
      const gravado = await db
        .updateTable('campanha_envios')
        .set(
          erro === null
            ? { status: 'enviado', enviado_em: sql<Date>`now()`, erro: null }
            : { status: 'falhou', erro: erro.slice(0, 300) },
        )
        .where('id', '=', envio.id)
        .where('status', '=', 'pendente')
        .returning('id')
        .executeTakeFirst();
      if (!gravado) return;
      await db
        .updateTable('campanhas')
        .set(erro === null ? { enviados: sql<number>`enviados + 1` } : { falhas: sql<number>`falhas + 1` })
        .where('clinica_id', '=', envio.clinica_id)
        .where('id', '=', envio.campanha_id)
        .execute();
      await this.fecharSemFila(db, envio.campanha_id);
    });
  }

  /** As campanhas `enviando` sem envio pendente viram `enviada` (todas, ou só uma) */
  private async fecharSemFila(db: Trx, campanhaId?: string): Promise<number> {
    let fechar = db
      .updateTable('campanhas as c')
      .set({ status: 'enviada' })
      .where('c.status', '=', 'enviando')
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('campanha_envios as e')
              .select('e.id')
              .whereRef('e.campanha_id', '=', 'c.id')
              .where('e.status', '=', 'pendente'),
          ),
        ),
      );
    if (campanhaId) fechar = fechar.where('c.id', '=', campanhaId);
    const r = await fechar.executeTakeFirst();
    return Number(r.numUpdatedRows);
  }
}
