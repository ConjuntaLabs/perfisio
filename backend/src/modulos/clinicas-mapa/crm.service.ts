import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { CodigosPublicos } from '../../infra/codigos/codigos.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { padraoDeBusca } from '../../infra/listas/busca.js';
import { momentoSP } from '../apresentacoes/agenda.js';
import { COLUNAS_DA_FICHA, fichaNaoEncontrada, fichaNaSaida } from './clinicas-mapa.service.js';
import { STATUS_DO_MAPA, type AlteracaoDoFunilDto, type FiltroDoAdminDto, type FiltroDoCrmDto } from './dto.js';

/** O admin lista até 500 fichas (100 por padrão); o CRM, os 400 cards mais recentes; a agenda, 60 conversas (= `main`) */
const LIMITE_DO_ADMIN = 500;
const PADRAO_DO_ADMIN = 100;
const CARDS_DO_CRM = 400;
const CONVERSAS_NA_AGENDA = 60;

/** O pedido de claim mais novo de cada ficha (quem pediu por último), para o admin e o CRM */
/** As colunas da ficha (COLUNAS_DA_FICHA) no SQL cru */
const COLUNAS_SQL = sql.join(COLUNAS_DA_FICHA.map((c) => sql.ref(c)));

const ULTIMO_CLAIM = sql`(
  select k.codigo_cifrado, k.nome, k.email::text as email, k.telefone, k.cargo, k.obs, k.criado_em
    from clinicas_mapa_claims k
   where k.clinica_mapa_id = m.id
   order by k.criado_em desc, k.id
   limit 1
)`;

type LinhaDaFichaNoSql = Parameters<typeof fichaNaSaida>[0];

interface LinhaDoAdmin extends LinhaDaFichaNoSql {
  codigo_cifrado: string | null;
  claim_nome: string | null;
  claim_email: string | null;
  claim_telefone: string | null;
  claim_cargo: string | null;
  claim_obs: string | null;
  claim_em: Date | null;
  clinica_nome: string | null;
}

interface LinhaDoCrm extends LinhaDaFichaNoSql {
  funil: string;
  obs: string | null;
  atualizado_em: Date;
  responsavel_id: string | null;
  claim_nome: string | null;
  claim_email: string | null;
  claim_telefone: string | null;
  claim_cargo: string | null;
  claim_em: Date | null;
  responsavel_nome: string | null;
  clinica_nome: string | null;
  demo_codigo: string | null;
  demo_data: string | null;
  demo_hora: string | null;
  demo_status: string | null;
  demo_apresentador: string | null;
}

/**
 * O diretório no painel do superadmin (o `main` do antigo, 3e19717 e
 * e35e05a), só da plataforma: a lista das fichas com o pedido de claim mais
 * novo (o código decifrado, para mandar a quem pediu), a situação mudada à
 * mão (ocultar, mostrar), e o CRM do comercial: o funil de cinco colunas, a
 * agenda das conversas e as feitas. Toda mudança fica na auditoria.
 */
@Injectable()
export class CrmService {
  constructor(
    private readonly banco: BancoService,
    private readonly auditoria: AuditoriaService,
    private readonly codigos: CodigosPublicos,
    private readonly relogio: Relogio,
  ) {}

  /** GET /api/admin/clinicas-mapa (= `main`): as pendentes primeiro, depois o pedido mais novo */
  async fichas(filtro: FiltroDoAdminDto) {
    const db = this.banco.db();
    const limite = Math.min(Number.parseInt(filtro.limite ?? '', 10) || PADRAO_DO_ADMIN, LIMITE_DO_ADMIN);
    const status =
      filtro.status && (STATUS_DO_MAPA as readonly string[]).includes(filtro.status) ? filtro.status : null;
    const padrao = filtro.q ? padraoDeBusca(filtro.q) : null;
    const { rows: lista } = await sql<LinhaDoAdmin>`
      select ${COLUNAS_SQL}, k.codigo_cifrado, k.nome as claim_nome, k.email as claim_email,
             k.telefone as claim_telefone, k.cargo as claim_cargo, k.obs as claim_obs, k.criado_em as claim_em,
             c.nome as clinica_nome
        from clinicas_mapa m
        left join clinicas c on c.id = m.clinica_id
        left join lateral ${ULTIMO_CLAIM} k on true
       where (${status}::text is null or m.status = ${status})
         and (${padrao}::text is null or m.nome ilike ${padrao} or m.cidade ilike ${padrao} or k.email ilike ${padrao})
       order by (m.status = 'claim_pendente') desc, k.criado_em desc nulls last, m.nome, m.id
       limit ${limite}`.execute(db);
    const numeros = await db
      .selectFrom('clinicas_mapa')
      .select((eb) => ['status', eb.fn.countAll<string>().as('n')])
      .groupBy('status')
      .orderBy('status')
      .execute();
    const porUf = await db
      .selectFrom('clinicas_mapa')
      .select((eb) => ['uf', eb.fn.countAll<string>().as('n')])
      .where('uf', 'is not', null)
      .groupBy('uf')
      .orderBy('n', 'desc')
      .orderBy('uf')
      .limit(10)
      .execute();
    return {
      clinicas: lista.map((m) => ({
        ...fichaNaSaida(m),
        claim_codigo: m.codigo_cifrado ? this.codigos.decifrar(m.codigo_cifrado) : null,
        claim_nome: m.claim_nome,
        claim_email: m.claim_email,
        claim_telefone: m.claim_telefone,
        claim_cargo: m.claim_cargo,
        claim_obs: m.claim_obs,
        claim_em: m.claim_em,
        clinica_nome: m.clinica_nome,
      })),
      numeros: numeros.map((x) => ({ status: x.status, n: Number(x.n) })),
      por_uf: porUf.map((x) => ({ uf: x.uf as string, n: Number(x.n) })),
    };
  }

  /**
   * PUT /api/admin/clinicas-mapa/:id: ocultar, mostrar, voltar a pendente.
   * "Claimada" só o cadastro faz (com a clínica que nasceu); tirar a ficha de
   * "claimada" a desliga da clínica (o remédio de um claim indevido).
   */
  async mudarSituacao(id: string, status: string): Promise<{ id: string; status: string }> {
    const db = this.banco.db();
    const atual = await db
      .selectFrom('clinicas_mapa')
      .select(['id', 'status', 'clinica_id'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!atual) throw fichaNaoEncontrada();
    if (atual.status !== status) {
      await db
        .updateTable('clinicas_mapa')
        .set({ status, ...(atual.clinica_id ? { clinica_id: null } : {}) })
        .where('id', '=', id)
        .execute();
      await this.auditoria.registrar({
        acao: 'clinica_mapa.status',
        recurso: 'clinica_mapa',
        recursoId: id,
        detalhes: { de: atual.status, para: status, ...(atual.clinica_id ? { desligada_de: atual.clinica_id } : {}) },
      });
    }
    return { id, status };
  }

  /**
   * GET /api/admin/crm (= `main`): os cards do funil (sem os que nunca saíram
   * de "nova", a não ser com `tudo=1`), cada um com o pedido de claim e a
   * conversa mais recentes; a contagem por etapa, a agenda das conversas de
   * hoje em diante (no dia de São Paulo) e as feitas.
   */
  async crm(filtro: FiltroDoCrmDto) {
    const db = this.banco.db();
    const tudo = filtro.tudo === '1';
    const responsavel = filtro.responsavel ?? null;
    const padrao = filtro.q ? padraoDeBusca(filtro.q) : null;
    const { rows: cards } = await sql<LinhaDoCrm>`
      select ${COLUNAS_SQL}, coalesce(f.funil, 'nova') as funil, f.obs,
             coalesce(f.atualizado_em, m.atualizado_em) as atualizado_em, f.responsavel_id,
             k.nome as claim_nome, k.email as claim_email, k.telefone as claim_telefone, k.cargo as claim_cargo,
             k.criado_em as claim_em, a.nome as responsavel_nome, c.nome as clinica_nome,
             d.codigo as demo_codigo, to_char(d.data, 'YYYY-MM-DD') as demo_data, to_char(d.hora, 'HH24:MI') as demo_hora,
             d.status as demo_status, da.nome as demo_apresentador
        from clinicas_mapa m
        left join clinicas_mapa_funil f on f.clinica_mapa_id = m.id
        left join apresentadores a on a.id = f.responsavel_id
        left join clinicas c on c.id = m.clinica_id
        left join lateral ${ULTIMO_CLAIM} k on true
        left join lateral (
          select x.codigo, x.data, x.hora, x.status, x.apresentador_id
            from demos x
           where x.clinica_mapa_id = m.id
           order by (x.status = 'cancelada'), x.data desc, x.hora desc
           limit 1
        ) d on true
        left join apresentadores da on da.id = d.apresentador_id
       where (${tudo} or coalesce(f.funil, 'nova') <> 'nova')
         and (${responsavel}::uuid is null or f.responsavel_id = ${responsavel}::uuid)
         and (${padrao}::text is null or m.nome ilike ${padrao} or m.cidade ilike ${padrao} or k.nome ilike ${padrao})
       order by coalesce(f.atualizado_em, m.atualizado_em) desc, m.id
       limit ${CARDS_DO_CRM}`.execute(db);

    const fora = await db
      .selectFrom('clinicas_mapa_funil')
      .select((eb) => ['funil', eb.fn.countAll<string>().as('n')])
      .where('funil', '<>', 'nova')
      .groupBy('funil')
      .execute();
    const { total } = await db
      .selectFrom('clinicas_mapa')
      .select((eb) => eb.fn.countAll<string>().as('total'))
      .executeTakeFirstOrThrow();
    const andaram = fora.reduce((s, x) => s + Number(x.n), 0);
    const porEtapa = [
      { funil: 'nova', n: Number(total) - andaram },
      ...fora.map((x) => ({ funil: x.funil, n: Number(x.n) })),
    ].filter((x) => x.n > 0);

    const hoje = momentoSP(this.relogio.agora()).data;
    const agenda = await db
      .selectFrom('demos as d')
      .leftJoin('apresentadores as a', 'a.id', 'd.apresentador_id')
      .leftJoin('clinicas_mapa as m', 'm.id', 'd.clinica_mapa_id')
      .select([
        'd.codigo',
        sql<string>`to_char(d.data, 'YYYY-MM-DD')`.as('data'),
        sql<string>`to_char(d.hora, 'HH24:MI')`.as('hora'),
        'd.nome',
        'd.email',
        'd.whatsapp',
        'd.status',
        'a.nome as apresentador',
        'm.nome as clinica_nome',
        'm.cidade',
        'm.slug',
      ])
      .where('d.status', 'in', ['marcada', 'confirmada'])
      .where('d.data', '>=', hoje)
      .orderBy('d.data')
      .orderBy('d.hora')
      .limit(CONVERSAS_NA_AGENDA)
      .execute();
    const feitas = await db
      .selectFrom('demos')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('status', '=', 'feita')
      .executeTakeFirstOrThrow();

    return {
      cards: cards.map((m) => ({
        ...fichaNaSaida(m),
        funil: m.funil,
        obs: m.obs,
        atualizado_em: m.atualizado_em,
        responsavel_id: m.responsavel_id,
        claim_nome: m.claim_nome,
        claim_email: m.claim_email,
        claim_telefone: m.claim_telefone,
        claim_cargo: m.claim_cargo,
        claim_em: m.claim_em,
        responsavel_nome: m.responsavel_nome,
        clinica_nome: m.clinica_nome,
        demo_codigo: m.demo_codigo,
        demo_data: m.demo_data,
        demo_hora: m.demo_hora,
        demo_status: m.demo_status,
        demo_apresentador: m.demo_apresentador,
      })),
      por_etapa: porEtapa,
      agenda,
      feitas: Number(feitas.n),
    };
  }

  /** PUT /api/admin/crm/:id (= `main`): a etapa, o responsável e a anotação; devolve `{id, funil}` */
  async mudarFunil(id: string, dto: AlteracaoDoFunilDto): Promise<{ id: string; funil: string }> {
    const db = this.banco.db();
    const ficha = await db.selectFrom('clinicas_mapa').select('id').where('id', '=', id).executeTakeFirst();
    if (!ficha) throw fichaNaoEncontrada();
    const mudancas = {
      ...(dto.funil !== undefined ? { funil: dto.funil } : {}),
      ...(dto.responsavel_id !== undefined ? { responsavel_id: dto.responsavel_id } : {}),
      ...(dto.obs !== undefined ? { obs: dto.obs } : {}),
    };
    const campos = Object.keys(mudancas);
    if (campos.length === 0) {
      throw new ErroDeNegocio('DADOS_INVALIDOS', 'Nada para alterar.', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const gravada = await db
      .insertInto('clinicas_mapa_funil')
      .values({ clinica_mapa_id: id, ...mudancas })
      .onConflict((oc) => oc.column('clinica_mapa_id').doUpdateSet(mudancas))
      .returning('funil')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'clinica_mapa.funil',
      recurso: 'clinica_mapa',
      recursoId: id,
      detalhes: { campos, ...(dto.funil !== undefined ? { funil: dto.funil } : {}) },
    });
    return { id, funil: gravada.funil };
  }
}
