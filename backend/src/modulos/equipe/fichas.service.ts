import { HttpStatus, Injectable } from '@nestjs/common';
import { sql, type Updateable } from 'kysely';
import { naImpersonacao } from '../../infra/acesso/erros.js';
import { SessoesService } from '../../infra/acesso/sessoes.service.js';
import { ArmazenamentoPublico } from '../../infra/arquivos/armazenamento-publico.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import type { Fisios } from '../../infra/banco/tipos.gerados.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { exigirSenhaValida } from '../identidade/senhas.js';
import { AcessosService } from './acessos.service.js';
import { CriacaoDeFicha } from './criacao-de-ficha.js';
import {
  COLUNAS_EDITAVEIS,
  type AlterarFichaDto,
  type ColunaEditavel,
  type CriarFichaDto,
  type FiltrosDasFichasDto,
} from './dto.js';
import { naoEncontrado, propriaFicha, slugEmUso, slugInvalido } from './erros.js';
import { normalizarCidade } from './municipios.js';
import {
  COLUNAS_DA_FICHA,
  fichaNaResposta,
  type FichaNaResposta,
  type LinhaDaFicha,
  type VinculosDaFicha,
} from './saida.js';
import { validarUsername } from './slugs.js';
import { SlugsService } from './slugs.service.js';

/** O teto das listas (docs/desenho.md, 0.3): passou, corta e marca */
export const TETO_DA_LISTA = 5_000;

/** O `acesso` de POST /api/fisios (= antigo, com `convite_enviado`; a senha nunca volta: R22) */
export interface AcessoDaFichaNova {
  criado: boolean;
  usuario_id: string | null;
  email: string;
  senha: null;
  perfil: 'fisio';
  /** Saiu o e-mail de criar a senha (a conta nova sem senha) */
  convite_enviado: boolean;
  /** O e-mail já tinha conta: o que fazer (o convite) */
  orientacao?: string;
}

const BOOLEANAS = new Set(['ativo', 'publico', 'domiciliar']);
const NUMERICAS = new Set(['comissao', 'lat', 'lng', 'valor_consulta']);

/**
 * As fichas da equipe (docs/desenho.md, 4, P2, rotas 8–11, 14 e 15): a
 * lista, o cadastro, a edição, a exclusão lógica (R17) com a passagem do
 * perfil público, e o username.
 */
@Injectable()
export class FichasService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly sessoes: SessoesService,
    private readonly acessos: AcessosService,
    private readonly criacao: CriacaoDeFicha,
    private readonly slugs: SlugsService,
    private readonly publico: ArmazenamentoPublico,
  ) {}

  /**
   * GET /api/fisios: as fichas vivas da clínica, com as colunas da Equipe. O
   * fisio recebe a comissão dos colegas nula (R13); o login de fora só sai
   * para o gestor e a recepção. Mais de 5.000: cortada (`cortada`).
   */
  async listar(filtros: FiltrosDasFichasDto): Promise<{ fichas: FichaNaResposta[]; cortada: boolean }> {
    let consulta = this.banco
      .db()
      .selectFrom('fisios')
      .select(COLUNAS_DA_FICHA)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('excluido_em', 'is', null);
    for (const [coluna, bruto] of Object.entries(filtros) as Array<[ColunaEditavel, string | undefined]>) {
      if (bruto === undefined || !(COLUNAS_EDITAVEIS as readonly string[]).includes(coluna)) continue;
      consulta = consulta.where(coluna, '=', valorDoFiltro(coluna, bruto));
    }
    const linhas = await consulta
      .orderBy('criado_em')
      .orderBy('id')
      .limit(TETO_DA_LISTA + 1)
      .execute();
    const vinculos = await this.vinculos();
    const fichas = linhas.slice(0, TETO_DA_LISTA).map((f) => this.saida(f, vinculos.get(f.id)));
    return { fichas, cortada: linhas.length > TETO_DA_LISTA };
  }

  /**
   * POST /api/fisios: a ficha (com o username) e, com o e-mail, o acesso. O
   * e-mail novo vira conta e vínculo `fisio`; o que já tem conta não ganha
   * acesso por aqui (a pessoa vem pelo convite: R4).
   */
  async criar(dto: CriarFichaDto): Promise<FichaNaResposta & { acesso: AcessoDaFichaNova | null }> {
    const email = dto.email || null;
    const senha = email ? dto.senha || null : null;
    // A impersonação não cria conta de ninguém (o banco também recusa)
    if (email && this.contexto.atual().impersonacao) throw naImpersonacao();
    if (senha) exigirSenhaValida(senha);
    const valores = await this.valoresDe(dto, true);
    const existente = email ? await this.acessos.contaPorEmail(email) : undefined;
    const { id } = await this.criacao.criar({ ...valores, nome: dto.nome });

    let acesso: AcessoDaFichaNova | null = null;
    if (email && existente) {
      acesso = {
        criado: false,
        usuario_id: null,
        email,
        senha: null,
        perfil: 'fisio',
        convite_enviado: false,
        orientacao:
          'Este e-mail já tem conta no PerFisio: o profissional foi cadastrado sem acesso. Para ele entrar na sua clínica, use "Convidar profissional".',
      };
    } else if (email) {
      const conta = await this.acessos.criarConta({ nome: dto.nome, email, senha, papel: 'fisio', fichaId: id });
      acesso = {
        criado: true,
        usuario_id: conta.usuarioId,
        email,
        senha: null,
        perfil: 'fisio',
        convite_enviado: conta.conviteEnviado,
      };
    }
    return { ...(await this.lerUma(id)), acesso };
  }

  /**
   * PUT /api/fisios/:id: só o que veio muda. `publico` só fica true na ficha
   * que carrega o perfil (S:3779); a cidade é a do IBGE.
   */
  async alterar(fichaId: string, dto: AlterarFichaDto): Promise<FichaNaResposta> {
    const ficha = await this.travarViva(fichaId);
    const valores = await this.valoresDe(dto, ficha.carrega_perfil);
    const campos = Object.keys(valores);
    if (campos.length > 0) {
      await this.banco.db().updateTable('fisios').set(valores).where('id', '=', ficha.id).execute();
      await this.auditoria.registrar({
        acao: 'ficha.alterar',
        recurso: 'ficha',
        recursoId: ficha.id,
        detalhes: { campos: campos.sort() },
      });
    }
    return this.lerUma(ficha.id);
  }

  /**
   * DELETE /api/fisios/:id: exclusão lógica (R17). As sessões, evoluções e
   * despesas continuam apontando a ficha. Se ela carregava o perfil e a
   * pessoa tem outra ficha viva, o perfil passa à mais antiga
   * (app.transferir_perfil). O vínculo de fisio desta clínica sai (e, sem
   * vínculo nenhum, as sessões da conta caem); o gestor ou a recepção que
   * tinha esta ficha continua na equipe, sem ela (como o antigo, S:1709).
   */
  async excluir(fichaId: string): Promise<{ ok: true; continua_em: number }> {
    const ficha = await this.travarViva(fichaId);
    const { usuarioId, fisioId } = this.contexto.atual();
    if (ficha.id === fisioId || (ficha.usuario_id !== null && ficha.usuario_id === usuarioId)) throw propriaFicha();
    const { continuaEm } = await this.excluirTravada(ficha);
    return { ok: true, continua_em: continuaEm };
  }

  /**
   * DELETE /api/admin/fisios/:id (P5): a mesma exclusão lógica, pela
   * plataforma, com a clínica da ficha no contexto. Devolve o nome e se o
   * login de fisio desta ficha saiu.
   */
  async excluirPelaPlataforma(fichaId: string): Promise<{ nome: string; vinculoRemovido: boolean }> {
    const ficha = await this.travarViva(fichaId);
    const { vinculoRemovido } = await this.excluirTravada(ficha);
    return { nome: ficha.nome, vinculoRemovido };
  }

  /** A exclusão da ficha já travada: o perfil passa à herdeira, o vínculo de fisio sai */
  private async excluirTravada(ficha: LinhaDaFicha): Promise<{ continuaEm: number; vinculoRemovido: boolean }> {
    const db = this.banco.db();

    const outras = ficha.usuario_id ? await this.outrasFichasDa(ficha.usuario_id, ficha.id) : [];
    const herdeira = ficha.carrega_perfil ? outras[0] : undefined;
    if (herdeira) await sql`select app.transferir_perfil(${ficha.id}::uuid, ${herdeira.id}::uuid)`.execute(db);
    await db
      .updateTable('fisios')
      .set({ excluido_em: sql<Date>`now()`, ativo: false, publico: false })
      .where('id', '=', ficha.id)
      .execute();

    const vinculo = await db
      .selectFrom('membros_clinica')
      .select(['id', 'usuario_id', 'papel'])
      .where('clinica_id', '=', ficha.clinica_id)
      .where('fisio_id', '=', ficha.id)
      .executeTakeFirst();
    let revogadas = 0;
    if (vinculo?.papel === 'fisio') {
      await db.deleteFrom('membros_clinica').where('id', '=', vinculo.id).execute();
      revogadas = await this.sessoes.aoRemoverAcesso(vinculo.usuario_id);
    } else if (vinculo) {
      await db.updateTable('membros_clinica').set({ fisio_id: null }).where('id', '=', vinculo.id).execute();
    }
    await this.auditoria.registrar({
      acao: 'ficha.excluir',
      recurso: 'ficha',
      recursoId: ficha.id,
      detalhes: {
        perfil_transferido_para: herdeira?.id ?? null,
        vinculo_removido: vinculo?.papel === 'fisio',
        sessoes_revogadas: revogadas,
      },
    });
    if (vinculo?.papel === 'fisio') {
      await this.auditoria.registrar({
        acao: 'membro.remover',
        recurso: 'membro',
        recursoId: vinculo.usuario_id,
        detalhes: { ficha_id: ficha.id, motivo: 'ficha_excluida' },
      });
    }
    return { continuaEm: outras.length, vinculoRemovido: vinculo?.papel === 'fisio' };
  }

  /** GET /api/fisios/slug-disponivel (S:1632): o formato, os reservados e o de outra pessoa. */
  async slugDisponivel(
    bruto: string | undefined,
    fichaId: string | undefined,
  ): Promise<{ disponivel: boolean; motivo: string | null; slug: string }> {
    // O id só vale para uma ficha desta clínica (o "é meu" de outra clínica não se pergunta daqui)
    const propria = fichaId
      ? await this.banco
          .db()
          .selectFrom('fisios')
          .select('id')
          .where('id', '=', fichaId)
          .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
          .executeTakeFirst()
      : undefined;
    const motivo = await this.slugs.motivoDeIndisponivel(bruto, propria?.id ?? null);
    return {
      disponivel: motivo === null,
      motivo,
      slug: String(bruto ?? '')
        .trim()
        .toLowerCase(),
    };
  }

  /**
   * PUT /api/fisios/:id/slug (trocarSlugFisio, S:1599): o fisio só na
   * própria ficha. O username anterior vira apelido (redireciona e nunca vai
   * para outra pessoa); retomar um apelido da própria ficha o apaga. Com a
   * ficha e o username travados: dois pedidos pelo mesmo endereço, um 409.
   */
  async trocarSlug(
    fichaId: string,
    bruto: string,
  ): Promise<{ slug: string; mudou: boolean; anterior?: string | null }> {
    const { papel, fisioId } = this.contexto.atual();
    if (papel === 'fisio' && fichaId !== fisioId) throw naoEncontrado();
    const validado = validarUsername(bruto);
    if ('erro' in validado) throw slugInvalido(validado.erro);
    const ficha = await this.travarViva(fichaId);
    if (ficha.slug === validado.slug) return { slug: validado.slug, mudou: false };
    if (!(await this.slugs.reservarUsername(validado.slug, ficha.id))) throw slugEmUso();

    const db = this.banco.db();
    await db
      .deleteFrom('fisio_slugs_antigos')
      .where('slug', '=', validado.slug)
      .where('fisio_id', '=', ficha.id)
      .execute();
    if (ficha.slug) {
      await db
        .insertInto('fisio_slugs_antigos')
        .values({ slug: ficha.slug, clinica_id: ficha.clinica_id, fisio_id: ficha.id })
        .onConflict((oc) => oc.column('slug').doNothing())
        .execute();
    }
    await db.updateTable('fisios').set({ slug: validado.slug }).where('id', '=', ficha.id).execute();
    await this.auditoria.registrar({
      acao: 'ficha.slug_alterado',
      recurso: 'ficha',
      recursoId: ficha.id,
      detalhes: { anterior: ficha.slug, slug: validado.slug },
    });
    return { slug: validado.slug, mudou: true, anterior: ficha.slug };
  }

  /** Uma ficha viva da clínica, na saída da lista */
  async lerUma(fichaId: string): Promise<FichaNaResposta> {
    const ficha = await this.banco
      .db()
      .selectFrom('fisios')
      .select(COLUNAS_DA_FICHA)
      .where('id', '=', fichaId)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('excluido_em', 'is', null)
      .executeTakeFirst();
    if (!ficha) throw naoEncontrado();
    return this.saida(ficha, (await this.vinculos()).get(ficha.id));
  }

  /** A ficha viva desta clínica, travada até o fim da transação; senão 404. */
  async travarViva(fichaId: string): Promise<LinhaDaFicha> {
    const ficha = await this.banco
      .db()
      .selectFrom('fisios')
      .select(COLUNAS_DA_FICHA)
      .where('id', '=', fichaId)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('excluido_em', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (!ficha) throw naoEncontrado();
    return ficha;
  }

  private saida(ficha: LinhaDaFicha, vinculos: VinculosDaFicha | undefined): FichaNaResposta {
    const { papel, fisioId } = this.contexto.atual();
    return fichaNaResposta(ficha, {
      urlPublica: (chave) => this.publico.urlPublica(chave),
      ...(vinculos ? { vinculos } : {}),
      semComissao: papel === 'fisio' && ficha.id !== fisioId,
      comLoginDeFora: papel === 'gestor' || papel === 'recepcao',
    });
  }

  /** As colunas da Equipe que cruzam clínicas (app.vinculos_das_fichas), por ficha. */
  private async vinculos(): Promise<Map<string, VinculosDaFicha>> {
    const { rows } = await sql<VinculosDaFicha>`select * from app.vinculos_das_fichas()`.execute(this.banco.db());
    return new Map(rows.map((v) => [v.fisio_id, v]));
  }

  /**
   * As outras fichas vivas da mesma pessoa, a mais antiga primeiro (a
   * herdeira do perfil). Cruza clínicas de propósito e é estreita: as fichas
   * de uma pessoa.
   */
  private async outrasFichasDa(usuarioId: string, excetoId: string): Promise<Array<{ id: string }>> {
    return this.banco.lerComoPlataforma('outras-fichas', (db) =>
      db
        .selectFrom('fisios as f')
        .innerJoin('clinicas as c', 'c.id', 'f.clinica_id')
        .select('f.id')
        .where('f.usuario_id', '=', usuarioId)
        .where('f.id', '<>', excetoId)
        .where('f.excluido_em', 'is', null)
        .where('c.excluida_em', 'is', null)
        .orderBy('f.criado_em')
        .orderBy('f.id')
        .execute(),
    );
  }

  /** Os valores do DTO que vão ao banco: só os que vieram, a cidade do IBGE e a regra do `publico`. */
  private async valoresDe(dto: AlterarFichaDto, carregaPerfil: boolean): Promise<Updateable<Fisios>> {
    const valores: Record<string, unknown> = {};
    for (const coluna of COLUNAS_EDITAVEIS) {
      const valor = dto[coluna];
      if (valor !== undefined) valores[coluna] = valor;
    }
    if (typeof valores.cidade === 'string') valores.cidade = await normalizarCidade(this.banco.db(), valores.cidade);
    // Quem veio de outra clínica usa o perfil público de lá: esta ficha não vira um segundo perfil
    if (valores.publico === true && !carregaPerfil) valores.publico = false;
    return valores as Updateable<Fisios>;
  }
}

/** O filtro da lista no tipo da coluna; o que não é do tipo dá 422. */
function valorDoFiltro(coluna: ColunaEditavel, bruto: string): string | boolean {
  if (BOOLEANAS.has(coluna)) {
    if (bruto === 'true' || bruto === 'false') return bruto === 'true';
    throw new ErroDeNegocio('DADOS_INVALIDOS', 'Use true ou false.', HttpStatus.UNPROCESSABLE_ENTITY, coluna);
  }
  if (NUMERICAS.has(coluna) && !/^-?\d+(\.\d+)?$/.test(bruto)) {
    throw new ErroDeNegocio('DADOS_INVALIDOS', 'Deve ser um número.', HttpStatus.UNPROCESSABLE_ENTITY, coluna);
  }
  return bruto;
}
