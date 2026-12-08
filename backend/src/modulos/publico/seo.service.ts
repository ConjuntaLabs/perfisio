import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../../config/config.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { InscricoesService } from '../cursos/inscricoes.service.js';
import { slugificar } from '../equipe/slugs.js';
import { ProdutosService } from '../loja/produtos.service.js';
import { CandidaturasService } from '../vagas/candidaturas.service.js';
import { clinicaVisivel, DiretorioService } from './diretorio.service.js';
import {
  acharPerfil,
  caminhoDoPerfil,
  cidadeNoTitulo,
  clinicaNaoEncontrada,
  precoExibido,
  profissionalNaoEncontrado,
  resumir,
} from './perfis.js';

/** O sitemap fica uma hora em memória (docs/desenho.md, 4.7.1, rota 28) */
const SITEMAP_EM_CACHE_MS = 60 * 60_000;

/** O tipo do vínculo da vaga no Google Empregos (EMPREGO_SCHEMA, S:4789) */
const EMPREGO_SCHEMA: Record<string, string> = {
  clt: 'FULL_TIME',
  pj: 'CONTRACTOR',
  freela: 'CONTRACTOR',
  plantao: 'PER_DIEM',
  estagio: 'INTERN',
  temporario: 'TEMPORARY',
  voluntario: 'VOLUNTEER',
};
const PERIODO_SCHEMA: Record<string, string> = {
  hora: 'HOUR',
  plantao: 'DAY',
  dia: 'DAY',
  mes: 'MONTH',
  atendimento: 'HOUR',
};

export interface UrlDoSitemap {
  caminho: string;
  prioridade: string;
  atualizado_em?: string;
}

/** O que a página de SEO recebe (o `front` monta o <head> e o window.__PF) */
export interface DadosDeSeo {
  redirecionar?: string;
  canonico: string;
  titulo: string;
  descricao: string;
  imagem?: string;
  jsonld?: Record<string, unknown>;
  pf?: unknown;
  [extra: string]: unknown;
}

function dia(carimbo: Date | string): string {
  return new Date(carimbo).toISOString().slice(0, 10);
}

/**
 * Os dados das páginas de SEO (docs/desenho.md, 4.7.1, rotas 20–29): o
 * `front` busca aqui o título, a descrição, o canônico, a imagem, o JSON-LD e
 * o `window.__PF`, e monta o <head> com o escape dele. Tudo no escopo
 * público: a ficha que não é pública, a clínica invisível, o curso sem o
 * plano e a vaga vencida dão 404 (L2-17). O curso nunca leva o link da aula
 * (L2-3) e leva os inscritos (L2-19). O `redirecionar` é um caminho do site
 * (o `front` mantém a consulta); o `canonico`, a URL inteira, sempre do
 * SITE_URL (nunca do Host do pedido).
 */
@Injectable()
export class SeoService {
  private sitemapEmCache: { ate: number; valor: { urls: UrlDoSitemap[] } } | null = null;

  constructor(
    private readonly banco: BancoService,
    private readonly diretorio: DiretorioService,
    private readonly cursos: InscricoesService,
    private readonly vagas: CandidaturasService,
    private readonly produtos: ProdutosService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** A URL inteira do site */
  url(caminho: string): string {
    return `${this.config.SITE_URL.replace(/\/+$/, '')}${caminho}`;
  }

  /**
   * GET /api/public/seo/perfil/:slug (rota 20, servirPerfilFisio S:5055): o
   * perfil pelo username, pelo uuid (o /fisio.html?id=) ou por um username
   * antigo. O caminho pedido é /fisioterapeuta-{cidade}/{slug} (com `cidade`)
   * ou /fisioterapeuta/{slug}; diferente do canônico, `redirecionar`.
   */
  async perfil(valor: string, cidade: string | null | undefined): Promise<DadosDeSeo> {
    const db = this.banco.db();
    const achado = await acharPerfil(db, valor, { seguirAntigo: true });
    if (!achado) throw profissionalNaoEncontrado();
    const f = await db
      .selectFrom('fisios as f')
      .innerJoin('clinicas as c', 'c.id', 'f.clinica_id')
      .select([
        'f.id',
        'f.slug',
        'f.nome',
        'f.esp',
        'f.bio',
        'f.cidade',
        'f.bairro',
        'f.valor_consulta',
        'f.foto_chave',
        'c.nome as clinica_nome',
      ])
      .where('f.id', '=', achado.id)
      .executeTakeFirstOrThrow();
    const canonico = caminhoDoPerfil(f);
    const pedido = cidade ? `/fisioterapeuta-${cidade}/${valor}` : `/fisioterapeuta/${valor}`;
    const onde = cidadeNoTitulo(f.cidade) || f.bairro || '';
    const preco = precoExibido(f.valor_consulta);
    return {
      ...(pedido !== canonico ? { redirecionar: canonico } : {}),
      canonico: this.url(canonico),
      titulo: onde ? `Fisioterapeuta em ${onde} — ${f.nome} | PerFisio` : `${f.nome} — Fisioterapeuta | PerFisio`,
      descricao: resumir(
        `${f.nome}, fisioterapeuta${f.esp ? ` de ${f.esp}` : ''}${onde ? ` em ${onde}` : ''}. ` +
          (f.bio || `${preco ? `${preco}. ` : ''}Agende sua sessão online pelo PerFisio.`),
      ),
      ...(f.foto_chave ? { imagem: this.diretorio.urlPublica(f.foto_chave) } : {}),
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'Physician',
        name: f.nome,
        medicalSpecialty: 'Physiotherapy',
        url: this.url(canonico),
        worksFor: { '@type': 'Organization', name: f.clinica_nome },
        ...(onde ? { address: { '@type': 'PostalAddress', addressLocality: f.cidade || onde } } : {}),
      },
      pf: null,
    };
  }

  /**
   * GET /api/public/seo/curto/:slug (rota 21, S:4628): o link curto
   * (perfis.io/{username}). O username antigo leva ao atual (`redirecionar`,
   * no host curto); o canônico é o perfil completo no site.
   */
  async curto(valor: string): Promise<DadosDeSeo> {
    const db = this.banco.db();
    const achado = await acharPerfil(db, valor, { seguirAntigo: true });
    if (!achado?.slug) throw profissionalNaoEncontrado();
    const f = await db
      .selectFrom('fisios')
      .select(['id', 'slug', 'nome', 'bio', 'cidade', 'bairro', 'valor_consulta', 'foto_chave'])
      .where('id', '=', achado.id)
      .executeTakeFirstOrThrow();
    const onde = [f.bairro, f.cidade].filter(Boolean).join(', ');
    return {
      ...(valor !== f.slug ? { redirecionar: `/${f.slug}` } : {}),
      canonico: this.url(caminhoDoPerfil(f)),
      titulo: `${f.nome} — agende sua sessão | PerFisio`,
      descricao: resumir(
        f.bio || `Agende online com ${f.nome}${onde ? `, ${onde}` : ''}. ${precoExibido(f.valor_consulta)}`,
      ),
      ...(f.foto_chave ? { imagem: this.diretorio.urlPublica(f.foto_chave) } : {}),
      pf: { slug: f.slug, curto: true },
    };
  }

  /**
   * GET /api/public/seo/clinica/:slug (rota 22): a clínica no ar e visível,
   * pelo slug ou pelo uuid (o /clinica.html?id=, que leva ao slug). O
   * `dominio` (o domínio próprio ativo) é novo: a raiz do domínio da clínica.
   */
  async clinica(valor: string): Promise<DadosDeSeo> {
    const db = this.banco.db();
    const c = await this.diretorio.clinicaVisivel(db, valor);
    if (!c.slug) throw clinicaNaoEncontrada();
    const equipe = await db
      .selectFrom('fisios')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('clinica_id', '=', c.id)
      .executeTakeFirstOrThrow();
    const perfil = (c.perfil ?? {}) as Record<string, unknown>;
    const caminho = `/clinica/${c.slug}`;
    return {
      ...(valor !== c.slug ? { redirecionar: caminho } : {}),
      canonico: this.url(caminho),
      titulo: `${c.nome} — Fisioterapia${c.endereco ? ` · ${c.endereco.split('·').pop()?.trim() ?? ''}` : ''} | PerFisio`,
      descricao: resumir(
        (typeof perfil['bio'] === 'string' && perfil['bio']) ||
          `${c.nome}: ${Number(equipe.n)} fisioterapeuta(s), agendamento online e prontuário digital. ${c.endereco ?? ''}`,
      ),
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'MedicalClinic',
        name: c.nome,
        url: this.url(caminho),
        ...(c.telefone ? { telephone: c.telefone } : {}),
        ...(c.endereco ? { address: { '@type': 'PostalAddress', streetAddress: c.endereco } } : {}),
        ...(c.horario ? { openingHours: c.horario } : {}),
      },
      dominio: c.dominio && c.dominio_status === 'ativo' ? `https://${c.dominio}` : null,
    };
  }

  /** GET /api/public/seo/cidade/:slug (rota 23): a cidade com perfil público, com o canônico normalizado */
  async cidade(valor: string): Promise<DadosDeSeo> {
    const alvo = slugificar(valor);
    const cidade = (await this.diretorio.cidadesAgora(this.banco.db())).find((c) => c.slug === alvo);
    if (!cidade) throw new ErroDeNegocio('NAO_ENCONTRADO', 'Cidade não encontrada.', HttpStatus.NOT_FOUND);
    const caminho = `/fisioterapeutas-em-${cidade.slug}`;
    return {
      canonico: this.url(caminho),
      titulo: `Fisioterapeutas em ${cidade.cidade} — agende online | PerFisio`,
      descricao:
        `${cidade.total} fisioterapeuta(s) em ${cidade.cidade} com CREFITO verificado: especialidade, preço, ` +
        'região de atendimento e agendamento online direto pelo PerFisio.',
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: `Fisioterapeutas em ${cidade.cidade}`,
        url: this.url(caminho),
        about: { '@type': 'Place', name: cidade.cidade },
      },
    };
  }

  /**
   * GET /api/public/seo/curso/:slug (rota 24): o curso do diretório, como em
   * GET /api/public/cursos/:slug (com `inscritos` e `vagas_restantes`; nunca o
   * link da aula: L2-3, L2-19).
   */
  async curso(slug: string): Promise<DadosDeSeo> {
    const curso = await this.cursos.publico(slug);
    const url = this.url(`/curso/${curso.slug}`);
    const comeca = curso.encontros[0]?.data ?? null;
    const onde = [curso.local, cidadeNoTitulo(curso.cidade)].filter(Boolean).join(' — ');
    return {
      canonico: url,
      titulo: `${curso.titulo} — ${curso.clinica_nome} | PerFisio`,
      descricao: resumir(
        curso.resumo ||
          curso.descricao ||
          `${curso.titulo}, com ${curso.clinica_nome}${curso.cidade ? ` em ${cidadeNoTitulo(curso.cidade)}` : ''}.`,
      ),
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'Course',
        name: curso.titulo,
        description: resumir(curso.resumo || curso.descricao || curso.titulo, 300),
        provider: { '@type': 'Organization', name: curso.clinica_nome },
        ...(comeca
          ? {
              hasCourseInstance: {
                '@type': 'CourseInstance',
                courseMode: curso.modalidade === 'online' ? 'Online' : 'Onsite',
                startDate: comeca,
                ...(onde ? { location: onde } : {}),
              },
            }
          : {}),
        ...(curso.preco
          ? { offers: { '@type': 'Offer', price: curso.preco, priceCurrency: 'BRL', url, category: 'Paid' } }
          : {}),
      },
      pf: { curso },
    };
  }

  /** GET /api/public/seo/vaga/:slug (rota 25): a vaga do quadro, com o `clinica_slug`; `directApply` só sem link externo */
  async vaga(slug: string): Promise<DadosDeSeo> {
    const vaga = await this.vagas.publica(slug);
    const url = this.url(`/vaga/${vaga.slug}`);
    const quem = vaga.empresa || vaga.clinica_nome;
    const onde = vaga.cidade ? cidadeNoTitulo(vaga.cidade) : null;
    const [municipio, uf] = (vaga.cidade ?? '').split('/');
    const temSalario = !vaga.salario_combinar && (vaga.salario_min !== null || vaga.salario_max !== null);
    return {
      canonico: url,
      titulo: `${vaga.titulo}${onde ? ` — ${onde}` : ''} | Vagas PerFisio`,
      descricao: resumir(
        vaga.resumo ||
          vaga.descricao ||
          `${vaga.titulo} em ${quem}${onde ? `, ${onde}` : ''}. Candidate-se pelo PerFisio.`,
      ),
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'JobPosting',
        title: vaga.titulo,
        description: resumir([vaga.resumo, vaga.descricao, vaga.requisitos].filter(Boolean).join(' '), 1200),
        datePosted: dia(vaga.criado_em),
        ...(vaga.expira_em ? { validThrough: vaga.expira_em } : {}),
        employmentType: (vaga.tipo && EMPREGO_SCHEMA[vaga.tipo]) || 'OTHER',
        hiringOrganization: { '@type': 'Organization', name: quem },
        // Com o link externo, a candidatura é lá, não aqui
        directApply: !vaga.link_externo,
        ...(vaga.modalidade === 'online' ? { jobLocationType: 'TELECOMMUTE' } : {}),
        ...(municipio
          ? {
              jobLocation: {
                '@type': 'Place',
                address: {
                  '@type': 'PostalAddress',
                  addressLocality: municipio,
                  ...(uf ? { addressRegion: uf } : {}),
                  addressCountry: 'BR',
                },
              },
            }
          : {}),
        ...(temSalario
          ? {
              baseSalary: {
                '@type': 'MonetaryAmount',
                currency: 'BRL',
                value: {
                  '@type': 'QuantitativeValue',
                  ...(vaga.salario_min !== null && vaga.salario_max !== null && vaga.salario_min !== vaga.salario_max
                    ? { minValue: vaga.salario_min, maxValue: vaga.salario_max }
                    : { value: vaga.salario_min ?? vaga.salario_max }),
                  unitText: (vaga.salario_periodo && PERIODO_SCHEMA[vaga.salario_periodo]) || 'MONTH',
                },
              },
            }
          : {}),
      },
      pf: { vaga },
    };
  }

  /** GET /api/public/seo/produto/:slug (rota 26): o produto ativo, com a loja e os relacionados */
  async produto(slug: string): Promise<DadosDeSeo> {
    const { loja, produto, relacionados } = await this.produtos.doCatalogo(slug);
    const url = this.url(`/loja/${produto.slug}`);
    return {
      canonico: url,
      titulo: `${produto.nome}${produto.marca ? ` · ${produto.marca}` : ''} — Loja do PerFisio`,
      descricao: resumir(produto.resumo || produto.descricao || produto.nome),
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: produto.nome,
        description: resumir(produto.resumo || produto.descricao || produto.nome, 300),
        category: produto.categoria,
        ...(produto.marca ? { brand: { '@type': 'Brand', name: produto.marca } } : {}),
        offers: {
          '@type': 'Offer',
          url,
          price: produto.preco,
          priceCurrency: 'BRL',
          availability: produto.estoque > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        },
      },
      pf: { loja, produto, relacionados },
    };
  }

  /**
   * GET /api/public/seo/geral (rota 27): o desconto da loja e quem atende a
   * /fale-com-a-mari (o apresentador do MARI_SLUG; null sem ele cadastrado).
   */
  async geral() {
    const mari = await this.banco.lerComoPublico((db) => this.apresentadorPublico(db, this.config.MARI_SLUG));
    return { desconto_loja: this.config.LOJA_DESCONTO_FISIO, mari: mari ? this.dadosDoApresentador(mari) : null };
  }

  /**
   * GET /api/public/seo/apresentador/:slug (nova: as páginas /fale-com/<slug>
   * do `main`, que o desenho não tinha): o título, a descrição e o
   * window.__PF.apresentador da página da pessoa; a mídia achada em assets/
   * fica com o `front` (o `foto` e o `youtube` daqui vêm do cadastro).
   */
  async apresentador(slug: string): Promise<DadosDeSeo> {
    const ap = await this.apresentadorPublico(this.banco.db(), slug);
    if (!ap) throw new ErroDeNegocio('NAO_ENCONTRADO', 'Apresentação não encontrada.', HttpStatus.NOT_FOUND);
    const dados = this.dadosDoApresentador(ap);
    const quem = `${ap.artigo} ${ap.nome}`;
    const caminho = ap.slug === this.config.MARI_SLUG ? '/fale-com-a-mari' : `/fale-com/${ap.slug}`;
    return {
      canonico: this.url(caminho),
      titulo: `Converse com ${quem} — ${
        ap.fisioterapeuta
          ? `${ap.artigo === 'o' ? 'um fisioterapeuta' : 'uma fisioterapeuta'} mostra o PerFisio`
          : 'uma apresentação ao vivo do PerFisio'
      }`,
      descricao:
        `${ap.duracao} minutos por vídeo, sem compromisso: ${quem} abre o sistema com o seu caso na frente e ` +
        'mostra como o PerFisio organiza a agenda, o prontuário e a captação de pacientes. ' +
        `Escolha o horário na agenda d${ap.artigo === 'o' ? 'ele' : 'ela'}.`,
      jsonld: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        inLanguage: 'pt-BR',
        name: `Converse com ${quem} sobre o PerFisio`,
        url: this.url(caminho),
        about: { '@type': 'SoftwareApplication', name: 'PerFisio', applicationCategory: 'BusinessApplication' },
      },
      pf: {
        apresentador: dados,
        midia: { foto: ap.foto_url, youtube: ap.video_youtube },
      },
    };
  }

  /**
   * GET /api/public/seo/sitemap (rota 28): as URLs de dado (os cursos, as
   * vagas, os produtos, as cidades, os perfis e as clínicas visíveis); o
   * `front` soma as fixas e o blog. Uma hora em memória.
   */
  async sitemap(): Promise<{ urls: UrlDoSitemap[] }> {
    const agora = Date.now();
    if (this.sitemapEmCache && this.sitemapEmCache.ate > agora) return this.sitemapEmCache.valor;
    const db = this.banco.db();
    const cursos = await db.selectFrom('cursos').select(['slug', 'atualizado_em']).orderBy('slug').execute();
    const vagas = await db.selectFrom('vagas').select(['slug', 'atualizado_em']).orderBy('slug').execute();
    const produtos = await db
      .selectFrom('produtos')
      .select(['slug', 'atualizado_em'])
      .where('ativo', '=', true)
      .orderBy('categoria')
      .orderBy('nome')
      .execute();
    const cidades = await this.diretorio.cidadesAgora(db);
    const perfis = await db
      .selectFrom('fisios')
      .select(['slug', 'cidade', 'atualizado_em'])
      .where('slug', 'is not', null)
      .orderBy('slug')
      .execute();
    const clinicas = await db
      .selectFrom('clinicas')
      .select(['slug', 'perfil', 'atualizado_em'])
      .where('slug', 'is not', null)
      .orderBy('slug')
      .execute();
    const urls: UrlDoSitemap[] = [
      ...cursos.map((c) => ({ caminho: `/curso/${c.slug}`, prioridade: '0.7', atualizado_em: dia(c.atualizado_em) })),
      ...vagas.map((v) => ({ caminho: `/vaga/${v.slug}`, prioridade: '0.7', atualizado_em: dia(v.atualizado_em) })),
      ...produtos.map((p) => ({ caminho: `/loja/${p.slug}`, prioridade: '0.6', atualizado_em: dia(p.atualizado_em) })),
      ...cidades.map((c) => ({ caminho: `/fisioterapeutas-em-${c.slug}`, prioridade: '0.9' })),
      ...perfis.map((f) => ({ caminho: caminhoDoPerfil(f), prioridade: '0.8', atualizado_em: dia(f.atualizado_em) })),
      ...clinicas
        .filter((c) => clinicaVisivel(c.perfil))
        .map((c) => ({ caminho: `/clinica/${c.slug}`, prioridade: '0.7', atualizado_em: dia(c.atualizado_em) })),
      ...(this.config.CLINICAS_MAPA_INDEXAR ? [{ caminho: '/clinicas', prioridade: '0.6' }] : []),
    ];
    const valor = { urls };
    this.sitemapEmCache = { ate: agora + SITEMAP_EM_CACHE_MS, valor };
    return valor;
  }

  /** Esquece o sitemap guardado (os testes) */
  esquecerSitemap(): void {
    this.sitemapEmCache = null;
  }

  /** GET /api/public/seo/host?host= (rota 29): o domínio próprio ativo de uma clínica no ar */
  async host(host: string | null) {
    const clinica = await this.diretorio.clinicaDoHost(host);
    return { tipo: 'clinica' as const, clinica };
  }

  private async apresentadorPublico(db: ReturnType<BancoService['db']>, slug: string) {
    return db
      .selectFrom('apresentadores')
      .select([
        'slug',
        'nome',
        'artigo',
        'papel',
        'fisioterapeuta',
        'chamada',
        'lead',
        'frase',
        'duracao',
        'whatsapp',
        'foto_url',
        'video_youtube',
      ])
      .where('slug', '=', slug.trim().toLowerCase())
      .where('ativo', '=', true)
      .executeTakeFirst();
  }

  /** O apresentador da página (o window.__PF.apresentador do `main`, S:servirApresentacao) */
  private dadosDoApresentador(ap: NonNullable<Awaited<ReturnType<SeoService['apresentadorPublico']>>>) {
    return {
      slug: ap.slug,
      nome: ap.nome,
      artigo: ap.artigo,
      papel: ap.papel || (ap.fisioterapeuta ? 'fisioterapeuta' : 'do time do PerFisio'),
      fisioterapeuta: ap.fisioterapeuta,
      chamada: ap.chamada,
      lead: ap.lead,
      frase: ap.frase,
      duracao: ap.duracao,
      whatsapp: ap.whatsapp,
      foto: ap.foto_url,
      youtube: ap.video_youtube,
    };
  }
}
