import { HttpStatus, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import type { Selectable } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { slugUnico } from '../../infra/banco/slug-unico.js';
import type { Vagas } from '../../infra/banco/tipos.gerados.js';
import { CodigosPublicos } from '../../infra/codigos/codigos.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Calendario } from '../../infra/datas/calendario.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { TETO_DAS_LISTAS } from '../../infra/listas/teto.js';
import { cidadeOpcional } from '../cursos/comum.js';
import { slugificar } from '../equipe/slugs.js';
import type { AlteracaoDaVagaDto, NovaVagaDto } from './dto.js';

/** A vaga como o antigo devolvia (VAGA_COLS, S:3309): o salário em número, a expiração em texto */
export function vagaNaSaida(v: Selectable<Vagas>) {
  return {
    id: v.id,
    clinica_id: v.clinica_id,
    slug: v.slug,
    titulo: v.titulo,
    tipo: v.tipo,
    resumo: v.resumo,
    descricao: v.descricao,
    requisitos: v.requisitos,
    beneficios: v.beneficios,
    especialidade: v.especialidade,
    modalidade: v.modalidade,
    local: v.local,
    cidade: v.cidade,
    bairro: v.bairro,
    jornada: v.jornada,
    salario_min: v.salario_min === null ? null : Number(v.salario_min),
    salario_max: v.salario_max === null ? null : Number(v.salario_max),
    salario_periodo: v.salario_periodo,
    salario_combinar: v.salario_combinar,
    posicoes: v.posicoes,
    empresa: v.empresa,
    contato_email: v.contato_email,
    contato_whatsapp: v.contato_whatsapp,
    link_externo: v.link_externo,
    expira_em: v.expira_em,
    publicado: v.publicado,
    aberta: v.aberta,
    criado_em: v.criado_em,
  };
}

export function vagaNaoEncontrada(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Vaga não encontrada.', HttpStatus.NOT_FOUND);
}

/**
 * O painel das vagas da clínica (docs/desenho.md, 4, P6, rotas 25–30), da
 * gestão e da recepção (toda clínica publica vaga: não é add-on). Na clínica
 * ativa, pela fronteira; as contagens do DELETE também (L2-12).
 */
@Injectable()
export class VagasService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly codigos: CodigosPublicos,
    private readonly calendario: Calendario,
  ) {}

  /** GET /api/vagas (= antigo, S:3344): com as contagens das candidaturas */
  async listar(resposta: Response) {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const linhas = await db
      .selectFrom('vagas')
      .selectAll()
      .where('clinica_id', '=', clinicaId)
      .orderBy('criado_em', 'desc')
      .limit(TETO_DAS_LISTAS + 1)
      .execute();
    if (linhas.length > TETO_DAS_LISTAS) resposta.setHeader('X-Lista-Cortada', '1');
    const vagas = linhas.slice(0, TETO_DAS_LISTAS);
    const ids = vagas.map((v) => v.id);
    const contagens = ids.length
      ? await db
          .selectFrom('candidaturas')
          .select((eb) => [
            'vaga_id',
            eb.fn.countAll<string>().as('candidatos'),
            eb.fn.count<string>('id').filterWhere('status', '=', 'nova').as('novas'),
            eb.fn.count<string>('id').filterWhere('status', '=', 'entrevista').as('entrevistas'),
            eb.fn.max('criado_em').as('ultima_candidatura'),
          ])
          .where('clinica_id', '=', clinicaId)
          .where('vaga_id', 'in', ids)
          .groupBy('vaga_id')
          .execute()
      : [];
    return {
      vagas: vagas.map((v) => {
        const k = contagens.find((c) => c.vaga_id === v.id);
        return {
          ...vagaNaSaida(v),
          candidatos: Number(k?.candidatos ?? 0),
          novas: Number(k?.novas ?? 0),
          entrevistas: Number(k?.entrevistas ?? 0),
          ultima_candidatura: k?.ultima_candidatura ?? null,
        };
      }),
    };
  }

  /** POST /api/vagas (201): o slug do título com a cidade normalizada */
  async criar(dto: NovaVagaDto): Promise<{ id: string; slug: string }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const cidade = await cidadeOpcional(db, dto.cidade);
    const base = slugificar([dto.titulo, cidade?.replace('/', ' ')].filter(Boolean).join(' ')) || 'vaga';
    const slug = await slugUnico(this.banco, 'vagas', base);
    const vaga = await db
      .insertInto('vagas')
      .values({
        clinica_id: clinicaId,
        slug,
        titulo: dto.titulo,
        tipo: dto.tipo ?? 'clt',
        resumo: dto.resumo ?? null,
        descricao: dto.descricao ?? null,
        requisitos: dto.requisitos ?? null,
        beneficios: dto.beneficios ?? null,
        especialidade: dto.especialidade ?? null,
        modalidade: dto.modalidade ?? 'presencial',
        local: dto.local ?? null,
        cidade,
        bairro: dto.bairro ?? null,
        jornada: dto.jornada ?? null,
        salario_min: dto.salario_min ?? null,
        salario_max: dto.salario_max ?? null,
        salario_periodo: dto.salario_periodo ?? 'mes',
        salario_combinar: dto.salario_combinar ?? false,
        posicoes: dto.posicoes ?? 1,
        empresa: dto.empresa ?? null,
        contato_email: dto.contato_email ?? null,
        contato_whatsapp: dto.contato_whatsapp ?? null,
        link_externo: dto.link_externo ?? null,
        expira_em: dto.expira_em ?? null,
        publicado: dto.publicado ?? false,
        aberta: dto.aberta ?? true,
      })
      .returning(['id', 'slug'])
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'vaga.criar',
      recurso: 'vaga',
      recursoId: vaga.id,
      detalhes: { slug, publicado: dto.publicado ?? false },
    });
    return vaga;
  }

  /** PUT /api/vagas/:id: o slug não muda */
  async alterar(id: string, dto: AlteracaoDaVagaDto): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const valores = {
      titulo: dto.titulo,
      tipo: dto.tipo,
      resumo: dto.resumo,
      descricao: dto.descricao,
      requisitos: dto.requisitos,
      beneficios: dto.beneficios,
      especialidade: dto.especialidade,
      modalidade: dto.modalidade,
      local: dto.local,
      cidade: dto.cidade === undefined ? undefined : await cidadeOpcional(db, dto.cidade),
      bairro: dto.bairro,
      jornada: dto.jornada,
      salario_min: dto.salario_min,
      salario_max: dto.salario_max,
      salario_periodo: dto.salario_periodo,
      salario_combinar: dto.salario_combinar,
      posicoes: dto.posicoes,
      empresa: dto.empresa,
      contato_email: dto.contato_email,
      contato_whatsapp: dto.contato_whatsapp,
      link_externo: dto.link_externo,
      expira_em: dto.expira_em,
      publicado: dto.publicado,
      aberta: dto.aberta,
    };
    const campos = Object.entries(valores)
      .filter(([, valor]) => valor !== undefined)
      .map(([campo]) => campo);
    const existe = campos.length
      ? await db
          .updateTable('vagas')
          .set(valores)
          .where('id', '=', id)
          .where('clinica_id', '=', clinicaId)
          .returning('id')
          .executeTakeFirst()
      : await db
          .selectFrom('vagas')
          .select('id')
          .where('id', '=', id)
          .where('clinica_id', '=', clinicaId)
          .executeTakeFirst();
    if (!existe) throw vagaNaoEncontrada();
    if (campos.length)
      await this.auditoria.registrar({ acao: 'vaga.alterar', recurso: 'vaga', recursoId: id, detalhes: { campos } });
    return { ok: true };
  }

  /** DELETE /api/vagas/:id: a vaga com candidato não se apaga (feche as candidaturas ou despublique) */
  async remover(id: string): Promise<{ removidos: number }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const vaga = await db
      .selectFrom('vagas')
      .select('id')
      .where('id', '=', id)
      .where('clinica_id', '=', clinicaId)
      .forUpdate()
      .executeTakeFirst();
    if (!vaga) return { removidos: 0 };
    const { n } = await db
      .selectFrom('candidaturas')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('clinica_id', '=', clinicaId)
      .where('vaga_id', '=', id)
      .executeTakeFirstOrThrow();
    if (Number(n) > 0) {
      throw new ErroDeNegocio(
        'VAGA_COM_CANDIDATOS',
        `Esta vaga já tem ${Number(n)} candidato(s). Feche as candidaturas ou despublique em vez de excluir.`,
        HttpStatus.CONFLICT,
      );
    }
    const r = await db.deleteFrom('vagas').where('id', '=', id).where('clinica_id', '=', clinicaId).executeTakeFirst();
    await this.auditoria.registrar({ acao: 'vaga.remover', recurso: 'vaga', recursoId: id });
    return { removidos: Number(r.numDeletedRows) };
  }

  /**
   * GET /api/vagas/:id/candidaturas (= antigo, S:3394): `fisio_slug` é o
   * `perfil_slug`; o código decifrado. Abrir a lista marca as não vistas
   * (a resposta mostra como estavam: a tela destaca as novas).
   */
  async candidaturas(id: string) {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const vaga = await db
      .selectFrom('vagas')
      .select(['id', 'titulo', 'slug', 'tipo'])
      .where('id', '=', id)
      .where('clinica_id', '=', clinicaId)
      .executeTakeFirst();
    if (!vaga) throw vagaNaoEncontrada();
    const lista = await db
      .selectFrom('candidaturas')
      .select([
        'id',
        'codigo_cifrado',
        'nome',
        'email',
        'telefone',
        'crefito',
        'cidade',
        'perfil_url',
        'mensagem',
        'status',
        'visto_em',
        'criado_em',
        'perfil_slug',
      ])
      .where('clinica_id', '=', clinicaId)
      .where('vaga_id', '=', id)
      .orderBy('criado_em', 'desc')
      .limit(TETO_DAS_LISTAS)
      .execute();
    const marcadas = await db
      .updateTable('candidaturas')
      .set({ visto_em: this.calendario.agora() })
      .where('clinica_id', '=', clinicaId)
      .where('vaga_id', '=', id)
      .where('visto_em', 'is', null)
      .executeTakeFirst();
    if (Number(marcadas.numUpdatedRows)) {
      await this.auditoria.registrar({
        acao: 'candidatura.ver',
        recurso: 'vaga',
        recursoId: id,
        detalhes: { vistas: Number(marcadas.numUpdatedRows) },
      });
    }
    return {
      vaga,
      candidaturas: lista.map(({ codigo_cifrado, perfil_slug, ...k }) => ({
        id: k.id,
        codigo: this.codigos.decifrar(codigo_cifrado),
        nome: k.nome,
        email: k.email,
        telefone: k.telefone,
        crefito: k.crefito,
        cidade: k.cidade,
        perfil_url: k.perfil_url,
        mensagem: k.mensagem,
        status: k.status,
        visto_em: k.visto_em,
        criado_em: k.criado_em,
        fisio_slug: perfil_slug,
      })),
    };
  }

  /** PUT /api/candidaturas/:id: qualquer transição (= antigo); o candidato não é avisado */
  async mudarCandidatura(id: string, status: string): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const atual = await this.banco
      .db()
      .updateTable('candidaturas')
      .set({ status })
      .where('id', '=', id)
      .where('clinica_id', '=', clinicaId)
      .returning('id')
      .executeTakeFirst();
    if (!atual) throw new ErroDeNegocio('NAO_ENCONTRADO', 'Candidatura não encontrada.', HttpStatus.NOT_FOUND);
    await this.auditoria.registrar({
      acao: 'candidatura.status',
      recurso: 'candidatura',
      recursoId: id,
      detalhes: { status },
    });
    return { ok: true };
  }
}
