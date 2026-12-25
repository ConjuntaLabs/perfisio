import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ArmazenamentoPublico, chavePublica } from '../../infra/arquivos/armazenamento-publico.js';
import { FilaDeRemocao } from '../../infra/arquivos/fila-de-remocao.js';
import { conferirImagemEmBase64, transacaoComImagemNova } from '../../infra/arquivos/imagem-em-base64.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import type { ImagemDto } from './dto.js';
import { naoEncontrado } from './erros.js';

/** GET /api/fisios/:id/galeria (= antigo, mais a `url` no CDN) */
export interface FotoDaGaleria {
  id: string;
  nome: string | null;
  criado_em: Date;
  url: string;
}

/**
 * A foto do perfil e a galeria (docs/desenho.md, 4, P2, rotas 16–22), no
 * balde público: o tipo pelo conteúdo, sem os metadados, uma chave nova a
 * cada envio (o CDN guarda por um ano). A anterior vai para a fila de
 * remoção. A leitura pública responde com o endereço do CDN, só da ficha
 * pública de uma clínica no ar (as políticas `publico`).
 */
@Injectable()
export class FotosService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly publico: ArmazenamentoPublico,
    private readonly fila: FilaDeRemocao,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** POST /api/fisios/:id/foto: perfil/<ficha>/<uuid>.<ext> */
  async trocarFoto(fichaId: string, dto: ImagemDto): Promise<{ ok: true }> {
    const imagem = conferirImagemEmBase64(dto.dados);
    const chave = chavePublica('perfil/', fichaId, randomUUID(), imagem.tipo);
    return transacaoComImagemNova(this.banco, this.publico, chave, imagem, async (guardar) => {
      const ficha = await this.travarFicha(fichaId);
      await guardar();
      await this.banco
        .db()
        .updateTable('fisios')
        .set({ foto_chave: chave, foto_tipo: imagem.tipo })
        .where('id', '=', ficha.id)
        .execute();
      if (ficha.foto_chave) await this.fila.enfileirar('publico', ficha.foto_chave, 'foto_trocada');
      await this.auditoria.registrar({
        acao: 'ficha.foto_trocada',
        recurso: 'ficha',
        recursoId: ficha.id,
        detalhes: { tipo: imagem.tipo, bytes: imagem.dados.length },
      });
      return { ok: true };
    });
  }

  /** DELETE /api/fisios/:id/foto */
  async removerFoto(fichaId: string): Promise<{ ok: true }> {
    const ficha = await this.travarFicha(fichaId);
    if (!ficha.foto_chave) return { ok: true };
    await this.banco
      .db()
      .updateTable('fisios')
      .set({ foto_chave: null, foto_tipo: null })
      .where('id', '=', ficha.id)
      .execute();
    await this.fila.enfileirar('publico', ficha.foto_chave, 'foto_removida');
    await this.auditoria.registrar({ acao: 'ficha.foto_removida', recurso: 'ficha', recursoId: ficha.id });
    return { ok: true };
  }

  /** GET /api/fisios/:id/galeria */
  async galeria(fichaId: string): Promise<FotoDaGaleria[]> {
    const db = this.banco.db();
    const ficha = await db
      .selectFrom('fisios')
      .select('id')
      .where('id', '=', fichaId)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('excluido_em', 'is', null)
      .executeTakeFirst();
    if (!ficha) throw naoEncontrado();
    const fotos = await db
      .selectFrom('fisio_fotos')
      .select(['id', 'nome', 'criado_em', 'chave'])
      .where('fisio_id', '=', ficha.id)
      .orderBy('criado_em')
      .orderBy('id')
      .execute();
    return fotos.map((f) => ({
      id: f.id,
      nome: f.nome,
      criado_em: f.criado_em,
      url: this.publico.urlPublica(f.chave),
    }));
  }

  /**
   * POST /api/fisios/:id/galeria: a foto vai ao balde com o id da linha na
   * chave. A 13ª é recusada pelo gatilho do banco, com a ficha travada (R15):
   * envios ao mesmo tempo terminam em 12, e o objeto do recusado sai do balde.
   */
  async enviarParaGaleria(fichaId: string, dto: ImagemDto): Promise<{ id: string; nome: string | null }> {
    const imagem = conferirImagemEmBase64(dto.dados);
    const id = randomUUID();
    const chave = chavePublica('perfil/', fichaId, id, imagem.tipo);
    return transacaoComImagemNova(this.banco, this.publico, chave, imagem, async (guardar) => {
      const ficha = await this.banco
        .db()
        .selectFrom('fisios')
        .select(['id', 'clinica_id'])
        .where('id', '=', fichaId)
        .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
        .where('excluido_em', 'is', null)
        .executeTakeFirst();
      if (!ficha) throw naoEncontrado();
      await guardar();
      const foto = await this.banco
        .db()
        .insertInto('fisio_fotos')
        .values({
          id,
          clinica_id: ficha.clinica_id,
          fisio_id: ficha.id,
          nome: dto.nome ?? null,
          chave,
          tipo: imagem.tipo,
          tamanho: imagem.dados.length,
          largura: imagem.largura,
          altura: imagem.altura,
        })
        .returning(['id', 'nome'])
        .executeTakeFirstOrThrow();
      await this.auditoria.registrar({
        acao: 'galeria.enviar',
        recurso: 'foto',
        recursoId: foto.id,
        detalhes: { ficha_id: ficha.id, tipo: imagem.tipo, bytes: imagem.dados.length },
      });
      return foto;
    });
  }

  /** DELETE /api/fisio-galeria/:id: a linha sai, e a chave entra na fila de remoção. */
  async apagarDaGaleria(fotoId: string): Promise<{ ok: true }> {
    const foto = await this.banco
      .db()
      .deleteFrom('fisio_fotos')
      .where('id', '=', fotoId)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .returning(['id', 'fisio_id', 'chave'])
      .executeTakeFirst();
    if (!foto) throw naoEncontrado('Foto não encontrada.');
    await this.fila.enfileirar('publico', foto.chave, 'galeria');
    await this.auditoria.registrar({
      acao: 'galeria.apagar',
      recurso: 'foto',
      recursoId: foto.id,
      detalhes: { ficha_id: foto.fisio_id },
    });
    return { ok: true };
  }

  /** GET /api/public/fisio-foto/:id: o CDN da foto da ficha pública (no escopo público, a RLS escolhe). */
  async urlDaFotoPublica(fichaId: string): Promise<string> {
    const ficha = await this.banco
      .db()
      .selectFrom('fisios')
      .select('foto_chave')
      .where('id', '=', fichaId)
      .executeTakeFirst();
    if (!ficha?.foto_chave) throw naoEncontrado('Foto não encontrada.');
    return this.publico.urlPublica(ficha.foto_chave);
  }

  /** GET /api/public/galeria-foto/:id */
  async urlDaGaleriaPublica(fotoId: string): Promise<string> {
    const foto = await this.banco
      .db()
      .selectFrom('fisio_fotos')
      .select('chave')
      .where('id', '=', fotoId)
      .executeTakeFirst();
    if (!foto) throw naoEncontrado('Foto não encontrada.');
    return this.publico.urlPublica(foto.chave);
  }

  /** A ficha viva desta clínica, travada (dois envios seguidos não se cruzam), com a foto de agora */
  private async travarFicha(fichaId: string): Promise<{ id: string; foto_chave: string | null }> {
    const ficha = await this.banco
      .db()
      .selectFrom('fisios')
      .select(['id', 'foto_chave'])
      .where('id', '=', fichaId)
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('excluido_em', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (!ficha) throw naoEncontrado();
    return ficha;
  }
}
