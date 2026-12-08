import { Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Calendario } from '../../infra/datas/calendario.js';
import { cortarNoTeto, LINHAS_PARA_O_TETO } from '../../infra/listas/teto.js';
import { naVersao, versao, versaoDesatualizada } from '../../infra/versao/versao.js';
import {
  camposAlterados,
  doFisioAtual,
  exigirFichaViva,
  exigirPaciente,
  fichaDoFisio,
  naoEncontrado,
} from './comum.js';
import type { AlteracaoDoTratamentoDto, FiltroDeTratamentosDto, NovoTratamentoDto } from './dto.js';
import { avaliacaoLimpa, LeituraDoProntuario } from './prontuario.js';

/** O tratamento (a ocorrência) como o antigo devolvia (L1 §3.15), mais `versao` */
export interface TratamentoNaSaida {
  id: string;
  clinica_id: string;
  paciente_id: string;
  titulo: string;
  regiao: string | null;
  descricao: string | null;
  fisio_id: string | null;
  status: string;
  inicio: string;
  alta: string | null;
  /** A anamnese e a conduta: vazia para a recepção e para a impersonação (dado de saúde) */
  avaliacao: Record<string, unknown>;
  criado_em: Date;
  versao: string;
}

/**
 * Os tratamentos, as "ocorrências" do paciente (docs/desenho.md, 4, P3,
 * rotas 11–14). Todos leem (o fisio, só dos pacientes dele); a recepção e a
 * impersonação leem sem a `avaliacao`. Criar e alterar: o gestor e o fisio
 * (dos pacientes dele); excluir, só o gestor, e é lógico. Cada alteração
 * guarda a versão anterior (gatilho do banco).
 */
@Injectable()
export class TratamentosService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly leitura: LeituraDoProntuario,
    private readonly calendario: Calendario,
  ) {}

  async listar(filtro: FiltroDeTratamentosDto, resposta: Response): Promise<TratamentoNaSaida[]> {
    let consulta = this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria());
    for (const coluna of [
      'paciente_id',
      'titulo',
      'regiao',
      'descricao',
      'fisio_id',
      'status',
      'inicio',
      'alta',
    ] as const) {
      const valor = filtro[coluna];
      if (valor !== undefined && valor !== null) consulta = consulta.where(`t.${coluna}`, '=', valor);
    }
    const linhas = await consulta.orderBy('t.criado_em').orderBy('t.id').limit(LINHAS_PARA_O_TETO).execute();
    if (filtro.paciente_id) await this.leitura.registrar('tratamentos', filtro.paciente_id);
    return cortarNoTeto(linhas, resposta).map((l) => this.paraSaida(l));
  }

  async obter(id: string): Promise<TratamentoNaSaida> {
    const linha = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .where('t.id', '=', id)
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Tratamento');
    return this.paraSaida(linha);
  }

  async criar(dto: NovoTratamentoDto): Promise<TratamentoNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    await exigirPaciente(db, clinicaId, dto.paciente_id);
    if (dto.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const criado = await db
      .insertInto('tratamentos')
      .values({
        clinica_id: clinicaId,
        paciente_id: dto.paciente_id,
        titulo: dto.titulo.trim(),
        regiao: dto.regiao ?? null,
        descricao: dto.descricao ?? null,
        fisio_id: dto.fisio_id ?? null,
        status: dto.status ?? 'ativo',
        inicio: dto.inicio ?? this.calendario.hoje(),
        alta: dto.alta ?? null,
        avaliacao: JSON.stringify(avaliacaoLimpa(dto.avaliacao)),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'tratamento.criar',
      recurso: 'tratamento',
      recursoId: criado.id,
      detalhes: { paciente_id: dto.paciente_id },
    });
    return this.obter(criado.id);
  }

  async alterar(id: string, dto: AlteracaoDoTratamentoDto, versaoLida?: string): Promise<TratamentoNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.consulta(db, clinicaId).where('t.id', '=', id).executeTakeFirst();
    if (!atual) throw naoEncontrado('Tratamento');
    if (dto.fisio_id && dto.fisio_id !== atual.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const novo: Record<string, unknown> = {
      // Vai para o update como veio: o gatilho recusa outro paciente (422 PACIENTE_IMUTAVEL, R13)
      paciente_id: dto.paciente_id ?? undefined,
      titulo: dto.titulo?.trim(),
      regiao: dto.regiao,
      descricao: dto.descricao,
      fisio_id: dto.fisio_id,
      status: dto.status,
      inicio: dto.inicio,
      alta: dto.alta,
      avaliacao: dto.avaliacao === undefined ? undefined : avaliacaoLimpa(dto.avaliacao),
    };
    const campos = camposAlterados(atual, novo);
    if (campos.length === 0) {
      if (versaoLida && versaoLida !== atual.versao) throw versaoDesatualizada();
      return this.obter(id);
    }
    let alteracao = db
      .updateTable('tratamentos')
      .set(
        Object.fromEntries(
          campos.map((campo) => [campo, campo === 'avaliacao' ? JSON.stringify(novo.avaliacao) : novo[campo]]),
        ),
      )
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .where('excluido_em', 'is', null);
    if (versaoLida) alteracao = alteracao.where(naVersao(versaoLida));
    const gravado = await alteracao.returning('id').executeTakeFirst();
    if (!gravado) throw versaoLida ? versaoDesatualizada() : naoEncontrado('Tratamento');
    await this.auditoria.registrar({
      acao: 'tratamento.alterar',
      recurso: 'tratamento',
      recursoId: id,
      detalhes: { paciente_id: atual.paciente_id, campos },
    });
    return this.obter(id);
  }

  /** Exclusão lógica; a versão anterior vai para o histórico (gatilho). */
  async excluir(id: string): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const excluido = await this.banco
      .db()
      .updateTable('tratamentos')
      .set({ excluido_em: sql<Date>`now()`, excluido_por: this.contexto.atual().usuarioId ?? null })
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .where('excluido_em', 'is', null)
      .returning('paciente_id')
      .executeTakeFirst();
    if (!excluido) throw naoEncontrado('Tratamento');
    await this.auditoria.registrar({
      acao: 'tratamento.excluir',
      recurso: 'tratamento',
      recursoId: id,
      detalhes: { paciente_id: excluido.paciente_id },
    });
    return { ok: true };
  }

  private consulta(db: Trx, clinicaId: string) {
    let consulta = db
      .selectFrom('tratamentos as t')
      .innerJoin('pacientes as p', (j) =>
        j.onRef('p.clinica_id', '=', 't.clinica_id').onRef('p.id', '=', 't.paciente_id'),
      )
      .select([
        't.id',
        't.clinica_id',
        't.paciente_id',
        't.titulo',
        't.regiao',
        't.descricao',
        't.fisio_id',
        't.status',
        't.inicio',
        't.alta',
        't.avaliacao',
        't.criado_em',
      ])
      .select(versao(sql.ref('t.atualizado_em')).as('versao'))
      .where('t.clinica_id', '=', clinicaId)
      .where('t.excluido_em', 'is', null)
      // O tratamento do paciente excluído sai junto com ele
      .where('p.excluido_em', 'is', null);
    if (fichaDoFisio(this.contexto.atual())) {
      consulta = consulta.where(doFisioAtual(sql.ref('t.clinica_id'), sql.ref('t.paciente_id')));
    }
    return consulta;
  }

  private paraSaida(l: Omit<TratamentoNaSaida, 'avaliacao'> & { avaliacao: unknown }): TratamentoNaSaida {
    const { papel, impersonacao } = this.contexto.atual();
    const semConteudoClinico = papel === 'recepcao' || impersonacao === true;
    return {
      id: l.id,
      clinica_id: l.clinica_id,
      paciente_id: l.paciente_id,
      titulo: l.titulo,
      regiao: l.regiao,
      descricao: l.descricao,
      fisio_id: l.fisio_id,
      status: l.status,
      inicio: l.inicio,
      alta: l.alta,
      avaliacao: semConteudoClinico ? {} : ((l.avaliacao as Record<string, unknown> | null) ?? {}),
      criado_em: l.criado_em,
      versao: l.versao,
    };
  }
}
