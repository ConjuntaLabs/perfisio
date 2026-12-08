import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { slugUnico } from '../../infra/banco/slug-unico.js';
import type { Produtos } from '../../infra/banco/tipos.gerados.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { padraoDeBusca } from '../../infra/listas/busca.js';
import { slugificar } from '../equipe/slugs.js';
import { configuracaoDaLoja, type ConfiguracaoDaLoja } from './conta-do-pedido.js';
import type { AlteracaoDoProdutoDto, FiltroDaVitrineDto, NovoProdutoDto } from './dto.js';

/** O produto como o antigo devolvia (PRODUTO_COLS, S:2483): o preço em número (`float8`) */
export interface ProdutoNaSaida {
  id: string;
  slug: string;
  nome: string;
  categoria: string;
  marca: string | null;
  resumo: string | null;
  descricao: string | null;
  especificacoes: unknown;
  preco: number;
  preco_de: number | null;
  estoque: number;
  icone: string;
  cor: string;
  destaque: boolean;
  ativo: boolean;
}

/** No admin: mais o `teste` e o `criado_em` (S:2840) */
export interface ProdutoDoAdmin extends ProdutoNaSaida {
  teste: boolean;
  criado_em: Date;
}

function paraSaida(p: Selectable<Produtos>): ProdutoNaSaida {
  return {
    id: p.id,
    slug: p.slug,
    nome: p.nome,
    categoria: p.categoria,
    marca: p.marca,
    resumo: p.resumo,
    descricao: p.descricao,
    especificacoes: p.especificacoes,
    preco: Number(p.preco),
    preco_de: p.preco_de === null ? null : Number(p.preco_de),
    estoque: p.estoque,
    icone: p.icone,
    cor: p.cor,
    destaque: p.destaque,
    ativo: p.ativo,
  };
}

function produtoNaoEncontrado(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Produto não encontrado.', HttpStatus.NOT_FOUND);
}

/**
 * O catálogo da loja (docs/desenho.md, 4, P6, rotas 1, 2 e 7–10): a vitrine
 * pública (só o ativo, pela política `vitrine`) e o cadastro, só da
 * plataforma. O estoque é informativo (10, item 19).
 */
@Injectable()
export class ProdutosService {
  constructor(
    private readonly banco: BancoService,
    private readonly auditoria: AuditoriaService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  loja(): ConfiguracaoDaLoja {
    return configuracaoDaLoja(this.config.LOJA_DESCONTO_FISIO);
  }

  /** GET /api/public/loja/produtos (= antigo, S:2655) */
  async vitrine(filtro: FiltroDaVitrineDto) {
    const db = this.banco.db();
    let consulta = db.selectFrom('produtos').selectAll().where('ativo', '=', true);
    if (filtro.categoria) consulta = consulta.where('categoria', '=', filtro.categoria);
    if (filtro.q) {
      const padrao = padraoDeBusca(filtro.q);
      consulta = consulta.where((eb) =>
        eb.or([
          eb('nome', 'ilike', padrao),
          eb('resumo', 'ilike', padrao),
          eb('categoria', 'ilike', padrao),
          eb('marca', 'ilike', padrao),
        ]),
      );
    }
    const produtos = await consulta
      .orderBy('destaque', 'desc')
      .orderBy('categoria')
      .orderBy('nome')
      .limit(1000)
      .execute();
    const categorias = await db
      .selectFrom('produtos')
      .select((eb) => ['categoria', eb.fn.countAll<string>().as('n')])
      .where('ativo', '=', true)
      .groupBy('categoria')
      .orderBy('categoria')
      .execute();
    return {
      loja: this.loja(),
      categorias: categorias.map((c) => ({ categoria: c.categoria, n: Number(c.n) })),
      produtos: produtos.map(paraSaida),
    };
  }

  /** GET /api/public/loja/produtos/:slug: o produto e até 4 da mesma categoria (S:2670) */
  async doCatalogo(slug: string) {
    const db = this.banco.db();
    const produto = await db
      .selectFrom('produtos')
      .selectAll()
      .where('slug', '=', slug.trim().toLowerCase())
      .where('ativo', '=', true)
      .executeTakeFirst();
    if (!produto) throw produtoNaoEncontrado();
    const relacionados = await db
      .selectFrom('produtos')
      .selectAll()
      .where('ativo', '=', true)
      .where('categoria', '=', produto.categoria)
      .where('id', '<>', produto.id)
      .orderBy('destaque', 'desc')
      .orderBy('nome')
      .limit(4)
      .execute();
    return { loja: this.loja(), produto: paraSaida(produto), relacionados: relacionados.map(paraSaida) };
  }

  /** GET /api/admin/produtos: inclusive os inativos (S:2840) */
  async todos(): Promise<{ loja: ConfiguracaoDaLoja; produtos: ProdutoDoAdmin[] }> {
    const produtos = await this.banco
      .db()
      .selectFrom('produtos')
      .selectAll()
      .orderBy('categoria')
      .orderBy('nome')
      .limit(5000)
      .execute();
    return {
      loja: this.loja(),
      produtos: produtos.map((p) => ({ ...paraSaida(p), teste: p.teste, criado_em: p.criado_em })),
    };
  }

  /** POST /api/admin/produtos: o slug do nome, com sufixo aleatório se repetido */
  async criar(dto: NovoProdutoDto): Promise<ProdutoNaSaida> {
    const slug = await slugUnico(this.banco, 'produtos', slugificar(dto.nome) || 'produto');
    const criado = await this.banco
      .db()
      .insertInto('produtos')
      .values({
        slug,
        nome: dto.nome,
        categoria: dto.categoria ?? 'Geral',
        marca: dto.marca ?? null,
        resumo: dto.resumo ?? null,
        descricao: dto.descricao ?? null,
        especificacoes: JSON.stringify(dto.especificacoes ?? []),
        preco: dto.preco,
        preco_de: dto.preco_de ?? null,
        estoque: dto.estoque ?? 0,
        icone: dto.icone ?? 'caixa',
        cor: dto.cor ?? '#0DA189',
        destaque: dto.destaque ?? false,
        ativo: dto.ativo ?? true,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'produto.criar',
      recurso: 'produto',
      recursoId: criado.id,
      detalhes: { slug, preco: criado.preco },
    });
    return paraSaida(criado);
  }

  /** PUT /api/admin/produtos/:id: o slug não muda (S:2865) */
  async alterar(id: string, dto: AlteracaoDoProdutoDto): Promise<ProdutoNaSaida> {
    const valores = {
      nome: dto.nome,
      categoria: dto.categoria,
      marca: dto.marca,
      resumo: dto.resumo,
      descricao: dto.descricao,
      especificacoes: dto.especificacoes === undefined ? undefined : JSON.stringify(dto.especificacoes ?? []),
      preco: dto.preco,
      preco_de: dto.preco_de,
      estoque: dto.estoque,
      icone: dto.icone,
      cor: dto.cor,
      destaque: dto.destaque,
      ativo: dto.ativo,
    };
    const campos = Object.entries(valores)
      .filter(([, valor]) => valor !== undefined)
      .map(([campo]) => campo);
    const db = this.banco.db();
    const atual = campos.length
      ? await db.updateTable('produtos').set(valores).where('id', '=', id).returningAll().executeTakeFirst()
      : await db.selectFrom('produtos').selectAll().where('id', '=', id).executeTakeFirst();
    if (!atual) throw produtoNaoEncontrado();
    if (campos.length) {
      await this.auditoria.registrar({
        acao: 'produto.alterar',
        recurso: 'produto',
        recursoId: id,
        detalhes: { campos },
      });
    }
    return paraSaida(atual);
  }

  /** DELETE /api/admin/produtos/:id: os itens dos pedidos guardam o nome e o preço; a referência vira nula */
  async remover(id: string): Promise<{ removidos: number }> {
    const r = await this.banco.db().deleteFrom('produtos').where('id', '=', id).executeTakeFirst();
    const removidos = Number(r.numDeletedRows);
    if (removidos) await this.auditoria.registrar({ acao: 'produto.remover', recurso: 'produto', recursoId: id });
    return { removidos };
  }
}
