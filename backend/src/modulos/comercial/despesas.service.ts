import { Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { cortarNoTeto, LINHAS_PARA_O_TETO } from '../../infra/listas/teto.js';
import { numeroComoAntes } from '../../infra/numeros/numeros.js';
import { naVersao, versao, versaoDesatualizada } from '../../infra/versao/versao.js';
import { exigirFichaViva } from '../clinico/comum.js';
import { camposAlterados, naoEncontrado } from './comum.js';
import type { AlteracaoDaDespesaDto, FiltroDeDespesasDto, NovaDespesaDto } from './dto.js';

/** A despesa como o antigo devolvia (`SELECT *`), mais `origem` e a `versao` */
export interface DespesaNaSaida {
  id: string;
  clinica_id: string;
  descricao: string;
  categoria: string;
  fisio_id: string | null;
  competencia: string | null;
  /** numeric em texto, como o `pg` do antigo */
  valor: string;
  vencimento: string | null;
  status: string;
  obs: string | null;
  criado_em: Date;
  /** Novo: manual ou comissao_gerada */
  origem: string;
  versao: string;
}

const FILTROS = ['descricao', 'categoria', 'fisio_id', 'competencia', 'valor', 'vencimento', 'status', 'obs'] as const;

/**
 * As contas a pagar (docs/desenho.md, 4, P4, rotas 20–23), da gestão e da
 * recepção. A despesa recorrente continua no navegador (um POST por mês,
 * L1 §4.6, item 20). A comissão gerada (origem `comissao_gerada`) é a mesma
 * despesa de sempre, que a tela edita e quita como as outras.
 */
@Injectable()
export class DespesasService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async listar(filtro: FiltroDeDespesasDto, resposta: Response): Promise<DespesaNaSaida[]> {
    let consulta = this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria());
    for (const coluna of FILTROS) {
      const valor = filtro[coluna];
      // O dinheiro chega em número e o numeric sai do banco em texto: compara como texto ("160" = 160.00)
      if (valor !== undefined && valor !== null) consulta = consulta.where(`d.${coluna}`, '=', String(valor));
    }
    const linhas = await consulta.orderBy('d.criado_em').orderBy('d.id').limit(LINHAS_PARA_O_TETO).execute();
    return cortarNoTeto(linhas, resposta).map(paraSaida);
  }

  async obter(id: string): Promise<DespesaNaSaida> {
    const linha = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .where('d.id', '=', id)
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Despesa não encontrada.');
    return paraSaida(linha);
  }

  async criar(dto: NovaDespesaDto): Promise<DespesaNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    if (dto.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const criada = await db
      .insertInto('despesas')
      .values({
        clinica_id: clinicaId,
        descricao: dto.descricao,
        categoria: dto.categoria ?? 'operacional',
        fisio_id: dto.fisio_id ?? null,
        competencia: dto.competencia ?? null,
        valor: dto.valor,
        vencimento: dto.vencimento ?? null,
        status: dto.status ?? 'aberto',
        obs: dto.obs ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'despesa.criar',
      recurso: 'despesa',
      recursoId: criada.id,
      detalhes: { categoria: dto.categoria ?? 'operacional', fisio_id: dto.fisio_id ?? null },
    });
    return this.obter(criada.id);
  }

  async alterar(id: string, dto: AlteracaoDaDespesaDto, versaoLida?: string): Promise<DespesaNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.consulta(db, clinicaId).where('d.id', '=', id).executeTakeFirst();
    if (!atual) throw naoEncontrado('Despesa não encontrada.');
    if (dto.fisio_id && dto.fisio_id !== atual.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const novo = {
      descricao: dto.descricao,
      categoria: dto.categoria,
      fisio_id: dto.fisio_id,
      competencia: dto.competencia,
      valor: dto.valor,
      vencimento: dto.vencimento,
      status: dto.status,
      obs: dto.obs,
    };
    const campos = camposAlterados(atual, novo);
    if (campos.length === 0) {
      if (versaoLida && versaoLida !== atual.versao) throw versaoDesatualizada();
      return paraSaida(atual);
    }
    let alteracao = db
      .updateTable('despesas')
      .set(Object.fromEntries(campos.map((campo) => [campo, novo[campo as keyof typeof novo]])))
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id);
    if (versaoLida) alteracao = alteracao.where(naVersao(versaoLida));
    const gravado = await alteracao.returning('id').executeTakeFirst();
    if (!gravado) throw versaoLida ? versaoDesatualizada() : naoEncontrado('Despesa não encontrada.');
    await this.auditoria.registrar({
      acao: 'despesa.alterar',
      recurso: 'despesa',
      recursoId: id,
      detalhes: { campos, ...(novo.status !== undefined ? { status: novo.status } : {}) },
    });
    return this.obter(id);
  }

  async excluir(id: string): Promise<{ ok: true }> {
    const apagada = await this.banco
      .db()
      .deleteFrom('despesas')
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('id', '=', id)
      .returning(['id', 'categoria', 'origem', 'valor'])
      .executeTakeFirst();
    if (!apagada) throw naoEncontrado('Despesa não encontrada.');
    await this.auditoria.registrar({
      acao: 'despesa.excluir',
      recurso: 'despesa',
      recursoId: id,
      detalhes: { categoria: apagada.categoria, origem: apagada.origem, valor: apagada.valor },
    });
    return { ok: true };
  }

  private consulta(db: Trx, clinicaId: string) {
    return db
      .selectFrom('despesas as d')
      .select([
        'd.id',
        'd.clinica_id',
        'd.descricao',
        'd.categoria',
        'd.fisio_id',
        'd.competencia',
        'd.valor',
        'd.vencimento',
        'd.status',
        'd.obs',
        'd.criado_em',
        'd.origem',
      ])
      .select(versao(sql.ref('d.atualizado_em')).as('versao'))
      .where('d.clinica_id', '=', clinicaId);
  }
}

function paraSaida(d: DespesaNaSaida): DespesaNaSaida {
  return { ...d, valor: numeroComoAntes(d.valor) ?? '0' };
}
