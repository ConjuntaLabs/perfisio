import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import type { ClinicasMapa } from '../../infra/banco/tipos.gerados.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { CodigosPublicos, hashDoCodigo, normalizarCodigo } from '../../infra/codigos/codigos.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { EmailService } from '../../infra/email/email.service.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { Ganchos } from '../../infra/ganchos/ganchos.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { padraoDeBusca } from '../../infra/listas/busca.js';
import { captchaInvalido } from '../identidade/erros.js';
import { TIPOS_DO_MAPA } from './importacao.js';
import type { ClaimDto, FiltroDasCidadesDto, FiltroDoDiretorioDto } from './dto.js';

/** O pedido de claim: 5 por IP por hora, e 10 por ficha por dia (a mesma ficha pedida sem parar) */
export const CLAIMS_POR_IP = { limite: 5, janelaMs: HORA };
export const CLAIMS_POR_FICHA = { limite: 10, janelaMs: 24 * HORA };
/** O quadro público: 24 por página (= `main`) */
export const FICHAS_POR_PAGINA = 24;
const ULTIMA_PAGINA = 5000;
const FRASE_DO_CODIGO = 'Código não encontrado.';

/** As colunas da ficha que o diretório mostra (MAPA_COLS do `main`) */
export const COLUNAS_DA_FICHA = [
  'm.id',
  'm.place_id',
  'm.slug',
  'm.nome',
  'm.tipo',
  'm.categoria',
  'm.endereco',
  'm.rua',
  'm.bairro',
  'm.cidade',
  'm.uf',
  'm.cep',
  'm.telefone',
  'm.site',
  'm.lat',
  'm.lng',
  'm.status',
  'm.clinica_id',
  'm.criado_em',
] as const;

type LinhaDaFicha = Pick<
  Selectable<ClinicasMapa>,
  | 'id'
  | 'place_id'
  | 'slug'
  | 'nome'
  | 'tipo'
  | 'categoria'
  | 'endereco'
  | 'rua'
  | 'bairro'
  | 'cidade'
  | 'uf'
  | 'cep'
  | 'telefone'
  | 'site'
  | 'lat'
  | 'lng'
  | 'status'
  | 'clinica_id'
  | 'criado_em'
>;

/** A ficha como o `main` devolvia: lat e lng em número (`::float8`) */
export function fichaNaSaida(m: LinhaDaFicha) {
  return {
    id: m.id,
    place_id: m.place_id,
    slug: m.slug,
    nome: m.nome,
    tipo: m.tipo,
    categoria: m.categoria,
    endereco: m.endereco,
    rua: m.rua,
    bairro: m.bairro,
    cidade: m.cidade,
    uf: m.uf,
    cep: m.cep,
    telefone: m.telefone,
    site: m.site,
    lat: m.lat === null ? null : Number(m.lat),
    lng: m.lng === null ? null : Number(m.lng),
    status: m.status,
    clinica_id: m.clinica_id,
    criado_em: m.criado_em,
  };
}

export function fichaNaoEncontrada(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Clínica não encontrada.', HttpStatus.NOT_FOUND);
}

/** O estado de duas letras, ou nada (o `main` ignora o que não serve) */
function ufDoFiltro(uf: string | null | undefined): string | null {
  return uf && /^[A-Za-z]{2}$/.test(uf) ? uf.toUpperCase() : null;
}

/**
 * O diretório de clínicas (o `main` do antigo, 3e19717 e e35e05a): o quadro
 * público em /clinicas (só o que não está oculto, e só as colunas da ficha:
 * o claim e o funil ficam em tabelas que o público não lê), o pedido de claim
 * com o código próprio de 130 bits (CLI-) e o fechamento do claim no
 * cadastro e no Google (o gancho `clinica-criada`).
 */
@Injectable()
export class ClinicasMapaService implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly codigos: CodigosPublicos,
    private readonly captcha: Captcha,
    private readonly limitador: Limitador,
    private readonly email: EmailService,
    private readonly ganchos: Ganchos,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('ClinicasMapa');
  }

  onModuleInit(): void {
    this.ganchos.registrar('clinica-criada', (dados) =>
      dados.claim ? this.fecharClaim(dados.clinicaId, dados.claim) : Promise.resolve(),
    );
  }

  // ---------------------------------------------------------------- o quadro público

  /** GET /api/public/clinicas-mapa (= `main`): 24 por página, as assumidas por último, depois o nome */
  async quadro(filtro: FiltroDoDiretorioDto) {
    const db = this.banco.db();
    let consulta = db.selectFrom('clinicas_mapa as m');
    const uf = ufDoFiltro(filtro.uf);
    if (uf) consulta = consulta.where('m.uf', '=', uf);
    if (filtro.cidade) consulta = consulta.where('m.cidade', '=', filtro.cidade);
    if (filtro.tipo && (TIPOS_DO_MAPA as readonly string[]).includes(filtro.tipo)) {
      consulta = consulta.where('m.tipo', '=', filtro.tipo);
    }
    if (filtro.q) {
      const padrao = padraoDeBusca(filtro.q);
      consulta = consulta.where((eb) =>
        eb.or([eb('m.nome', 'ilike', padrao), eb('m.bairro', 'ilike', padrao), eb('m.cidade', 'ilike', padrao)]),
      );
    }
    const pagina = Math.min(Math.max(Number.parseInt(filtro.pagina ?? '', 10) || 1, 1), ULTIMA_PAGINA);
    const lista = await consulta
      .select(COLUNAS_DA_FICHA)
      .orderBy(sql`m.status = 'claimada'`)
      .orderBy('m.nome')
      .orderBy('m.id')
      .limit(FICHAS_POR_PAGINA)
      .offset((pagina - 1) * FICHAS_POR_PAGINA)
      .execute();
    const { n } = await consulta.select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
    const total = Number(n);
    return {
      clinicas: lista.map(fichaNaSaida),
      total,
      pagina,
      por_pagina: FICHAS_POR_PAGINA,
      paginas: Math.ceil(total / FICHAS_POR_PAGINA),
    };
  }

  /** GET /api/public/clinicas-mapa/filtros (= `main`): os estados com a contagem e, num estado, as cidades */
  async filtros(filtro: FiltroDasCidadesDto) {
    const db = this.banco.db();
    const ufs = await db
      .selectFrom('clinicas_mapa')
      .select((eb) => ['uf', eb.fn.countAll<string>().as('n')])
      .where('uf', 'is not', null)
      .groupBy('uf')
      .orderBy('uf')
      .execute();
    const uf = ufDoFiltro(filtro.uf);
    const cidades = uf
      ? await db
          .selectFrom('clinicas_mapa')
          .select((eb) => ['cidade', eb.fn.countAll<string>().as('n')])
          .where('uf', '=', uf)
          .where('cidade', 'is not', null)
          .groupBy('cidade')
          .orderBy('n', 'desc')
          .orderBy('cidade')
          .limit(400)
          .execute()
      : [];
    return {
      ufs: ufs.map((u) => ({ uf: u.uf as string, n: Number(u.n) })),
      cidades: cidades.map((c) => ({ cidade: c.cidade as string, n: Number(c.n) })),
    };
  }

  /** GET /api/public/clinicas-mapa/:slug (= `main`) */
  async ficha(slug: string) {
    const m = await this.banco
      .db()
      .selectFrom('clinicas_mapa as m')
      .select(COLUNAS_DA_FICHA)
      .where('m.slug', '=', slug.trim().toLowerCase())
      .executeTakeFirst();
    if (!m) throw fichaNaoEncontrada();
    return fichaNaSaida(m);
  }

  // ---------------------------------------------------------------- o SEO das páginas do diretório

  /**
   * GET /api/public/seo/clinicas (o `main`: /clinicas): o título, o canônico
   * e o `indexar` (CLINICAS_MAPA_INDEXAR): sem ele, o `front` responde com
   * `X-Robots-Tag: noindex, follow` (23 mil fichas de terceiros parecidas são
   * conteúdo raso para o buscador).
   */
  seoDoQuadro() {
    const url = this.urlDoSite('/clinicas');
    return {
      canonico: url,
      titulo: 'Clínicas de fisioterapia do Brasil — encontre a sua e assuma a ficha | PerFisio',
      descricao:
        'Levantamos as clínicas de fisioterapia, estúdios de pilates e fisioterapeutas do Brasil. ' +
        'Ache a sua, confira os dados e assuma a ficha para começar a usar o PerFisio.',
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        inLanguage: 'pt-BR',
        name: 'Clínicas de fisioterapia do Brasil',
        url,
      },
      indexar: this.config.CLINICAS_MAPA_INDEXAR,
    };
  }

  /** GET /api/public/seo/clinica-mapa/:slug (o `main`: /clinicas/:slug): a ficha no window.__PF.clinica */
  async seoDaFicha(slug: string) {
    const clinica = await this.ficha(slug);
    const onde = clinica.cidade ? clinica.cidade.replace(/\s*\/\s*/, ' - ') : 'Brasil';
    return {
      canonico: this.urlDoSite(`/clinicas/${clinica.slug}`),
      titulo: `${clinica.nome} — ${onde} | PerFisio`,
      descricao:
        `${clinica.nome}${clinica.categoria ? `, ${clinica.categoria.toLowerCase()}` : ''} em ${onde}. ` +
        'É a sua clínica? Assuma a ficha e comece a usar o PerFisio.',
      indexar: this.config.CLINICAS_MAPA_INDEXAR,
      pf: { clinica },
    };
  }

  // ---------------------------------------------------------------- o claim

  /**
   * POST /api/public/clinicas-mapa/:slug/claim (201, = `main`): o pedido
   * ganha o código próprio (CLI-, 130 bits), que aparece só nesta resposta e
   * no e-mail da equipe. Pedir de novo não muda o pedido de antes nem devolve
   * o código dele; a ficha já assumida dá 409. A ficha fica "claim pedido" e o
   * funil anda para contato.
   */
  async pedirClaim(slug: string, dto: ClaimDto): Promise<{ codigo: string; cadastro: string }> {
    const { ip } = this.contexto.atual();
    const limite = await this.limitador.registrar(`claim:ip:${ip ?? '-'}`, CLAIMS_POR_IP);
    if (!limite.permitido) throw erroDeLimite(limite);
    if (!(await this.captcha.verificar(dto.captcha, ip))) throw captchaInvalido();
    const db = this.banco.db();
    const ficha = await db
      .selectFrom('clinicas_mapa')
      .select(['id', 'nome', 'cidade', 'status'])
      .where('slug', '=', slug.trim().toLowerCase())
      .executeTakeFirst();
    if (!ficha) throw fichaNaoEncontrada();
    if (ficha.status === 'claimada') {
      throw new ErroDeNegocio(
        'CLINICA_JA_ASSUMIDA',
        'Esta clínica já está no PerFisio. Entre com a sua conta.',
        HttpStatus.CONFLICT,
      );
    }
    const porFicha = await this.limitador.registrar(`claim:ficha:${ficha.id}`, CLAIMS_POR_FICHA);
    if (!porFicha.permitido) throw erroDeLimite(porFicha);

    const { codigo, hash, cifrado } = this.codigos.novo('CLI');
    const claimId = randomUUID();
    // No escopo público, o pedido só entra (insercao_publica, sem RETURNING)
    await db
      .insertInto('clinicas_mapa_claims')
      .values({
        id: claimId,
        clinica_mapa_id: ficha.id,
        codigo_hash: hash,
        codigo_cifrado: cifrado,
        nome: dto.nome,
        email: dto.email,
        telefone: dto.telefone,
        cargo: dto.cargo ?? null,
        obs: dto.obs ?? null,
      })
      .execute();
    await sql`select app.registrar_claim(${ficha.id}::uuid)`.execute(db);
    await this.auditoria.registrar({
      acao: 'clinica_mapa.claim_pedido',
      recurso: 'clinica_mapa',
      recursoId: ficha.id,
      detalhes: { claim_id: claimId },
    });
    const cadastro = `/cadastro?claim=${codigo}`;
    if (this.config.COMERCIAL_EMAIL) {
      await this.email.enviarModelo('claim_recebido', this.config.COMERCIAL_EMAIL, {
        Ficha: ficha.nome,
        Cidade: ficha.cidade ?? '—',
        Nome: dto.nome,
        Email: dto.email,
        Telefone: dto.telefone,
        Cargo: dto.cargo ?? '—',
        Obs: dto.obs ?? '',
        Codigo: codigo,
        CadastroURL: `${this.config.APP_URL.replace(/\/+$/, '')}${cadastro}`,
      });
    }
    return { codigo, cadastro };
  }

  /**
   * GET /api/public/claim/:codigo (= `main`): o que o cadastro preenche. Só o
   * pedido ainda não usado, de ficha não assumida (o código usado, o da ficha
   * assumida por outro pedido e o da ficha oculta dão 404), com os limites da
   * busca por código (60 por IP por hora; a 21ª errada dá 429).
   */
  async doCodigo(bruto: string) {
    const { hash } = await this.codigos.hashParaBuscar(bruto, 'CLI', FRASE_DO_CODIGO);
    const { rows } = await sql<{
      nome: string;
      cidade: string | null;
      telefone: string | null;
      endereco: string | null;
      site: string | null;
      claim_nome: string;
      claim_email: string;
      claim_telefone: string;
      status: string;
    }>`
      select nome, cidade, telefone, endereco, site, claim_nome, claim_email, claim_telefone, status
        from app.claim_do_codigo(${hash})`.execute(this.banco.db());
    const achado = rows[0];
    if (!achado) throw await this.codigos.errou(FRASE_DO_CODIGO);
    return achado;
  }

  private urlDoSite(caminho: string): string {
    return `${this.config.SITE_URL.replace(/\/+$/, '')}${caminho}`;
  }

  /**
   * O gancho `clinica-criada` (o cadastro e o Google, no escopo da
   * plataforma): o código do claim liga a ficha à clínica que nasceu, uma vez
   * só (o pedido usado e a ficha já assumida não mudam), o funil vira
   * cliente e o telefone e o endereço da ficha entram na clínica nova, se ela
   * ainda não tem. Nunca derruba o cadastro: o problema fica no log (num
   * savepoint, que se desfaz sozinho).
   */
  private async fecharClaim(clinicaId: string, bruto: string): Promise<void> {
    const codigo = normalizarCodigo(bruto, 'CLI');
    if (!codigo) {
      this.logger.warn({ clinicaId }, 'Claim com código fora do formato: o cadastro segue sem ele');
      return;
    }
    try {
      await this.banco.lerComoPlataforma('claim', async (db) => {
        const pedido = await db
          .selectFrom('clinicas_mapa_claims as k')
          .innerJoin('clinicas_mapa as m', 'm.id', 'k.clinica_mapa_id')
          .select(['k.id', 'k.clinica_mapa_id', 'm.status', 'm.telefone', 'm.endereco'])
          .where('k.codigo_hash', '=', hashDoCodigo(codigo))
          .where('k.usado_em', 'is', null)
          .forUpdate()
          .executeTakeFirst();
        if (!pedido || !['nova', 'claim_pendente'].includes(pedido.status)) {
          this.logger.warn({ clinicaId }, 'Claim usado, de ficha assumida ou oculta: o cadastro segue sem ele');
          return;
        }
        await db
          .updateTable('clinicas_mapa_claims')
          .set({ usado_em: sql<Date>`now()`, clinica_id: clinicaId })
          .where('id', '=', pedido.id)
          .execute();
        await db
          .updateTable('clinicas_mapa')
          .set({ status: 'claimada', clinica_id: clinicaId })
          .where('id', '=', pedido.clinica_mapa_id)
          .execute();
        await db
          .insertInto('clinicas_mapa_funil')
          .values({ clinica_mapa_id: pedido.clinica_mapa_id, funil: 'cliente' })
          .onConflict((oc) => oc.column('clinica_mapa_id').doUpdateSet({ funil: 'cliente' }))
          .execute();
        // O que já se sabia da clínica entra na conta nova, sem ninguém redigitar (nas regras da coluna)
        const telefone = pedido.telefone && /^\d{10,13}$/.test(pedido.telefone) ? pedido.telefone : null;
        const endereco = pedido.endereco && pedido.endereco.length <= 300 ? pedido.endereco : null;
        if (telefone || endereco) {
          await db
            .updateTable('clinicas')
            .set((eb) => ({
              telefone: eb.fn.coalesce('telefone', eb.val(telefone)),
              endereco: eb.fn.coalesce('endereco', eb.val(endereco)),
            }))
            .where('id', '=', clinicaId)
            .execute();
        }
        await this.auditoria.registrar({
          acao: 'clinica_mapa.assumida',
          recurso: 'clinica_mapa',
          recursoId: pedido.clinica_mapa_id,
          clinicaId,
          detalhes: { claim_id: pedido.id },
        });
      });
    } catch (erro) {
      this.logger.warn({ err: erro, clinicaId }, 'Claim não fechado: o cadastro segue');
    }
  }
}
