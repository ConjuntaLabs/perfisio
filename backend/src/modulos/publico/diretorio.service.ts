import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { ArmazenamentoPublico } from '../../infra/arquivos/armazenamento-publico.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import type { JsonValue } from '../../infra/banco/tipos.gerados.js';
import { slugificar } from '../equipe/slugs.js';
import {
  acharPerfil,
  cartaoDoPerfil,
  clinicaNaoEncontrada,
  COLUNAS_DO_CARTAO,
  listaDoCsv,
  primeiroNome,
  profissionalNaoEncontrado,
  UUID,
  type LinhaDoCartao,
} from './perfis.js';
import type { FiltroDosProfissionaisDto } from './dto.js';

/** A lista do diretório: até 60 (S:4214) */
const PROFISSIONAIS_NA_LISTA = 60;
/** Os colegas no perfil: até 6 (S:4237) */
const COLEGAS_NO_PERFIL = 6;
/** As cidades com perfil público ficam 5 minutos em memória (docs/desenho.md, 4.7.1, rota 2) */
const CIDADES_EM_CACHE_MS = 5 * 60_000;

/** As chaves do perfil da clínica que a página pública mostra (L2-17): nunca `visivel` nem chave estranha */
export const CHAVES_PUBLICAS_DO_PERFIL = ['titulo', 'bio', 'especialidades', 'faixa_preco', 'agenda_online'] as const;

/** O perfil da clínica só com as chaves públicas */
export function perfilPublicoDaClinica(perfil: JsonValue): Record<string, JsonValue> {
  const saida: Record<string, JsonValue> = {};
  if (perfil && typeof perfil === 'object' && !Array.isArray(perfil)) {
    for (const chave of CHAVES_PUBLICAS_DO_PERFIL) {
      const valor = (perfil as Record<string, JsonValue>)[chave];
      if (valor !== undefined) saida[chave] = valor;
    }
  }
  return saida;
}

/** A clínica aparece no site: `perfil.visivel` ligado (a tela de configurações nasce desligada; L2-17) */
export function clinicaVisivel(perfil: JsonValue): boolean {
  return !!perfil && typeof perfil === 'object' && !Array.isArray(perfil) && perfil['visivel'] === true;
}

/** A agenda online da clínica ligada (`perfil.agenda_online`) */
export function agendaOnlineLigada(perfil: JsonValue): boolean {
  return !!perfil && typeof perfil === 'object' && !Array.isArray(perfil) && perfil['agenda_online'] === true;
}

/** O host como veio (o do `front` no X-Forwarded-Host, ou o ?host=): minúsculas, sem porta nem ponto final */
export function hostLimpo(bruto: unknown): string | null {
  if (typeof bruto !== 'string') return null;
  const primeiro = bruto.split(',')[0]?.trim().toLowerCase() ?? '';
  const host = primeiro.replace(/:\d+$/, '').replace(/\.$/, '');
  return /^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(host) && host.length <= 253 ? host : null;
}

/** O host pedido: o ?host= (o `front` pergunta por ele), senão o X-Forwarded-Host que o `front` põe, senão o Host */
export function hostDaRequisicao(requisicao: Request, consulta?: string): string | null {
  return hostLimpo(consulta) ?? hostLimpo(requisicao.headers['x-forwarded-host']) ?? hostLimpo(requisicao.headers.host);
}

export interface CidadePublica {
  cidade: string;
  slug: string;
  total: number;
}

/**
 * O diretório público (docs/desenho.md, 4.7.1, rotas 1–6): a configuração
 * pública, as cidades, a lista dos profissionais (com a distância), o perfil
 * (com os colegas, os pacotes, a galeria e os locais), a página da clínica e
 * a clínica do domínio próprio. Tudo no escopo público: o banco só entrega o
 * que as políticas `publico` liberam (o perfil publicado, ativo, de clínica
 * no ar), e cada saída escolhe as colunas.
 */
@Injectable()
export class DiretorioService {
  private cidadesEmCache: { ate: number; valor: CidadePublica[] } | null = null;

  constructor(
    private readonly banco: BancoService,
    private readonly publico: ArmazenamentoPublico,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** GET /api/public/config: as chaves públicas do mapa, do Google e do Turnstile (o `turnstile` é novo) */
  configuracao() {
    return {
      mapbox: this.config.MAPBOX_TOKEN || null,
      google: this.config.GOOGLE_CLIENT_ID || null,
      turnstile: this.config.TURNSTILE_SITE_KEY || null,
    };
  }

  /** GET /api/public/cidades (= antigo, S:4617): as cidades com perfil público, a mais cheia primeiro */
  async cidades(): Promise<CidadePublica[]> {
    const agora = Date.now();
    if (this.cidadesEmCache && this.cidadesEmCache.ate > agora) return this.cidadesEmCache.valor;
    const valor = await this.cidadesAgora(this.banco.db());
    this.cidadesEmCache = { ate: agora + CIDADES_EM_CACHE_MS, valor };
    return valor;
  }

  /** As cidades sem o cache (o SEO da cidade e o sitemap conferem na hora) */
  async cidadesAgora(db: Trx): Promise<CidadePublica[]> {
    const linhas = await db
      .selectFrom('fisios as f')
      .innerJoin('clinicas as c', 'c.id', 'f.clinica_id')
      .select((eb) => ['f.cidade', eb.fn.countAll<string>().as('n')])
      .where('f.cidade', 'is not', null)
      .groupBy('f.cidade')
      .orderBy('n', 'desc')
      .orderBy('f.cidade')
      .execute();
    return linhas.map((l) => ({ cidade: l.cidade as string, slug: slugificar(l.cidade), total: Number(l.n) }));
  }

  /** Esquece as cidades guardadas (os testes) */
  esquecerCidades(): void {
    this.cidadesEmCache = null;
  }

  /** GET /api/public/profissionais (= antigo L1 §3.17): até 60, os mais perto primeiro quando há lat e lng */
  async profissionais(filtro: FiltroDosProfissionaisDto) {
    const db = this.banco.db();
    const temGeo = filtro.lat !== undefined && filtro.lat !== null && filtro.lng !== undefined && filtro.lng !== null;
    let cidade: string | null = null;
    if (filtro.cidade) {
      const alvo = slugificar(filtro.cidade);
      const achada = (await this.cidades()).find((c) => c.slug === alvo);
      if (!achada) return [];
      cidade = achada.cidade;
    }
    const distancia = temGeo
      ? sql<number | null>`case when f.lat is not null and f.lng is not null then
          6371000 * acos(least(1, greatest(-1,
            cos(radians(${filtro.lat}::numeric)) * cos(radians(f.lat)) * cos(radians(f.lng) - radians(${filtro.lng}::numeric))
            + sin(radians(${filtro.lat}::numeric)) * sin(radians(f.lat))))) end`
      : sql<number | null>`null::float8`;
    let consulta = db
      .selectFrom('fisios as f')
      .innerJoin('clinicas as c', 'c.id', 'f.clinica_id')
      .select([
        ...COLUNAS_DO_CARTAO,
        'c.id as clinica_id',
        'c.slug as clinica_slug',
        'c.nome as clinica_nome',
        'c.endereco as clinica_endereco',
        'c.perfil as clinica_perfil',
        distancia.as('distancia'),
      ]);
    if (cidade) consulta = consulta.where('f.cidade', '=', cidade);
    const linhas = await consulta
      .orderBy(sql`distancia`, sql`asc nulls last`)
      .orderBy('f.nome')
      .orderBy('f.id')
      .limit(PROFISSIONAIS_NA_LISTA)
      .execute();
    const url = (chave: string) => this.publico.urlPublica(chave);
    return linhas.map((p) => ({
      ...cartaoDoPerfil(p as LinhaDoCartao, url),
      clinica_id: p.clinica_id,
      clinica_slug: p.clinica_slug,
      clinica_nome: p.clinica_nome,
      clinica_endereco: p.clinica_endereco,
      // O antigo devolvia o texto do JSON ("true"); nenhuma tela lê: sai booleano
      agenda_online: agendaOnlineLigada(p.clinica_perfil),
      distancia: p.distancia === null ? null : Math.round(Number(p.distancia)),
    }));
  }

  /**
   * GET /api/public/profissionais/:id (= antigo, S:4222): o perfil pelo
   * username ou pelo uuid (o username antigo não segue: quem redireciona é a
   * página), com os colegas da clínica, os pacotes (a consulta individual
   * primeiro), a galeria e os locais em que a pessoa atende.
   */
  async perfil(valor: string) {
    const db = this.banco.db();
    const achado = await acharPerfil(db, valor);
    if (!achado) throw profissionalNaoEncontrado();
    const p = await db
      .selectFrom('fisios as f')
      .innerJoin('clinicas as c', 'c.id', 'f.clinica_id')
      .select([
        ...COLUNAS_DO_CARTAO,
        'f.whatsapp',
        'f.tratamentos',
        'f.regioes',
        'f.instagram',
        'c.id as clinica_id',
        'c.slug as clinica_slug',
        'c.nome as clinica_nome',
        'c.endereco as clinica_endereco',
        'c.telefone as clinica_telefone',
        'c.horario as clinica_horario',
      ])
      .where('f.id', '=', achado.id)
      .executeTakeFirstOrThrow();
    const url = (chave: string) => this.publico.urlPublica(chave);
    const colegas = await db
      .selectFrom('fisios as f')
      .select(COLUNAS_DO_CARTAO)
      .where('f.clinica_id', '=', p.clinica_id)
      .where('f.id', '<>', p.id)
      .orderBy('f.nome')
      .orderBy('f.id')
      .limit(COLEGAS_NO_PERFIL)
      .execute();
    const pacotes = await db
      .selectFrom('pacotes as pk')
      .leftJoin('fisio_pacotes as fp', (j) =>
        j.onRef('fp.pacote_id', '=', 'pk.id').on('fp.fisio_id', '=', p.id).onRef('fp.clinica_id', '=', 'pk.clinica_id'),
      )
      .select(['pk.nome', 'pk.descricao', 'pk.valor', 'pk.sessoes', 'pk.tipo'])
      .where('pk.clinica_id', '=', p.clinica_id)
      // As escolhas do perfil; sem escolha salva, o pacote e o mensal aparecem e a avulsa não (S:1646)
      .where(sql<boolean>`coalesce(fp.ativo, pk.tipo <> 'avulsa')`)
      .orderBy('pk.valor')
      .orderBy('pk.nome')
      .execute();
    const galeria = await db
      .selectFrom('fisio_fotos')
      .select(['id', 'nome', 'chave'])
      .where('fisio_id', '=', p.id)
      .orderBy('criado_em')
      .orderBy('id')
      .execute();
    return {
      ...cartaoDoPerfil(p as LinhaDoCartao, url),
      whatsapp: p.whatsapp,
      tratamentos: listaDoCsv(p.tratamentos),
      regioes: p.regioes,
      instagram: p.instagram,
      clinica_id: p.clinica_id,
      clinica_slug: p.clinica_slug,
      clinica_nome: p.clinica_nome,
      clinica_endereco: p.clinica_endereco,
      clinica_telefone: p.clinica_telefone,
      clinica_horario: p.clinica_horario,
      colegas: colegas.map((c) => cartaoDoPerfil(c as LinhaDoCartao, url)),
      pacotes: [
        ...(p.valor_consulta !== null
          ? [
              {
                nome: 'Consulta individual',
                tipo: 'consulta',
                valor: Number(p.valor_consulta),
                sessoes: 1,
                descricao: `Consulta com ${primeiroNome(p.nome)}`,
              },
            ]
          : []),
        ...pacotes.map((x) => ({ ...x, valor: Number(x.valor) })),
      ],
      // O `url` (o CDN) é novo; a tela de hoje usa /api/public/galeria-foto/:id
      galeria: galeria.map((g) => ({ id: g.id, nome: g.nome, url: this.publico.urlPublica(g.chave) })),
      locais: await this.locais(db, p.id),
    };
  }

  /**
   * Os locais em que a pessoa do perfil atende (app.locais_da_pessoa): a
   * clínica do perfil primeiro; o `agenda_online` de cada uma é novo (o
   * agendamento online só vale onde está ligado).
   */
  async locais(db: Trx, fichaId: string) {
    const { rows } = await sql<{
      fisio_id: string;
      valor_consulta: string | null;
      clinica_id: string;
      nome: string;
      slug: string | null;
      endereco: string | null;
      telefone: string | null;
      horario: string | null;
      agenda_online: boolean;
    }>`select * from app.locais_da_pessoa(${fichaId}::uuid)`.execute(db);
    return rows.map((l) => ({ ...l, valor_consulta: l.valor_consulta === null ? null : Number(l.valor_consulta) }));
  }

  /**
   * GET /api/public/clinicas/:id (= antigo, S:4276): a clínica no ar e
   * visível (`perfil.visivel`; L2-17), com o perfil só nas chaves públicas e
   * a equipe: o perfil público de cada pessoa que atende ali (de qualquer
   * clínica), com o valor da consulta daqui.
   */
  async clinica(valor: string) {
    const db = this.banco.db();
    const c = await this.clinicaVisivel(db, valor);
    const { rows: equipe } = await sql<{ perfil_id: string; valor_consulta: string | null }>`
      select perfil_id, valor_consulta from app.equipe_publica(${c.id}::uuid)`.execute(db);
    const valores = new Map(equipe.map((e) => [e.perfil_id, e.valor_consulta]));
    const perfis = equipe.length
      ? await db
          .selectFrom('fisios as f')
          .select(COLUNAS_DO_CARTAO)
          .where(
            'f.id',
            'in',
            equipe.map((e) => e.perfil_id),
          )
          .execute()
      : [];
    const url = (chave: string) => this.publico.urlPublica(chave);
    return {
      id: c.id,
      slug: c.slug,
      nome: c.nome,
      endereco: c.endereco,
      telefone: c.telefone,
      horario: c.horario,
      perfil: perfilPublicoDaClinica(c.perfil),
      equipe: perfis
        .map((f) => {
          // O valor da consulta é o desta clínica (o mesmo perfil pode atender por outro valor noutra)
          return cartaoDoPerfil({ ...f, valor_consulta: valores.get(f.id) ?? f.valor_consulta } as LinhaDoCartao, url);
        })
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    };
  }

  /** A clínica no ar e visível pelo slug ou pelo uuid; senão 404 */
  async clinicaVisivel(db: Trx, valor: string) {
    const procurado = valor.trim().toLowerCase();
    if (!procurado || procurado.length > 70) throw clinicaNaoEncontrada();
    const consulta = db
      .selectFrom('clinicas')
      .select(['id', 'slug', 'nome', 'endereco', 'telefone', 'horario', 'perfil', 'dominio', 'dominio_status']);
    const c = await (
      UUID.test(procurado)
        ? consulta.where((eb) => eb.or([eb('slug', '=', procurado), eb('id', '=', procurado)]))
        : consulta.where('slug', '=', procurado)
    ).executeTakeFirst();
    if (!c || !clinicaVisivel(c.perfil)) throw clinicaNaoEncontrada();
    return c;
  }

  /**
   * A clínica do domínio próprio (rotas 6 e 29): no ar, com o domínio
   * ativo. O host do sistema nunca é de clínica.
   */
  async clinicaDoHost(host: string | null): Promise<{ id: string; slug: string | null; nome: string }> {
    if (!host) throw clinicaNaoEncontrada();
    const c = await this.banco
      .db()
      .selectFrom('clinicas')
      .select(['id', 'slug', 'nome'])
      .where('dominio', '=', host)
      .where('dominio_status', '=', 'ativo')
      .executeTakeFirst();
    if (!c) throw clinicaNaoEncontrada();
    return c;
  }

  /** A URL pública de uma chave do balde público */
  urlPublica(chave: string): string {
    return this.publico.urlPublica(chave);
  }
}
