import { HttpStatus, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { slugUnico } from '../../infra/banco/slug-unico.js';
import { CodigosPublicos } from '../../infra/codigos/codigos.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Calendario } from '../../infra/datas/calendario.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { TETO_DAS_LISTAS } from '../../infra/listas/teto.js';
import { exigirFichaViva } from '../clinico/comum.js';
import { slugificar } from '../equipe/slugs.js';
import {
  cidadeOpcional,
  cursoLotado,
  cursoNaoEncontrado,
  encontrosDos,
  inscricaoNaoEncontrada,
  jaInscrito,
  travarCurso,
  vagasOcupadas,
} from './comum.js';
import type { AlteracaoDoCursoDto, ChamadaDto, EncontroDto, NovoCursoDto } from './dto.js';
import { InscricoesService } from './inscricoes.service.js';

/**
 * O painel dos cursos da clínica (docs/desenho.md, 4, P6, rotas 13–19), da
 * gestão e da recepção, com o add-on de cursos (@ComPlano). Tudo na clínica
 * ativa, pela fronteira; o instrutor é uma ficha viva dela (L2-12); o link
 * da aula online vai para `curso_links` (L2-3).
 */
@Injectable()
export class CursosService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly codigos: CodigosPublicos,
    private readonly calendario: Calendario,
    private readonly inscricoes: InscricoesService,
  ) {}

  /** GET /api/cursos (= antigo, S:2960, com o `link_online` da curso_links) */
  async listar(resposta: Response) {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const clinica = await db
      .selectFrom('clinicas')
      .select('nome')
      .where('id', '=', clinicaId)
      .executeTakeFirstOrThrow();
    const linhas = await db
      .selectFrom('cursos as c')
      .leftJoin('fisios as f', (j) => j.onRef('f.clinica_id', '=', 'c.clinica_id').onRef('f.id', '=', 'c.fisio_id'))
      .leftJoin('curso_links as l', 'l.curso_id', 'c.id')
      .select([
        'c.id',
        'c.clinica_id',
        'c.fisio_id',
        'c.slug',
        'c.titulo',
        'c.resumo',
        'c.descricao',
        'c.publico',
        'c.carga_horaria',
        'c.modalidade',
        'c.local',
        'c.cidade',
        'l.link_online',
        'c.preco',
        'c.vagas',
        'c.cor',
        'c.icone',
        'c.publicado',
        'c.inscricoes_abertas',
        'c.criado_em',
        'f.nome as fisio_nome',
      ])
      .where('c.clinica_id', '=', clinicaId)
      .orderBy('c.criado_em', 'desc')
      .limit(TETO_DAS_LISTAS + 1)
      .execute();
    if (linhas.length > TETO_DAS_LISTAS) resposta.setHeader('X-Lista-Cortada', '1');
    const cursos = linhas.slice(0, TETO_DAS_LISTAS);
    const ids = cursos.map((c) => c.id);
    const encontros = await encontrosDos(db, ids);
    const contagens = ids.length
      ? await db
          .selectFrom('inscricoes')
          .select((eb) => [
            'curso_id',
            eb.fn.count<string>('id').filterWhere('status', '<>', 'cancelada').as('inscritos'),
            eb.fn.count<string>('id').filterWhere('status', '=', 'confirmada').as('confirmados'),
            eb.fn.sum<string | null>('valor').filterWhere('status', '=', 'confirmada').as('receita'),
          ])
          .where('clinica_id', '=', clinicaId)
          .where('curso_id', 'in', ids)
          .groupBy('curso_id')
          .execute()
      : [];
    return {
      clinica: { nome: clinica.nome },
      cursos: cursos.map((c) => {
        const contagem = contagens.find((k) => k.curso_id === c.id);
        return {
          ...c,
          preco: Number(c.preco),
          encontros: encontros.get(c.id) ?? [],
          inscritos: Number(contagem?.inscritos ?? 0),
          confirmados: Number(contagem?.confirmados ?? 0),
          receita: Number(contagem?.receita ?? 0),
        };
      }),
    };
  }

  /** POST /api/cursos (201): o curso, o link e os encontros na mesma transação */
  async criar(dto: NovoCursoDto): Promise<{ id: string; slug: string }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    if (dto.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const slug = await slugUnico(this.banco, 'cursos', slugificar(dto.titulo) || 'curso');
    const curso = await db
      .insertInto('cursos')
      .values({
        clinica_id: clinicaId,
        fisio_id: dto.fisio_id ?? null,
        slug,
        titulo: dto.titulo,
        resumo: dto.resumo ?? null,
        descricao: dto.descricao ?? null,
        publico: dto.publico ?? null,
        carga_horaria: dto.carga_horaria ?? null,
        modalidade: dto.modalidade ?? 'presencial',
        local: dto.local ?? null,
        cidade: await cidadeOpcional(db, dto.cidade),
        preco: dto.preco ?? 0,
        vagas: dto.vagas ?? 0,
        cor: dto.cor ?? '#0DA189',
        icone: dto.icone ?? 'ideia',
        publicado: dto.publicado ?? false,
        inscricoes_abertas: dto.inscricoes_abertas ?? true,
      })
      .returning(['id', 'slug'])
      .executeTakeFirstOrThrow();
    if (dto.link_online) {
      await db
        .insertInto('curso_links')
        .values({ clinica_id: clinicaId, curso_id: curso.id, link_online: dto.link_online })
        .execute();
    }
    const encontros = dto.encontros ? await this.salvarEncontros(db, clinicaId, curso.id, dto.encontros) : 0;
    await this.auditoria.registrar({
      acao: 'curso.criar',
      recurso: 'curso',
      recursoId: curso.id,
      detalhes: { slug, encontros, publicado: dto.publicado ?? false },
    });
    return curso;
  }

  /** PUT /api/cursos/:id: a lista de encontros substitui a anterior e mantém as presenças dos que continuam (S:3029) */
  async alterar(id: string, dto: AlteracaoDoCursoDto): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await db
      .selectFrom('cursos')
      .select(['id', 'fisio_id'])
      .where('id', '=', id)
      .where('clinica_id', '=', clinicaId)
      .forUpdate()
      .executeTakeFirst();
    if (!atual) throw cursoNaoEncontrado();
    if (dto.fisio_id && dto.fisio_id !== atual.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const valores = {
      titulo: dto.titulo,
      resumo: dto.resumo,
      descricao: dto.descricao,
      publico: dto.publico,
      carga_horaria: dto.carga_horaria,
      modalidade: dto.modalidade,
      local: dto.local,
      cidade: dto.cidade === undefined ? undefined : await cidadeOpcional(db, dto.cidade),
      preco: dto.preco,
      vagas: dto.vagas,
      cor: dto.cor,
      icone: dto.icone,
      publicado: dto.publicado,
      inscricoes_abertas: dto.inscricoes_abertas,
      fisio_id: dto.fisio_id,
    };
    const campos = Object.entries(valores)
      .filter(([, valor]) => valor !== undefined)
      .map(([campo]) => campo);
    if (campos.length) await db.updateTable('cursos').set(valores).where('id', '=', id).execute();
    if (dto.link_online !== undefined) {
      campos.push('link_online');
      if (dto.link_online) {
        await db
          .insertInto('curso_links')
          .values({ clinica_id: clinicaId, curso_id: id, link_online: dto.link_online })
          .onConflict((oc) => oc.column('curso_id').doUpdateSet({ link_online: dto.link_online as string }))
          .execute();
      } else {
        await db.deleteFrom('curso_links').where('curso_id', '=', id).execute();
      }
    }
    if (Array.isArray(dto.encontros)) {
      campos.push('encontros');
      await this.salvarEncontros(db, clinicaId, id, dto.encontros);
    }
    if (campos.length) {
      await this.auditoria.registrar({ acao: 'curso.alterar', recurso: 'curso', recursoId: id, detalhes: { campos } });
    }
    return { ok: true };
  }

  /** DELETE /api/cursos/:id: o curso com inscrição (mesmo cancelada: é o histórico do pagamento) não se apaga */
  async remover(id: string): Promise<{ removidos: number }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const curso = await db
      .selectFrom('cursos')
      .select('id')
      .where('id', '=', id)
      .where('clinica_id', '=', clinicaId)
      .forUpdate()
      .executeTakeFirst();
    if (!curso) return { removidos: 0 };
    const contagem = await db
      .selectFrom('inscricoes')
      .select((eb) => [
        eb.fn.countAll<string>().as('todas'),
        eb.fn.count<string>('id').filterWhere('status', '<>', 'cancelada').as('vivas'),
      ])
      .where('clinica_id', '=', clinicaId)
      .where('curso_id', '=', id)
      .executeTakeFirstOrThrow();
    if (Number(contagem.todas) > 0) {
      const vivas = Number(contagem.vivas);
      throw new ErroDeNegocio(
        'CURSO_COM_INSCRITOS',
        vivas
          ? `Este curso já tem ${vivas} inscrito(s). Despublique em vez de excluir.`
          : 'Este curso tem inscrições canceladas no histórico. Despublique em vez de excluir.',
        HttpStatus.CONFLICT,
      );
    }
    const r = await db.deleteFrom('cursos').where('id', '=', id).where('clinica_id', '=', clinicaId).executeTakeFirst();
    await this.auditoria.registrar({ acao: 'curso.remover', recurso: 'curso', recursoId: id });
    return { removidos: Number(r.numDeletedRows) };
  }

  /** GET /api/cursos/:id/inscricoes (= antigo, S:3071), com o código decifrado */
  async inscritos(id: string) {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const curso = await db
      .selectFrom('cursos')
      .select(['id', 'titulo'])
      .where('id', '=', id)
      .where('clinica_id', '=', clinicaId)
      .executeTakeFirst();
    if (!curso) throw cursoNaoEncontrado();
    const inscricoes = await db
      .selectFrom('inscricoes')
      .select([
        'id',
        'codigo_cifrado',
        'nome',
        'email',
        'telefone',
        'crefito',
        'obs',
        'status',
        'valor',
        'pagamento',
        'criado_em',
      ])
      .where('clinica_id', '=', clinicaId)
      .where('curso_id', '=', id)
      .orderBy('criado_em')
      .orderBy('id')
      .limit(TETO_DAS_LISTAS)
      .execute();
    const presencas = await db
      .selectFrom('presencas')
      .select(['inscricao_id', 'encontro_id', 'confirmada', 'presente'])
      .where('clinica_id', '=', clinicaId)
      .where('curso_id', '=', id)
      .orderBy('encontro_id')
      .execute();
    return {
      curso: { id: curso.id, titulo: curso.titulo, encontros: (await encontrosDos(db, [id])).get(id) ?? [] },
      inscricoes: inscricoes.map(({ codigo_cifrado, ...i }) => ({
        id: i.id,
        codigo: this.codigos.decifrar(codigo_cifrado),
        nome: i.nome,
        email: i.email,
        telefone: i.telefone,
        crefito: i.crefito,
        obs: i.obs,
        status: i.status,
        valor: Number(i.valor),
        pagamento: i.pagamento,
        criado_em: i.criado_em,
        presencas: presencas
          .filter((p) => p.inscricao_id === i.id)
          .map((p) => ({ encontro_id: p.encontro_id, confirmada: p.confirmada, presente: p.presente })),
      })),
    };
  }

  /**
   * PUT /api/inscricoes/:id: a clínica confirma (sem pagamento: "confirmado
   * pela clínica"), volta a pendente ou cancela. Com o curso travado:
   * reativar ou confirmar sem vaga dá 409 CURSO_LOTADO (L2-10); reativar o
   * e-mail que já tem outra inscrição viva dá 409 JA_INSCRITO.
   */
  async mudarInscricao(id: string, status: string): Promise<{ codigo: string; status: string }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const achada = await db
      .selectFrom('inscricoes')
      .select(['curso_id'])
      .where('id', '=', id)
      .where('clinica_id', '=', clinicaId)
      .executeTakeFirst();
    if (!achada) throw inscricaoNaoEncontrada();
    const curso = await travarCurso(db, achada.curso_id);
    const i = await db
      .selectFrom('inscricoes')
      .select(['id', 'status', 'email', 'codigo_cifrado'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const codigo = this.codigos.decifrar(i.codigo_cifrado);
    if (!curso) throw cursoNaoEncontrado();
    if (i.status === status) return { codigo, status };

    if (i.status === 'cancelada') {
      const outra = await db
        .selectFrom('inscricoes')
        .select('id')
        .where('curso_id', '=', curso.id)
        .where('email', '=', i.email)
        .where('status', '<>', 'cancelada')
        .where('id', '<>', i.id)
        .executeTakeFirst();
      if (outra) throw jaInscrito();
    }
    if (status === 'confirmada') {
      if (curso.vagas > 0 && (await vagasOcupadas(db, curso.id, this.calendario.agora(), i.id)) >= curso.vagas) {
        throw cursoLotado();
      }
      await this.inscricoes.confirmar(db, i.id, 'confirmado pela clínica');
    } else if (status === 'pendente') {
      // De volta à espera da clínica, sem segurar vaga
      await db
        .updateTable('inscricoes')
        .set({ status, segura_vaga_ate: null, cancelada_em: null, cancelada_motivo: null })
        .where('id', '=', i.id)
        .execute();
    } else {
      await db
        .updateTable('inscricoes')
        .set({ status, segura_vaga_ate: null, cancelada_em: this.calendario.agora(), cancelada_motivo: 'clinica' })
        .where('id', '=', i.id)
        .execute();
    }
    await this.auditoria.registrar({
      acao: 'inscricao.status',
      recurso: 'inscricao',
      recursoId: id,
      detalhes: { de: i.status, para: status },
    });
    return { codigo, status };
  }

  /**
   * POST /api/encontros/:id/chamada: a clínica marca quem veio. Só entram as
   * inscrições do mesmo curso do encontro (L2-12); `marcados` conta só
   * essas.
   */
  async chamada(encontroId: string, dto: ChamadaDto): Promise<{ ok: true; marcados: number }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const encontro = await db
      .selectFrom('curso_encontros')
      .select(['id', 'curso_id'])
      .where('id', '=', encontroId)
      .where('clinica_id', '=', clinicaId)
      .executeTakeFirst();
    if (!encontro) {
      throw new ErroDeNegocio('NAO_ENCONTRADO', 'Encontro não encontrado.', HttpStatus.NOT_FOUND);
    }
    const pedidas = new Map(dto.presencas.map((p) => [p.inscricao_id, p.presente]));
    const validas = pedidas.size
      ? await db
          .selectFrom('inscricoes')
          .select('id')
          .where('clinica_id', '=', clinicaId)
          .where('curso_id', '=', encontro.curso_id)
          .where('id', 'in', [...pedidas.keys()])
          .execute()
      : [];
    for (const { id } of validas) {
      const presente = pedidas.get(id) ?? null;
      await db
        .insertInto('presencas')
        .values({
          clinica_id: clinicaId,
          curso_id: encontro.curso_id,
          encontro_id: encontro.id,
          inscricao_id: id,
          presente,
        })
        .onConflict((oc) => oc.columns(['encontro_id', 'inscricao_id']).doUpdateSet({ presente }))
        .execute();
    }
    if (validas.length) {
      await this.auditoria.registrar({
        acao: 'curso.chamada',
        recurso: 'encontro',
        recursoId: encontro.id,
        detalhes: { marcados: validas.length },
      });
    }
    return { ok: true, marcados: validas.length };
  }

  /**
   * Substitui a lista de encontros (S:3029): os que continuam (pelo `id`)
   * são atualizados e mantêm as presenças; os que saíram são apagados (com as
   * presenças); os novos, criados. A ordem é a da lista.
   */
  private async salvarEncontros(db: Trx, clinicaId: string, cursoId: string, lista: EncontroDto[]): Promise<number> {
    const atuais = new Set(
      (await db.selectFrom('curso_encontros').select('id').where('curso_id', '=', cursoId).execute()).map((e) => e.id),
    );
    const mantidos = lista.map((e) => e.id).filter((id): id is string => !!id && atuais.has(id));
    let apagar = db.deleteFrom('curso_encontros').where('clinica_id', '=', clinicaId).where('curso_id', '=', cursoId);
    if (mantidos.length) apagar = apagar.where('id', 'not in', mantidos);
    await apagar.execute();
    for (const [i, e] of lista.entries()) {
      const valores = {
        titulo: e.titulo ?? null,
        data: e.data,
        inicio: e.inicio ?? null,
        fim: e.fim ?? null,
        ordem: i + 1,
      };
      if (e.id && atuais.has(e.id)) {
        await db
          .updateTable('curso_encontros')
          .set(valores)
          .where('id', '=', e.id)
          .where('curso_id', '=', cursoId)
          .execute();
      } else {
        await db
          .insertInto('curso_encontros')
          .values({ ...valores, clinica_id: clinicaId, curso_id: cursoId })
          .execute();
      }
    }
    return lista.length;
  }
}
