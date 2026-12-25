import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import { ArmazenamentoPublico, chavePublica } from '../../infra/arquivos/armazenamento-publico.js';
import { FilaDeRemocao } from '../../infra/arquivos/fila-de-remocao.js';
import { conferirImagemEmBase64, transacaoComImagemNova } from '../../infra/arquivos/imagem-em-base64.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import type { Clinicas, JsonObject } from '../../infra/banco/tipos.gerados.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { CHAVES_DO_PERFIL, type AlterarClinicaDto, type LogoDto } from './dto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COLUNAS = [
  'id',
  'nome',
  'slug',
  'cnpj',
  'telefone',
  'email',
  'endereco',
  'horario',
  'resp_tecnico',
  'perfil',
  'ativa',
  'plano_social',
  'dominio',
  'dominio_status',
  'assinatura_status',
  'licencas',
  'criado_em',
  'logo_chave',
] as const satisfies ReadonlyArray<keyof Clinicas>;

type LinhaDaClinica = Pick<Selectable<Clinicas>, (typeof COLUNAS)[number]>;

/** GET /api/clinica (= antigo L1 §3.3, mais `logo_url`) */
export interface ClinicaNaResposta {
  id: string;
  nome: string;
  slug: string | null;
  cnpj: string | null;
  telefone: string | null;
  email: string | null;
  endereco: string | null;
  horario: string | null;
  resp_tecnico: string | null;
  perfil: JsonObject;
  ativa: boolean;
  plano_social: boolean;
  dominio: string | null;
  dominio_status: string;
  /** O espelho da assinatura na Stripe (P5): gratuito, active, trialing, past_due ou cancelado */
  assinatura_status: string;
  licencas: number;
  criado_em: Date;
  tem_logo: boolean;
  logo_url: string | null;
}

/** As colunas que o PUT grava a partir do DTO (o perfil tem regra própria) */
const CAMPOS_DO_CADASTRO = ['nome', 'cnpj', 'telefone', 'email', 'endereco', 'horario', 'resp_tecnico'] as const;

function naoEncontrada(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Não encontrado.', HttpStatus.NOT_FOUND);
}

/**
 * A clínica ativa (docs/desenho.md, 4, P2, rotas 1–5): o cadastro, o perfil
 * público e o logo, no balde público (o tipo pelo conteúdo, sem os
 * metadados, a chave nova a cada envio; a anterior vai para a fila de
 * remoção).
 */
@Injectable()
export class ClinicaService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly publico: ArmazenamentoPublico,
    private readonly fila: FilaDeRemocao,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** GET /api/clinica */
  async ler(): Promise<ClinicaNaResposta> {
    const clinica = await this.banco
      .db()
      .selectFrom('clinicas')
      .select(COLUNAS)
      .where('id', '=', this.contexto.clinicaObrigatoria())
      .executeTakeFirstOrThrow();
    return this.saida(clinica);
  }

  /**
   * PUT /api/clinica: o campo ausente ou null não muda; "" limpa (R20; o nome
   * nunca fica vazio). O perfil junta as chaves mandadas às que já existem;
   * "" ou null tira a chave.
   */
  async alterar(dto: AlterarClinicaDto): Promise<ClinicaNaResposta> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const valores: Record<string, unknown> = {};
    for (const campo of CAMPOS_DO_CADASTRO) {
      const valor = dto[campo];
      if (valor === undefined || valor === null) continue;
      valores[campo] = valor === '' ? null : valor;
    }
    if (dto.perfil) {
      const atual = await db
        .selectFrom('clinicas')
        .select('perfil')
        .where('id', '=', clinicaId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const perfil: Record<string, unknown> = { ...(atual.perfil as JsonObject) };
      for (const chave of CHAVES_DO_PERFIL) {
        const valor = dto.perfil[chave];
        if (valor === undefined) continue;
        if (valor === null || valor === '') delete perfil[chave];
        else perfil[chave] = valor;
      }
      valores.perfil = JSON.stringify(perfil);
    }
    const campos = Object.keys(valores);
    if (campos.length > 0) {
      await db.updateTable('clinicas').set(valores).where('id', '=', clinicaId).execute();
      await this.auditoria.registrar({
        acao: 'clinica.alterar',
        recurso: 'clinica',
        recursoId: clinicaId,
        detalhes: { campos: campos.sort() },
      });
    }
    return this.ler();
  }

  /** POST /api/clinica/logo: clinicas/<clínica>/<uuid>.<ext> */
  async trocarLogo(dto: LogoDto): Promise<{ ok: true }> {
    const imagem = conferirImagemEmBase64(dto.dados);
    const clinicaId = this.contexto.clinicaObrigatoria();
    const chave = chavePublica('clinicas/', clinicaId, randomUUID(), imagem.tipo);
    return transacaoComImagemNova(this.banco, this.publico, chave, imagem, async (guardar) => {
      const anterior = await this.travar(clinicaId);
      await guardar();
      await this.banco
        .db()
        .updateTable('clinicas')
        .set({ logo_chave: chave, logo_tipo: imagem.tipo })
        .where('id', '=', clinicaId)
        .execute();
      if (anterior) await this.fila.enfileirar('publico', anterior, 'logo_trocado');
      await this.auditoria.registrar({
        acao: 'clinica.logo_trocado',
        recurso: 'clinica',
        recursoId: clinicaId,
        detalhes: { tipo: imagem.tipo, bytes: imagem.dados.length },
      });
      return { ok: true };
    });
  }

  /** DELETE /api/clinica/logo */
  async removerLogo(): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const anterior = await this.travar(clinicaId);
    if (!anterior) return { ok: true };
    await this.banco
      .db()
      .updateTable('clinicas')
      .set({ logo_chave: null, logo_tipo: null })
      .where('id', '=', clinicaId)
      .execute();
    await this.fila.enfileirar('publico', anterior, 'logo_removido');
    await this.auditoria.registrar({ acao: 'clinica.logo_removido', recurso: 'clinica', recursoId: clinicaId });
    return { ok: true };
  }

  /** GET /api/public/clinica-logo/:id (slug ou uuid), no escopo público: só a clínica no ar, com logo. */
  async urlDoLogoPublico(slugOuId: string): Promise<string> {
    const clinica = await this.banco
      .db()
      .selectFrom('clinicas')
      .select('logo_chave')
      .where((eb) =>
        UUID.test(slugOuId) ? eb.or([eb('slug', '=', slugOuId), eb('id', '=', slugOuId)]) : eb('slug', '=', slugOuId),
      )
      .executeTakeFirst();
    if (!clinica?.logo_chave) throw naoEncontrada();
    return this.publico.urlPublica(clinica.logo_chave);
  }

  /** A linha da clínica travada até o commit (dois envios seguidos não se cruzam); devolve o logo de agora */
  private async travar(clinicaId: string): Promise<string | null> {
    const clinica = await this.banco
      .db()
      .selectFrom('clinicas')
      .select('logo_chave')
      .where('id', '=', clinicaId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    return clinica.logo_chave;
  }

  private saida(c: LinhaDaClinica): ClinicaNaResposta {
    return {
      id: c.id,
      nome: c.nome,
      slug: c.slug,
      cnpj: c.cnpj,
      telefone: c.telefone,
      email: c.email,
      endereco: c.endereco,
      horario: c.horario,
      resp_tecnico: c.resp_tecnico,
      perfil: c.perfil as JsonObject,
      ativa: c.ativa,
      plano_social: c.plano_social,
      dominio: c.dominio,
      dominio_status: c.dominio_status,
      assinatura_status: c.assinatura_status,
      licencas: c.licencas,
      criado_em: c.criado_em,
      tem_logo: c.logo_chave !== null,
      logo_url: c.logo_chave ? this.publico.urlPublica(c.logo_chave) : null,
    };
  }
}
