import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { cortarNoTeto, LINHAS_PARA_O_TETO } from '../../infra/listas/teto.js';
import type { NovaCampanhaDto } from './dto.js';

/** A campanha como o antigo devolvia (`SELECT *` de campanhas, S:2112) */
export interface CampanhaNaSaida {
  id: string;
  clinica_id: string;
  assunto: string;
  corpo: string;
  filtro: string;
  total: number;
  enviados: number;
  falhas: number;
  /** 'enviando' enquanto a fila manda; 'enviada' quando ela esvazia */
  status: string;
  criado_em: Date;
}

const COLUNAS = [
  'id',
  'clinica_id',
  'assunto',
  'corpo',
  'filtro',
  'total',
  'enviados',
  'falhas',
  'status',
  'criado_em',
] as const;

const DIA = 24 * HORA;

function semDestinatario(): ErroDeNegocio {
  return new ErroDeNegocio(
    'SEM_DESTINATARIO',
    'Nenhum paciente com e-mail cadastrado nesse filtro',
    HttpStatus.BAD_REQUEST,
    'filtro',
  );
}

/**
 * As campanhas de e-mail da clínica (docs/desenho.md, 4, P4, rotas 26–28),
 * da gestão e da recepção. Enviar põe a campanha na fila e responde na hora
 * com `status: 'enviando'` (R27): a rotina `campanhas` manda em lotes
 * (EnvioDeCampanhas). Os pacientes que pediram descadastro ficam de fora
 * (R18). Cada clínica põe até CAMPANHAS_POR_DIA campanhas na fila por dia.
 */
@Injectable()
export class CampanhasService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly limitador: Limitador,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** GET /api/marketing/status: o SMTP existe em todo ambiente (o Mailpit fora da produção) */
  status(): { smtp: true; from: string } {
    return { smtp: true, from: this.config.EMAIL_REMETENTE };
  }

  async listar(resposta: Response): Promise<CampanhaNaSaida[]> {
    const linhas = await this.banco
      .db()
      .selectFrom('campanhas')
      .select(COLUNAS)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .orderBy('criado_em', 'desc')
      .orderBy('id', 'desc')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    return cortarNoTeto(linhas, resposta);
  }

  /**
   * POST /api/campanhas/enviar: a campanha e um envio por e-mail de paciente
   * vivo do filtro, fora os descadastrados; dois pacientes com o mesmo
   * e-mail recebem uma vez. Sem destinatário, 400 (= antigo) e a cota não
   * conta. A campanha e a fila nascem num comando só: o `total` é o que
   * entrou na fila.
   */
  async enviar(dto: NovaCampanhaDto): Promise<CampanhaNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const filtro = dto.filtro ?? 'todos';
    const status = filtro === 'todos' ? null : filtro;

    const { quantos } = await db
      .selectFrom('pacientes as p')
      .select(sql<number>`count(distinct p.email)::int`.as('quantos'))
      .where('p.clinica_id', '=', clinicaId)
      .where('p.excluido_em', 'is', null)
      .where('p.email', 'is not', null)
      .$if(status !== null, (q) => q.where('p.status', '=', status as string))
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('descadastros as d')
              .select('d.email')
              .whereRef('d.clinica_id', '=', 'p.clinica_id')
              .whereRef('d.email', '=', 'p.email'),
          ),
        ),
      )
      .executeTakeFirstOrThrow();
    if (quantos === 0) throw semDestinatario();

    const cota = await this.limitador.registrar(`campanhas:clinica:${clinicaId}`, {
      limite: this.config.CAMPANHAS_POR_DIA,
      janelaMs: DIA,
    });
    if (!cota.permitido) throw erroDeLimite(cota);

    const criada = await sql<CampanhaNaSaida>`
      with destinos as (
        select distinct on (p.email) p.id, p.email
          from pacientes p
         where p.clinica_id = ${clinicaId}::uuid
           and p.excluido_em is null
           and p.email is not null
           and (${status}::text is null or p.status = ${status}::text)
           and not exists (select 1 from descadastros d where d.clinica_id = p.clinica_id and d.email = p.email)
         order by p.email, p.criado_em, p.id
      ),
      campanha as (
        insert into campanhas (clinica_id, assunto, corpo, filtro, total, status)
        select ${clinicaId}::uuid, ${dto.assunto}::text, ${dto.corpo}::text, ${filtro}::text,
               (select count(*)::int from destinos), 'enviando'
        returning id, clinica_id, assunto, corpo, filtro, total, enviados, falhas, status, criado_em
      ),
      -- o comando com dado no WITH roda inteiro, lido ou não pela consulta de fora
      fila as (
        insert into campanha_envios (clinica_id, campanha_id, paciente_id, email)
        select ${clinicaId}::uuid, campanha.id, destinos.id, destinos.email from destinos, campanha
      )
      select * from campanha`.execute(db);
    const campanha = criada.rows[0];
    if (!campanha) throw new Error('A campanha não foi gravada');
    await this.auditoria.registrar({
      acao: 'campanha.criar',
      recurso: 'campanha',
      recursoId: campanha.id,
      detalhes: { filtro, total: campanha.total },
    });
    return campanha;
  }
}
