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
import { camposAlterados, doFisioAtual, exigirFichaViva, fichaDoFisio, naoEncontrado } from './comum.js';
import type { AlteracaoDoPacienteDto, FiltroDePacientesDto, NovoPacienteDto } from './dto.js';
import { PacotesDoPaciente } from './pacotes-do-paciente.js';

/** O paciente como o antigo devolvia (`SELECT *`, L1 §3.15), mais `pacote_id` e `versao` */
export interface PacienteNaSaida {
  id: string;
  clinica_id: string;
  nome: string;
  nascimento: string | null;
  cpf: string | null;
  telefone: string | null;
  email: string | null;
  convenio: string;
  queixa: string | null;
  obs: string | null;
  fisio_id: string | null;
  status: string;
  /** O nome do pacote de `pacote_id` (R16: o pacote é guardado por id) */
  pacote_nome: string | null;
  sessoes_total: number;
  sessoes_feitas: number;
  /** A avaliação mora no tratamento (migrarTratamentos, L1 §1.4): sai vazia para o shape não mudar */
  avaliacao: Record<string, never>;
  criado_em: Date;
  conta_id: string | null;
  endereco: string | null;
  sexo: string | null;
  pacote_id: string | null;
  versao: string;
}

const COLUNAS = [
  'p.id',
  'p.clinica_id',
  'p.nome',
  'p.nascimento',
  'p.cpf',
  'p.telefone',
  'p.email',
  'p.convenio',
  'p.queixa',
  'p.obs',
  'p.fisio_id',
  'p.status',
  'p.pacote_id',
  'p.sessoes_total',
  'p.sessoes_feitas',
  'p.criado_em',
  'p.conta_id',
  'p.endereco',
  'p.sexo',
] as const;

type LinhaDoPaciente = Omit<PacienteNaSaida, 'pacote_nome' | 'avaliacao'>;

/** Os campos que o fisio não mexe: o responsável e o pacote (S:928–929; docs/desenho.md, 3.3) */
const SO_DA_GESTAO = ['fisio_id', 'pacote_nome', 'sessoes_total', 'sessoes_feitas'] as const;

function pacoteDesconhecido(): ErroDeNegocio {
  return new ErroDeNegocio(
    'PACOTE_DESCONHECIDO',
    'Esse pacote não existe nesta clínica.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    'pacote_nome',
  );
}

/**
 * Os pacientes (docs/desenho.md, 4, P3, rotas 1–4). O fisio só alcança os
 * dele (a ficha dele ou que já teve sessão com ele): pelo filtro daqui e pela
 * política restritiva do banco. Excluir é lógico, e nada do histórico some.
 */
@Injectable()
export class PacientesService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly pacotes: PacotesDoPaciente,
    private readonly calendario: Calendario,
  ) {}

  async listar(filtro: FiltroDePacientesDto, resposta: Response): Promise<PacienteNaSaida[]> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    let consulta = this.consulta(this.banco.db(), clinicaId);
    for (const coluna of [
      'nome',
      'nascimento',
      'cpf',
      'telefone',
      'email',
      'endereco',
      'sexo',
      'convenio',
      'queixa',
      'obs',
      'fisio_id',
      'status',
      'sessoes_total',
      'sessoes_feitas',
    ] as const) {
      const valor = filtro[coluna];
      if (valor !== undefined && valor !== null) consulta = consulta.where(`p.${coluna}`, '=', valor);
    }
    if (filtro.pacote_nome) {
      const pacoteId = await this.pacotes.idPeloNome(filtro.pacote_nome);
      if (!pacoteId) return [];
      consulta = consulta.where('p.pacote_id', '=', pacoteId);
    }
    const linhas = await consulta.orderBy('p.criado_em').orderBy('p.id').limit(LINHAS_PARA_O_TETO).execute();
    return this.paraSaida(cortarNoTeto(linhas, resposta));
  }

  async obter(id: string): Promise<PacienteNaSaida> {
    const linha = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .where('p.id', '=', id)
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Paciente');
    const [paciente] = await this.paraSaida([linha]);
    return paciente as PacienteNaSaida;
  }

  async criar(dto: NovoPacienteDto): Promise<PacienteNaSaida> {
    const contexto = this.contexto.atual();
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const fisio = fichaDoFisio(contexto);
    // O fisio cadastra sempre no nome dele, e sem mexer em pacote
    const dados = fisio ? { ...dto, fisio_id: fisio, pacote_nome: undefined, sessoes_total: undefined } : dto;
    if (!fisio && dados.fisio_id) await exigirFichaViva(db, clinicaId, dados.fisio_id);
    const pacoteId = dados.pacote_nome ? await this.idDoPacote(dados.pacote_nome) : null;

    const criado = await db
      .insertInto('pacientes')
      .values({
        clinica_id: clinicaId,
        nome: dados.nome,
        nascimento: dados.nascimento ?? null,
        cpf: dados.cpf ?? null,
        telefone: dados.telefone ?? null,
        email: dados.email ?? null,
        endereco: dados.endereco ?? null,
        sexo: dados.sexo ?? null,
        convenio: dados.convenio ?? 'Particular',
        queixa: dados.queixa ?? null,
        obs: dados.obs ?? null,
        fisio_id: dados.fisio_id ?? null,
        status: dados.status ?? 'avaliacao',
        pacote_id: pacoteId,
        sessoes_total: dados.sessoes_total ?? 0,
        sessoes_feitas: fisio ? 0 : (dados.sessoes_feitas ?? 0),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'paciente.criar',
      recurso: 'paciente',
      recursoId: criado.id,
      detalhes: { fisio_id: dados.fisio_id ?? null },
    });
    return this.obter(criado.id);
  }

  async alterar(id: string, dto: AlteracaoDoPacienteDto, versaoLida?: string): Promise<PacienteNaSaida> {
    const contexto = this.contexto.atual();
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.consulta(db, clinicaId).where('p.id', '=', id).executeTakeFirst();
    if (!atual) throw naoEncontrado('Paciente');

    const dados: AlteracaoDoPacienteDto = { ...dto };
    // O fisio corrige a ficha do paciente; não remaneja nem mexe no pacote
    if (fichaDoFisio(contexto)) for (const campo of SO_DA_GESTAO) delete dados[campo];
    if (dados.fisio_id && dados.fisio_id !== atual.fisio_id) await exigirFichaViva(db, clinicaId, dados.fisio_id);

    const novo: Partial<Record<keyof LinhaDoPaciente, unknown>> = {
      nome: dados.nome,
      nascimento: dados.nascimento,
      cpf: dados.cpf,
      telefone: dados.telefone,
      email: dados.email,
      endereco: dados.endereco,
      sexo: dados.sexo,
      convenio: dados.convenio === undefined ? undefined : (dados.convenio ?? 'Particular'),
      queixa: dados.queixa,
      obs: dados.obs,
      fisio_id: dados.fisio_id,
      status: dados.status,
      sessoes_total: dados.sessoes_total,
      sessoes_feitas: dados.sessoes_feitas,
    };
    if (dados.pacote_nome !== undefined) {
      novo.pacote_id = dados.pacote_nome ? await this.idDoPacote(dados.pacote_nome) : null;
    }
    const campos = camposAlterados(atual, novo);
    if (campos.length === 0) {
      if (versaoLida && versaoLida !== atual.versao) throw versaoDesatualizada();
      return this.obter(id);
    }
    let alteracao = db
      .updateTable('pacientes')
      .set(Object.fromEntries(campos.map((campo) => [campo, novo[campo as keyof LinhaDoPaciente]])))
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .where('excluido_em', 'is', null);
    if (versaoLida) alteracao = alteracao.where(naVersao(versaoLida));
    const gravado = await alteracao.returning('id').executeTakeFirst();
    if (!gravado) throw versaoLida ? versaoDesatualizada() : naoEncontrado('Paciente');
    await this.auditoria.registrar({
      acao: 'paciente.alterar',
      recurso: 'paciente',
      recursoId: id,
      detalhes: { campos },
    });
    return this.obter(id);
  }

  /**
   * Exclusão lógica (R9): o paciente some das listas, e o histórico
   * (sessões passadas, prontuário, anexos) fica. As sessões dele ainda por
   * vir saem da agenda junto, para não ocuparem o horário de ninguém.
   */
  async excluir(id: string): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const { usuarioId } = this.contexto.atual();
    const db = this.banco.db();
    const excluido = await db
      .updateTable('pacientes')
      .set({ excluido_em: sql<Date>`now()`, excluido_por: usuarioId ?? null })
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .where('excluido_em', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (!excluido) throw naoEncontrado('Paciente');
    const futuras = await db
      .updateTable('agendamentos')
      .set({ excluido_em: sql<Date>`now()`, excluido_por: usuarioId ?? null })
      .where('clinica_id', '=', clinicaId)
      .where('paciente_id', '=', id)
      .where('excluido_em', 'is', null)
      .where('status', '=', 'agendada')
      .where('data', '>=', this.calendario.hoje())
      .executeTakeFirst();
    await this.auditoria.registrar({
      acao: 'paciente.excluir',
      recurso: 'paciente',
      recursoId: id,
      detalhes: { sessoes_futuras_excluidas: Number(futuras.numUpdatedRows) },
    });
    return { ok: true };
  }

  private consulta(db: Trx, clinicaId: string) {
    let consulta = db
      .selectFrom('pacientes as p')
      .select(COLUNAS)
      .select(versao(sql.ref('p.atualizado_em')).as('versao'))
      .where('p.clinica_id', '=', clinicaId)
      .where('p.excluido_em', 'is', null);
    // O fisio: só os pacientes dele (a política restritiva é a segunda barreira)
    if (fichaDoFisio(this.contexto.atual())) {
      consulta = consulta.where(doFisioAtual(sql.ref('p.clinica_id'), sql.ref('p.id')));
    }
    return consulta;
  }

  private async idDoPacote(nome: string): Promise<string> {
    const id = await this.pacotes.idPeloNome(nome);
    if (!id) throw pacoteDesconhecido();
    return id;
  }

  private async paraSaida(linhas: LinhaDoPaciente[]): Promise<PacienteNaSaida[]> {
    const ids = [...new Set(linhas.map((l) => l.pacote_id).filter((id): id is string => id !== null))];
    const nomes = ids.length > 0 ? await this.pacotes.nomes(ids) : new Map<string, string>();
    return linhas.map((l) => ({
      id: l.id,
      clinica_id: l.clinica_id,
      nome: l.nome,
      nascimento: l.nascimento,
      cpf: l.cpf,
      telefone: l.telefone,
      email: l.email,
      convenio: l.convenio,
      queixa: l.queixa,
      obs: l.obs,
      fisio_id: l.fisio_id,
      status: l.status,
      pacote_nome: l.pacote_id ? (nomes.get(l.pacote_id) ?? null) : null,
      sessoes_total: l.sessoes_total,
      sessoes_feitas: l.sessoes_feitas,
      avaliacao: {},
      criado_em: l.criado_em,
      conta_id: l.conta_id,
      endereco: l.endereco,
      sexo: l.sexo,
      pacote_id: l.pacote_id,
      versao: l.versao,
    }));
  }
}
