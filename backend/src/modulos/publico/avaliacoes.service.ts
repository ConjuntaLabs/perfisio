import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { momentoSP } from '../apresentacoes/agenda.js';
import { AvisoNaClinica } from '../notificacoes/aviso-na-clinica.js';
import type { AvaliacaoDto } from './dto.js';
import { acharPerfil, primeiroNome, profissionalNaoEncontrado, type PerfilAchado } from './perfis.js';

/** Avaliar: 10 por conta por dia (docs/desenho.md, 4.7.1, rota 16) */
export const AVALIACOES_POR_CONTA = { limite: 10, janelaMs: 24 * HORA };
/** A lista pública: as 50 mais novas (S:1081) */
const AVALIACOES_NA_LISTA = 50;

interface AvaliacaoDoBanco {
  id: string;
  nota: number;
  comentario: string | null;
  criado_em: Date;
  primeiro_nome: string;
  paciente: boolean;
}

/**
 * As avaliações de um perfil público (docs/desenho.md, 4.7.1, rotas 14–17):
 * uma por conta e perfil (o upsert), da conta com o e-mail verificado (R12,
 * R23). A lista pública sai por app.avaliacoes_do_perfil: só o primeiro nome
 * de quem avaliou, sem a foto (R18), com o selo de paciente calculado no
 * banco. A média e a distribuição contam todas as avaliações; a lista mostra
 * as 50 mais novas.
 */
@Injectable()
export class AvaliacoesService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly limitador: Limitador,
    private readonly relogio: Relogio,
    private readonly aviso: AvisoNaClinica,
  ) {}

  /** GET /api/public/avaliacoes/:fisio (= antigo, com o nome curto e sem a foto) */
  async publicas(valor: string) {
    const db = this.banco.db();
    const perfil = await acharPerfil(db, valor, { seguirAntigo: true });
    if (!perfil) throw profissionalNaoEncontrado();
    const hoje = momentoSP(this.relogio.agora()).data;
    const { rows } = await sql<AvaliacaoDoBanco>`
      select id, nota, comentario, criado_em, primeiro_nome, paciente
        from app.avaliacoes_do_perfil(${perfil.id}::uuid, ${hoje}::date)`.execute(db);
    const total = rows.length;
    const soma = rows.reduce((s, a) => s + a.nota, 0);
    return {
      total,
      media: total ? Math.round((soma / total) * 10) / 10 : null,
      distribuicao: [5, 4, 3, 2, 1].map((nota) => ({ nota, total: rows.filter((a) => a.nota === nota).length })),
      avaliacoes: rows.slice(0, AVALIACOES_NA_LISTA).map((a) => ({
        id: a.id,
        nota: a.nota,
        comentario: a.comentario,
        criado_em: a.criado_em,
        // O nome inteiro e a foto do Google da conta não saem (R18); o shape fica
        nome: a.primeiro_nome,
        foto_url: null,
        paciente: a.paciente,
        primeiro_nome: a.primeiro_nome,
      })),
    };
  }

  /** GET /api/avaliacoes/:fisio/minha: a da conta para este perfil, ou null */
  async minha(valor: string): Promise<{ id: string; nota: number; comentario: string | null } | null> {
    const perfil = await this.perfil(valor);
    const minha = await this.banco
      .db()
      .selectFrom('avaliacoes')
      .select(['id', 'nota', 'comentario'])
      .where('fisio_id', '=', perfil.id)
      .where('conta_id', '=', this.conta())
      .executeTakeFirst();
    return minha ?? null;
  }

  /** POST /api/avaliacoes: grava ou troca a da conta (uma por perfil) e avisa o profissional no sino */
  async gravar(dto: AvaliacaoDto): Promise<{ id: string; nota: number; comentario: string | null }> {
    const contaId = this.conta();
    const limite = await this.limitador.registrar(`avaliar:conta:${contaId}`, AVALIACOES_POR_CONTA);
    if (!limite.permitido) throw erroDeLimite(limite);
    const perfil = await this.perfil(dto.fisio);
    const db = this.banco.db();
    const conta = await db.selectFrom('contas').select('nome').where('id', '=', contaId).executeTakeFirstOrThrow();
    const comentario = dto.comentario ?? null;
    const gravada = await db
      .insertInto('avaliacoes')
      .values({ fisio_id: perfil.id, conta_id: contaId, nota: dto.nota, comentario })
      .onConflict((oc) =>
        oc.columns(['fisio_id', 'conta_id']).doUpdateSet((eb) => ({
          nota: eb.ref('excluded.nota'),
          comentario: eb.ref('excluded.comentario'),
        })),
      )
      .returning(['id', 'nota', 'comentario'])
      .executeTakeFirstOrThrow();
    await this.aviso.avisar({
      clinicaId: perfil.clinica_id,
      fisioId: perfil.id,
      tipo: 'avaliacao',
      titulo: `Nova avaliação: ${dto.nota} estrela${dto.nota > 1 ? 's' : ''}`,
      texto: `${primeiroNome(conta.nome)} avaliou ${perfil.nome}${comentario ? `: “${comentario.slice(0, 120)}”` : '.'}`,
      link: '/app/equipe.html',
    });
    return gravada;
  }

  /** DELETE /api/avaliacoes/:fisio */
  async apagar(valor: string): Promise<{ ok: true }> {
    const perfil = await this.perfil(valor);
    await this.banco
      .db()
      .deleteFrom('avaliacoes')
      .where('fisio_id', '=', perfil.id)
      .where('conta_id', '=', this.conta())
      .execute();
    return { ok: true };
  }

  /** O perfil público (o username antigo leva ao atual), lido no escopo público */
  private async perfil(valor: string): Promise<PerfilAchado> {
    const perfil = await this.banco.lerComoPublico((db) => acharPerfil(db, valor, { seguirAntigo: true }));
    if (!perfil) throw profissionalNaoEncontrado();
    return perfil;
  }

  private conta(): string {
    return this.contexto.usuarioObrigatorio();
  }
}
