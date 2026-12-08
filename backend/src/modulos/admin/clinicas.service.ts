import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { SessoesService } from '../../infra/acesso/sessoes.service.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import type { JsonObject } from '../../infra/banco/tipos.gerados.js';
import { Calendario } from '../../infra/datas/calendario.js';
import { EmailService } from '../../infra/email/email.service.js';
import { LINHAS_PARA_O_TETO } from '../../infra/listas/teto.js';
import { numeroComoAntes, reaisComoAntes } from '../../infra/numeros/numeros.js';
import { credenciaisDaEquipe } from '../identidade/credenciais.js';
import { EntradaService, type Origem, type UsuarioNaResposta } from '../identidade/entrada.service.js';
import { emailEmUso } from '../identidade/erros.js';
import { ImpersonacaoService } from '../identidade/impersonacao.service.js';
import { links } from '../identidade/links.js';
import { exigirSenhaValida, hashSenha } from '../identidade/senhas.js';
import { TokensDeEmailService } from '../identidade/tokens-de-email.service.js';
import { AssinaturasService } from '../stripe/assinaturas.service.js';
import { clinicaNaoEncontrada } from './comum.js';
import type { AlterarClinicaAdminDto, CriarClinicaDto } from './dto.js';
import { IndicadoresComerciais } from './indicadores.js';

const FUSO = 'America/Sao_Paulo';

/** Uma linha de GET /api/admin/clinicas (= antigo L2 §2.7) */
export interface ClinicaNaLista {
  id: string;
  nome: string;
  email: string | null;
  endereco: string | null;
  ativa: boolean;
  plano_social: boolean;
  plano_cursos: boolean;
  criado_em: Date;
  excluida_em: Date | null;
  assinatura_status: string;
  licencas: number;
  assinante: boolean;
  dominio: string | null;
  dominio_status: string;
  visivel: boolean | null;
  usuarios: number;
  pacientes: number;
  leads: number;
  sessoes_30d: number;
  receita: string;
  ult_atividade: Date | null;
}

/** GET /api/admin/metricas (= antigo) */
export interface Metricas {
  clinicas: number;
  clinicas_ativas: number;
  no_diretorio: number;
  pacientes: number;
  sessoes_30d: number;
  leads_site: number;
  receita_total: string;
  clinicas_por_mes: Array<{ mes: string; novas: number }>;
}

/** 'AAAA-MM-DD' menos `dias` */
function menosDias(data: string, dias: number): string {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - dias);
  return d.toISOString().slice(0, 10);
}

/** O 1º dia do mês `meses` antes do de `data` */
function inicioDoMes(data: string, mesesAntes: number): string {
  const [ano, mes] = data.split('-').map(Number) as [number, number];
  const total = ano * 12 + (mes - 1) - mesesAntes;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-01`;
}

const contagem = (valor: string | number | bigint | null | undefined) => Number(valor ?? 0);

/** O mais recente de dois instantes (GREATEST do antigo, que ignora o nulo) */
function maisRecente(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

/**
 * As clínicas no painel do superadmin (docs/desenho.md, 4, P5, rotas 10–18),
 * no escopo da plataforma (@DaPlataforma): a lista com as contagens, as
 * métricas, o cadastro pelo mesmo criador da P1, o detalhe, a edição (os
 * add-ons à mão), a desativação e a exclusão (as sessões caem, R7; a
 * assinatura é cancelada na Stripe depois do commit, R24), a restauração e a
 * impersonação (R14). A auditoria de cada ação sai na trilha da clínica.
 */
@Injectable()
export class AdminClinicasService {
  constructor(
    private readonly banco: BancoService,
    private readonly auditoria: AuditoriaService,
    private readonly sessoes: SessoesService,
    private readonly entrada: EntradaService,
    private readonly impersonacao: ImpersonacaoService,
    private readonly tokens: TokensDeEmailService,
    private readonly email: EmailService,
    private readonly assinaturas: AssinaturasService,
    private readonly indicadores: IndicadoresComerciais,
    private readonly calendario: Calendario,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('AdminClinicas');
  }

  /**
   * GET /api/admin/clinicas: todas, as mais novas primeiro, com as contagens.
   * As sessões são as dos últimos 30 dias de São Paulo em diante (como o
   * antigo, `data >= hoje - 30`), sem as excluídas; os leads e a receita vêm
   * da P4 (IndicadoresComerciais).
   */
  async listar(): Promise<ClinicaNaLista[]> {
    const desde = menosDias(this.calendario.hoje(), 30);
    const linhas = await this.banco
      .db()
      .selectFrom('clinicas as c')
      .select((eb) => [
        'c.id',
        'c.nome',
        'c.email',
        'c.endereco',
        'c.ativa',
        'c.plano_social',
        'c.plano_cursos',
        'c.criado_em',
        'c.excluida_em',
        'c.assinatura_status',
        'c.licencas',
        'c.stripe_subscription_id',
        'c.dominio',
        'c.dominio_status',
        sql<boolean | null>`(c.perfil ->> 'visivel')::boolean`.as('visivel'),
        eb
          .selectFrom('membros_clinica as m')
          .select((e) => e.fn.countAll<string>().as('n'))
          .whereRef('m.clinica_id', '=', 'c.id')
          .as('usuarios'),
        eb
          .selectFrom('pacientes as p')
          .select((e) => e.fn.countAll<string>().as('n'))
          .whereRef('p.clinica_id', '=', 'c.id')
          .where('p.excluido_em', 'is', null)
          .as('pacientes'),
        eb
          .selectFrom('agendamentos as a')
          .select((e) => e.fn.countAll<string>().as('n'))
          .whereRef('a.clinica_id', '=', 'c.id')
          .where('a.excluido_em', 'is', null)
          .where('a.data', '>=', sql<string>`${desde}::date`)
          .as('sessoes_30d'),
        eb
          .selectFrom('agendamentos as a')
          .select((e) => e.fn.max('a.criado_em').as('x'))
          .whereRef('a.clinica_id', '=', 'c.id')
          .as('ultima_sessao'),
        eb
          .selectFrom('membros_clinica as m')
          .innerJoin('usuarios as u', 'u.id', 'm.usuario_id')
          .select((e) => e.fn.max('u.ultimo_acesso_em').as('x'))
          .whereRef('m.clinica_id', '=', 'c.id')
          .as('ultimo_acesso'),
      ])
      .orderBy('c.criado_em', 'desc')
      .orderBy('c.id')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    const comerciais = await this.indicadores.porClinica(linhas.map((l) => l.id));
    return linhas.map((c) => {
      const comercial = comerciais.get(c.id);
      return {
        id: c.id,
        nome: c.nome,
        email: c.email,
        endereco: c.endereco,
        ativa: c.ativa,
        plano_social: c.plano_social,
        plano_cursos: c.plano_cursos,
        criado_em: c.criado_em,
        excluida_em: c.excluida_em,
        assinatura_status: c.assinatura_status,
        licencas: c.licencas,
        assinante: c.stripe_subscription_id !== null,
        dominio: c.dominio,
        dominio_status: c.dominio_status,
        visivel: c.visivel,
        usuarios: contagem(c.usuarios),
        pacientes: contagem(c.pacientes),
        leads: comercial?.leads ?? 0,
        sessoes_30d: contagem(c.sessoes_30d),
        receita: numeroComoAntes(comercial?.receita ?? '0') ?? '0',
        ult_atividade: maisRecente((c.ultima_sessao as Date | null) ?? null, (c.ultimo_acesso as Date | null) ?? null),
      };
    });
  }

  /** GET /api/admin/metricas: os totais e as clínicas novas por mês (os 6 meses de São Paulo até este) */
  async metricas(): Promise<Metricas> {
    const hoje = this.calendario.hoje();
    const desde = menosDias(hoje, 30);
    const inicio = inicioDoMes(hoje, 5);
    const { rows } = await sql<{
      clinicas: string;
      clinicas_ativas: string;
      no_diretorio: string;
      pacientes: string;
      sessoes_30d: string;
    }>`
      select
        (select count(*) from clinicas where excluida_em is null) as clinicas,
        (select count(*) from clinicas where ativa) as clinicas_ativas,
        (select count(*) from clinicas where ativa and (perfil ->> 'visivel')::boolean is true) as no_diretorio,
        (select count(*) from pacientes where excluido_em is null) as pacientes,
        (select count(*) from agendamentos where excluido_em is null and data >= ${desde}::date) as sessoes_30d
    `.execute(this.banco.db());
    const porMes = await sql<{ mes: string; novas: string }>`
      select to_char(date_trunc('month', criado_em at time zone ${FUSO}), 'YYYY-MM') as mes, count(*) as novas
        from clinicas
       where criado_em >= (${inicio}::date)::timestamp at time zone ${FUSO}
       group by 1
       order by 1`.execute(this.banco.db());
    const totais = rows[0];
    const comercial = await this.indicadores.daPlataforma();
    return {
      clinicas: contagem(totais?.clinicas),
      clinicas_ativas: contagem(totais?.clinicas_ativas),
      no_diretorio: contagem(totais?.no_diretorio),
      pacientes: contagem(totais?.pacientes),
      sessoes_30d: contagem(totais?.sessoes_30d),
      leads_site: comercial.leads_site,
      receita_total: numeroComoAntes(comercial.receita_total) ?? '0',
      clinicas_por_mes: porMes.rows.map((m) => ({ mes: m.mes, novas: contagem(m.novas) })),
    };
  }

  /**
   * POST /api/admin/clinicas: o mesmo criador do cadastro (a clínica, o
   * gestor com a senha dada, a ficha, o vínculo de origem `plataforma`, os
   * slugs e os pacotes pelo gancho), mais o e-mail de confirmação.
   */
  async criar(dto: CriarClinicaDto): Promise<{ id: string; nome: string; email: string }> {
    exigirSenhaValida(dto.senha);
    if (await credenciaisDaEquipe(this.banco.db(), dto.email)) throw emailEmUso();
    const criada = await this.entrada.criarClinicaComGestor({
      clinica: dto.nome,
      nome: dto.gestor_nome,
      email: dto.email,
      senhaHash: await hashSenha(dto.senha),
      googleSub: null,
      verificado: false,
      origem: 'plataforma',
    });
    const extras = {
      ...(dto.telefone ? { telefone: dto.telefone } : {}),
      ...(dto.endereco ? { endereco: dto.endereco } : {}),
      ...(dto.plano_social ? { plano_social: true } : {}),
    };
    if (Object.keys(extras).length > 0) {
      await this.banco.db().updateTable('clinicas').set(extras).where('id', '=', criada.clinicaId).execute();
    }
    if (dto.plano_social) {
      await this.auditoria.registrar({
        acao: 'clinica.alterar',
        recurso: 'clinica',
        recursoId: criada.clinicaId,
        clinicaId: criada.clinicaId,
        detalhes: { campos: ['plano_social'], plano_social: true },
      });
    }
    const token = await this.tokens.emitir({ tipo: 'staff', usuarioId: criada.usuarioId }, 'confirmar_email');
    await this.email.enviarModelo('confirmar_email', dto.email, {
      Nome: dto.gestor_nome,
      ConfirmationURL: links.verificarEmailDaEquipe(this.config, token),
    });
    return { id: criada.clinicaId, nome: dto.nome, email: dto.email };
  }

  /** GET /api/admin/clinicas/:id: a clínica, as fichas (as excluídas no fim) e os usuários com acesso */
  async detalhe(clinicaId: string): Promise<Record<string, unknown>> {
    const db = this.banco.db();
    const c = await db
      .selectFrom('clinicas')
      .select([
        'id',
        'nome',
        'cnpj',
        'email',
        'telefone',
        'endereco',
        'horario',
        'ativa',
        'plano_social',
        'plano_cursos',
        'perfil',
        'assinatura_status',
        'licencas',
        'assinatura_fim',
        'stripe_subscription_id',
        'dominio',
        'dominio_status',
        'criado_em',
        'excluida_em',
      ])
      .where('id', '=', clinicaId)
      .executeTakeFirst();
    if (!c) throw clinicaNaoEncontrada();
    const fisios = await db
      .selectFrom('fisios')
      .select([
        'id',
        'nome',
        'crefito',
        'esp',
        'cor',
        'comissao',
        'ativo',
        'publico',
        'especialidades',
        'domiciliar',
        'bairro',
        'cidade',
        'valor_consulta',
        'whatsapp',
        'excluido_em',
        'foto_chave',
      ])
      .where('clinica_id', '=', clinicaId)
      .orderBy(sql`excluido_em is not null`)
      .orderBy('nome')
      .orderBy('id')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    const usuarios = await db
      .selectFrom('membros_clinica as m')
      .innerJoin('usuarios as u', 'u.id', 'm.usuario_id')
      .select(['u.id', 'u.nome', 'u.email', 'm.papel as perfil', 'u.ultimo_acesso_em as ultimo_acesso'])
      .where('m.clinica_id', '=', clinicaId)
      .orderBy('m.criado_em')
      .orderBy('m.id')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    const { stripe_subscription_id, perfil, ...resto } = c;
    return {
      ...resto,
      perfil: perfil as JsonObject,
      assinante: stripe_subscription_id !== null,
      fisios: fisios.map(({ foto_chave, valor_consulta, comissao, ...f }) => ({
        ...f,
        comissao: numeroComoAntes(comissao),
        preco: valor_consulta === null ? '' : `${reaisComoAntes(valor_consulta)} por consulta`,
        tem_foto: foto_chave !== null,
      })),
      usuarios,
    };
  }

  /**
   * PUT /api/admin/clinicas/:id: o campo ausente ou null não muda; "" limpa.
   * Os add-ons ligados à mão valem até a próxima sincronização com a Stripe
   * (= antigo): só a plataforma os grava (o gatilho planos_da_plataforma).
   */
  async alterar(clinicaId: string, dto: AlterarClinicaAdminDto): Promise<{ ok: true }> {
    const valores: Record<string, unknown> = {};
    for (const campo of ['nome', 'cnpj', 'email', 'telefone', 'endereco', 'horario'] as const) {
      const valor = dto[campo];
      if (valor === undefined || valor === null) continue;
      valores[campo] = valor === '' ? null : valor;
    }
    for (const plano of ['plano_social', 'plano_cursos'] as const) {
      if (typeof dto[plano] === 'boolean') valores[plano] = dto[plano];
    }
    const db = this.banco.db();
    const campos = Object.keys(valores).sort();
    const r =
      campos.length > 0
        ? await db.updateTable('clinicas').set(valores).where('id', '=', clinicaId).executeTakeFirst()
        : undefined;
    if (r ? r.numUpdatedRows === 0n : !(await this.existe(clinicaId))) throw clinicaNaoEncontrada();
    if (campos.length > 0) {
      await this.auditoria.registrar({
        acao: 'clinica.alterar',
        recurso: 'clinica',
        recursoId: clinicaId,
        clinicaId,
        detalhes: {
          campos,
          ...(typeof dto.plano_social === 'boolean' ? { plano_social: dto.plano_social } : {}),
          ...(typeof dto.plano_cursos === 'boolean' ? { plano_cursos: dto.plano_cursos } : {}),
        },
      });
    }
    return { ok: true };
  }

  /**
   * PATCH /api/admin/clinicas/:id: desativar ou reativar (a excluída, só
   * restaurando). Desativada, o guard já recusa a clínica na próxima
   * requisição (403 CLINICA_DESATIVADA), e caem as sessões de quem só tinha
   * vínculo com ela e as impersonações abertas nela (R7).
   */
  async mudarAtiva(clinicaId: string, ativa: boolean): Promise<{ id: string; nome: string; ativa: boolean }> {
    const c = await this.banco
      .db()
      .updateTable('clinicas')
      .set({ ativa })
      .where('id', '=', clinicaId)
      .where('excluida_em', 'is', null)
      .returning(['id', 'nome', 'ativa'])
      .executeTakeFirst();
    if (!c) throw clinicaNaoEncontrada('Clínica não encontrada (se foi excluída, restaure primeiro).');
    const revogadas = ativa ? 0 : await this.sessoes.aoTirarClinicaDoAr(clinicaId, 'clinica_desativada');
    await this.auditoria.registrar({
      acao: ativa ? 'clinica.reativar' : 'clinica.desativar',
      recurso: 'clinica',
      recursoId: clinicaId,
      clinicaId,
      detalhes: { sessoes_revogadas: revogadas },
    });
    return c;
  }

  /**
   * DELETE /api/admin/clinicas/:id: exclusão lógica (`excluida_em`, `ativa =
   * false`); as sessões que só serviam a ela e as impersonações caem. Com
   * assinatura, a marca `cancelamento_pendente_em` entra na mesma transação
   * e o cancelamento na Stripe sai depois do commit; se falhar, a marca fica
   * e a rotina `assinaturas` repete (R24).
   */
  async excluir(clinicaId: string): Promise<{
    ok: true;
    nome: string;
    usuarios_bloqueados: number;
    assinante: boolean;
    assinatura_status: string;
  }> {
    const db = this.banco.db();
    const c = await db
      .selectFrom('clinicas')
      .select(['id', 'nome', 'stripe_subscription_id', 'assinatura_status', 'excluida_em'])
      .where('id', '=', clinicaId)
      .forUpdate()
      .executeTakeFirst();
    if (!c || c.excluida_em) throw clinicaNaoEncontrada('Clínica não encontrada ou já excluída.');
    const assinante = c.stripe_subscription_id !== null;
    await db
      .updateTable('clinicas')
      .set({
        excluida_em: sql<Date>`now()`,
        ativa: false,
        cancelamento_pendente_em: assinante ? sql<Date>`now()` : null,
      })
      .where('id', '=', clinicaId)
      .execute();
    const membros = await db
      .selectFrom('membros_clinica')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('clinica_id', '=', clinicaId)
      .executeTakeFirstOrThrow();
    const revogadas = await this.sessoes.aoTirarClinicaDoAr(clinicaId, 'clinica_excluida');
    await this.auditoria.registrar({
      acao: 'clinica.excluir',
      recurso: 'clinica',
      recursoId: clinicaId,
      clinicaId,
      detalhes: { assinante, sessoes_revogadas: revogadas, cancelamento_pendente: assinante },
    });
    if (assinante) {
      await this.banco.depoisDoCommit(async () => {
        try {
          await this.assinaturas.cancelarDaClinicaExcluida(clinicaId);
        } catch (erro) {
          this.logger.warn(
            { err: erro, clinicaId },
            'O cancelamento da assinatura na Stripe falhou: a rotina assinaturas tenta de novo',
          );
        }
      });
    }
    return {
      ok: true,
      nome: c.nome,
      usuarios_bloqueados: contagem(membros.n),
      assinante,
      assinatura_status: c.assinatura_status,
    };
  }

  /**
   * POST /api/admin/clinicas/:id/restaurar: desfaz a exclusão (ativa de
   * novo). Não recria assinatura; o cancelamento que ainda não tinha saído
   * não sai mais (a marca vai embora com a exclusão).
   */
  async restaurar(clinicaId: string): Promise<{ ok: true; nome: string }> {
    const c = await this.banco
      .db()
      .updateTable('clinicas')
      .set({ excluida_em: null, ativa: true, cancelamento_pendente_em: null })
      .where('id', '=', clinicaId)
      .where('excluida_em', 'is not', null)
      .returning(['id', 'nome'])
      .executeTakeFirst();
    if (!c) throw clinicaNaoEncontrada('Clínica não está nas excluídas.');
    await this.auditoria.registrar({ acao: 'clinica.restaurar', recurso: 'clinica', recursoId: clinicaId, clinicaId });
    return { ok: true, nome: c.nome };
  }

  /** POST /api/admin/clinicas/:id/impersonar: a sessão de impersonação da P1 (60 min, marcada e auditada, R14) */
  impersonar(
    clinicaId: string,
    motivo: string | null,
    origem: Origem,
  ): Promise<{ token: string; usuario: UsuarioNaResposta & { impersonando: true } }> {
    return this.impersonacao.iniciar(clinicaId, motivo, origem);
  }

  private async existe(clinicaId: string): Promise<boolean> {
    const c = await this.banco.db().selectFrom('clinicas').select('id').where('id', '=', clinicaId).executeTakeFirst();
    return c !== undefined;
  }
}
