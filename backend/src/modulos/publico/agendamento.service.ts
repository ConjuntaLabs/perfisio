import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { duracaoComoTexto } from '../../infra/campos/valores.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { CodigosPublicos } from '../../infra/codigos/codigos.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { EmailService } from '../../infra/email/email.service.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { RotinasService } from '../../infra/rotinas/rotinas.service.js';
import { dataPorExtenso, momentoSP, somarDias } from '../apresentacoes/agenda.js';
import { captchaInvalido } from '../identidade/erros.js';
import { NotificacoesService } from '../notificacoes/notificacoes.service.js';
import { DiretorioService } from './diretorio.service.js';
import type { AgendarDto, CancelarDto, IntervaloDaAgendaDto, RemarcarDto } from './dto.js';
import { acharPerfil, caminhoDoPerfil, primeiroNome, profissionalNaoEncontrado, type PerfilAchado } from './perfis.js';

const DIA = 24 * HORA;
/** Agendar: 10 por conta por dia e 20 por IP por dia (docs/desenho.md, 4.7.1, rota 8) */
export const AGENDAMENTOS_POR_CONTA = { limite: 10, janelaMs: DIA };
export const AGENDAMENTOS_POR_IP = { limite: 20, janelaMs: DIA };
/** Remarcar e cancelar pelo código: 10 por IP por hora (rotas 10 e 11) */
export const MUDANCAS_DA_RESERVA_POR_IP = { limite: 10, janelaMs: HORA };
/** A janela da agenda pública: a de app.ocupacao_da_pessoa */
export const DIAS_DA_AGENDA = 62;
/** A sessão marcada pelo site dura 50 minutos (L1 §4.4, item 12) */
const DURACAO_DO_SITE = 50;
/** O horário em que o site marca: das 06:00 às 22:00 (L2-14) */
const PRIMEIRA_HORA = '06:00';
const ULTIMA_HORA = '22:00';
/** A rotina dos lembretes: a cada 15 minutos, até 200 por rodada */
const QUINZE_MINUTOS = 15 * 60_000;
const LEMBRETES_POR_RODADA = 200;

const FRASE_DA_RESERVA = 'Nenhum agendamento futuro com este código.';

function minutos(hora: string): number {
  const [h, m] = hora.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** [hora, hora + duração) encosta em alguma das ocupadas? */
function choca(hora: string, duracao: number, ocupadas: ReadonlyArray<{ hora: string; duracao_min: number }>): boolean {
  const inicio = minutos(hora);
  const fim = inicio + duracao;
  return ocupadas.some((o) => {
    const i = minutos(o.hora);
    return i < fim && inicio < i + o.duracao_min;
  });
}

/** 'AAAA-MM-DD' → 'DD/MM/AAAA' */
function dataBr(data: string): string {
  const [ano, mes, dia] = data.split('-');
  return `${dia}/${mes}/${ano}`;
}

function horarioInvalido(frase: string, campo: 'data' | 'hora'): ErroDeNegocio {
  return new ErroDeNegocio('HORARIO_INVALIDO', frase, HttpStatus.UNPROCESSABLE_ENTITY, campo);
}

function sessaoDaReservaNaoEncontrada(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Sessão não encontrada para este código.', HttpStatus.NOT_FOUND);
}

interface SessaoDaReserva {
  clinica_id: string;
  reserva_id: string;
  sessao_id: string;
  data: string;
  hora: string;
  duracao_min: number;
  tipo: string;
  fisio_id: string;
  fisio_nome: string;
  pessoa: string;
  paciente_nome: string | null;
}

/**
 * O agendamento online (docs/desenho.md, 4.7.1, rotas 7–11, e a rotina
 * `lembretes-de-sessao`):
 *
 * - a agenda pública do perfil: só data, hora e duração, da pessoa em todas
 *   as clínicas (app.ocupacao_da_pessoa no escopo público);
 * - agendar: a conta de paciente com o e-mail verificado (R23), na clínica
 *   do local escolhido, que precisa ter a agenda online ligada (L2-14). A
 *   pessoa fica travada (a mesma trava da agenda do painel, a P3) enquanto o
 *   choque é conferido em todas as clínicas e as sessões são gravadas: dois
 *   agendamentos no mesmo horário terminam em um (L2-10). O paciente é o da
 *   conta, ou o paciente sem conta com o e-mail verificado dela; nunca pelo
 *   telefone (R8, L2-5); senão, um paciente novo;
 * - a reserva pelo código (PF-, 130 bits: R11), que remarca e cancela sem
 *   login, com captcha e limite (R12); as escritas vão pela fronteira da
 *   clínica da reserva (2.6).
 */
@Injectable()
export class AgendamentoOnlineService implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly codigos: CodigosPublicos,
    private readonly captcha: Captcha,
    private readonly limitador: Limitador,
    private readonly email: EmailService,
    private readonly notificacoes: NotificacoesService,
    private readonly diretorio: DiretorioService,
    private readonly relogio: Relogio,
    private readonly rotinas: RotinasService,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('AgendamentoOnline');
  }

  onModuleInit(): void {
    this.rotinas.registrar({
      nome: 'lembretes-de-sessao',
      intervaloMs: QUINZE_MINUTOS,
      executar: () => this.lembretes(),
    });
  }

  // ---------------------------------------------------------------- a agenda pública (rota 7)

  /** GET /api/public/agenda/:fisio (= antigo, S:4316): os horários ocupados da pessoa, sem dado de paciente */
  async agenda(
    valor: string,
    intervalo: IntervaloDaAgendaDto,
  ): Promise<Array<{ data: string; hora: string; duracao: string }>> {
    const db = this.banco.db();
    const perfil = await acharPerfil(db, valor, { seguirAntigo: true });
    if (!perfil) throw profissionalNaoEncontrado();
    if (intervalo.to < intervalo.from || intervalo.to > somarDias(intervalo.from, DIAS_DA_AGENDA)) {
      throw new ErroDeNegocio(
        'INTERVALO_INVALIDO',
        `O período vai de "from" a "to", com até ${DIAS_DA_AGENDA} dias.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        'to',
      );
    }
    const linhas = await this.ocupacao(db, perfil, intervalo.from, intervalo.to);
    return linhas.map((o) => ({ data: o.data, hora: o.hora, duracao: duracaoComoTexto(o.duracao_min) }));
  }

  // ---------------------------------------------------------------- agendar (rota 8)

  /**
   * POST /api/public/agendar (= antigo L1 §3.17, com as regras de 4.7.1): N
   * sessões semanais (a primeira "Avaliação inicial"), as que chocam ficam em
   * `conflitos`; nenhuma livre dá 409 e nada é gravado.
   */
  async agendar(dto: AgendarDto) {
    const { ip, usuarioId: contaId } = this.contexto.atual();
    if (!contaId) throw new Error('agendar sem a conta no contexto');
    for (const [chave, regra] of [
      [`agendar:conta:${contaId}`, AGENDAMENTOS_POR_CONTA],
      [`agendar:ip:${ip ?? '-'}`, AGENDAMENTOS_POR_IP],
    ] as const) {
      const limite = await this.limitador.registrar(chave, regra);
      if (!limite.permitido) throw erroDeLimite(limite);
    }
    this.exigirHorarioDoSite(dto.data, dto.hora);
    const semanas = dto.semanas ?? 1;
    const datas = Array.from({ length: semanas }, (_, i) => somarDias(dto.data, 7 * i));

    // O perfil e o local, no escopo público (o perfil publicado e os locais da pessoa)
    const { perfil, local } = await this.banco.lerComoPublico(async (db) => {
      const perfil = await acharPerfil(db, dto.fisio_id, { seguirAntigo: true });
      if (!perfil) throw profissionalNaoEncontrado();
      const locais = await this.diretorio.locais(db, perfil.id);
      const local = locais.find((l) => l.fisio_id === (dto.local ?? perfil.id));
      if (!local) {
        throw new ErroDeNegocio(
          'LOCAL_INVALIDO',
          'Escolha um local de atendimento válido.',
          HttpStatus.UNPROCESSABLE_ENTITY,
          'local',
        );
      }
      return { perfil, local };
    });
    if (this.config.EXIGIR_AGENDA_ONLINE && !local.agenda_online) {
      throw new ErroDeNegocio(
        'AGENDA_ONLINE_DESLIGADA',
        'Esta clínica não recebe agendamento pelo site. Fale com ela pelo telefone ou pelo WhatsApp.',
        HttpStatus.FORBIDDEN,
      );
    }

    // A pessoa travada até o fim da transação: o painel (P3) e o site usam a mesma trava
    await this.travarPessoa(this.banco.db(), perfil.usuario_id ?? perfil.id);
    const conflitos: string[] = [];
    const livres: Array<{ data: string; indice: number }> = [];
    for (const [indice, data] of datas.entries()) {
      const ocupadas = await this.banco.lerComoPublico((db) => this.ocupacao(db, perfil, data, data));
      if (choca(dto.hora, DURACAO_DO_SITE, ocupadas)) conflitos.push(data);
      else livres.push({ data, indice });
    }
    if (livres.length === 0) {
      throw new ErroDeNegocio(
        'HORARIOS_OCUPADOS',
        'Os horários escolhidos acabaram de ser ocupados. Escolha outro.',
        HttpStatus.CONFLICT,
        'hora',
      );
    }

    // A escrita pública numa clínica: a fronteira dela e de nenhuma outra (2.6)
    await this.banco.atualizarContexto({ clinicaId: local.clinica_id, escopo: undefined });
    const db = this.banco.db();
    const conta = await db
      .selectFrom('contas')
      .select(['id', 'nome', 'email', 'telefone', 'email_verificado_em'])
      .where('id', '=', contaId)
      .executeTakeFirstOrThrow();
    const ficha = await db
      .selectFrom('fisios')
      .select(['id', 'nome'])
      .where('clinica_id', '=', local.clinica_id)
      .where('id', '=', local.fisio_id)
      .executeTakeFirstOrThrow();
    const pacienteId = await this.pacienteDaConta(db, local.clinica_id, local.fisio_id, conta, dto);

    const { codigo, hash, cifrado } = this.codigos.novo('PF');
    const reservaId = randomUUID();
    await db
      .insertInto('reservas')
      .values({
        id: reservaId,
        clinica_id: local.clinica_id,
        conta_id: conta.id,
        paciente_id: pacienteId,
        fisio_id: local.fisio_id,
        codigo_hash: hash,
        codigo_cifrado: cifrado,
      })
      .execute();
    const obs = `Agendado pelo site${dto.obs ? ` · ${dto.obs.slice(0, 140)}` : ''}`;
    await db
      .insertInto('agendamentos')
      .values(
        livres.map(({ data, indice }) => ({
          clinica_id: local.clinica_id,
          paciente_id: pacienteId,
          fisio_id: local.fisio_id,
          tipo: indice === 0 ? 'Avaliação inicial' : 'Sessão de tratamento',
          data,
          hora: dto.hora,
          duracao_min: DURACAO_DO_SITE,
          obs,
          origem: 'site',
          reserva_id: reservaId,
        })),
      )
      .execute();
    const criadas = livres.map((l) => l.data);
    await this.auditoria.registrar({
      acao: 'reserva.criar',
      recurso: 'reserva',
      recursoId: reservaId,
      detalhes: {
        fisio_id: local.fisio_id,
        paciente_id: pacienteId,
        sessoes: criadas.length,
        conflitos: conflitos.length,
      },
    });
    await this.notificacoes.notificar({
      clinicaId: local.clinica_id,
      fisioId: local.fisio_id,
      tipo: 'agenda',
      titulo: 'Novo agendamento pelo site',
      texto:
        `${conta.nome} marcou ${criadas.map(dataBr).join(', ')} às ${dto.hora}` +
        `${criadas.length > 1 ? ` (${criadas.length} sessões)` : ''} com ${ficha.nome}.`,
      link: '/app/agenda.html',
    });
    await this.email.enviarModelo('reserva_confirmada', conta.email, {
      Nome: primeiroNome(conta.nome),
      Profissional: ficha.nome,
      Clinica: local.nome,
      Endereco: local.endereco ?? '',
      Datas: criadas.map(dataPorExtenso).join('; '),
      Hora: dto.hora,
      Codigo: codigo,
      PerfilURL: this.urlDoPerfil(perfil),
    });
    return { codigo, hora: dto.hora, criadas, conflitos, fisio_nome: ficha.nome };
  }

  // ---------------------------------------------------------------- a reserva pelo código (rotas 9–11)

  /** GET /api/public/reserva/:codigo (= antigo): as sessões agendadas de hoje em diante */
  async reserva(bruto: string) {
    const { hash } = await this.codigos.hashParaBuscar(bruto, 'PF', FRASE_DA_RESERVA);
    const sessoes = await this.sessoesDaReserva(hash);
    if (sessoes.length === 0) throw await this.codigos.errou(FRASE_DA_RESERVA);
    return sessoes.map((s) => ({
      id: s.sessao_id,
      data: s.data,
      hora: s.hora,
      tipo: s.tipo,
      fisio_nome: s.fisio_nome,
      fisio_id: s.fisio_id,
    }));
  }

  /** POST /api/public/reserva/:codigo/remarcar: a sessão da reserva, futura e agendada, com a pessoa travada */
  async remarcar(bruto: string, dto: RemarcarDto): Promise<{ ok: true; data: string; hora: string }> {
    const { sessao, hash } = await this.sessaoParaMudar(bruto, dto, `reserva:remarcar:ip`);
    this.exigirHorarioDoSite(dto.data, dto.hora);
    await this.travarPessoa(this.banco.db(), sessao.pessoa);
    const { rows: ocupadas } = await sql<{ hora: string; duracao_min: number }>`
      select to_char(hora, 'HH24:MI') as hora, duracao_min
        from app.ocupacao_da_reserva(${hash}, ${sessao.sessao_id}::uuid, ${dto.data}::date)`.execute(this.banco.db());
    if (choca(dto.hora, sessao.duracao_min, ocupadas)) {
      throw new ErroDeNegocio(
        'CHOQUE_DE_AGENDA',
        'Este horário acabou de ser ocupado. Escolha outro.',
        HttpStatus.CONFLICT,
        'hora',
      );
    }
    await this.banco.atualizarContexto({ clinicaId: sessao.clinica_id, escopo: undefined });
    await this.banco
      .db()
      .updateTable('agendamentos')
      .set({ data: dto.data, hora: dto.hora, lembrete_enviado_em: null })
      .where('clinica_id', '=', sessao.clinica_id)
      .where('id', '=', sessao.sessao_id)
      .where('status', '=', 'agendada')
      .execute();
    await this.auditoria.registrar({
      acao: 'reserva.remarcar',
      recurso: 'agendamento',
      recursoId: sessao.sessao_id,
      detalhes: { reserva_id: sessao.reserva_id, de: `${sessao.data} ${sessao.hora}`, para: `${dto.data} ${dto.hora}` },
    });
    await this.notificacoes.notificar({
      clinicaId: sessao.clinica_id,
      fisioId: sessao.fisio_id,
      tipo: 'agenda',
      titulo: 'Paciente remarcou pelo site',
      texto: `${sessao.paciente_nome ?? 'Um paciente'} passou a sessão para ${dataBr(dto.data)} às ${dto.hora}.`,
      link: '/app/agenda.html',
    });
    return { ok: true, data: dto.data, hora: dto.hora };
  }

  /** POST /api/public/reserva/:codigo/cancelar */
  async cancelar(bruto: string, dto: CancelarDto): Promise<{ ok: true }> {
    const { sessao } = await this.sessaoParaMudar(bruto, dto, `reserva:cancelar:ip`);
    await this.banco.atualizarContexto({ clinicaId: sessao.clinica_id, escopo: undefined });
    await this.banco
      .db()
      .updateTable('agendamentos')
      .set({ status: 'cancelada' })
      .where('clinica_id', '=', sessao.clinica_id)
      .where('id', '=', sessao.sessao_id)
      .where('status', '=', 'agendada')
      .execute();
    await this.auditoria.registrar({
      acao: 'reserva.cancelar',
      recurso: 'agendamento',
      recursoId: sessao.sessao_id,
      detalhes: { reserva_id: sessao.reserva_id },
    });
    await this.notificacoes.notificar({
      clinicaId: sessao.clinica_id,
      fisioId: sessao.fisio_id,
      tipo: 'cancelamento',
      titulo: 'Paciente cancelou pelo site',
      texto:
        `${sessao.paciente_nome ?? 'Um paciente'} cancelou a sessão de ${dataBr(sessao.data).slice(0, 5)} às ` +
        `${sessao.hora}. O horário está livre de novo.`,
      link: '/app/agenda.html',
    });
    return { ok: true };
  }

  // ---------------------------------------------------------------- a rotina dos lembretes

  /**
   * `lembretes-de-sessao` (a cada 15 min, escopo da plataforma): o e-mail
   * para a conta da reserva, entre 24 h e 23 h antes de cada sessão agendada
   * pelo site, uma vez por sessão (`lembrete_enviado_em`, marcado na rodada;
   * o e-mail sai depois do commit dela). O "agora" é o da API (R25).
   */
  async lembretes(): Promise<{ enviados: number }> {
    const agora = this.relogio.agora();
    const db = this.banco.db();
    const { rows } = await sql<{
      id: string;
      data: string;
      hora: string;
      conta_nome: string;
      email: string;
      ficha: string;
      clinica: string;
      endereco: string | null;
      codigo_cifrado: string;
      perfil_slug: string | null;
      perfil_cidade: string | null;
    }>`
      select a.id, to_char(a.data, 'YYYY-MM-DD') as data, to_char(a.hora, 'HH24:MI') as hora,
             c.nome as conta_nome, c.email::text as email, f.nome as ficha, cl.nome as clinica, cl.endereco,
             r.codigo_cifrado, p.slug::text as perfil_slug, p.cidade as perfil_cidade
        from agendamentos a
        join reservas r on r.clinica_id = a.clinica_id and r.id = a.reserva_id
        join contas c on c.id = r.conta_id
        join fisios f on f.clinica_id = a.clinica_id and f.id = a.fisio_id
        join clinicas cl on cl.id = a.clinica_id
        left join lateral (
          select x.slug, x.cidade from fisios x
           where x.carrega_perfil and x.publico and x.excluido_em is null
             and (x.id = f.id or (f.usuario_id is not null and x.usuario_id = f.usuario_id))
           limit 1
        ) p on true
       where a.origem = 'site' and a.status = 'agendada' and a.excluido_em is null and a.lembrete_enviado_em is null
         and c.bloqueado_em is null and cl.ativa and cl.excluida_em is null
         and (a.data + a.hora) at time zone 'America/Sao_Paulo' > ${agora}::timestamptz + interval '23 hours'
         and (a.data + a.hora) at time zone 'America/Sao_Paulo' <= ${agora}::timestamptz + interval '24 hours'
       order by a.data, a.hora
       limit ${LEMBRETES_POR_RODADA}
       for update of a skip locked`.execute(db);
    if (rows.length === 0) return { enviados: 0 };
    await db
      .updateTable('agendamentos')
      .set({ lembrete_enviado_em: agora })
      .where(
        'id',
        'in',
        rows.map((r) => r.id),
      )
      .execute();
    for (const s of rows) {
      await this.email.enviarModelo('lembrete_de_sessao', s.email, {
        Nome: primeiroNome(s.conta_nome),
        Profissional: s.ficha,
        Clinica: s.clinica,
        Endereco: s.endereco ?? '',
        Quando: dataPorExtenso(s.data),
        Hora: s.hora,
        Codigo: this.codigos.decifrar(s.codigo_cifrado),
        PerfilURL: s.perfil_slug
          ? this.urlDoPerfil({ slug: s.perfil_slug, cidade: s.perfil_cidade })
          : this.config.SITE_URL,
      });
    }
    return { enviados: rows.length };
  }

  // ---------------------------------------------------------------- apoio

  /**
   * O paciente da conta nesta clínica (R8): o ligado à conta; senão, o
   * paciente sem conta com o e-mail verificado da conta (e ele passa a ser
   * dela); senão, um novo. O telefone nunca liga, e só preenche o novo. A
   * conta fica travada nesta clínica: dois agendamentos simultâneos dela não
   * criam dois pacientes.
   */
  private async pacienteDaConta(
    db: Trx,
    clinicaId: string,
    fichaId: string,
    conta: { id: string; nome: string; email: string; telefone: string | null; email_verificado_em: Date | null },
    dto: AgendarDto,
  ): Promise<string> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`paciente-da-conta:${clinicaId}:${conta.id}`}, 0))`.execute(
      db,
    );
    const ligado = await db
      .selectFrom('pacientes')
      .select('id')
      .where('clinica_id', '=', clinicaId)
      .where('conta_id', '=', conta.id)
      .where('excluido_em', 'is', null)
      .orderBy('criado_em')
      .limit(1)
      .executeTakeFirst();
    if (ligado) return ligado.id;
    if (conta.email_verificado_em) {
      const peloEmail = await db
        .selectFrom('pacientes')
        .select('id')
        .where('clinica_id', '=', clinicaId)
        .where('conta_id', 'is', null)
        .where('email', '=', conta.email)
        .where('excluido_em', 'is', null)
        .orderBy('criado_em')
        .limit(1)
        .forUpdate()
        .executeTakeFirst();
      if (peloEmail) {
        await db
          .updateTable('pacientes')
          .set({ conta_id: conta.id })
          .where('clinica_id', '=', clinicaId)
          .where('id', '=', peloEmail.id)
          .execute();
        await this.auditoria.registrar({
          acao: 'paciente.ligar_conta',
          recurso: 'paciente',
          recursoId: peloEmail.id,
          detalhes: { pelo: 'email_verificado' },
        });
        return peloEmail.id;
      }
    }
    const novo = await db
      .insertInto('pacientes')
      .values({
        clinica_id: clinicaId,
        nome: conta.nome,
        telefone: dto.telefone ?? conta.telefone ?? null,
        email: conta.email,
        fisio_id: fichaId,
        status: 'avaliacao',
        queixa: dto.obs ?? null,
        conta_id: conta.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'paciente.criar',
      recurso: 'paciente',
      recursoId: novo.id,
      detalhes: { origem: 'site', fisio_id: fichaId },
    });
    return novo.id;
  }

  /** A ocupação da pessoa do perfil num intervalo (o escopo público: a ficha é pública) */
  private async ocupacao(
    db: Trx,
    perfil: PerfilAchado,
    de: string,
    ate: string,
  ): Promise<Array<{ data: string; hora: string; duracao_min: number }>> {
    const { rows } = await sql<{ data: string; hora: string; duracao_min: number }>`
      select to_char(o.data, 'YYYY-MM-DD') as data, to_char(o.hora, 'HH24:MI') as hora, o.duracao_min
        from app.ocupacao_da_pessoa(${perfil.usuario_id}::uuid, ${perfil.id}::uuid, ${de}::date, ${ate}::date) o`.execute(
      db,
    );
    return rows;
  }

  /** A trava da agenda da pessoa (a mesma chave da P3: agenda:<conta da equipe>, ou a ficha sem login) */
  private async travarPessoa(db: Trx, pessoa: string): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`agenda:${pessoa}`}, 0))`.execute(db);
  }

  /** A data não passou (no dia e na hora de São Paulo) e a hora é das 06:00 às 22:00 */
  private exigirHorarioDoSite(data: string, hora: string): void {
    const agora = momentoSP(this.relogio.agora());
    if (data < agora.data || (data === agora.data && hora <= agora.hora)) {
      throw horarioInvalido('Escolha uma data e um horário que ainda não passaram.', 'data');
    }
    if (hora < PRIMEIRA_HORA || hora > ULTIMA_HORA) {
      throw horarioInvalido(`O agendamento pelo site vai das ${PRIMEIRA_HORA} às ${ULTIMA_HORA}.`, 'hora');
    }
  }

  /** O limite e o captcha do remarcar e do cancelar, e a sessão da reserva (de hoje em diante, agendada) */
  private async sessaoParaMudar(
    bruto: string,
    dto: { sessao_id: string; captcha?: string },
    chave: string,
  ): Promise<{ sessao: SessaoDaReserva; hash: string }> {
    const { ip } = this.contexto.atual();
    const limite = await this.limitador.registrar(`${chave}:${ip ?? '-'}`, MUDANCAS_DA_RESERVA_POR_IP);
    if (!limite.permitido) throw erroDeLimite(limite);
    if (!(await this.captcha.verificar(dto.captcha, ip))) throw captchaInvalido();
    const { hash } = await this.codigos.hashParaBuscar(bruto, 'PF', FRASE_DA_RESERVA);
    const sessoes = await this.sessoesDaReserva(hash);
    if (sessoes.length === 0) throw await this.codigos.errou(FRASE_DA_RESERVA);
    const sessao = sessoes.find((s) => s.sessao_id === dto.sessao_id);
    if (!sessao) throw sessaoDaReservaNaoEncontrada();
    return { sessao, hash };
  }

  private async sessoesDaReserva(hash: string): Promise<SessaoDaReserva[]> {
    const hoje = momentoSP(this.relogio.agora()).data;
    const { rows } = await sql<SessaoDaReserva>`
      select clinica_id, reserva_id, sessao_id, to_char(data, 'YYYY-MM-DD') as data, to_char(hora, 'HH24:MI') as hora,
             duracao_min, tipo, fisio_id, fisio_nome, pessoa, paciente_nome
        from app.reserva_do_codigo(${hash}, ${hoje}::date)`.execute(this.banco.db());
    return rows;
  }

  private urlDoPerfil(perfil: { slug: string | null; cidade: string | null }): string {
    return `${this.config.SITE_URL.replace(/\/+$/, '')}${caminhoDoPerfil(perfil)}`;
  }
}
