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
import { camposAlterados, naoEncontrado, referenciaInvalida } from './comum.js';
import type { AlteracaoDoPagamentoDto, FiltroDePagamentosDto, NovoPagamentoDto } from './dto.js';

/** A cobrança como o antigo devolvia (`SELECT *`), mais `pacote_id` e a `versao` */
export interface PagamentoNaSaida {
  id: string;
  clinica_id: string;
  paciente_id: string | null;
  descricao: string | null;
  forma: string | null;
  vencimento: string | null;
  /** numeric em texto, como o `pg` do antigo */
  valor: string;
  status: string;
  criado_em: Date;
  pacote_id: string | null;
  versao: string;
}

const FILTROS = ['paciente_id', 'descricao', 'forma', 'vencimento', 'valor', 'status'] as const;

/**
 * As contas a receber (docs/desenho.md, 4, P4, rotas 12–15), da gestão e da
 * recepção. A venda de pacote pode ser atômica (novo): com `pacote_id` e
 * `creditar`, a cobrança, as sessões no saldo do paciente e o pacote dele
 * vão na mesma transação (R15). O front de hoje ainda faz em dois passos.
 */
@Injectable()
export class PagamentosService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async listar(filtro: FiltroDePagamentosDto, resposta: Response): Promise<PagamentoNaSaida[]> {
    let consulta = this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria());
    for (const coluna of FILTROS) {
      const valor = filtro[coluna];
      // O dinheiro chega em número e o numeric sai do banco em texto: compara como texto ("160" = 160.00)
      if (valor !== undefined && valor !== null) consulta = consulta.where(`g.${coluna}`, '=', String(valor));
    }
    // A ordem do antigo (ORDER.pagamentos, S:3718)
    const linhas = await consulta
      .orderBy(sql`g.vencimento nulls last`)
      .orderBy('g.criado_em', 'desc')
      .orderBy('g.id', 'desc')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    return cortarNoTeto(linhas, resposta).map(paraSaida);
  }

  async obter(id: string): Promise<PagamentoNaSaida> {
    const linha = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .where('g.id', '=', id)
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Cobrança não encontrada.');
    return paraSaida(linha);
  }

  async criar(dto: NovoPagamentoDto): Promise<PagamentoNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    if (dto.paciente_id) await this.exigirPaciente(db, clinicaId, dto.paciente_id);
    const pacote = dto.pacote_id ? await this.pacote(db, clinicaId, dto.pacote_id) : undefined;
    if (dto.creditar && (!pacote || !dto.paciente_id)) {
      throw referenciaInvalida('creditar', 'Para creditar as sessões, escolha o paciente e o pacote.');
    }
    const criado = await db
      .insertInto('pagamentos')
      .values({
        clinica_id: clinicaId,
        paciente_id: dto.paciente_id ?? null,
        descricao: dto.descricao ?? null,
        forma: dto.forma ?? null,
        vencimento: dto.vencimento ?? null,
        valor: dto.valor,
        status: dto.status ?? 'aberto',
        pacote_id: pacote?.id ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    // A venda do pacote: as sessões no saldo e o pacote no paciente, na mesma transação
    if (dto.creditar && pacote && dto.paciente_id) {
      await db
        .updateTable('pacientes')
        .set({ pacote_id: pacote.id, sessoes_total: sql<number>`sessoes_total + ${pacote.sessoes}` })
        .where('clinica_id', '=', clinicaId)
        .where('id', '=', dto.paciente_id)
        .where('excluido_em', 'is', null)
        .execute();
    }
    await this.auditoria.registrar({
      acao: 'pagamento.criar',
      recurso: 'pagamento',
      recursoId: criado.id,
      detalhes: {
        paciente_id: dto.paciente_id ?? null,
        pacote_id: pacote?.id ?? null,
        status: dto.status ?? 'aberto',
        sessoes_creditadas: dto.creditar && pacote ? pacote.sessoes : 0,
      },
    });
    return this.obter(criado.id);
  }

  async alterar(id: string, dto: AlteracaoDoPagamentoDto, versaoLida?: string): Promise<PagamentoNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.consulta(db, clinicaId).where('g.id', '=', id).executeTakeFirst();
    if (!atual) throw naoEncontrado('Cobrança não encontrada.');
    if (dto.paciente_id && dto.paciente_id !== atual.paciente_id) {
      await this.exigirPaciente(db, clinicaId, dto.paciente_id);
    }
    if (dto.pacote_id && dto.pacote_id !== atual.pacote_id) await this.pacote(db, clinicaId, dto.pacote_id);
    const novo = {
      paciente_id: dto.paciente_id,
      descricao: dto.descricao,
      forma: dto.forma,
      vencimento: dto.vencimento,
      valor: dto.valor,
      status: dto.status,
      pacote_id: dto.pacote_id,
    };
    const campos = camposAlterados(atual, novo);
    if (campos.length === 0) {
      if (versaoLida && versaoLida !== atual.versao) throw versaoDesatualizada();
      return paraSaida(atual);
    }
    let alteracao = db
      .updateTable('pagamentos')
      .set(Object.fromEntries(campos.map((campo) => [campo, novo[campo as keyof typeof novo]])))
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id);
    if (versaoLida) alteracao = alteracao.where(naVersao(versaoLida));
    const gravado = await alteracao.returning('id').executeTakeFirst();
    if (!gravado) throw versaoLida ? versaoDesatualizada() : naoEncontrado('Cobrança não encontrada.');
    await this.auditoria.registrar({
      acao: 'pagamento.alterar',
      recurso: 'pagamento',
      recursoId: id,
      detalhes: { campos, ...(novo.status !== undefined ? { status: novo.status } : {}) },
    });
    return this.obter(id);
  }

  /** Apaga a cobrança (as sessões já creditadas ficam no saldo: o ajuste é no paciente) */
  async excluir(id: string): Promise<{ ok: true }> {
    const apagado = await this.banco
      .db()
      .deleteFrom('pagamentos')
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('id', '=', id)
      .returning(['id', 'paciente_id', 'valor', 'status'])
      .executeTakeFirst();
    if (!apagado) throw naoEncontrado('Cobrança não encontrada.');
    await this.auditoria.registrar({
      acao: 'pagamento.excluir',
      recurso: 'pagamento',
      recursoId: id,
      detalhes: { paciente_id: apagado.paciente_id, valor: apagado.valor, status: apagado.status },
    });
    return { ok: true };
  }

  private consulta(db: Trx, clinicaId: string) {
    return db
      .selectFrom('pagamentos as g')
      .select([
        'g.id',
        'g.clinica_id',
        'g.paciente_id',
        'g.descricao',
        'g.forma',
        'g.vencimento',
        'g.valor',
        'g.status',
        'g.criado_em',
        'g.pacote_id',
      ])
      .select(versao(sql.ref('g.atualizado_em')).as('versao'))
      .where('g.clinica_id', '=', clinicaId);
  }

  /** O paciente vivo da clínica; senão 404 */
  private async exigirPaciente(db: Trx, clinicaId: string, pacienteId: string): Promise<void> {
    const paciente = await db
      .selectFrom('pacientes')
      .select('id')
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', pacienteId)
      .where('excluido_em', 'is', null)
      .executeTakeFirst();
    if (!paciente) throw naoEncontrado('Paciente não encontrado.');
  }

  /** O pacote da clínica; senão 422 no campo */
  private async pacote(db: Trx, clinicaId: string, pacoteId: string): Promise<{ id: string; sessoes: number }> {
    const pacote = await db
      .selectFrom('pacotes')
      .select(['id', 'sessoes'])
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', pacoteId)
      .executeTakeFirst();
    if (!pacote) throw referenciaInvalida('pacote_id', 'Esse pacote não existe nesta clínica.');
    return pacote;
  }
}

function paraSaida(g: PagamentoNaSaida): PagamentoNaSaida {
  return { ...g, valor: numeroComoAntes(g.valor) ?? '0' };
}
