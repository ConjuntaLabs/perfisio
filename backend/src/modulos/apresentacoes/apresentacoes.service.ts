import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { slugUnico } from '../../infra/banco/slug-unico.js';
import type { Apresentadores } from '../../infra/banco/tipos.gerados.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { CodigosPublicos, referenciaCurta } from '../../infra/codigos/codigos.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { EmailService } from '../../infra/email/email.service.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { Ganchos } from '../../infra/ganchos/ganchos.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { primeiroNome } from '../cursos/inscricoes.service.js';
import { slugificar } from '../equipe/slugs.js';
import { captchaInvalido } from '../identidade/erros.js';
import { idDe } from '../stripe/cliente-stripe.js';
import type { DesfechoDoEvento, EventoDaStripe } from '../stripe/eventos.js';
import { StripeService } from '../stripe/stripe.service.js';
import { dataPorExtenso, emUtcDoIcs, momentoSP, problemaDoHorario, somarDias } from './agenda.js';
import {
  STATUS_DA_COMISSAO,
  type AlteracaoDoApresentadorDto,
  type ConversaDto,
  type FiltroDasComissoesDto,
  type IntervaloDaAgendaDto,
  type NovoApresentadorDto,
} from './dto.js';

/** Marcar conversa: 3 por IP por hora (docs/desenho.md, 4, P6, "Limites da P6") */
export const CONVERSAS_POR_IP = { limite: 3, janelaMs: HORA };
/** O intervalo pedido na agenda pública: até um ano (a janela de cada pessoa vai até 365 dias) */
const DIAS_NO_INTERVALO = 366;

type Apresentador = Selectable<Apresentadores>;

function apresentacaoNaoEncontrada(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Apresentação não encontrada.', HttpStatus.NOT_FOUND);
}

/** O apresentador como o admin lê (APRES_COLS do `main`): a comissão em número */
function paraOAdmin(a: Apresentador) {
  return {
    id: a.id,
    slug: a.slug,
    nome: a.nome,
    artigo: a.artigo,
    papel: a.papel,
    fisioterapeuta: a.fisioterapeuta,
    chamada: a.chamada,
    lead: a.lead,
    frase: a.frase,
    email: a.email,
    whatsapp: a.whatsapp,
    foto_url: a.foto_url,
    video_youtube: a.video_youtube,
    duracao: a.duracao,
    dias: a.dias,
    horas: a.horas,
    antecedencia: a.antecedencia,
    janela: a.janela,
    comissao: Number(a.comissao),
    comissao_meses: a.comissao_meses,
    ativo: a.ativo,
    criado_em: a.criado_em,
  };
}

/** Um carimbo do JSON do banco ("2026-12-10T13:00:00.123456+00:00") no ISO do resto da API */
function iso(valor: unknown): string | null {
  return typeof valor === 'string' ? new Date(valor).toISOString() : null;
}

/**
 * A apresentação ao vivo do PerFisio (o desenho previa a agenda única da
 * Mari; o `main` do antigo, 4c6e479 e e35e05a, fez dela um molde): cada
 * pessoa do comercial tem a sua página (/fale-com/<slug>), a sua agenda, o
 * seu link de indicação e a sua comissão.
 *
 * - A agenda pública e a conversa marcada: o horário no fuso de São Paulo,
 *   com a antecedência e a janela de cada pessoa; um horário por pessoa (409
 *   HORARIO_TOMADO), uma conversa futura por e-mail com cada pessoa (409
 *   JA_TEM_CONVERSA). Os endereços antigos da Mari (/api/public/mari/*)
 *   respondem pela pessoa do MARI_SLUG.
 * - O painel privado (/meus-resultados/<chave>): a chave de 256 bits, só em
 *   hash, com os limites da busca por código.
 * - A indicação: a clínica nova fica ligada a quem a trouxe (o ?ref do
 *   cadastro, ou a última conversa marcada com o e-mail dela), pelo gancho
 *   `clinica-criada`, no escopo da plataforma.
 * - A comissão: uma por fatura paga (`invoice.payment_succeeded`) da clínica
 *   indicada, dentro do prazo; o id da fatura é único (a repetição não paga
 *   duas vezes).
 */
@Injectable()
export class ApresentacoesService implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly codigos: CodigosPublicos,
    private readonly captcha: Captcha,
    private readonly limitador: Limitador,
    private readonly email: EmailService,
    private readonly stripe: StripeService,
    private readonly ganchos: Ganchos,
    private readonly relogio: Relogio,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('Apresentacoes');
  }

  onModuleInit(): void {
    this.stripe.aoEvento('invoice.payment_succeeded', (e) => this.aoPagarFatura(e));
    this.ganchos.registrar('clinica-criada', (dados) =>
      dados.indicacao ? this.marcarIndicacao(dados.clinicaId, dados.indicacao) : Promise.resolve(),
    );
  }

  // ---------------------------------------------------------------- o público

  /** GET /api/public/apresentadores: quem a clínica pode escolher para a conversa (= `main`) */
  async publicos() {
    const lista = await this.banco
      .db()
      .selectFrom('apresentadores')
      .select(['slug', 'nome', 'artigo', 'papel', 'fisioterapeuta', 'foto_url', 'duracao', 'frase'])
      .where('ativo', '=', true)
      .orderBy('criado_em')
      .limit(200)
      .execute();
    return lista.map((a) => ({ ...a, foto: a.foto_url ?? null }));
  }

  /** GET /api/public/apresentadores/:slug/agenda e /api/public/mari/agenda (= antigo, L2 §2.4) */
  async agenda(slug: string | null, intervalo: IntervaloDaAgendaDto) {
    const ap = await this.ativo(slug);
    const agora = this.relogio.agora();
    const hoje = momentoSP(agora).data;
    const de = intervalo.from ?? hoje;
    const ate = intervalo.to ?? somarDias(hoje, ap.janela);
    if (ate < de || ate > somarDias(de, DIAS_NO_INTERVALO)) {
      throw new ErroDeNegocio(
        'INTERVALO_INVALIDO',
        `O intervalo da agenda vai de "from" a "to", com até ${DIAS_NO_INTERVALO} dias.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        'to',
      );
    }
    return {
      dias: ap.dias,
      horas: ap.horas,
      duracao: ap.duracao,
      janela: ap.janela,
      agora: momentoSP(agora, ap.antecedencia).carimbo,
      ocupados: await this.ocupados(ap.id, de, ate),
    };
  }

  /**
   * POST /api/public/apresentadores/:slug/agendar e /api/public/mari/agendar
   * (201). No escopo público: a conversa nova só entra (`insercao_publica`,
   * sem RETURNING). O e-mail e o horário ficam travados até o fim: duas
   * conversas ao mesmo tempo no mesmo horário dão uma e um 409.
   */
  async marcar(slug: string | null, dto: ConversaDto) {
    const { ip } = this.contexto.atual();
    const limite = await this.limitador.registrar(`conversa:ip:${ip ?? '-'}`, CONVERSAS_POR_IP);
    if (!limite.permitido) throw erroDeLimite(limite);
    if (!(await this.captcha.verificar(dto.captcha, ip))) throw captchaInvalido();
    const ap = await this.ativo(slug);
    const agora = this.relogio.agora();
    const problema = problemaDoHorario(ap, dto.data, dto.hora, agora);
    if (problema) throw new ErroDeNegocio('HORARIO_INVALIDO', problema, HttpStatus.UNPROCESSABLE_ENTITY, 'hora');

    const db = this.banco.db();
    await sql`select pg_advisory_xact_lock(hashtext(${`conversa:${ap.id}:${dto.email}`}))`.execute(db);
    const { data: hoje, hora: agoraSP } = momentoSP(agora);
    const { rows: marcadas } = await sql<{ data: string; hora: string }>`
      select data, to_char(hora, 'HH24:MI') as hora
        from app.conversa_marcada(${ap.id}::uuid, ${dto.email}::citext, ${hoje}::date, ${agoraSP}::time)`.execute(db);
    const marcada = marcadas[0];
    if (marcada) {
      throw new ErroDeNegocio(
        'JA_TEM_CONVERSA',
        `Você já tem uma conversa marcada para ${dataPorExtenso(marcada.data)} às ${marcada.hora}. Responda o e-mail da confirmação para remarcar.`,
        HttpStatus.CONFLICT,
      );
    }
    await sql`select pg_advisory_xact_lock(hashtext(${`horario:${ap.id}:${dto.data} ${dto.hora}`}))`.execute(db);
    if ((await this.ocupados(ap.id, dto.data, dto.data)).some((o) => o.hora === dto.hora)) throw horarioTomado();
    // Veio da ficha de uma clínica do diretório (e35e05a)? A conversa fica ligada a ela; a ficha que
    // não existe (ou está oculta: o escopo público) é ignorada, como no `main`
    const ficha = dto.clinica_mapa
      ? await db
          .selectFrom('clinicas_mapa')
          .select(['id', 'nome'])
          .where('slug', '=', dto.clinica_mapa.toLowerCase())
          .executeTakeFirst()
      : undefined;

    const codigo = referenciaCurta('DEMO');
    await db
      .insertInto('demos')
      .values({
        id: randomUUID(),
        apresentador_id: ap.id,
        codigo,
        nome: dto.nome,
        email: dto.email,
        whatsapp: dto.whatsapp,
        crefito: dto.crefito ?? null,
        cidade: dto.cidade ?? null,
        interesse: dto.interesse ?? null,
        obs: dto.obs ?? null,
        data: dto.data,
        hora: dto.hora,
        origem: dto.origem ?? (ficha ? 'clinicas' : null),
        clinica_mapa_id: ficha?.id ?? null,
      })
      .execute();
    // O funil da ficha anda para apresentação, com quem vai apresentar como responsável
    if (ficha) await sql`select app.registrar_conversa_da_ficha(${ficha.id}::uuid, ${ap.id}::uuid)`.execute(db);
    await this.auditoria.registrar({
      acao: 'conversa.marcar',
      recurso: 'demo',
      detalhes: { apresentador: ap.slug, data: dto.data, hora: dto.hora, clinica_mapa_id: ficha?.id ?? null },
    });
    const quando = dataPorExtenso(dto.data);
    await this.email.enviarModelo('mari_nova_conversa', ap.email, {
      Nome: dto.nome,
      Email: dto.email,
      Whatsapp: dto.whatsapp,
      Crefito: dto.crefito ?? '—',
      Cidade: dto.cidade ?? '—',
      Interesse: dto.interesse ?? '—',
      Obs: dto.obs ?? '',
      Quando: quando,
      Data: dto.data,
      Hora: dto.hora,
      Codigo: codigo,
    });
    await this.email.enviarModelo(
      'mari_confirmacao',
      dto.email,
      {
        Nome: primeiroNome(dto.nome),
        Artigo: ap.artigo,
        Apresentador: ap.nome,
        Quando: quando,
        Hora: dto.hora,
        Duracao: String(ap.duracao),
        Codigo: codigo,
      },
      { responderPara: ap.email },
    );
    return {
      codigo,
      data: dto.data,
      hora: dto.hora,
      duracao: ap.duracao,
      quando,
      inicio_utc: emUtcDoIcs(dto.data, dto.hora),
      fim_utc: emUtcDoIcs(dto.data, dto.hora, ap.duracao),
    };
  }

  /** GET /api/public/apresentador/:chave/painel (= `main`): o link privado, sem senha */
  async painel(chave: string) {
    const hash = await this.codigos.hashDaChave(chave, 'Painel não encontrado.');
    const { rows } = await sql<{ painel: PainelDoBanco | null }>`
      select app.painel_do_apresentador(${hash}) as painel`.execute(this.banco.db());
    const painel = rows[0]?.painel;
    if (!painel) throw await this.codigos.errou('Painel não encontrado.');
    return {
      apresentador: painel.apresentador,
      demos: painel.demos.map((d) => ({ ...d, criado_em: iso(d.criado_em) })),
      clinicas: painel.clinicas.map((c) => ({ ...c, indicada_em: iso(c.indicada_em) })),
      comissoes: painel.comissoes.map((k) => ({ ...k, pago_em: iso(k.pago_em), criado_em: iso(k.criado_em) })),
      totais: painel.totais,
    };
  }

  // ---------------------------------------------------------------- o admin

  /** GET /api/admin/apresentadores: com a chave do painel (para mandar à pessoa) e as contagens */
  async todos() {
    const db = this.banco.db();
    const lista = await db.selectFrom('apresentadores').selectAll().orderBy('criado_em').limit(1000).execute();
    const ids = lista.map((a) => a.id);
    const conversas = ids.length
      ? await db
          .selectFrom('demos')
          .select((eb) => [
            'apresentador_id',
            eb.fn.countAll<string>().as('conversas'),
            eb.fn.count<string>('id').filterWhere('status', '=', 'feita').as('feitas'),
          ])
          .where('apresentador_id', 'in', ids)
          .groupBy('apresentador_id')
          .execute()
      : [];
    const clinicas = ids.length
      ? await db
          .selectFrom('clinicas')
          .select((eb) => [
            'apresentador_id',
            eb.fn.count<string>('id').filterWhere('excluida_em', 'is', null).as('indicadas'),
            eb.fn.count<string>('id').filterWhere('assinatura_status', '=', 'active').as('assinantes'),
          ])
          .where('apresentador_id', 'in', ids)
          .groupBy('apresentador_id')
          .execute()
      : [];
    const comissoes = ids.length
      ? await db
          .selectFrom('comissoes_indicacao')
          .select((eb) => [
            'apresentador_id',
            eb.fn.sum<string | null>('valor').filterWhere('status', '=', 'a_pagar').as('a_pagar'),
            eb.fn.sum<string | null>('valor').filterWhere('status', '=', 'paga').as('pago'),
          ])
          .where('apresentador_id', 'in', ids)
          .groupBy('apresentador_id')
          .execute()
      : [];
    return {
      apresentadores: lista.map((a) => {
        const c = conversas.find((x) => x.apresentador_id === a.id);
        const k = clinicas.find((x) => x.apresentador_id === a.id);
        const m = comissoes.find((x) => x.apresentador_id === a.id);
        return {
          ...paraOAdmin(a),
          chave: this.codigos.decifrar(a.chave_cifrada),
          conversas: Number(c?.conversas ?? 0),
          conversas_feitas: Number(c?.feitas ?? 0),
          indicadas: Number(k?.indicadas ?? 0),
          assinantes: Number(k?.assinantes ?? 0),
          a_pagar: Number(m?.a_pagar ?? 0),
          pago: Number(m?.pago ?? 0),
        };
      }),
    };
  }

  /** POST /api/admin/apresentadores (201): o endereço do slug pedido (ou do nome), único; a chave nova do painel */
  async criar(dto: NovoApresentadorDto): Promise<{ id: string; slug: string; chave: string }> {
    const base = slugificar(dto.slug || dto.nome)
      .slice(0, 40)
      .replace(/-+$/, '');
    if (base.length < 2) {
      throw new ErroDeNegocio(
        'DADOS_INVALIDOS',
        'Não consegui montar o endereço da página: use letras ou números.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        'slug',
      );
    }
    const slug = await slugUnico(this.banco, 'apresentadores', base, 40);
    const { chave, hash, cifrado } = this.codigos.novaChave();
    const criado = await this.banco
      .db()
      .insertInto('apresentadores')
      .values({
        slug,
        nome: dto.nome,
        email: dto.email,
        chave_hash: hash,
        chave_cifrada: cifrado,
        ...this.camposDoApresentador(dto),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'apresentador.criar',
      recurso: 'apresentador',
      recursoId: criado.id,
      detalhes: { slug },
    });
    return { id: criado.id, slug, chave };
  }

  /** PUT /api/admin/apresentadores/:id: o slug não muda (o link divulgado e as indicações ficam) */
  async alterar(id: string, dto: AlteracaoDoApresentadorDto): Promise<{ ok: true }> {
    const valores = {
      nome: dto.nome ?? undefined,
      email: dto.email ?? undefined,
      ...this.camposDoApresentador(dto),
    };
    const campos = Object.entries(valores)
      .filter(([, valor]) => valor !== undefined)
      .map(([campo]) => campo);
    const db = this.banco.db();
    const existe = campos.length
      ? await db.updateTable('apresentadores').set(valores).where('id', '=', id).returning('id').executeTakeFirst()
      : await db.selectFrom('apresentadores').select('id').where('id', '=', id).executeTakeFirst();
    if (!existe) throw new ErroDeNegocio('NAO_ENCONTRADO', 'Apresentador não encontrado.', HttpStatus.NOT_FOUND);
    if (campos.length) {
      await this.auditoria.registrar({
        acao: 'apresentador.alterar',
        recurso: 'apresentador',
        recursoId: id,
        detalhes: { campos },
      });
    }
    return { ok: true };
  }

  /** DELETE /api/admin/apresentadores/:id: quem já tem conversa, indicação ou comissão só se desativa */
  async remover(id: string): Promise<{ removidos: number }> {
    const db = this.banco.db();
    const contar = async (tabela: 'demos' | 'clinicas' | 'comissoes_indicacao') =>
      Number(
        (
          await db
            .selectFrom(tabela)
            .select((eb) => eb.fn.countAll<string>().as('n'))
            .where('apresentador_id', '=', id)
            .executeTakeFirstOrThrow()
        ).n,
      );
    const conversas = await contar('demos');
    const clinicas = await contar('clinicas');
    const comissoes = await contar('comissoes_indicacao');
    if (conversas || clinicas || comissoes) {
      throw new ErroDeNegocio(
        'APRESENTADOR_COM_HISTORICO',
        `Esta pessoa já tem ${conversas} conversa(s) e ${clinicas} clínica(s) indicada(s). Desative em vez de excluir — o histórico de comissão precisa continuar existindo.`,
        HttpStatus.CONFLICT,
      );
    }
    const r = await db.deleteFrom('apresentadores').where('id', '=', id).executeTakeFirst();
    const removidos = Number(r.numDeletedRows);
    if (removidos)
      await this.auditoria.registrar({ acao: 'apresentador.remover', recurso: 'apresentador', recursoId: id });
    return { removidos };
  }

  /** GET /api/admin/demos (= `main`): as 200 últimas conversas, com quem apresenta; e o `mari` do antigo (o apresentador do MARI_SLUG) */
  async conversas() {
    const db = this.banco.db();
    const demos = await db
      .selectFrom('demos as d')
      .innerJoin('apresentadores as a', 'a.id', 'd.apresentador_id')
      .select([
        'd.id',
        'd.codigo',
        'd.nome',
        'd.email',
        'd.whatsapp',
        'd.crefito',
        'd.cidade',
        'd.interesse',
        'd.obs',
        'd.status',
        'd.origem',
        'd.data',
        sql<string>`to_char(d.hora, 'HH24:MI')`.as('hora'),
        'd.criado_em',
        'a.nome as apresentador_nome',
        'a.slug as apresentador_slug',
      ])
      .orderBy('d.data', 'desc')
      .orderBy('d.hora', 'desc')
      .limit(200)
      .execute();
    const mari = await db
      .selectFrom('apresentadores')
      .select(['nome', 'duracao', 'horas', 'dias'])
      .where('slug', '=', this.config.MARI_SLUG)
      .executeTakeFirst();
    return { mari: mari ?? null, demos };
  }

  /** PUT /api/admin/demos/:id: cancelar libera o horário (o índice só conta as não canceladas) */
  async mudarConversa(id: string, status: string): Promise<{ codigo: string; status: string }> {
    const r = await this.banco
      .db()
      .updateTable('demos')
      .set({ status })
      .where('id', '=', id)
      .returning(['codigo', 'status'])
      .executeTakeFirst();
    if (!r) throw new ErroDeNegocio('NAO_ENCONTRADO', 'Conversa não encontrada.', HttpStatus.NOT_FOUND);
    await this.auditoria.registrar({ acao: 'conversa.status', recurso: 'demo', recursoId: id, detalhes: { status } });
    return r;
  }

  /** GET /api/admin/comissoes (= `main`): as 300 últimas e os totais por situação */
  async comissoes(filtro: FiltroDasComissoesDto) {
    const db = this.banco.db();
    let consulta = db
      .selectFrom('comissoes_indicacao as k')
      .innerJoin('apresentadores as a', 'a.id', 'k.apresentador_id')
      .leftJoin('clinicas as c', 'c.id', 'k.clinica_id')
      .select([
        'k.id',
        'k.descricao',
        'k.base',
        'k.percentual',
        'k.valor',
        'k.status',
        'k.competencia',
        'k.pago_em',
        'k.criado_em',
        'k.referencia',
        'a.nome as apresentador_nome',
        'a.id as apresentador_id',
        'c.nome as clinica_nome',
      ]);
    if (filtro.status && (STATUS_DA_COMISSAO as readonly string[]).includes(filtro.status)) {
      consulta = consulta.where('k.status', '=', filtro.status);
    }
    if (filtro.apresentador) consulta = consulta.where('k.apresentador_id', '=', filtro.apresentador);
    const lista = await consulta.orderBy('k.criado_em', 'desc').limit(300).execute();
    const totais = await db
      .selectFrom('comissoes_indicacao')
      .select((eb) => ['status', eb.fn.sum<string>('valor').as('total'), eb.fn.countAll<string>().as('n')])
      .groupBy('status')
      .execute();
    return {
      comissoes: lista.map((k) => ({
        ...k,
        base: Number(k.base),
        percentual: Number(k.percentual),
        valor: Number(k.valor),
      })),
      totais: totais.map((t) => ({ status: t.status, total: Number(t.total ?? 0), n: Number(t.n) })),
    };
  }

  /** PUT /api/admin/comissoes/:id: paga ganha o carimbo; as outras ficam sem */
  async mudarComissao(id: string, status: string): Promise<{ id: string; status: string }> {
    const r = await this.banco
      .db()
      .updateTable('comissoes_indicacao')
      .set({ status, pago_em: status === 'paga' ? this.relogio.agora() : null })
      .where('id', '=', id)
      .returning(['id', 'status'])
      .executeTakeFirst();
    if (!r) throw new ErroDeNegocio('NAO_ENCONTRADO', 'Comissão não encontrada.', HttpStatus.NOT_FOUND);
    await this.auditoria.registrar({
      acao: 'comissao_indicacao.status',
      recurso: 'comissao_indicacao',
      recursoId: id,
      detalhes: { status },
    });
    return r;
  }

  // ---------------------------------------------------------------- a indicação e a comissão

  /**
   * O gancho `clinica-criada` do cadastro (e do Google), no escopo da
   * plataforma: a clínica nova fica com quem a indicou, pelo ?ref (o slug,
   * mesmo de quem saiu do ar) ou, sem ele, pela última conversa marcada com o
   * e-mail do cadastro. Nunca derruba o cadastro: o erro fica no log (num
   * savepoint, que se desfaz sozinho).
   */
  private async marcarIndicacao(clinicaId: string, indicacao: { email: string; ref: string | null }): Promise<void> {
    try {
      await this.banco.lerComoPlataforma('indicacao', async (db) => {
        const ref = indicacao.ref ? slugificar(indicacao.ref) : '';
        let apresentadorId = ref
          ? (await db.selectFrom('apresentadores').select('id').where('slug', '=', ref).executeTakeFirst())?.id
          : undefined;
        apresentadorId ??= (
          await db
            .selectFrom('demos')
            .select('apresentador_id')
            .where('email', '=', indicacao.email)
            .orderBy('criado_em', 'desc')
            .limit(1)
            .executeTakeFirst()
        )?.apresentador_id;
        if (!apresentadorId) return;
        const r = await db
          .updateTable('clinicas')
          .set({ apresentador_id: apresentadorId, indicada_em: this.relogio.agora() })
          .where('id', '=', clinicaId)
          .where('apresentador_id', 'is', null)
          .executeTakeFirst();
        if (Number(r.numUpdatedRows)) {
          await this.auditoria.registrar({
            acao: 'clinica.indicada',
            recurso: 'clinica',
            recursoId: clinicaId,
            clinicaId,
            detalhes: { apresentador_id: apresentadorId, pelo_ref: ref !== '' },
          });
        }
      });
    } catch (erro) {
      this.logger.warn({ err: erro, clinicaId }, 'Indicação não registrada: o cadastro segue');
    }
  }

  /**
   * `invoice.payment_succeeded`: a fatura paga da clínica indicada vira a
   * comissão de quem a indicou (o dinheiro que entrou de verdade), dentro do
   * prazo contado da indicação até o pagamento (o carimbo do evento). O valor
   * em centavos: o percentual do que foi pago, arredondado.
   */
  private async aoPagarFatura(evento: EventoDaStripe): Promise<DesfechoDoEvento> {
    const fatura = evento.data.object as {
      id?: unknown;
      customer?: unknown;
      amount_paid?: unknown;
      currency?: unknown;
    };
    const faturaId = typeof fatura.id === 'string' && /^in_[A-Za-z0-9_]+$/.test(fatura.id) ? fatura.id : null;
    const cliente = idDe(fatura.customer);
    const pago =
      typeof fatura.amount_paid === 'number' && Number.isInteger(fatura.amount_paid) ? fatura.amount_paid : 0;
    const base = { fatura: faturaId ?? '' };
    if (!faturaId || !cliente || pago <= 0)
      return { resultado: 'ignorado', detalhes: { ...base, motivo: 'sem_valor' } };
    if (fatura.currency !== 'brl') return { resultado: 'ignorado', detalhes: { ...base, motivo: 'moeda' } };
    const db = this.banco.db();
    const indicada = await db
      .selectFrom('clinicas as c')
      .innerJoin('apresentadores as a', 'a.id', 'c.apresentador_id')
      .select(['c.id', 'c.nome', 'c.indicada_em', 'a.id as apresentador_id', 'a.comissao', 'a.comissao_meses'])
      .where('c.stripe_customer_id', '=', cliente)
      .executeTakeFirst();
    if (!indicada?.indicada_em) return { resultado: 'ignorado', detalhes: { ...base, motivo: 'sem_indicacao' } };
    const detalhes = { ...base, clinica_id: indicada.id, apresentador_id: indicada.apresentador_id };
    const percentual = Number(indicada.comissao);
    if (percentual <= 0) return { resultado: 'ignorado', detalhes: { ...detalhes, motivo: 'sem_comissao' } };
    const pagoEm = new Date(evento.created * 1000);
    if (indicada.comissao_meses > 0) {
      const fim = new Date(indicada.indicada_em);
      fim.setUTCMonth(fim.getUTCMonth() + indicada.comissao_meses);
      if (pagoEm > fim) return { resultado: 'ignorado', detalhes: { ...detalhes, motivo: 'prazo_vencido' } };
    }
    const valor = Math.round((pago * percentual) / 100);
    const gravada = await db
      .insertInto('comissoes_indicacao')
      .values({
        apresentador_id: indicada.apresentador_id,
        clinica_id: indicada.id,
        referencia: faturaId,
        descricao: `Assinatura de ${indicada.nome}`.slice(0, 200),
        base: pago / 100,
        percentual,
        valor: valor / 100,
        competencia: momentoSP(pagoEm).data,
      })
      .onConflict((oc) => oc.column('referencia').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!gravada) return { resultado: 'ignorado', detalhes: { ...detalhes, motivo: 'ja_gerada' } };
    await this.auditoria.registrar({
      acao: 'comissao_indicacao.gerar',
      recurso: 'comissao_indicacao',
      recursoId: gravada.id,
      clinicaId: indicada.id,
      detalhes: { fatura: faturaId, valor_centavos: valor },
    });
    return { resultado: 'processado', detalhes: { ...detalhes, valor_centavos: valor } };
  }

  // ---------------------------------------------------------------- apoio

  /** O apresentador ativo do slug (ou o do MARI_SLUG, nos endereços antigos da Mari); senão 404 */
  private async ativo(slug: string | null): Promise<Apresentador> {
    const procurado = (slug ?? this.config.MARI_SLUG).trim().toLowerCase();
    const ap = await this.banco
      .db()
      .selectFrom('apresentadores')
      .selectAll()
      .where('slug', '=', procurado)
      .where('ativo', '=', true)
      .executeTakeFirst();
    if (!ap) throw apresentacaoNaoEncontrada();
    return ap;
  }

  private async ocupados(
    apresentadorId: string,
    de: string,
    ate: string,
  ): Promise<Array<{ data: string; hora: string }>> {
    const { rows } = await sql<{ data: string; hora: string }>`
      select to_char(data, 'YYYY-MM-DD') as data, to_char(hora, 'HH24:MI') as hora
        from app.horarios_ocupados(${apresentadorId}::uuid, ${de}::date, ${ate}::date)`.execute(this.banco.db());
    return rows;
  }

  /** Os campos que o POST e o PUT dividem (ausente não muda) */
  private camposDoApresentador(dto: AlteracaoDoApresentadorDto | NovoApresentadorDto) {
    return {
      artigo: dto.artigo,
      papel: dto.papel,
      fisioterapeuta: dto.fisioterapeuta,
      chamada: dto.chamada,
      lead: dto.lead,
      frase: dto.frase,
      whatsapp: dto.whatsapp,
      foto_url: dto.foto_url,
      video_youtube: dto.video_youtube,
      duracao: dto.duracao,
      dias: dto.dias,
      horas: dto.horas,
      antecedencia: dto.antecedencia,
      janela: dto.janela,
      comissao: dto.comissao,
      comissao_meses: dto.comissao_meses,
      ativo: dto.ativo,
    };
  }
}

function horarioTomado(): ErroDeNegocio {
  return new ErroDeNegocio(
    'HORARIO_TOMADO',
    'Esse horário acabou de ser reservado. Escolha outro, por favor.',
    HttpStatus.CONFLICT,
    'hora',
  );
}

/** O painel como a função do banco devolve (o JSON) */
interface PainelDoBanco {
  apresentador: Record<string, unknown>;
  demos: Array<Record<string, unknown> & { criado_em: unknown }>;
  clinicas: Array<Record<string, unknown> & { indicada_em: unknown }>;
  comissoes: Array<Record<string, unknown> & { pago_em: unknown; criado_em: unknown }>;
  totais: { a_pagar: number; pago: number };
}
