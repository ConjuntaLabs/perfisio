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
import { camposAlterados, naoEncontrado } from './comum.js';
import type { AlteracaoDoConvenioDto, NovoConvenioDto } from './dto.js';

/** O convênio como o antigo devolvia (`SELECT *`), mais a `versao` */
export interface ConvenioNaSaida {
  id: string;
  clinica_id: string;
  nome: string;
  /** numeric em texto, como o `pg` do antigo */
  valor_sessao: string;
  ativo: boolean;
  criado_em: Date;
  versao: string;
}

/**
 * Os convênios (docs/desenho.md, 4, P4, rotas 16–19), da gestão e da
 * recepção. O nome é único na clínica (409 CONVENIO_EM_USO). O paciente
 * guarda o convênio pelo nome livre (como hoje): nenhum cálculo usa a
 * tabela, que é a lista da tela.
 */
@Injectable()
export class ConveniosService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async listar(resposta: Response): Promise<ConvenioNaSaida[]> {
    const linhas = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .orderBy('c.criado_em')
      .orderBy('c.id')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    return cortarNoTeto(linhas, resposta).map(paraSaida);
  }

  async obter(id: string): Promise<ConvenioNaSaida> {
    const linha = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .where('c.id', '=', id)
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Convênio não encontrado.');
    return paraSaida(linha);
  }

  async criar(dto: NovoConvenioDto): Promise<ConvenioNaSaida> {
    const criado = await this.banco
      .db()
      .insertInto('convenios')
      .values({
        clinica_id: this.contexto.clinicaObrigatoria(),
        nome: dto.nome,
        valor_sessao: dto.valor_sessao ?? 0,
        ativo: dto.ativo ?? true,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({ acao: 'convenio.criar', recurso: 'convenio', recursoId: criado.id });
    return this.obter(criado.id);
  }

  async alterar(id: string, dto: AlteracaoDoConvenioDto, versaoLida?: string): Promise<ConvenioNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.consulta(db, clinicaId).where('c.id', '=', id).executeTakeFirst();
    if (!atual) throw naoEncontrado('Convênio não encontrado.');
    const novo = { nome: dto.nome, valor_sessao: dto.valor_sessao, ativo: dto.ativo };
    const campos = camposAlterados(atual, novo);
    if (campos.length === 0) {
      if (versaoLida && versaoLida !== atual.versao) throw versaoDesatualizada();
      return paraSaida(atual);
    }
    let alteracao = db
      .updateTable('convenios')
      .set(Object.fromEntries(campos.map((campo) => [campo, novo[campo as keyof typeof novo]])))
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id);
    if (versaoLida) alteracao = alteracao.where(naVersao(versaoLida));
    const gravado = await alteracao.returning('id').executeTakeFirst();
    if (!gravado) throw versaoLida ? versaoDesatualizada() : naoEncontrado('Convênio não encontrado.');
    await this.auditoria.registrar({
      acao: 'convenio.alterar',
      recurso: 'convenio',
      recursoId: id,
      detalhes: { campos },
    });
    return this.obter(id);
  }

  async excluir(id: string): Promise<{ ok: true }> {
    const apagado = await this.banco
      .db()
      .deleteFrom('convenios')
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst();
    if (!apagado) throw naoEncontrado('Convênio não encontrado.');
    await this.auditoria.registrar({ acao: 'convenio.excluir', recurso: 'convenio', recursoId: id });
    return { ok: true };
  }

  private consulta(db: Trx, clinicaId: string) {
    return db
      .selectFrom('convenios as c')
      .select(['c.id', 'c.clinica_id', 'c.nome', 'c.valor_sessao', 'c.ativo', 'c.criado_em'])
      .select(versao(sql.ref('c.atualizado_em')).as('versao'))
      .where('c.clinica_id', '=', clinicaId);
  }
}

function paraSaida(c: ConvenioNaSaida): ConvenioNaSaida {
  return { ...c, valor_sessao: numeroComoAntes(c.valor_sessao) ?? '0' };
}
