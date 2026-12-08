import { Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { cortarNoTeto, LINHAS_PARA_O_TETO } from '../../infra/listas/teto.js';
import { numeroComoAntes } from '../../infra/numeros/numeros.js';
import { naVersao, versao, versaoDesatualizada } from '../../infra/versao/versao.js';
import { exigirFichaViva } from '../clinico/comum.js';
import { NovoPacienteDto } from '../clinico/dto.js';
import { PacientesService, type PacienteNaSaida } from '../clinico/pacientes.service.js';
import { camposAlterados, naoEncontrado } from './comum.js';
import type { AlteracaoDoLeadDto, FiltroDeLeadsDto, NovoLeadDto } from './dto.js';

/** O lead como o antigo devolvia (`SELECT *`, com `atualizado_em`), mais a conversão e a `versao` */
export interface LeadNaSaida {
  id: string;
  clinica_id: string;
  nome: string;
  telefone: string | null;
  origem: string | null;
  interesse: string | null;
  obs: string | null;
  /** numeric em texto, como o `pg` do antigo ("1400", "140.5") */
  valor: string;
  fisio_id: string | null;
  col: string;
  criado_em: Date;
  atualizado_em: Date;
  /** Novo: o paciente criado na conversão */
  paciente_id: string | null;
  convertido_em: Date | null;
  versao: string;
}

const COLUNAS = [
  'l.id',
  'l.clinica_id',
  'l.nome',
  'l.telefone',
  'l.origem',
  'l.interesse',
  'l.obs',
  'l.valor',
  'l.fisio_id',
  'l.col',
  'l.criado_em',
  'l.atualizado_em',
  'l.paciente_id',
  'l.convertido_em',
] as const;

const FILTROS = ['nome', 'telefone', 'origem', 'interesse', 'obs', 'valor', 'fisio_id', 'col'] as const;

/**
 * O funil do CRM (docs/desenho.md, 4, P4, rotas 1–5), da gestão e da
 * recepção. A conversão cria o paciente uma vez só: com o lead travado, quem
 * converte de novo (ou ao mesmo tempo) recebe o mesmo paciente (R15).
 */
@Injectable()
export class LeadsService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly pacientes: PacientesService,
  ) {}

  async listar(filtro: FiltroDeLeadsDto, resposta: Response): Promise<LeadNaSaida[]> {
    let consulta = this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria());
    for (const coluna of FILTROS) {
      const valor = filtro[coluna];
      // O dinheiro chega em número e o numeric sai do banco em texto: compara como texto ("160" = 160.00)
      if (valor !== undefined && valor !== null) consulta = consulta.where(`l.${coluna}`, '=', String(valor));
    }
    const linhas = await consulta
      .orderBy('l.criado_em', 'desc')
      .orderBy('l.id', 'desc')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    return cortarNoTeto(linhas, resposta).map(paraSaida);
  }

  async obter(id: string): Promise<LeadNaSaida> {
    const linha = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .where('l.id', '=', id)
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Lead não encontrado.');
    return paraSaida(linha);
  }

  async criar(dto: NovoLeadDto): Promise<LeadNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    if (dto.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const criado = await db
      .insertInto('leads')
      .values({
        clinica_id: clinicaId,
        nome: dto.nome,
        telefone: dto.telefone ?? null,
        origem: dto.origem ?? null,
        interesse: dto.interesse ?? null,
        obs: dto.obs ?? null,
        valor: dto.valor ?? 0,
        fisio_id: dto.fisio_id ?? null,
        col: dto.col ?? 'novo',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'lead.criar',
      recurso: 'lead',
      recursoId: criado.id,
      detalhes: { col: dto.col ?? 'novo', fisio_id: dto.fisio_id ?? null },
    });
    return this.obter(criado.id);
  }

  async alterar(id: string, dto: AlteracaoDoLeadDto, versaoLida?: string): Promise<LeadNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.consulta(db, clinicaId).where('l.id', '=', id).executeTakeFirst();
    if (!atual) throw naoEncontrado('Lead não encontrado.');
    if (dto.fisio_id && dto.fisio_id !== atual.fisio_id) await exigirFichaViva(db, clinicaId, dto.fisio_id);
    const novo = {
      nome: dto.nome,
      telefone: dto.telefone,
      origem: dto.origem,
      interesse: dto.interesse,
      obs: dto.obs,
      valor: dto.valor === undefined ? undefined : (dto.valor ?? 0),
      fisio_id: dto.fisio_id,
      col: dto.col,
    };
    const campos = camposAlterados(atual, novo);
    if (campos.length === 0) {
      if (versaoLida && versaoLida !== atual.versao) throw versaoDesatualizada();
      return paraSaida(atual);
    }
    let alteracao = db
      .updateTable('leads')
      .set(Object.fromEntries(campos.map((campo) => [campo, novo[campo as keyof typeof novo]])))
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id);
    if (versaoLida) alteracao = alteracao.where(naVersao(versaoLida));
    const gravado = await alteracao.returning('id').executeTakeFirst();
    if (!gravado) throw versaoLida ? versaoDesatualizada() : naoEncontrado('Lead não encontrado.');
    await this.auditoria.registrar({ acao: 'lead.alterar', recurso: 'lead', recursoId: id, detalhes: { campos } });
    return this.obter(id);
  }

  /** O lead sai de verdade (o paciente que ele virou fica) */
  async excluir(id: string): Promise<{ ok: true }> {
    const apagado = await this.banco
      .db()
      .deleteFrom('leads')
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('id', '=', id)
      .returning(['id', 'paciente_id'])
      .executeTakeFirst();
    if (!apagado) throw naoEncontrado('Lead não encontrado.');
    await this.auditoria.registrar({
      acao: 'lead.excluir',
      recurso: 'lead',
      recursoId: id,
      detalhes: { paciente_id: apagado.paciente_id },
    });
    return { ok: true };
  }

  /**
   * POST /api/leads/:id/converter (S:3855): o paciente com o nome, o telefone,
   * o interesse como queixa, o profissional do lead e o status `avaliacao`;
   * o lead vai para a coluna `convertido`. Com o lead travado: a segunda
   * conversão (repetida, ou ao mesmo tempo) devolve o mesmo paciente (R15).
   * O paciente que já foi excluído não conta: a conversão cria outro.
   */
  async converter(id: string): Promise<{ paciente: PacienteNaSaida }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const lead = await db
      .selectFrom('leads')
      .select(['id', 'nome', 'telefone', 'interesse', 'fisio_id', 'paciente_id'])
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!lead) throw naoEncontrado('Lead não encontrado.');
    if (lead.paciente_id && (await this.pacienteVivo(db, clinicaId, lead.paciente_id))) {
      return { paciente: await this.pacientes.obter(lead.paciente_id) };
    }

    // A ficha do lead pode ter sido excluída depois: o paciente nasce sem responsável
    const fichaViva = lead.fisio_id ? await this.fichaViva(db, clinicaId, lead.fisio_id) : false;
    const paciente = await this.pacientes.criar(
      Object.assign(new NovoPacienteDto(), {
        nome: lead.nome,
        telefone: lead.telefone,
        queixa: lead.interesse,
        fisio_id: fichaViva ? lead.fisio_id : null,
        status: 'avaliacao',
      }),
    );
    await db
      .updateTable('leads')
      .set({ paciente_id: paciente.id, convertido_em: sql<Date>`now()`, col: 'convertido' })
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .execute();
    await this.auditoria.registrar({
      acao: 'lead.converter',
      recurso: 'lead',
      recursoId: id,
      detalhes: { paciente_id: paciente.id },
    });
    return { paciente };
  }

  private consulta(db: Trx, clinicaId: string) {
    return db
      .selectFrom('leads as l')
      .select(COLUNAS)
      .select(versao(sql.ref('l.atualizado_em')).as('versao'))
      .where('l.clinica_id', '=', clinicaId);
  }

  private async pacienteVivo(db: Trx, clinicaId: string, pacienteId: string): Promise<boolean> {
    const paciente = await db
      .selectFrom('pacientes')
      .select('id')
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', pacienteId)
      .where('excluido_em', 'is', null)
      .executeTakeFirst();
    return paciente !== undefined;
  }

  private async fichaViva(db: Trx, clinicaId: string, fisioId: string): Promise<boolean> {
    const ficha = await db
      .selectFrom('fisios')
      .select('id')
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', fisioId)
      .where('excluido_em', 'is', null)
      .executeTakeFirst();
    return ficha !== undefined;
  }
}

type LinhaDoLead = Omit<LeadNaSaida, 'valor'> & { valor: string };

function paraSaida(l: LinhaDoLead): LeadNaSaida {
  return { ...l, valor: numeroComoAntes(l.valor) ?? '0' };
}
