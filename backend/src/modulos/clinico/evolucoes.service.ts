import { HttpStatus, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Calendario } from '../../infra/datas/calendario.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { cortarNoTeto, LINHAS_PARA_O_TETO } from '../../infra/listas/teto.js';
import { naVersao, versao, versaoDesatualizada } from '../../infra/versao/versao.js';
import {
  camposAlterados,
  doFisioAtual,
  exigirFichaViva,
  exigirPaciente,
  exigirSessaoDoPaciente,
  exigirTratamentoDoPaciente,
  fichaDoFisio,
  naoEncontrado,
} from './comum.js';
import type { AlteracaoDaEvolucaoDto, FiltroDeEvolucoesDto, NovaEvolucaoDto } from './dto.js';
import { LeituraDoProntuario } from './prontuario.js';

/** A evolução (SOAP) como o antigo devolvia (L1 §3.15), mais `criado_por` (o autor) e `versao` */
export interface EvolucaoNaSaida {
  id: string;
  clinica_id: string;
  paciente_id: string;
  tratamento_id: string | null;
  /** A sessão da agenda (na tabela, agendamento_id) */
  sessao_id: string | null;
  fisio_id: string | null;
  data: string;
  s: string | null;
  o: string | null;
  a: string | null;
  p: string | null;
  eva: number | null;
  criado_em: Date;
  criado_por: string;
  versao: string;
}

function soDoAutor(): ErroDeNegocio {
  return new ErroDeNegocio(
    'SEM_PERMISSAO',
    'Só quem escreveu a evolução (ou o gestor) pode alterá-la ou excluí-la.',
    HttpStatus.FORBIDDEN,
  );
}

/**
 * As evoluções (docs/desenho.md, 4, P3, rotas 15–18): o gestor e o fisio
 * (dos pacientes dele). A recepção e a impersonação não chegam aqui (o
 * decorador e as políticas restritivas). A leitura é auditada; a evolução só
 * é alterada ou excluída pelo autor ou pelo gestor; a exclusão é lógica, e
 * cada alteração guarda a versão anterior.
 */
@Injectable()
export class EvolucoesService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly leitura: LeituraDoProntuario,
    private readonly calendario: Calendario,
  ) {}

  async listar(filtro: FiltroDeEvolucoesDto, resposta: Response): Promise<EvolucaoNaSaida[]> {
    let consulta = this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria());
    for (const coluna of ['paciente_id', 'tratamento_id', 'fisio_id', 'data', 'eva', 's', 'o', 'a', 'p'] as const) {
      const valor = filtro[coluna];
      if (valor !== undefined && valor !== null) consulta = consulta.where(`e.${coluna}`, '=', valor);
    }
    if (filtro.sessao_id) consulta = consulta.where('e.agendamento_id', '=', filtro.sessao_id);
    const linhas = await consulta
      .orderBy('e.data', 'desc')
      .orderBy('e.criado_em', 'desc')
      .orderBy('e.id')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    await this.leitura.registrar('evolucoes', filtro.paciente_id);
    return cortarNoTeto(linhas, resposta);
  }

  async obter(id: string): Promise<EvolucaoNaSaida> {
    const linha = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .where('e.id', '=', id)
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Evolução');
    return linha;
  }

  async criar(dto: NovaEvolucaoDto): Promise<EvolucaoNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    await exigirPaciente(db, clinicaId, dto.paciente_id);
    if (dto.tratamento_id) await exigirTratamentoDoPaciente(db, clinicaId, dto.paciente_id, dto.tratamento_id);
    if (dto.sessao_id) await exigirSessaoDoPaciente(db, clinicaId, dto.paciente_id, dto.sessao_id);
    // Sem dizer, o profissional é a ficha de quem escreve
    const fisioId = dto.fisio_id ?? this.contexto.atual().fisioId ?? null;
    if (dto.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const criada = await db
      .insertInto('evolucoes')
      .values({
        clinica_id: clinicaId,
        paciente_id: dto.paciente_id,
        tratamento_id: dto.tratamento_id ?? null,
        agendamento_id: dto.sessao_id ?? null,
        fisio_id: fisioId,
        data: dto.data ?? this.calendario.hoje(),
        s: dto.s ?? null,
        o: dto.o ?? null,
        a: dto.a ?? null,
        p: dto.p ?? null,
        eva: dto.eva ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'evolucao.criar',
      recurso: 'evolucao',
      recursoId: criada.id,
      detalhes: { paciente_id: dto.paciente_id, tratamento_id: dto.tratamento_id ?? null },
    });
    return this.obter(criada.id);
  }

  async alterar(id: string, dto: AlteracaoDaEvolucaoDto, versaoLida?: string): Promise<EvolucaoNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.doAutor(id);
    if (dto.tratamento_id && dto.tratamento_id !== atual.tratamento_id) {
      await exigirTratamentoDoPaciente(db, clinicaId, atual.paciente_id, dto.tratamento_id);
    }
    if (dto.sessao_id && dto.sessao_id !== atual.sessao_id) {
      await exigirSessaoDoPaciente(db, clinicaId, atual.paciente_id, dto.sessao_id);
    }
    if (dto.fisio_id && dto.fisio_id !== atual.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const novo: Record<string, unknown> = {
      // Vai para o update como veio: o gatilho recusa outro paciente (422 PACIENTE_IMUTAVEL, R13)
      paciente_id: dto.paciente_id ?? undefined,
      tratamento_id: dto.tratamento_id,
      sessao_id: dto.sessao_id,
      fisio_id: dto.fisio_id,
      data: dto.data,
      s: dto.s,
      o: dto.o,
      a: dto.a,
      p: dto.p,
      eva: dto.eva,
    };
    const campos = camposAlterados(atual, novo);
    if (campos.length === 0) {
      if (versaoLida && versaoLida !== atual.versao) throw versaoDesatualizada();
      return atual;
    }
    let alteracao = db
      .updateTable('evolucoes')
      .set(Object.fromEntries(campos.map((campo) => [campo === 'sessao_id' ? 'agendamento_id' : campo, novo[campo]])))
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .where('excluido_em', 'is', null);
    if (versaoLida) alteracao = alteracao.where(naVersao(versaoLida));
    const gravada = await alteracao.returning('id').executeTakeFirst();
    if (!gravada) throw versaoLida ? versaoDesatualizada() : naoEncontrado('Evolução');
    await this.auditoria.registrar({
      acao: 'evolucao.alterar',
      recurso: 'evolucao',
      recursoId: id,
      detalhes: { paciente_id: atual.paciente_id, campos },
    });
    return this.obter(id);
  }

  /** Exclusão lógica (R9, decisão 12), com o motivo; a versão anterior vai para o histórico. */
  async excluir(id: string, motivo: string | null): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const atual = await this.doAutor(id);
    await this.banco
      .db()
      .updateTable('evolucoes')
      .set({
        excluido_em: sql<Date>`now()`,
        excluido_por: this.contexto.atual().usuarioId ?? null,
        motivo_exclusao: motivo,
      })
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .execute();
    await this.auditoria.registrar({
      acao: 'evolucao.excluir',
      recurso: 'evolucao',
      recursoId: id,
      detalhes: { paciente_id: atual.paciente_id, com_motivo: motivo !== null },
    });
    return { ok: true };
  }

  /** A evolução ao alcance; o fisio só mexe na que ele escreveu (o gestor, em qualquer uma). */
  private async doAutor(id: string): Promise<EvolucaoNaSaida> {
    const atual = await this.obter(id);
    const { usuarioId } = this.contexto.atual();
    if (fichaDoFisio(this.contexto.atual()) && atual.criado_por !== usuarioId) throw soDoAutor();
    return atual;
  }

  private consulta(db: Trx, clinicaId: string) {
    let consulta = db
      .selectFrom('evolucoes as e')
      .innerJoin('pacientes as pac', (j) =>
        j.onRef('pac.clinica_id', '=', 'e.clinica_id').onRef('pac.id', '=', 'e.paciente_id'),
      )
      .select([
        'e.id',
        'e.clinica_id',
        'e.paciente_id',
        'e.tratamento_id',
        'e.agendamento_id as sessao_id',
        'e.fisio_id',
        'e.data',
        'e.s',
        'e.o',
        'e.a',
        'e.p',
        'e.eva',
        'e.criado_em',
        'e.criado_por',
      ])
      .select(versao(sql.ref('e.atualizado_em')).as('versao'))
      .where('e.clinica_id', '=', clinicaId)
      .where('e.excluido_em', 'is', null)
      .where('pac.excluido_em', 'is', null);
    if (fichaDoFisio(this.contexto.atual())) {
      consulta = consulta.where(doFisioAtual(sql.ref('e.clinica_id'), sql.ref('e.paciente_id')));
    }
    return consulta;
  }
}
