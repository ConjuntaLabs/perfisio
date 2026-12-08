import { HttpStatus, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { duracaoComoTexto, minutosDaDuracao } from '../../infra/campos/valores.js';
import { CodigosPublicos } from '../../infra/codigos/codigos.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { cortarNoTeto, LINHAS_PARA_O_TETO } from '../../infra/listas/teto.js';
import { naVersao, versao, versaoDesatualizada } from '../../infra/versao/versao.js';
import {
  camposAlterados,
  diasEntre,
  exigirFichaViva,
  exigirPaciente,
  exigirTratamentoDoPaciente,
  fichaDoFisio,
  naoEncontrado,
} from './comum.js';
import type {
  AlteracaoDaSessaoDto,
  FiltroDasOcupadasDto,
  FiltroDeSessoesDto,
  NovaSessaoDto,
  StatusDaSessao,
} from './dto.js';
import { PacotesDoPaciente } from './pacotes-do-paciente.js';

/** A sessão como o antigo devolvia (L1 §3.15), com a duração em texto e a hora em HH:MM, mais `versao` */
export interface SessaoNaSaida {
  id: string;
  clinica_id: string;
  paciente_id: string | null;
  tratamento_id: string | null;
  fisio_id: string;
  titulo: string | null;
  tipo: string;
  data: string;
  hora: string;
  duracao: string;
  obs: string | null;
  status: string;
  /** O código da reserva do agendamento online (P7), só para a gestão e a recepção */
  reserva: string | null;
  criado_em: Date;
  versao: string;
}

/** O saldo do pacote do paciente da sessão (= antigo, S:3846) */
export interface Creditos {
  pacote: string | null;
  total: number;
  usadas: number;
  saldo: number;
}

export interface Ocupado {
  fisio_id: string;
  data: string;
  hora: string;
  duracao: string;
  clinica_nome?: string;
}

/** O intervalo máximo da lista da agenda e o das ocupadas (a janela de app.ocupacao_da_pessoa) */
const DIAS_DA_LISTA = 400;
const DIAS_DAS_OCUPADAS = 62;

interface LinhaDaSessao {
  id: string;
  clinica_id: string;
  paciente_id: string | null;
  tratamento_id: string | null;
  fisio_id: string;
  titulo: string | null;
  tipo: string;
  data: string;
  hora: string;
  duracao_min: number;
  obs: string | null;
  status: string;
  criado_em: Date;
  versao: string;
  /** O código da reserva do site, cifrado (só a consulta das listas o lê) */
  reserva_cifrada?: string | null;
}

/** Quem conta no pacote: a sessão realizada de um paciente */
interface Contagem {
  pacienteId: string | null;
  realizada: boolean;
}

function minutosDoDia(hora: string): number {
  const [h, m] = hora.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** A frase do `avisoChoque` antigo (S:829) */
function choqueDeAgenda(data: string, hora: string): ErroDeNegocio {
  const [ano, mes, dia] = data.split('-');
  return new ErroDeNegocio(
    'CHOQUE_DE_AGENDA',
    `O profissional já tem atendimento em outra clínica em ${dia}/${mes}/${ano} perto das ${hora.slice(0, 5)}. ` +
      'Escolha outro horário.',
    HttpStatus.CONFLICT,
    undefined,
    { data, hora: hora.slice(0, 5) },
  );
}

function intervaloInvalido(dias: number): ErroDeNegocio {
  return new ErroDeNegocio(
    'INTERVALO_INVALIDO',
    `O período precisa ter o fim depois do início e no máximo ${dias} dias.`,
    HttpStatus.UNPROCESSABLE_ENTITY,
    'to',
  );
}

/**
 * A agenda da clínica (docs/desenho.md, 4, P3, rotas 5–10): as sessões, o
 * choque com as outras clínicas da pessoa, as ocupadas e o saldo do pacote.
 *
 * - **Choque:** só contra as outras clínicas da pessoa da ficha (dentro da
 *   mesma, o encaixe duplo é da recepção), por app.ocupacao_da_pessoa, com a
 *   trava da pessoa: dois agendamentos simultâneos em clínicas diferentes não
 *   passam os dois pela conferência.
 * - **Créditos:** a sessão é travada (for update) e o contador do paciente
 *   muda na mesma transação sempre que a sessão entra em realizada ou sai
 *   dela, ou troca de paciente sendo realizada (R15, R16). O update do
 *   paciente filtra a clínica da sessão (R6).
 */
@Injectable()
export class AgendaService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly pacotes: PacotesDoPaciente,
    private readonly codigos: CodigosPublicos,
  ) {}

  async listar(filtro: FiltroDeSessoesDto, resposta: Response): Promise<SessaoNaSaida[]> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    if (filtro.from && filtro.to) {
      const dias = diasEntre(filtro.from, filtro.to);
      if (dias < 0 || dias > DIAS_DA_LISTA) throw intervaloInvalido(DIAS_DA_LISTA);
    }
    // O fisio vê só a agenda dele, seja qual for o filtro pedido (S:926)
    const fisio = fichaDoFisio(this.contexto.atual());
    let consulta = this.consulta(this.banco.db(), clinicaId);
    if (filtro.from) consulta = consulta.where('a.data', '>=', filtro.from);
    if (filtro.to) consulta = consulta.where('a.data', '<=', filtro.to);
    const fisioId = fisio ?? filtro.fisio_id;
    if (fisioId) consulta = consulta.where('a.fisio_id', '=', fisioId);
    for (const coluna of ['paciente_id', 'tratamento_id', 'titulo', 'tipo', 'data', 'obs', 'status'] as const) {
      const valor = filtro[coluna];
      if (valor !== undefined && valor !== null) consulta = consulta.where(`a.${coluna}`, '=', valor);
    }
    if (filtro.hora) consulta = consulta.where('a.hora', '=', filtro.hora);
    if (filtro.duracao) consulta = consulta.where('a.duracao_min', '=', minutosDaDuracao(filtro.duracao) ?? -1);
    const linhas = await consulta
      .orderBy('a.data')
      .orderBy('a.hora')
      .orderBy('a.id')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    return cortarNoTeto(linhas, resposta).map((l) => this.paraSaida(l));
  }

  async obter(id: string): Promise<SessaoNaSaida> {
    const linha = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .where('a.id', '=', id)
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Sessão');
    return this.paraSaida(linha);
  }

  async criar(dto: NovaSessaoDto): Promise<SessaoNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    // O fisio marca sempre no nome dele; paciente, só um dos dele (ou nenhum: bloqueio de horário)
    const fisio = fichaDoFisio(this.contexto.atual());
    const fisioId = fisio ?? dto.fisio_id;
    if (!fisioId) {
      throw new ErroDeNegocio(
        'CAMPO_OBRIGATORIO',
        'Escolha o profissional.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        'fisio_id',
      );
    }
    if (!fisio) await exigirFichaViva(db, clinicaId, fisioId);
    const pacienteId = dto.paciente_id ?? null;
    if (pacienteId) await exigirPaciente(db, clinicaId, pacienteId);
    if (dto.tratamento_id) await exigirTratamentoDoPaciente(db, clinicaId, pacienteId, dto.tratamento_id);
    const duracaoMin = dto.duracao ? (minutosDaDuracao(dto.duracao) as number) : 50;
    const status = dto.status ?? 'agendada';
    if (status !== 'cancelada') {
      await this.recusarChoque(db, clinicaId, { fisioId, data: dto.data, hora: dto.hora, duracaoMin });
    }

    const criada = await db
      .insertInto('agendamentos')
      .values({
        clinica_id: clinicaId,
        paciente_id: pacienteId,
        tratamento_id: dto.tratamento_id ?? null,
        fisio_id: fisioId,
        titulo: dto.titulo ?? null,
        tipo: dto.tipo ?? 'Sessão de tratamento',
        data: dto.data,
        hora: dto.hora,
        duracao_min: duracaoMin,
        obs: dto.obs ?? null,
        status,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    // Nascer realizada também conta no pacote
    await this.ajustarCreditos(
      db,
      clinicaId,
      { pacienteId: null, realizada: false },
      {
        pacienteId,
        realizada: status === 'realizada',
      },
    );
    await this.auditoria.registrar({
      acao: 'agendamento.criar',
      recurso: 'agendamento',
      recursoId: criada.id,
      detalhes: { paciente_id: pacienteId, fisio_id: fisioId, data: dto.data, status },
    });
    return this.obter(criada.id);
  }

  async alterar(id: string, dto: AlteracaoDaSessaoDto, versaoLida?: string): Promise<SessaoNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.travar(db, clinicaId, id);
    if (versaoLida && versaoLida !== atual.versao) throw versaoDesatualizada();

    const pacienteId = dto.paciente_id === undefined ? atual.paciente_id : dto.paciente_id;
    const trocouPaciente = pacienteId !== atual.paciente_id;
    // A ocorrência é do paciente: trocado o paciente sem dizer a ocorrência, ela sai
    const tratamentoId =
      dto.tratamento_id !== undefined ? dto.tratamento_id : trocouPaciente ? null : atual.tratamento_id;
    const novo = {
      paciente_id: pacienteId,
      tratamento_id: tratamentoId,
      fisio_id: dto.fisio_id ?? atual.fisio_id,
      titulo: dto.titulo === undefined ? atual.titulo : dto.titulo,
      tipo: dto.tipo ?? atual.tipo,
      data: dto.data ?? atual.data,
      hora: dto.hora ?? atual.hora,
      duracao_min: dto.duracao ? (minutosDaDuracao(dto.duracao) as number) : atual.duracao_min,
      obs: dto.obs === undefined ? atual.obs : dto.obs,
      status: dto.status ?? atual.status,
    };

    if (novo.fisio_id !== atual.fisio_id) await exigirFichaViva(db, clinicaId, novo.fisio_id);
    if (trocouPaciente && pacienteId) await exigirPaciente(db, clinicaId, pacienteId);
    if (novo.tratamento_id && (trocouPaciente || novo.tratamento_id !== atual.tratamento_id)) {
      await exigirTratamentoDoPaciente(db, clinicaId, pacienteId, novo.tratamento_id);
    }
    if (trocouPaciente) await this.recusarSeTemEvolucao(clinicaId, id);
    const mexeuNoHorario =
      novo.fisio_id !== atual.fisio_id ||
      novo.data !== atual.data ||
      novo.hora !== atual.hora ||
      novo.duracao_min !== atual.duracao_min ||
      (atual.status === 'cancelada' && novo.status !== 'cancelada');
    if (mexeuNoHorario && novo.status !== 'cancelada') {
      await this.recusarChoque(db, clinicaId, {
        fisioId: novo.fisio_id,
        data: novo.data,
        hora: novo.hora,
        duracaoMin: novo.duracao_min,
      });
    }

    const campos = camposAlterados(atual, novo);
    if (campos.length === 0) return this.obter(id);
    let alteracao = db
      .updateTable('agendamentos')
      .set(Object.fromEntries(campos.map((campo) => [campo, novo[campo as keyof typeof novo]])))
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id);
    if (versaoLida) alteracao = alteracao.where(naVersao(versaoLida));
    const gravada = await alteracao.returning('id').executeTakeFirst();
    if (!gravada) throw versaoDesatualizada();
    await this.ajustarCreditos(db, clinicaId, contagemDe(atual), contagemDe(novo));
    await this.auditoria.registrar({
      acao: 'agendamento.alterar',
      recurso: 'agendamento',
      recursoId: id,
      detalhes: { campos, ...(campos.includes('status') ? { de: atual.status, para: novo.status } : {}) },
    });
    return this.obter(id);
  }

  /** Exclusão lógica. A sessão realizada devolve o crédito; a evolução que a cita continua citando. */
  async excluir(id: string): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.travar(db, clinicaId, id);
    await db
      .updateTable('agendamentos')
      .set({ excluido_em: sql<Date>`now()`, excluido_por: this.contexto.atual().usuarioId ?? null })
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .execute();
    await this.ajustarCreditos(db, clinicaId, contagemDe(atual), { pacienteId: null, realizada: false });
    await this.auditoria.registrar({
      acao: 'agendamento.excluir',
      recurso: 'agendamento',
      recursoId: id,
      detalhes: { paciente_id: atual.paciente_id, status: atual.status },
    });
    return { ok: true };
  }

  /**
   * PATCH de status (o check-in): a sessão travada, o contador na mesma
   * transação. Dois cliques "realizada" ao mesmo tempo contam uma vez: o
   * segundo espera a trava e já lê a sessão realizada (R15).
   */
  async mudarStatus(id: string, status: StatusDaSessao): Promise<SessaoNaSaida & { creditos: Creditos | null }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.travar(db, clinicaId, id);
    if (status !== atual.status) {
      // Reativar uma cancelada: o horário pode ter sido tomado noutra clínica
      if (atual.status === 'cancelada') {
        await this.recusarChoque(db, clinicaId, {
          fisioId: atual.fisio_id,
          data: atual.data,
          hora: atual.hora,
          duracaoMin: atual.duracao_min,
        });
      }
      await db
        .updateTable('agendamentos')
        .set({ status })
        .where('clinica_id', '=', clinicaId)
        .where('id', '=', id)
        .execute();
      await this.ajustarCreditos(db, clinicaId, contagemDe(atual), contagemDe({ ...atual, status }));
      await this.auditoria.registrar({
        acao: 'agendamento.status',
        recurso: 'agendamento',
        recursoId: id,
        detalhes: { de: atual.status, para: status, paciente_id: atual.paciente_id },
      });
    }
    const sessao = await this.obter(id);
    return { ...sessao, creditos: atual.paciente_id ? await this.creditos(db, clinicaId, atual.paciente_id) : null };
  }

  /**
   * Os horários dos profissionais desta clínica ocupados nas OUTRAS clínicas
   * (S:3808): sem paciente, título nem obs. O nome da outra clínica só sai
   * para a própria pessoa (a gestora que também atende).
   */
  async ocupadas(filtro: FiltroDasOcupadasDto): Promise<Ocupado[]> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    if (!filtro.from || !filtro.to) {
      throw new ErroDeNegocio('PERIODO_OBRIGATORIO', 'Informe o período.', HttpStatus.BAD_REQUEST, 'from');
    }
    const dias = diasEntre(filtro.from, filtro.to);
    if (dias < 0 || dias > DIAS_DAS_OCUPADAS) throw intervaloInvalido(DIAS_DAS_OCUPADAS);
    const fisio = fichaDoFisio(this.contexto.atual()) ?? filtro.fisio_id ?? null;
    const { rows } = await sql<{
      fisio_id: string;
      data: string;
      hora: string;
      duracao_min: number;
      clinica_nome: string | null;
    }>`
      select f.id as fisio_id, o.data, to_char(o.hora, 'HH24:MI') as hora, o.duracao_min, o.clinica_nome
        from fisios f
        cross join lateral app.ocupacao_da_pessoa(f.usuario_id, f.id, ${filtro.from}::date, ${filtro.to}::date) o
       where f.clinica_id = ${clinicaId}
         and f.excluido_em is null
         and f.usuario_id is not null
         and o.clinica_id <> ${clinicaId}
         ${fisio ? sql`and f.id = ${fisio}` : sql``}
       order by o.data, o.hora, f.id`.execute(this.banco.db());
    return rows.map((o) => ({
      fisio_id: o.fisio_id,
      data: o.data,
      hora: o.hora,
      duracao: duracaoComoTexto(o.duracao_min),
      ...(o.clinica_nome ? { clinica_nome: o.clinica_nome } : {}),
    }));
  }

  private consulta(db: Trx, clinicaId: string) {
    let consulta = db
      .selectFrom('agendamentos as a')
      .select([
        'a.id',
        'a.clinica_id',
        'a.paciente_id',
        'a.tratamento_id',
        'a.fisio_id',
        'a.titulo',
        'a.tipo',
        'a.data',
        'a.duracao_min',
        'a.obs',
        'a.status',
        'a.criado_em',
      ])
      .select(sql<string>`to_char(a.hora, 'HH24:MI')`.as('hora'))
      .select(versao(sql.ref('a.atualizado_em')).as('versao'))
      // A reserva do agendamento online (P7): o código, só para a gestão e a recepção (paraSaida)
      .leftJoin('reservas as r', (j) => j.onRef('r.clinica_id', '=', 'a.clinica_id').onRef('r.id', '=', 'a.reserva_id'))
      .select('r.codigo_cifrado as reserva_cifrada')
      .where('a.clinica_id', '=', clinicaId)
      .where('a.excluido_em', 'is', null);
    const fisio = fichaDoFisio(this.contexto.atual());
    if (fisio) consulta = consulta.where('a.fisio_id', '=', fisio);
    return consulta;
  }

  /** A sessão viva, travada até o fim da transação; senão 404. */
  private async travar(db: Trx, clinicaId: string, id: string): Promise<LinhaDaSessao> {
    const linha = await db
      .selectFrom('agendamentos as a')
      .select([
        'a.id',
        'a.clinica_id',
        'a.paciente_id',
        'a.tratamento_id',
        'a.fisio_id',
        'a.titulo',
        'a.tipo',
        'a.data',
        'a.duracao_min',
        'a.obs',
        'a.status',
        'a.criado_em',
      ])
      .select(sql<string>`to_char(a.hora, 'HH24:MI')`.as('hora'))
      .select(versao(sql.ref('a.atualizado_em')).as('versao'))
      .where('a.clinica_id', '=', clinicaId)
      .where('a.id', '=', id)
      .where('a.excluido_em', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Sessão');
    return linha;
  }

  /**
   * 409 CHOQUE_DE_AGENDA se a pessoa da ficha já tem sessão, noutra clínica,
   * que encosta em [hora, hora + duração). A trava é da pessoa e vai até o
   * fim da transação: a outra clínica que agenda ao mesmo tempo espera, e
   * então já vê esta sessão.
   */
  private async recusarChoque(
    db: Trx,
    clinicaId: string,
    pedido: { fisioId: string; data: string; hora: string; duracaoMin: number },
  ): Promise<void> {
    const ficha = await db
      .selectFrom('fisios')
      .select('usuario_id')
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', pedido.fisioId)
      .executeTakeFirst();
    // Ficha sem login: a pessoa não atende em outra clínica
    const pessoa = ficha?.usuario_id;
    if (!pessoa) return;
    await sql`select pg_advisory_xact_lock(hashtextextended(${`agenda:${pessoa}`}, 0))`.execute(db);
    const { rows } = await sql<{ hora: string; duracao_min: number }>`
      select o.hora::text as hora, o.duracao_min
        from app.ocupacao_da_pessoa(${pessoa}, ${pedido.fisioId}, ${pedido.data}::date, ${pedido.data}::date) o
       where o.clinica_id <> ${clinicaId}`.execute(db);
    const inicio = minutosDoDia(pedido.hora);
    const fim = inicio + pedido.duracaoMin;
    const choca = rows.some((o) => {
      const i = minutosDoDia(o.hora);
      return i < fim && inicio < i + o.duracao_min;
    });
    if (choca) throw choqueDeAgenda(pedido.data, pedido.hora);
  }

  /**
   * Trocar o paciente de uma sessão que já tem evolução levaria a evolução de
   * um paciente para o outro (R13): 409. A conferência olha todas as
   * evoluções da sessão, inclusive as que quem pede não lê (a recepção), e só
   * devolve se existe.
   */
  private async recusarSeTemEvolucao(clinicaId: string, agendamentoId: string): Promise<void> {
    const tem = await this.banco.lerComoPlataforma('sessao-tem-evolucao', (db) =>
      db
        .selectFrom('evolucoes')
        .select('id')
        .where('clinica_id', '=', clinicaId)
        .where('agendamento_id', '=', agendamentoId)
        .limit(1)
        .executeTakeFirst(),
    );
    if (tem) {
      throw new ErroDeNegocio(
        'SESSAO_COM_EVOLUCAO',
        'Esta sessão já tem evolução registrada no prontuário: não dá para trocar o paciente.',
        HttpStatus.CONFLICT,
        'paciente_id',
      );
    }
  }

  /** +1 no paciente que passou a contar, −1 (nunca abaixo de 0) no que deixou de contar. */
  private async ajustarCreditos(db: Trx, clinicaId: string, antes: Contagem, depois: Contagem): Promise<void> {
    const contava = antes.realizada && antes.pacienteId;
    const conta = depois.realizada && depois.pacienteId;
    if (contava && antes.pacienteId !== (conta ? depois.pacienteId : null)) {
      await db
        .updateTable('pacientes')
        .set({ sessoes_feitas: sql<number>`greatest(sessoes_feitas - 1, 0)` })
        .where('clinica_id', '=', clinicaId)
        .where('id', '=', antes.pacienteId as string)
        .execute();
    }
    if (conta && depois.pacienteId !== (contava ? antes.pacienteId : null)) {
      await db
        .updateTable('pacientes')
        .set({ sessoes_feitas: sql<number>`sessoes_feitas + 1` })
        .where('clinica_id', '=', clinicaId)
        .where('id', '=', depois.pacienteId as string)
        .execute();
    }
  }

  private async creditos(db: Trx, clinicaId: string, pacienteId: string): Promise<Creditos | null> {
    const paciente = await db
      .selectFrom('pacientes')
      .select(['pacote_id', 'sessoes_total', 'sessoes_feitas'])
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', pacienteId)
      .executeTakeFirst();
    if (!paciente) return null;
    const pacote = paciente.pacote_id
      ? ((await this.pacotes.nomes([paciente.pacote_id])).get(paciente.pacote_id) ?? null)
      : null;
    return {
      pacote,
      total: paciente.sessoes_total,
      usadas: paciente.sessoes_feitas,
      saldo: paciente.sessoes_total - paciente.sessoes_feitas,
    };
  }

  private paraSaida(l: LinhaDaSessao): SessaoNaSaida {
    return {
      id: l.id,
      clinica_id: l.clinica_id,
      paciente_id: l.paciente_id,
      tratamento_id: l.tratamento_id,
      fisio_id: l.fisio_id,
      titulo: l.titulo,
      tipo: l.tipo,
      data: l.data,
      hora: l.hora,
      duracao: duracaoComoTexto(l.duracao_min),
      obs: l.obs,
      status: l.status,
      // O código da reserva do site (P7): a gestão e a recepção atendem quem liga com ele; o fisio nunca o recebe
      reserva:
        l.reserva_cifrada && this.contexto.atual().papel !== 'fisio' ? this.codigos.decifrar(l.reserva_cifrada) : null,
      criado_em: l.criado_em,
      versao: l.versao,
    };
  }
}

function contagemDe(sessao: { paciente_id: string | null; status: string }): Contagem {
  return { pacienteId: sessao.paciente_id, realizada: sessao.status === 'realizada' };
}
