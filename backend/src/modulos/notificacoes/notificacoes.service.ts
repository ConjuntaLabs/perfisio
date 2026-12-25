import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { RotinasService } from '../../infra/rotinas/rotinas.service.js';
import { fichaDoFisio } from '../clinico/comum.js';

export const TIPOS_DE_NOTIFICACAO = [
  'info',
  'agenda',
  'cancelamento',
  'lead',
  'avaliacao',
  'pedido',
  'inscricao',
  'candidatura',
] as const;
export type TipoDeNotificacao = (typeof TIPOS_DE_NOTIFICACAO)[number];

/** O que quem dispara manda ao sino */
export interface NovaNotificacao {
  clinicaId: string;
  /** O profissional que recebe; sem ele, é aviso da clínica toda */
  fisioId?: string | null;
  tipo: TipoDeNotificacao;
  titulo: string;
  texto?: string | null;
  /** Um caminho do próprio site (/app/crm.html); outra coisa é descartada */
  link?: string | null;
}

/** Os itens do sino (= antigo S:1748) */
export interface NotificacaoNaSaida {
  id: string;
  tipo: string;
  titulo: string;
  texto: string | null;
  link: string | null;
  lida: boolean;
  criado_em: Date;
}

/** Os textos cortados como no antigo (S:1734), em caracteres e não em unidades UTF-16 */
export const LIMITES_DA_NOTIFICACAO = { titulo: 140, texto: 400, link: 160 } as const;
/** O sino mostra as 30 últimas (S:1752) */
export const ITENS_NO_SINO = 30;
/** A rotina apaga as lidas com mais de 180 dias e as não lidas com mais de 365 (docs/desenho.md, 6) */
export const DIAS_DAS_LIDAS = 180;
export const DIAS_DAS_NAO_LIDAS = 365;

const DIA = 86_400_000;

function cortar(texto: string, limite: number): string {
  return Array.from(texto).slice(0, limite).join('');
}

/** O link do sino: só caminho do próprio site (uma barra, e não duas), cortado; senão, nenhum */
export function linkSeguro(link: string | null | undefined): string | null {
  if (!link) return null;
  const caminho = link.trim();
  if (!/^\/($|[^/\\])/.test(caminho) || caminho.length > LIMITES_DA_NOTIFICACAO.link) return null;
  return caminho;
}

/**
 * O sino do painel (docs/desenho.md, 4, P4, rotas 38 e 39) e o
 * `notificar()` que as outras partes chamam (o agendamento online e o lead
 * do site da P7; o pedido, a inscrição e a candidatura da P6).
 *
 * `notificar()` grava na transação de quem chama, com a clínica do contexto
 * (a rota pública que escreve numa clínica põe a clínica no contexto antes,
 * 2.6): se a notificação falhar, a ação inteira é desfeita, em vez de o erro
 * sumir no log (o antigo engolia).
 */
@Injectable()
export class NotificacoesService implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly rotinas: RotinasService,
    private readonly relogio: Relogio,
  ) {}

  onModuleInit(): void {
    this.rotinas.registrar({ nome: 'notificacoes-antigas', intervaloMs: DIA, executar: () => this.apagarAntigas() });
  }

  /** Grava o aviso no sino da clínica, na transação de quem chama. */
  async notificar(nova: NovaNotificacao): Promise<{ id: string }> {
    const texto = nova.texto?.trim() ? cortar(nova.texto.trim(), LIMITES_DA_NOTIFICACAO.texto) : null;
    return this.banco
      .db()
      .insertInto('notificacoes')
      .values({
        clinica_id: nova.clinicaId,
        fisio_id: nova.fisioId ?? null,
        tipo: nova.tipo,
        titulo: cortar(nova.titulo.trim(), LIMITES_DA_NOTIFICACAO.titulo),
        texto,
        link: linkSeguro(nova.link),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
  }

  /**
   * GET /api/notificacoes: as 30 últimas da clínica. O fisio vê só as dele;
   * a gestão e a recepção veem todas, inclusive as de cada profissional
   * (L1 §4.9, item 25).
   */
  async doSino(): Promise<{ naoLidas: number; itens: NotificacaoNaSaida[] }> {
    let consulta = this.banco
      .db()
      .selectFrom('notificacoes')
      .select(['id', 'tipo', 'titulo', 'texto', 'link', 'lida', 'criado_em'])
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria());
    const ficha = fichaDoFisio(this.contexto.atual());
    if (ficha) consulta = consulta.where('fisio_id', '=', ficha);
    const itens = await consulta.orderBy('criado_em', 'desc').orderBy('id', 'desc').limit(ITENS_NO_SINO).execute();
    return { naoLidas: itens.filter((n) => !n.lida).length, itens };
  }

  /** POST /api/notificacoes/lidas: todas as que a pessoa vê viram lidas (o mesmo filtro do sino) */
  async marcarLidas(): Promise<{ ok: true }> {
    let alteracao = this.banco
      .db()
      .updateTable('notificacoes')
      .set({ lida: true })
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('lida', '=', false);
    const ficha = fichaDoFisio(this.contexto.atual());
    if (ficha) alteracao = alteracao.where('fisio_id', '=', ficha);
    const r = await alteracao.executeTakeFirst();
    const lidas = Number(r.numUpdatedRows);
    if (lidas > 0) {
      await this.auditoria.registrar({ acao: 'notificacao.ler', recurso: 'notificacao', detalhes: { lidas } });
    }
    return { ok: true };
  }

  /** A rotina diária (escopo da plataforma): as lidas com mais de 180 dias e as não lidas com mais de 365. */
  async apagarAntigas(): Promise<{ apagadas: number }> {
    const agora = this.relogio.agora().getTime();
    const r = await this.banco
      .db()
      .deleteFrom('notificacoes')
      .where((eb) =>
        eb.or([
          eb.and([eb('lida', '=', true), eb('criado_em', '<', new Date(agora - DIAS_DAS_LIDAS * DIA))]),
          eb('criado_em', '<', new Date(agora - DIAS_DAS_NAO_LIDAS * DIA)),
        ]),
      )
      .executeTakeFirst();
    return { apagadas: Number(r.numDeletedRows) };
  }
}
