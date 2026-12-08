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
import { camposAlterados, naoEncontrado, referenciaInvalida } from './comum.js';
import type { AlteracaoDoPacoteDto, NovoPacoteDto } from './dto.js';

/** O pacote como o antigo devolvia (`SELECT *`), mais a `versao` */
export interface PacoteNaSaida {
  id: string;
  clinica_id: string;
  nome: string;
  descricao: string | null;
  /** numeric em texto, como o `pg` do antigo ("1400", "140.5") */
  valor: string;
  sessoes: number;
  tipo: string;
  criado_em: Date;
  versao: string;
}

/** GET /api/fisios/:id/pacotes (= antigo S:1648: o `valor` em número) */
export interface PacoteDaFicha {
  id: string;
  nome: string;
  descricao: string | null;
  valor: number;
  sessoes: number;
  tipo: string;
  ativo: boolean;
}

/** Os 5 pacotes de exemplo de toda clínica nova (S:530–536) */
export const PACOTES_DE_EXEMPLO = [
  { nome: 'Sessão avulsa', descricao: 'Fisioterapia ortopédica / esportiva', valor: 160, sessoes: 1, tipo: 'avulsa' },
  {
    nome: 'Pacote 10 sessões',
    descricao: 'R$ 140/sessão · validade 3 meses',
    valor: 1400,
    sessoes: 10,
    tipo: 'pacote',
  },
  {
    nome: 'Pacote 20 sessões',
    descricao: 'R$ 130/sessão · validade 5 meses',
    valor: 2600,
    sessoes: 20,
    tipo: 'pacote',
  },
  { nome: 'Mensal Pilates · 2x/semana', descricao: 'Turmas de até 5 alunos', valor: 680, sessoes: 8, tipo: 'mensal' },
  {
    nome: 'Atendimento domiciliar',
    descricao: 'Por sessão · deslocamento incluso',
    valor: 240,
    sessoes: 1,
    tipo: 'avulsa',
  },
] as const;

/**
 * Sem escolha salva, o perfil mostra os pacotes e os planos e esconde as
 * avulsas: a consulta individual usa o valor da consulta do profissional
 * (S:1646)
 */
const ATIVO_POR_PADRAO = sql<boolean>`coalesce(fp.ativo, p.tipo <> 'avulsa')`;

/**
 * O catálogo de pacotes da clínica (docs/desenho.md, 4, P4, rotas 6–11) e os
 * que cada profissional mostra no perfil público. O nome é único na clínica
 * (409 PACOTE_EM_USO); o paciente guarda o pacote por id, e renomear não o
 * solta (R16). Apagar o pacote solta o paciente e a cobrança, e apaga as
 * escolhas dos perfis.
 */
@Injectable()
export class PacotesService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async listar(resposta: Response): Promise<PacoteNaSaida[]> {
    const linhas = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .orderBy('p.criado_em')
      .orderBy('p.id')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    return cortarNoTeto(linhas, resposta).map(paraSaida);
  }

  async obter(id: string): Promise<PacoteNaSaida> {
    const linha = await this.consulta(this.banco.db(), this.contexto.clinicaObrigatoria())
      .where('p.id', '=', id)
      .executeTakeFirst();
    if (!linha) throw naoEncontrado('Pacote não encontrado.');
    return paraSaida(linha);
  }

  async criar(dto: NovoPacoteDto): Promise<PacoteNaSaida> {
    const criado = await this.banco
      .db()
      .insertInto('pacotes')
      .values({
        clinica_id: this.contexto.clinicaObrigatoria(),
        nome: dto.nome,
        descricao: dto.descricao ?? null,
        valor: dto.valor,
        sessoes: dto.sessoes,
        tipo: dto.tipo ?? 'pacote',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'pacote.criar',
      recurso: 'pacote',
      recursoId: criado.id,
      detalhes: { tipo: dto.tipo ?? 'pacote', sessoes: dto.sessoes },
    });
    return this.obter(criado.id);
  }

  async alterar(id: string, dto: AlteracaoDoPacoteDto, versaoLida?: string): Promise<PacoteNaSaida> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const atual = await this.consulta(db, clinicaId).where('p.id', '=', id).executeTakeFirst();
    if (!atual) throw naoEncontrado('Pacote não encontrado.');
    const novo = { nome: dto.nome, descricao: dto.descricao, valor: dto.valor, sessoes: dto.sessoes, tipo: dto.tipo };
    const campos = camposAlterados(atual, novo);
    if (campos.length === 0) {
      if (versaoLida && versaoLida !== atual.versao) throw versaoDesatualizada();
      return paraSaida(atual);
    }
    let alteracao = db
      .updateTable('pacotes')
      .set(Object.fromEntries(campos.map((campo) => [campo, novo[campo as keyof typeof novo]])))
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id);
    if (versaoLida) alteracao = alteracao.where(naVersao(versaoLida));
    const gravado = await alteracao.returning('id').executeTakeFirst();
    if (!gravado) throw versaoLida ? versaoDesatualizada() : naoEncontrado('Pacote não encontrado.');
    await this.auditoria.registrar({ acao: 'pacote.alterar', recurso: 'pacote', recursoId: id, detalhes: { campos } });
    return this.obter(id);
  }

  /** Apaga: o paciente e a cobrança ficam sem pacote (set null); as escolhas dos perfis saem junto */
  async excluir(id: string): Promise<{ ok: true }> {
    const apagado = await this.banco
      .db()
      .deleteFrom('pacotes')
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('id', '=', id)
      .returning(['id', 'nome'])
      .executeTakeFirst();
    if (!apagado) throw naoEncontrado('Pacote não encontrado.');
    await this.auditoria.registrar({ acao: 'pacote.excluir', recurso: 'pacote', recursoId: id });
    return { ok: true };
  }

  /** GET /api/fisios/:id/pacotes: todos os pacotes da clínica, com o ligado ou desligado da ficha */
  async daFicha(fichaId: string): Promise<PacoteDaFicha[]> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    await this.exigirFicha(db, clinicaId, fichaId);
    const linhas = await db
      .selectFrom('pacotes as p')
      .leftJoin('fisio_pacotes as fp', (j) =>
        j
          .onRef('fp.clinica_id', '=', 'p.clinica_id')
          .onRef('fp.pacote_id', '=', 'p.id')
          .on('fp.fisio_id', '=', fichaId),
      )
      .select(['p.id', 'p.nome', 'p.descricao', 'p.valor', 'p.sessoes', 'p.tipo'])
      .select(ATIVO_POR_PADRAO.as('ativo'))
      .where('p.clinica_id', '=', clinicaId)
      .orderBy('p.valor')
      .orderBy('p.criado_em')
      .orderBy('p.id')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    return linhas.map((p) => ({ ...p, valor: Number(p.valor) }));
  }

  /**
   * PUT /api/fisios/:id/pacotes: uma linha por pacote da clínica, ligado se
   * está em `ativos` (o antigo, S:1658), numa transação. Um id que não é
   * pacote desta clínica dá 422.
   */
  async definirDaFicha(fichaId: string, ativos: string[]): Promise<{ ok: true; ativos: number; total: number }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    await this.exigirFicha(db, clinicaId, fichaId);
    const pacotes = await db.selectFrom('pacotes').select('id').where('clinica_id', '=', clinicaId).execute();
    const daClinica = new Set(pacotes.map((p) => p.id));
    const ligados = new Set(ativos);
    if ([...ligados].some((id) => !daClinica.has(id))) {
      throw referenciaInvalida('ativos', 'Um dos pacotes escolhidos não é desta clínica.');
    }
    if (pacotes.length > 0) {
      await db
        .insertInto('fisio_pacotes')
        .values(
          pacotes.map((p) => ({ clinica_id: clinicaId, fisio_id: fichaId, pacote_id: p.id, ativo: ligados.has(p.id) })),
        )
        .onConflict((oc) =>
          oc.columns(['fisio_id', 'pacote_id']).doUpdateSet((eb) => ({ ativo: eb.ref('excluded.ativo') })),
        )
        .execute();
    }
    await this.auditoria.registrar({
      acao: 'ficha.pacotes',
      recurso: 'ficha',
      recursoId: fichaId,
      detalhes: { ativos: [...ligados].sort() },
    });
    return { ok: true, ativos: ligados.size, total: pacotes.length };
  }

  /**
   * Os pacotes de exemplo da clínica que acabou de nascer, na transação do
   * cadastro (o gancho clinica-criada). Um milissegundo entre um e outro: a
   * ordem de cadastro decide a "avulsa mais antiga" da comissão (S:2033).
   */
  async semearExemplos(clinicaId: string): Promise<void> {
    await this.banco
      .db()
      .insertInto('pacotes')
      .values(
        PACOTES_DE_EXEMPLO.map((p, i) => ({
          clinica_id: clinicaId,
          ...p,
          criado_em: sql<Date>`now() + ${i}::int * interval '1 millisecond'`,
        })),
      )
      .execute();
  }

  private consulta(db: Trx, clinicaId: string) {
    return db
      .selectFrom('pacotes as p')
      .select(['p.id', 'p.clinica_id', 'p.nome', 'p.descricao', 'p.valor', 'p.sessoes', 'p.tipo', 'p.criado_em'])
      .select(versao(sql.ref('p.atualizado_em')).as('versao'))
      .where('p.clinica_id', '=', clinicaId);
  }

  /** A ficha viva da clínica ativa; senão 404 (= antigo) */
  private async exigirFicha(db: Trx, clinicaId: string, fichaId: string): Promise<void> {
    const ficha = await db
      .selectFrom('fisios')
      .select('id')
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', fichaId)
      .where('excluido_em', 'is', null)
      .executeTakeFirst();
    if (!ficha) throw naoEncontrado('Profissional não encontrado.');
  }
}

function paraSaida(p: PacoteNaSaida): PacoteNaSaida {
  return { ...p, valor: numeroComoAntes(p.valor) ?? '0' };
}
