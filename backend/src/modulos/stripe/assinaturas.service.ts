import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Calendario } from '../../infra/datas/calendario.js';
import { RotinasService } from '../../infra/rotinas/rotinas.service.js';
import { idDe, type AssinaturaStripe, type ItemDaAssinatura } from './cliente-stripe.js';
import { assinaturaDivergente, jaAssina, semAssinatura, semItemDeLicencas, stripeFalhou } from './erros.js';
import type { DesfechoDoEvento, EventoDaStripe } from './eventos.js';
import {
  catalogo,
  LIMITE_GRATIS,
  mensalidade,
  PLANOS,
  STATUS_VIVOS,
  type ChaveDoPlano,
  type PlanoNoCatalogo,
} from './planos.js';
import { SinoDaClinica } from './sino.js';
import { StripeService } from './stripe.service.js';

const DIA = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Os eventos da assinatura que o webhook trata (os que cadastrar no endpoint, com os da P6) */
export const EVENTOS_DA_ASSINATURA = [
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.payment_failed',
] as const;

/** GET /api/billing (= antigo, S:2318) */
export interface RespostaDoBilling {
  pagamento: boolean;
  limite_gratis: number;
  planos: PlanoNoCatalogo[];
  nome: string;
  status: string;
  licencas: number;
  plano_social: boolean;
  plano_cursos: boolean;
  assinatura_fim: Date | null;
  assinante: boolean;
  fisios_ativos: number;
  consultas_mes: number;
  /** Em reais, como número (licenças × R$ 40 + R$ 149 + R$ 99); 0 sem assinatura */
  mensal: number;
}

/** De onde veio a sincronização (vai para a auditoria) */
type OrigemDaSincronizacao = string;

interface Esperado {
  /** A clínica que pediu (as rotas e a rotina): a assinatura tem de ser dela */
  clinicaEsperada?: string;
  origem: OrigemDaSincronizacao;
}

interface ClinicaParaCobrar {
  id: string;
  nome: string;
  email: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
}

/** O 1º dia do mês de `data` ('AAAA-MM-DD') e o do mês seguinte */
function mesDe(data: string): { inicio: string; fim: string } {
  const [ano, mes] = data.split('-').map(Number) as [number, number];
  const seguinte = mes === 12 ? { ano: ano + 1, mes: 1 } : { ano, mes: mes + 1 };
  const doisDigitos = (n: number) => String(n).padStart(2, '0');
  return {
    inicio: `${ano}-${doisDigitos(mes)}-01`,
    fim: `${seguinte.ano}-${doisDigitos(seguinte.mes)}-01`,
  };
}

/** O item do plano na assinatura, pelo lookup_key do preço */
function itemDo(sub: AssinaturaStripe, chave: ChaveDoPlano): ItemDaAssinatura | undefined {
  return (sub.items?.data ?? []).find((item) => item.price?.lookup_key === PLANOS[chave].lookup);
}

/**
 * A assinatura da clínica para a rota e a rotina: a viva que está gravada,
 * senão outra viva, senão a mais nova (a Stripe lista as mais novas primeiro).
 */
export function escolherAssinatura(
  assinaturas: readonly AssinaturaStripe[],
  gravada: string | null,
): AssinaturaStripe | undefined {
  const vivas = assinaturas.filter((s) => STATUS_VIVOS.has(s.status));
  return vivas.find((s) => s.id === gravada) ?? vivas[0] ?? assinaturas[0];
}

/**
 * A assinatura da clínica (docs/desenho.md, 4, P5, rotas 2–8), o espelho dela
 * em `clinicas` (sincronizarAssinatura, S:656), os tratadores da assinatura
 * no webhook, o cancelamento da clínica excluída (R24) e a rotina diária.
 *
 * As colunas da assinatura e dos planos só mudam no escopo da plataforma (os
 * gatilhos da 0050): a rota da clínica grava o espelho por `lerComoPlataforma`,
 * depois de conferir que a assinatura é do cliente desta clínica.
 */
@Injectable()
export class AssinaturasService implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly stripe: StripeService,
    private readonly auditoria: AuditoriaService,
    private readonly sino: SinoDaClinica,
    private readonly calendario: Calendario,
    private readonly rotinas: RotinasService,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('Assinaturas');
  }

  onModuleInit(): void {
    this.stripe.aoEvento('checkout.session.completed', (e) => this.aoConcluirCheckout(e));
    for (const tipo of [
      'customer.subscription.created',
      'customer.subscription.updated',
      'customer.subscription.deleted',
    ]) {
      this.stripe.aoEvento(tipo, (e) => this.aoMudarAssinatura(e));
    }
    this.stripe.aoEvento('invoice.payment_failed', (e) => this.aoRecusarPagamento(e));
    this.rotinas.registrar({ nome: 'assinaturas', intervaloMs: DIA, executar: () => this.rotina() });
  }

  // ---------------------------------------------------------------- rotas

  /** GET /api/billing: o limite grátis continua só informativo (L1 §4.7) */
  async ler(): Promise<RespostaDoBilling> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const c = await this.banco
      .db()
      .selectFrom('clinicas')
      .select([
        'nome',
        'assinatura_status',
        'licencas',
        'plano_social',
        'plano_cursos',
        'assinatura_fim',
        'stripe_subscription_id',
      ])
      .where('id', '=', clinicaId)
      .executeTakeFirstOrThrow();
    const assinante = c.stripe_subscription_id !== null;
    return {
      pagamento: this.stripe.ligada(),
      limite_gratis: LIMITE_GRATIS,
      planos: catalogo(),
      nome: c.nome,
      status: c.assinatura_status,
      licencas: c.licencas,
      plano_social: c.plano_social,
      plano_cursos: c.plano_cursos,
      assinatura_fim: c.assinatura_fim,
      assinante,
      fisios_ativos: await this.fichasAtivas(clinicaId),
      consultas_mes: await this.consultasDoMes(clinicaId),
      mensal: assinante ? mensalidade(c.licencas, c.plano_social, c.plano_cursos) : 0,
    };
  }

  /**
   * POST /api/billing/checkout: o Checkout da assinatura, com uma licença por
   * profissional ativo (no mínimo uma) e o add-on social, se pedido. A
   * clínica fica travada até o fim: dois cliques não criam dois clientes.
   */
  async checkout(social: boolean): Promise<{ url: string }> {
    this.stripe.exigirLigada();
    const clinica = await this.travar();
    if (clinica.stripe_subscription_id) throw jaAssina();
    const quantidade = Math.max(await this.fichasAtivas(clinica.id), 1);
    const cliente = await this.clienteDa(clinica);
    const itens = [{ price: await this.stripe.preco('fisio'), quantity: quantidade }];
    if (social) itens.push({ price: await this.stripe.preco('social'), quantity: 1 });
    const sessao = await this.stripe.criarCheckoutDeAssinatura({
      cliente,
      itens,
      clinicaId: clinica.id,
      sucesso: this.urlDaTela('?ok=1'),
      cancelado: this.urlDaTela('?cancelado=1'),
    });
    if (!sessao.url) throw stripeFalhou();
    await this.auditoria.registrar({
      acao: 'assinatura.checkout',
      recurso: 'clinica',
      recursoId: clinica.id,
      detalhes: { quantidade, social, sessao: sessao.id },
    });
    return { url: sessao.url };
  }

  /** POST /api/billing/portal: trocar o cartão, ver as faturas, cancelar */
  async portal(): Promise<{ url: string }> {
    this.stripe.exigirLigada();
    const clinica = await this.travar();
    const cliente = await this.clienteDa(clinica);
    const { url } = await this.stripe.criarPortal(cliente, this.urlDaTela(''));
    return { url };
  }

  /** POST /api/billing/licencas: as licenças passam a ser os profissionais ativos (no mínimo uma), com proporcional */
  async ajustarLicencas(): Promise<{ ok: true; licencas: number; mudou: boolean }> {
    this.stripe.exigirLigada();
    const clinica = await this.travar();
    const sub = await this.assinaturaDa(clinica, false);
    const item = itemDo(sub, 'fisio');
    if (!item) throw semItemDeLicencas();
    const quantidade = Math.max(await this.fichasAtivas(clinica.id), 1);
    if (item.quantity === quantidade) return { ok: true, licencas: quantidade, mudou: false };
    const nova = await this.stripe.alterarAssinatura(sub.id, [{ id: item.id, quantity: quantidade }]);
    await this.aplicar(nova, { clinicaEsperada: clinica.id, origem: 'licencas' });
    await this.auditoria.registrar({
      acao: 'assinatura.licencas',
      recurso: 'clinica',
      recursoId: clinica.id,
      detalhes: { de: item.quantity ?? 0, para: quantidade },
    });
    return { ok: true, licencas: quantidade, mudou: true };
  }

  /** POST /api/billing/social e /api/billing/cursos: liga ou desliga o add-on na assinatura (`ativo` padrão true) */
  async addOn(chave: 'social' | 'cursos', ligar: boolean): Promise<boolean> {
    this.stripe.exigirLigada();
    const clinica = await this.travar();
    const sub = await this.assinaturaDa(clinica, true);
    const item = itemDo(sub, chave);
    if (ligar === (item !== undefined)) return ligar;
    const nova = await this.stripe.alterarAssinatura(
      sub.id,
      ligar
        ? [{ price: await this.stripe.preco(chave), quantity: 1 }]
        : [{ id: (item as ItemDaAssinatura).id, deleted: true }],
    );
    await this.aplicar(nova, { clinicaEsperada: clinica.id, origem: `addon_${chave}` });
    await this.auditoria.registrar({
      acao: 'assinatura.addon',
      recurso: 'clinica',
      recursoId: clinica.id,
      detalhes: { plano: chave, ativo: ligar },
    });
    return ligar;
  }

  /**
   * POST /api/billing/sincronizar (a volta do Checkout): lê da Stripe só as
   * assinaturas do cliente desta clínica e espelha a viva (ou a mais nova).
   */
  async sincronizarDaClinica(): Promise<{ ok: true; encontrada: boolean; status?: string }> {
    this.stripe.exigirLigada();
    const clinica = await this.travar();
    if (!clinica.stripe_customer_id) return { ok: true, encontrada: false };
    const escolhida = escolherAssinatura(
      await this.stripe.listarAssinaturas(clinica.stripe_customer_id),
      clinica.stripe_subscription_id,
    );
    if (!escolhida) return { ok: true, encontrada: false };
    await this.aplicar(escolhida, { clinicaEsperada: clinica.id, origem: 'sincronizar' });
    return { ok: true, encontrada: true, status: escolhida.status };
  }

  // ---------------------------------------------------------------- o espelho

  /**
   * Espelha a assinatura na clínica (sincronizarAssinatura, S:656), no escopo
   * da plataforma. A clínica é a do `metadata.clinica_id` (sem ele, a do
   * cliente) e o cliente da assinatura tem de ser o `stripe_customer_id`
   * dela; senão, `divergente`, e nada muda. A assinatura que não é a gravada:
   * se não está viva, é antiga (`ignorado`: não apaga a viva); se está viva e
   * a gravada também, são duas vivas (`divergente`); se a gravada morreu, a
   * nova toma o lugar.
   */
  async aplicar(sub: AssinaturaStripe, esperado: Esperado): Promise<DesfechoDoEvento> {
    const cliente = idDe(sub.customer);
    const meta = sub.metadata?.clinica_id;
    const clinicaDoMeta = typeof meta === 'string' && UUID.test(meta) ? meta.toLowerCase() : null;
    const base = { assinatura: sub.id, status: sub.status };
    return this.banco.lerComoPlataforma('sincronizar-assinatura', async (db) => {
      if (!clinicaDoMeta && !cliente) return { resultado: 'ignorado', detalhes: { ...base, motivo: 'sem_cliente' } };
      let consulta = db
        .selectFrom('clinicas')
        .select(['id', 'stripe_customer_id', 'stripe_subscription_id', 'plano_social', 'plano_cursos']);
      consulta = clinicaDoMeta
        ? consulta.where('id', '=', clinicaDoMeta)
        : consulta.where('stripe_customer_id', '=', cliente as string);
      const clinica = await consulta.forUpdate().executeTakeFirst();
      if (!clinica) {
        return clinicaDoMeta
          ? { resultado: 'divergente', detalhes: { ...base, clinica_id: clinicaDoMeta, motivo: 'clinica_inexistente' } }
          : { resultado: 'ignorado', detalhes: { ...base, motivo: 'assinatura_sem_clinica' } };
      }
      const detalhes = { ...base, clinica_id: clinica.id };
      if (esperado.clinicaEsperada && clinica.id !== esperado.clinicaEsperada) {
        return this.divergencia({ ...detalhes, motivo: 'outra_clinica' });
      }
      if (!cliente || clinica.stripe_customer_id !== cliente) {
        return this.divergencia({ ...detalhes, motivo: 'cliente_nao_confere' });
      }
      const viva = STATUS_VIVOS.has(sub.status);
      if (clinica.stripe_subscription_id && clinica.stripe_subscription_id !== sub.id) {
        if (!viva) return { resultado: 'ignorado', detalhes: { ...detalhes, motivo: 'assinatura_antiga' } };
        const gravada = await this.stripe.lerAssinatura(clinica.stripe_subscription_id);
        if (gravada && STATUS_VIVOS.has(gravada.status)) {
          return this.divergencia({ ...detalhes, motivo: 'duas_assinaturas_vivas' });
        }
      }
      const itens = sub.items?.data ?? [];
      const fisio = itemDo(sub, 'fisio');
      const fim = itens[0]?.current_period_end ?? sub.current_period_end ?? null;
      const valores = {
        stripe_subscription_id: viva ? sub.id : null,
        assinatura_status: viva ? sub.status : 'cancelado',
        licencas: viva && fisio ? Math.max(fisio.quantity ?? 0, 0) : 0,
        plano_social: viva && itemDo(sub, 'social') !== undefined,
        plano_cursos: viva && itemDo(sub, 'cursos') !== undefined,
        assinatura_fim: fim ? new Date(fim * 1000) : null,
      };
      await db.updateTable('clinicas').set(valores).where('id', '=', clinica.id).execute();
      await this.auditoria.registrar({
        acao: 'assinatura.sincronizada',
        recurso: 'clinica',
        recursoId: clinica.id,
        clinicaId: clinica.id,
        detalhes: {
          origem: esperado.origem,
          assinatura: sub.id,
          status: valores.assinatura_status,
          licencas: valores.licencas,
          plano_social: valores.plano_social,
          plano_cursos: valores.plano_cursos,
        },
      });
      return { resultado: 'processado', detalhes };
    });
  }

  // ---------------------------------------------------------------- o webhook

  /** checkout.session.completed de assinatura (o avulso da loja e dos cursos é da P6) */
  private async aoConcluirCheckout(evento: EventoDaStripe): Promise<DesfechoDoEvento | undefined> {
    const sessao = evento.data.object;
    const subId = idDe(sessao.subscription);
    if (sessao.mode !== 'subscription' || !subId) return undefined;
    const sub = await this.stripe.lerAssinatura(subId);
    if (!sub) return this.divergencia({ assinatura: subId, motivo: 'assinatura_inexistente' });
    // A assinatura nasce com o metadata do Checkout (subscription_data); a sessão também o tem
    const daSessao = (sessao.metadata as Record<string, unknown> | null | undefined)?.clinica_id;
    const comClinica =
      sub.metadata?.clinica_id || typeof daSessao !== 'string'
        ? sub
        : { ...sub, metadata: { ...sub.metadata, clinica_id: daSessao } };
    return this.aplicar(comClinica, { origem: evento.type });
  }

  /**
   * customer.subscription.*: a versão mais nova, lida da Stripe (os eventos
   * chegam fora de ordem); a do evento só se a Stripe não a conhece mais.
   */
  private async aoMudarAssinatura(evento: EventoDaStripe): Promise<DesfechoDoEvento | undefined> {
    const doEvento = evento.data.object as unknown as AssinaturaStripe;
    const id = idDe(doEvento.id);
    if (!id) return { resultado: 'ignorado', detalhes: { motivo: 'sem_assinatura' } };
    const atual = (await this.stripe.lerAssinatura(id)) ?? doEvento;
    return this.aplicar(atual, { origem: evento.type });
  }

  /** invoice.payment_failed: o status passa a past_due (pela sincronização) e os gestores ficam sabendo no sino */
  private async aoRecusarPagamento(evento: EventoDaStripe): Promise<DesfechoDoEvento | undefined> {
    const fatura = evento.data.object as {
      subscription?: unknown;
      parent?: { subscription_details?: { subscription?: unknown } | null } | null;
    };
    // Desde a versão 2025-03-31 da API, a assinatura da fatura fica em parent.subscription_details
    const subId = idDe(fatura.subscription) ?? idDe(fatura.parent?.subscription_details?.subscription);
    if (!subId) return { resultado: 'ignorado', detalhes: { motivo: 'fatura_sem_assinatura' } };
    const sub = await this.stripe.lerAssinatura(subId);
    if (!sub) return this.divergencia({ assinatura: subId, motivo: 'assinatura_inexistente' });
    const desfecho = await this.aplicar(sub, { origem: evento.type });
    const clinicaId = desfecho.detalhes?.clinica_id;
    if (desfecho.resultado !== 'processado' || typeof clinicaId !== 'string') return desfecho;
    await this.sino.avisar({
      clinicaId,
      titulo: 'Pagamento da assinatura recusado',
      texto:
        'A Stripe não conseguiu cobrar a assinatura do PerFisio. Atualize o cartão em Assinatura para manter os módulos contratados.',
      link: '/app/assinatura.html',
    });
    return { resultado: 'processado', detalhes: { ...desfecho.detalhes, aviso_no_sino: true } };
  }

  // ---------------------------------------------------------------- o cancelamento e a rotina

  /**
   * Cancela na Stripe a assinatura da clínica excluída que espera o
   * cancelamento (`cancelamento_pendente_em`), numa transação própria no
   * escopo da plataforma: depois do commit da exclusão e pela rotina (R24).
   * Se a Stripe falha, a transação é desfeita e a marca fica para a próxima
   * rodada. Restaurada antes disso, a clínica não tem mais a marca, e nada é
   * cancelado.
   */
  async cancelarDaClinicaExcluida(clinicaId: string): Promise<'cancelada' | 'nada_a_cancelar'> {
    return this.banco.comoPlataforma(`cancelar-assinatura:${clinicaId}`, async () => {
      const db = this.banco.db();
      const clinica = await db
        .selectFrom('clinicas')
        .select(['id', 'stripe_subscription_id', 'cancelamento_pendente_em', 'excluida_em'])
        .where('id', '=', clinicaId)
        .forUpdate()
        .executeTakeFirst();
      if (!clinica?.cancelamento_pendente_em || !clinica.excluida_em) return 'nada_a_cancelar';
      const subId = clinica.stripe_subscription_id;
      let status: string | null = null;
      if (subId) {
        // Já cancelada (ou que a Stripe não conhece mais) não se cancela de novo
        const atual = await this.stripe.lerAssinatura(subId);
        const cancelada =
          atual && !['canceled', 'incomplete_expired'].includes(atual.status)
            ? await this.stripe.cancelarAssinatura(subId)
            : atual;
        status = cancelada?.status ?? 'inexistente';
      }
      // O espelho fica sem a assinatura (o customer.subscription.deleted que chegar depois é `ignorado` ou repete isto)
      await db
        .updateTable('clinicas')
        .set({
          stripe_subscription_id: null,
          assinatura_status: subId ? 'cancelado' : sql<string>`assinatura_status`,
          licencas: 0,
          plano_social: subId ? false : sql<boolean>`plano_social`,
          plano_cursos: subId ? false : sql<boolean>`plano_cursos`,
          cancelamento_pendente_em: null,
        })
        .where('id', '=', clinicaId)
        .execute();
      await this.auditoria.registrar({
        acao: 'assinatura.cancelada',
        recurso: 'clinica',
        recursoId: clinicaId,
        clinicaId,
        detalhes: { assinatura: subId, status_na_stripe: status, motivo: 'clinica_excluida' },
      });
      return 'cancelada';
    });
  }

  /**
   * A rotina `assinaturas` (diária, docs/desenho.md, 6): repete o cancelamento
   * das clínicas excluídas que ainda o esperam e sincroniza as assinaturas
   * vivas (cobre o webhook perdido). A rodada só lê; a Stripe é chamada
   * depois do commit, e cada clínica grava numa transação própria: a falha
   * de uma não segura as outras.
   */
  private async rotina(): Promise<Record<string, number | string>> {
    if (!this.stripe.ligada()) return { stripe: 'desligada' };
    const db = this.banco.db();
    const pendentes = await db
      .selectFrom('clinicas')
      .select('id')
      .where('cancelamento_pendente_em', 'is not', null)
      .orderBy('cancelamento_pendente_em')
      .execute();
    const vivas = await db
      .selectFrom('clinicas')
      .select('id')
      .where('stripe_subscription_id', 'is not', null)
      .where('cancelamento_pendente_em', 'is', null)
      .orderBy('id')
      .execute();
    await this.banco.depoisDoCommit(async () => {
      for (const { id } of pendentes) {
        await this.cancelarDaClinicaExcluida(id).catch((erro: unknown) =>
          this.logger.warn(
            { err: erro, clinicaId: id },
            'O cancelamento da assinatura falhou: fica para a próxima rodada',
          ),
        );
      }
      for (const { id } of vivas) {
        await this.sincronizarPelaRotina(id).catch((erro: unknown) =>
          this.logger.warn({ err: erro, clinicaId: id }, 'A sincronização da assinatura falhou'),
        );
      }
    });
    return { cancelamentos: pendentes.length, sincronizacoes: vivas.length };
  }

  private async sincronizarPelaRotina(clinicaId: string): Promise<void> {
    await this.banco.comoPlataforma(`sincronizar-assinatura:${clinicaId}`, async () => {
      const clinica = await this.banco
        .db()
        .selectFrom('clinicas')
        .select(['stripe_customer_id', 'stripe_subscription_id'])
        .where('id', '=', clinicaId)
        .executeTakeFirst();
      if (!clinica?.stripe_customer_id) return;
      const escolhida = escolherAssinatura(
        await this.stripe.listarAssinaturas(clinica.stripe_customer_id),
        clinica.stripe_subscription_id,
      );
      if (escolhida) await this.aplicar(escolhida, { clinicaEsperada: clinicaId, origem: 'rotina' });
    });
  }

  // ---------------------------------------------------------------- apoio

  /** A clínica ativa, travada até o fim da transação (as escritas da assinatura não se cruzam) */
  private async travar(): Promise<ClinicaParaCobrar> {
    return this.banco
      .db()
      .selectFrom('clinicas')
      .select(['id', 'nome', 'email', 'stripe_customer_id', 'stripe_subscription_id'])
      .where('id', '=', this.contexto.clinicaObrigatoria())
      .forUpdate()
      .executeTakeFirstOrThrow();
  }

  /** A assinatura gravada, lida da Stripe e conferida (do cliente desta clínica) */
  private async assinaturaDa(clinica: ClinicaParaCobrar, addOn: boolean): Promise<AssinaturaStripe> {
    if (!clinica.stripe_subscription_id) throw semAssinatura(addOn);
    const sub = await this.stripe.lerAssinatura(clinica.stripe_subscription_id);
    if (!sub || idDe(sub.customer) !== clinica.stripe_customer_id) throw assinaturaDivergente();
    return sub;
  }

  /**
   * O cliente da clínica na Stripe; sem ele, cria (com o e-mail da clínica,
   * ou o de quem pede) e grava, no escopo da plataforma. A Idempotency-Key
   * por clínica faz a Stripe devolver o mesmo cliente se a transação daqui
   * cair depois da chamada.
   */
  private async clienteDa(clinica: ClinicaParaCobrar): Promise<string> {
    if (clinica.stripe_customer_id) return clinica.stripe_customer_id;
    const eu = await this.banco
      .db()
      .selectFrom('usuarios')
      .select('email')
      .where('id', '=', this.contexto.usuarioObrigatorio())
      .executeTakeFirst();
    const { id } = await this.stripe.criarCliente({
      nome: clinica.nome,
      email: clinica.email ?? eu?.email ?? null,
      clinicaId: clinica.id,
    });
    await this.banco.lerComoPlataforma('cliente-da-stripe', (db) =>
      db.updateTable('clinicas').set({ stripe_customer_id: id }).where('id', '=', clinica.id).execute(),
    );
    await this.auditoria.registrar({
      acao: 'assinatura.cliente_criado',
      recurso: 'clinica',
      recursoId: clinica.id,
      detalhes: { cliente: id },
    });
    clinica.stripe_customer_id = id;
    return id;
  }

  /** Os profissionais ativos (as licenças que o Checkout e o ajuste cobram) */
  private async fichasAtivas(clinicaId: string): Promise<number> {
    const r = await this.banco
      .db()
      .selectFrom('fisios')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('clinica_id', '=', clinicaId)
      .where('ativo', '=', true)
      .where('excluido_em', 'is', null)
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  /** As consultas não canceladas do mês de hoje em São Paulo (R25) */
  private async consultasDoMes(clinicaId: string): Promise<number> {
    const { inicio, fim } = mesDe(this.calendario.hoje());
    const r = await this.banco
      .db()
      .selectFrom('agendamentos')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('clinica_id', '=', clinicaId)
      .where('excluido_em', 'is', null)
      .where('status', '<>', 'cancelada')
      .where('data', '>=', sql<string>`${inicio}::date`)
      .where('data', '<', sql<string>`${fim}::date`)
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  /** A tela da assinatura no sistema, sempre do APP_URL (nunca do Host, R21) */
  private urlDaTela(sufixo: string): string {
    return `${this.config.APP_URL.replace(/\/+$/, '')}/app/assinatura.html${sufixo}`;
  }

  /** A divergência esperada: o evento fica `divergente` e o log acusa (o suporte confere) */
  private divergencia(detalhes: Record<string, string>): DesfechoDoEvento {
    this.logger.warn(detalhes, 'Assinatura da Stripe divergente: nada mudou');
    return { resultado: 'divergente', detalhes };
  }
}
