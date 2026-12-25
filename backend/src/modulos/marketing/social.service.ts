import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { Armazenamento } from '../../infra/arquivos/armazenamento.js';
import { FilaDeRemocao } from '../../infra/arquivos/fila-de-remocao.js';
import {
  conferirImagemEmBase64,
  transacaoComImagemNova,
  type ImagemConferida,
} from '../../infra/arquivos/imagem-em-base64.js';
import { opcoesParaAbrir } from '../../infra/arquivos/tipo-de-documento.js';
import { EXTENSAO_DA_IMAGEM_PUBLICA } from '../../infra/arquivos/tipo-de-imagem-publica.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import type { AlteracaoDoPostSocialDto, NovoPostSocialDto } from './dto.js';

/** O post na tela de aprovações (= antigo S:2161), mais a `imagem_url` assinada */
export interface PostNaSaida {
  id: string;
  titulo: string | null;
  legenda: string;
  plataforma: string;
  data_prevista: string | null;
  cor: string;
  status: string;
  comentario: string | null;
  criado_em: Date;
  tem_imagem: boolean;
  /** Novo: a imagem no balde privado, por 10 minutos (o `?t=` com o token na URL acabou, R10) */
  imagem_url: string | null;
}

/** O post no painel do superadmin (= antigo S:2203: com a clínica), mais a `imagem_url` */
export interface PostDaPlataforma extends PostNaSaida {
  clinica_id: string;
  clinica_nome: string;
}

/** A URL da lista vale 10 minutos; a do redirecionamento, 2 (R10) */
export const VALIDADE_DA_URL_DA_LISTA_S = 600;
export const VALIDADE_DA_URL_DA_IMAGEM_S = 120;

const COLUNAS = [
  'p.id',
  'p.titulo',
  'p.legenda',
  'p.plataforma',
  'p.data_prevista',
  'p.cor',
  'p.status',
  'p.comentario',
  'p.criado_em',
  'p.imagem_chave',
  'p.imagem_tipo',
] as const;

interface LinhaDoPost {
  id: string;
  titulo: string | null;
  legenda: string;
  plataforma: string;
  data_prevista: string | null;
  cor: string;
  status: string;
  comentario: string | null;
  criado_em: Date;
  imagem_chave: string | null;
  imagem_tipo: string | null;
}

function postNaoEncontrado(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Post não encontrado.', HttpStatus.NOT_FOUND);
}

/** A imagem que o superadmin manda: as recusas saem no campo `imagem` (o da rota) */
function conferirImagem(base64: string): ImagemConferida {
  try {
    return conferirImagemEmBase64(base64);
  } catch (erro) {
    if (erro instanceof ErroDeNegocio) {
      throw new ErroDeNegocio(erro.codigo, erro.mensagem, erro.getStatus(), 'imagem');
    }
    throw erro;
  }
}

/**
 * As aprovações de posts das redes sociais (docs/desenho.md, 4, P4, rotas
 * 30–37). A plataforma prepara o post (só para a clínica no ar e com o
 * plano social); a clínica aprova ou pede ajustes. A imagem vai para o balde
 * PRIVADO (social/<clínica>/<id>.<ext>; é conteúdo ainda não publicado),
 * conferida pelo conteúdo (JPEG, PNG ou WebP, até 4 MB, sem metadados; R19),
 * e só sai por URL assinada e curta (R10).
 */
@Injectable()
export class SocialService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly armazenamento: Armazenamento,
    private readonly fila: FilaDeRemocao,
  ) {}

  // ---------- A clínica ----------

  async daClinica(): Promise<PostNaSaida[]> {
    const linhas = await this.banco
      .db()
      .selectFrom('posts_sociais as p')
      .select(COLUNAS)
      .where('p.clinica_id', '=', this.contexto.clinicaObrigatoria())
      .orderBy('p.criado_em', 'desc')
      .orderBy('p.id', 'desc')
      .limit(5_000)
      .execute();
    return Promise.all(linhas.map((l) => this.paraSaida(l)));
  }

  /** GET /api/social/:id/imagem: a URL assinada de 2 minutos (302) */
  async urlDaImagem(id: string): Promise<string> {
    const post = await this.daClinicaPorId(id);
    if (!post.imagem_chave || !post.imagem_tipo) throw postNaoEncontrado();
    return this.urlAssinada(post.imagem_chave, post.imagem_tipo, VALIDADE_DA_URL_DA_IMAGEM_S);
  }

  /** Aprovado: o comentário de ajuste sai (= antigo S:2186) */
  async aprovar(id: string): Promise<{ ok: true }> {
    await this.mudarStatus(id, 'aprovado', null);
    return { ok: true };
  }

  async pedirAjustes(id: string, comentario: string): Promise<{ ok: true }> {
    await this.mudarStatus(id, 'ajustes', comentario);
    return { ok: true };
  }

  // ---------- A plataforma (escopo plataforma: todas as clínicas) ----------

  async todos(): Promise<PostDaPlataforma[]> {
    const linhas = await this.banco
      .db()
      .selectFrom('posts_sociais as p')
      .innerJoin('clinicas as c', 'c.id', 'p.clinica_id')
      .select(COLUNAS)
      .select(['p.clinica_id', 'c.nome as clinica_nome'])
      .orderBy('p.criado_em', 'desc')
      .orderBy('p.id', 'desc')
      .limit(5_000)
      .execute();
    return Promise.all(
      linhas.map(async (l) => ({
        ...(await this.paraSaida(l)),
        clinica_id: l.clinica_id,
        clinica_nome: l.clinica_nome,
      })),
    );
  }

  /**
   * POST /api/admin/social (rota @SemTransacao): a imagem é conferida antes
   * de abrir a transação; dentro dela, a clínica é conferida (no ar e com o
   * plano social) antes de a imagem ir ao balde. Se qualquer coisa falhar
   * depois do envio, inclusive o commit, o objeto sai do balde.
   */
  async criar(dto: NovoPostSocialDto): Promise<{ id: string; titulo: string | null; status: string }> {
    const imagem = dto.imagem ? conferirImagem(dto.imagem) : null;
    const id = randomUUID();
    const chave = imagem ? `social/${dto.clinica_id}/${id}.${EXTENSAO_DA_IMAGEM_PUBLICA[imagem.tipo]}` : null;
    const gravar = async (guardar?: () => Promise<void>) => {
      await this.exigirClinicaComPlano(dto.clinica_id);
      if (guardar) await guardar();
      const post = await this.banco
        .db()
        .insertInto('posts_sociais')
        .values({
          id,
          clinica_id: dto.clinica_id,
          titulo: dto.titulo ?? null,
          legenda: dto.legenda,
          plataforma: dto.plataforma ?? 'instagram',
          data_prevista: dto.data_prevista ?? null,
          cor: dto.cor ?? '#0DA189',
          imagem_chave: chave,
          imagem_tipo: imagem?.tipo ?? null,
        })
        .returning(['id', 'titulo', 'status'])
        .executeTakeFirstOrThrow();
      await this.auditoria.registrar({
        acao: 'social.criar',
        recurso: 'post_social',
        recursoId: id,
        clinicaId: dto.clinica_id,
        detalhes: { com_imagem: imagem !== null, ...(imagem ? { tipo: imagem.tipo, bytes: imagem.dados.length } : {}) },
      });
      return post;
    };
    if (!imagem || !chave) return this.banco.transacao(() => gravar());
    return transacaoComImagemNova(this.banco, this.armazenamento, chave, imagem, (guardar) => gravar(guardar));
  }

  /** PUT /api/admin/social/:id: o que veio muda (o "reenviar" da tela volta o post a `pendente`) */
  async alterar(id: string, dto: AlteracaoDoPostSocialDto): Promise<{ ok: true }> {
    const novo = {
      titulo: dto.titulo,
      legenda: dto.legenda,
      plataforma: dto.plataforma,
      data_prevista: dto.data_prevista,
      cor: dto.cor,
      status: dto.status,
      comentario: dto.comentario,
    };
    const campos = Object.keys(novo).filter((c) => novo[c as keyof typeof novo] !== undefined);
    const db = this.banco.db();
    const post = await db
      .selectFrom('posts_sociais')
      .select(['id', 'clinica_id'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!post) throw postNaoEncontrado();
    if (campos.length > 0) {
      await db
        .updateTable('posts_sociais')
        .set(Object.fromEntries(campos.map((c) => [c, novo[c as keyof typeof novo]])))
        .where('id', '=', id)
        .execute();
    }
    await this.auditoria.registrar({
      acao: 'social.alterar',
      recurso: 'post_social',
      recursoId: id,
      clinicaId: post.clinica_id,
      detalhes: { campos: campos.sort(), ...(dto.status ? { status: dto.status } : {}) },
    });
    return { ok: true };
  }

  /** DELETE /api/admin/social/:id: a linha sai, e a imagem vai para a fila de remoção */
  async excluir(id: string): Promise<{ ok: true }> {
    const apagado = await this.banco
      .db()
      .deleteFrom('posts_sociais')
      .where('id', '=', id)
      .returning(['id', 'clinica_id', 'imagem_chave'])
      .executeTakeFirst();
    if (!apagado) throw postNaoEncontrado();
    if (apagado.imagem_chave) await this.fila.enfileirar('privado', apagado.imagem_chave, 'post_social_apagado');
    await this.auditoria.registrar({
      acao: 'social.excluir',
      recurso: 'post_social',
      recursoId: id,
      clinicaId: apagado.clinica_id,
    });
    return { ok: true };
  }

  // ---------- Apoio ----------

  private async daClinicaPorId(id: string): Promise<LinhaDoPost> {
    const post = await this.banco
      .db()
      .selectFrom('posts_sociais as p')
      .select(COLUNAS)
      .where('p.clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('p.id', '=', id)
      .executeTakeFirst();
    if (!post) throw postNaoEncontrado();
    return post;
  }

  private async mudarStatus(id: string, status: 'aprovado' | 'ajustes', comentario: string | null): Promise<void> {
    const mudou = await this.banco
      .db()
      .updateTable('posts_sociais')
      .set({ status, comentario })
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst();
    if (!mudou) throw postNaoEncontrado();
    await this.auditoria.registrar({
      acao: status === 'aprovado' ? 'social.aprovar' : 'social.ajustes',
      recurso: 'post_social',
      recursoId: id,
    });
  }

  /** A clínica existe, está no ar e tem o plano de redes sociais (= antigo S:2215) */
  private async exigirClinicaComPlano(clinicaId: string): Promise<void> {
    const clinica = await this.banco
      .db()
      .selectFrom('clinicas')
      .select(['nome', 'ativa', 'plano_social', 'excluida_em'])
      .where('id', '=', clinicaId)
      .executeTakeFirst();
    if (!clinica || clinica.excluida_em) {
      throw new ErroDeNegocio('NAO_ENCONTRADO', 'Clínica não encontrada.', HttpStatus.NOT_FOUND, 'clinica_id');
    }
    if (!clinica.ativa) {
      throw new ErroDeNegocio(
        'CLINICA_DESATIVADA',
        `${clinica.nome} está desativada.`,
        HttpStatus.CONFLICT,
        'clinica_id',
      );
    }
    if (!clinica.plano_social) {
      throw new ErroDeNegocio(
        'SEM_PLANO_SOCIAL',
        `${clinica.nome} não tem o plano de redes sociais contratado.`,
        HttpStatus.CONFLICT,
        'clinica_id',
      );
    }
  }

  private async paraSaida(l: LinhaDoPost): Promise<PostNaSaida> {
    return {
      id: l.id,
      titulo: l.titulo,
      legenda: l.legenda,
      plataforma: l.plataforma,
      data_prevista: l.data_prevista,
      cor: l.cor,
      status: l.status,
      comentario: l.comentario,
      criado_em: l.criado_em,
      tem_imagem: l.imagem_chave !== null,
      imagem_url:
        l.imagem_chave && l.imagem_tipo
          ? await this.urlAssinada(l.imagem_chave, l.imagem_tipo, VALIDADE_DA_URL_DA_LISTA_S)
          : null,
    };
  }

  private urlAssinada(chave: string, tipo: string, segundos: number): Promise<string> {
    return this.armazenamento.urlAssinada(chave, segundos, undefined, opcoesParaAbrir(tipo));
  }
}
