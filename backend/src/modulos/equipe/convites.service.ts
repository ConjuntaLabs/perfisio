import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { EmailService } from '../../infra/email/email.service.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { AcessosService } from './acessos.service.js';
import { convitePendente, jaNaEquipe, naoEncontrado } from './erros.js';

const DIA = 24 * HORA;
/** O convite vale 30 dias */
export const PRAZO_DO_CONVITE_MS = 30 * DIA;
/** A lista da clínica mostra os respondidos há até 15 dias (S:1773) */
const RESPONDIDOS_NA_LISTA_MS = 15 * DIA;
/** Até 20 convites por clínica por dia */
export const CONVITES_POR_DIA = { limite: 20, janelaMs: DIA };

/** GET /api/fisios/convites (= antigo; o `nome` só do convite aceito: R18) */
export interface ConviteDaClinica {
  id: string;
  email: string;
  status: string;
  criado_em: Date;
  respondido_em: Date | null;
  nome: string | null;
}

/** GET /api/convites (= antigo) */
export interface ConviteParaMim {
  id: string;
  criado_em: Date;
  clinica_nome: string;
  clinica_endereco: string | null;
  convidado_por: string | null;
}

/**
 * Os convites entre clínicas (docs/desenho.md, 4, P2, rotas 23–27). A
 * clínica convida pelo e-mail, e a resposta é a mesma exista a conta ou não
 * (R18): com conta verificada, o convite nasce ligado a ela; sem, espera a
 * conta ser criada e verificada (o gancho conta-staff-verificada). O
 * convidado vê e responde só pelas funções do banco, que conferem o dono,
 * o prazo e o estado.
 */
@Injectable()
export class ConvitesService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly relogio: Relogio,
    private readonly email: EmailService,
    private readonly auditoria: AuditoriaService,
    private readonly acessos: AcessosService,
    private readonly limitador: Limitador,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** GET /api/fisios/convites: os pendentes e os respondidos há até 15 dias; o pendente fora do prazo sai `vencido`. */
  async daClinica(): Promise<ConviteDaClinica[]> {
    const agora = this.relogio.agora();
    const convites = await this.banco
      .db()
      .selectFrom('convites_clinica as cv')
      .leftJoin('usuarios as u', (j) => j.onRef('u.id', '=', 'cv.usuario_id').on('cv.status', '=', 'aceito'))
      .select(['cv.id', 'cv.email', 'cv.status', 'cv.expira_em', 'cv.criado_em', 'cv.respondido_em', 'u.nome'])
      .where('cv.clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where((eb) =>
        eb.or([
          eb('cv.status', '=', 'pendente'),
          eb('cv.respondido_em', '>', new Date(agora.getTime() - RESPONDIDOS_NA_LISTA_MS)),
        ]),
      )
      .orderBy('cv.criado_em', 'desc')
      .orderBy('cv.id', 'desc')
      .limit(5_000)
      .execute();
    return convites.map((c) => ({
      id: c.id,
      email: c.email,
      status: c.status === 'pendente' && c.expira_em.getTime() <= agora.getTime() ? 'vencido' : c.status,
      criado_em: c.criado_em,
      respondido_em: c.respondido_em,
      nome: c.status === 'aceito' ? (c.nome ?? null) : null,
    }));
  }

  /**
   * POST /api/fisios/convites. A mesma resposta e o mesmo e-mail de convite
   * exista a conta ou não (R18): só o texto do e-mail muda (entrar para
   * aceitar, ou criar a conta). Só a pessoa que já está na equipe dá 409.
   */
  async convidar(email: string): Promise<{ ok: true; id: string; nome: null; email_enviado: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const limite = await this.limitador.registrar(`convites:clinica:${clinicaId}`, CONVITES_POR_DIA);
    if (!limite.permitido) throw erroDeLimite(limite);
    const db = this.banco.db();
    const agora = this.relogio.agora();

    const conta = await this.acessos.contaPorEmail(email);
    const usavel = conta && conta.verificada && !conta.superadmin && !conta.bloqueada ? conta : undefined;
    if (conta && (await this.jaEstaNaEquipe(conta.id))) throw jaNaEquipe();
    // O pendente que passou do prazo não segura o e-mail
    await db
      .updateTable('convites_clinica')
      .set({ status: 'vencido' })
      .where('clinica_id', '=', clinicaId)
      .where('email', '=', email)
      .where('status', '=', 'pendente')
      .where('expira_em', '<=', agora)
      .execute();
    const pendente = await db
      .selectFrom('convites_clinica')
      .select('id')
      .where('clinica_id', '=', clinicaId)
      .where('email', '=', email)
      .where('status', '=', 'pendente')
      .executeTakeFirst();
    if (pendente) throw convitePendente();

    const convite = await db
      .insertInto('convites_clinica')
      .values({
        clinica_id: clinicaId,
        email,
        usuario_id: usavel?.id ?? null,
        expira_em: new Date(agora.getTime() + PRAZO_DO_CONVITE_MS),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const [clinica, eu] = [
      await db.selectFrom('clinicas').select('nome').where('id', '=', clinicaId).executeTakeFirstOrThrow(),
      await db
        .selectFrom('usuarios')
        .select('nome')
        .where('id', '=', this.contexto.usuarioObrigatorio())
        .executeTakeFirst(),
    ];
    await this.email.enviarModelo(usavel ? 'convite_clinica' : 'convite_clinica_sem_conta', email, {
      Clinica: clinica.nome,
      Convidou: eu?.nome ?? clinica.nome,
      LoginURL: `${this.config.APP_URL.replace(/\/+$/, '')}/login.html`,
    });
    await this.auditoria.registrar({ acao: 'convite.criar', recurso: 'convite', recursoId: convite.id });
    return { ok: true, id: convite.id, nome: null, email_enviado: true };
  }

  /** DELETE /api/fisios/convites/:id: o pendente vira `cancelado`. */
  async cancelar(id: string): Promise<{ ok: true }> {
    const cancelado = await this.banco
      .db()
      .updateTable('convites_clinica')
      .set({ status: 'cancelado', respondido_em: sql<Date>`now()` })
      .where('id', '=', id)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('status', '=', 'pendente')
      .executeTakeFirst();
    if (cancelado.numUpdatedRows !== 1n) throw naoEncontrado('Convite não encontrado ou já respondido.');
    await this.auditoria.registrar({ acao: 'convite.cancelar', recurso: 'convite', recursoId: id });
    return { ok: true };
  }

  /** GET /api/convites: os convites pendentes para a conta que chama (app.convites_para_mim). */
  async paraMim(): Promise<ConviteParaMim[]> {
    const { rows } = await sql<ConviteParaMim>`
      select id, criado_em, clinica_nome, clinica_endereco, convidado_por
        from app.convites_para_mim(${this.relogio.agora()}::timestamptz)`.execute(this.banco.db());
    return rows;
  }

  /** POST /api/convites/:id/:acao: aceitar (a ficha e o vínculo na clínica que convidou) ou recusar. */
  async responder(
    id: string,
    acao: 'aceitar' | 'recusar',
  ): Promise<{ ok: true; clinica_id: string; clinica_nome: string; fisio_id: string | null }> {
    const db = this.banco.db();
    if (acao === 'aceitar') {
      const { rows } = await sql<{ clinica_id: string; clinica_nome: string; fisio_id: string | null }>`
        select * from app.aceitar_convite(${id}::uuid, ${this.relogio.agora()}::timestamptz)`.execute(db);
      const aceito = rows[0];
      if (!aceito) throw naoEncontrado('Convite não encontrado ou já respondido.');
      return { ok: true, ...aceito };
    }
    const { rows } = await sql<{ clinica_id: string; clinica_nome: string }>`
      select * from app.recusar_convite(${id}::uuid)`.execute(db);
    const recusado = rows[0];
    if (!recusado) throw naoEncontrado('Convite não encontrado ou já respondido.');
    return { ok: true, ...recusado, fisio_id: null };
  }

  /**
   * O gancho conta-staff-verificada: a conta que acabou de provar o e-mail
   * recebe os convites pendentes que esperavam por ele. Cruza clínicas de
   * propósito (os convites são de qualquer clínica) e é estreito: os
   * pendentes daquele e-mail, sem dono ainda.
   */
  async ligarAConta(usuarioId: string, email: string): Promise<number> {
    const agora = this.relogio.agora();
    const ligados = await this.banco.lerComoPlataforma('convites-da-conta', (db) =>
      db
        .updateTable('convites_clinica')
        .set({ usuario_id: usuarioId })
        .where('email', '=', email)
        .where('status', '=', 'pendente')
        .where('usuario_id', 'is', null)
        .where('expira_em', '>', agora)
        .executeTakeFirst(),
    );
    return Number(ligados.numUpdatedRows);
  }

  /** A rotina convites-vencidos: o pendente fora do prazo vira `vencido` (no escopo da plataforma). */
  async vencer(): Promise<{ vencidos: number }> {
    const r = await this.banco
      .db()
      .updateTable('convites_clinica')
      .set({ status: 'vencido' })
      .where('status', '=', 'pendente')
      .where('expira_em', '<=', this.relogio.agora())
      .executeTakeFirst();
    return { vencidos: Number(r.numUpdatedRows) };
  }

  /** A pessoa já é desta clínica: um vínculo, ou uma ficha viva ligada a ela. */
  private async jaEstaNaEquipe(usuarioId: string): Promise<boolean> {
    const db = this.banco.db();
    const clinicaId = this.contexto.clinicaObrigatoria();
    const vinculo = await db
      .selectFrom('membros_clinica')
      .select('id')
      .where('clinica_id', '=', clinicaId)
      .where('usuario_id', '=', usuarioId)
      .executeTakeFirst();
    if (vinculo) return true;
    const ficha = await db
      .selectFrom('fisios')
      .select('id')
      .where('clinica_id', '=', clinicaId)
      .where('usuario_id', '=', usuarioId)
      .where('excluido_em', 'is', null)
      .executeTakeFirst();
    return ficha !== undefined;
  }
}
