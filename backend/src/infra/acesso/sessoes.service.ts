import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import type { Banco, Trx } from '../banco/banco.js';
import { BancoService } from '../banco/banco.service.js';
import { aplicarContexto } from '../banco/contexto-postgres.js';
import { ContextoService, type Papel, type TipoConta } from '../contexto/contexto.js';
import { hashDeToken, tokenAleatorio } from '../cripto/cripto.js';
import { Relogio } from '../datas/relogio.js';
import { sessaoEncerrada } from './erros.js';

/** O prefixo do token opaco: pfs_ (equipe) ou pfc_ (conta de paciente). O resto são 256 bits em base64url. */
const PREFIXO: Record<TipoConta, string> = { staff: 'pfs_', conta: 'pfc_' };
const FORMATO_DO_TOKEN = /^pf[sc]_[A-Za-z0-9_-]{43}$/;

/** Os motivos de revogação (a CHECK de sessoes.motivo_revogacao) */
export type MotivoDeRevogacao =
  | 'saiu'
  | 'senha_trocada'
  | 'senha_redefinida'
  | 'acesso_removido'
  | 'usuario_removido'
  | 'clinica_desativada'
  | 'clinica_excluida'
  | 'superadmin_revogou'
  | 'impersonacao_encerrada'
  | 'conta_bloqueada';

export type DonoDaSessao = { tipo: 'staff'; usuarioId: string } | { tipo: 'conta'; contaId: string };

export interface NovaSessao {
  ip?: string;
  agente?: string;
  /** Só no escopo da plataforma: o superadmin como gestor desta clínica, por prazo fixo */
  impersonacao?: { clinicaId: string; motivo?: string | null };
}

export interface SessaoEmitida {
  sessaoId: string;
  /** O token opaco: vai uma vez na resposta e nunca é guardado */
  token: string;
  expiraEm: Date;
}

export interface SessaoConferida {
  sessaoId: string;
  tipo: TipoConta;
  /** O id de `usuarios` (staff) ou de `contas` (conta) */
  donoId: string;
  superadmin: boolean;
  emailVerificado: boolean;
  /** A clínica da impersonação, quando a sessão é uma */
  impersonacaoClinicaId: string | null;
}

/** O vínculo da conta com a clínica ativa (app.acesso_a_clinica) */
export interface AcessoAClinica {
  clinicaId: string;
  papel: Papel;
  fisioId: string | null;
  clinicaNome: string;
  ativa: boolean;
  excluida: boolean;
  fichaExcluida: boolean;
  impersonacao: boolean;
  /** Os add-ons da clínica (a P5 os mantém): as redes sociais e os cursos */
  planoSocial: boolean;
  planoCursos: boolean;
}

interface LinhaDoAcesso {
  clinica_id: string;
  papel: string;
  fisio_id: string | null;
  clinica_nome: string;
  ativa: boolean;
  excluida: boolean;
  ficha_excluida: boolean;
  impersonacao: boolean;
  plano_social: boolean;
  plano_cursos: boolean;
}

/**
 * O acesso da conta a uma clínica (`null` = a padrão). Precisa da conta no
 * contexto da transação (ou do escopo da plataforma): a função confere.
 */
export async function lerAcessoAClinica(
  db: Banco | Trx,
  usuarioId: string,
  clinicaId: string | null,
): Promise<AcessoAClinica | undefined> {
  const { rows } = await sql<LinhaDoAcesso>`
    select * from app.acesso_a_clinica(${usuarioId}::uuid, ${clinicaId}::uuid)`.execute(db);
  const linha = rows[0];
  return linha
    ? {
        clinicaId: linha.clinica_id,
        papel: linha.papel as Papel,
        fisioId: linha.fisio_id,
        clinicaNome: linha.clinica_nome,
        ativa: linha.ativa,
        excluida: linha.excluida,
        fichaExcluida: linha.ficha_excluida,
        impersonacao: linha.impersonacao,
        planoSocial: linha.plano_social,
        planoCursos: linha.plano_cursos,
      }
    : undefined;
}

interface LinhaDaSessao {
  sessao_id: string;
  tipo: TipoConta;
  usuario_id: string | null;
  conta_id: string | null;
  expira_em: Date;
  revogada_em: Date | null;
  impersonacao_clinica_id: string | null;
  superadmin: boolean;
  email_verificado: boolean;
  bloqueado: boolean;
  excluido: boolean;
}

/**
 * As sessões de login: o token opaco do Bearer (só o hash no banco), a
 * conferência a cada requisição e as revogações (docs/desenho.md, 3.1). Sem
 * cache nenhum: a revogação vale na requisição seguinte (R1, R26).
 */
@Injectable()
export class SessoesService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly relogio: Relogio,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /**
   * Grava a sessão e devolve o token, na transação da requisição. O contexto
   * precisa ser o do dono da sessão (a política `propria`) ou o da plataforma
   * (a impersonação).
   */
  async criar(dono: DonoDaSessao, nova: NovaSessao = {}): Promise<SessaoEmitida> {
    const agora = this.relogio.agora();
    const expiraEm = nova.impersonacao
      ? new Date(agora.getTime() + this.config.IMPERSONACAO_MINUTOS * 60_000)
      : new Date(agora.getTime() + this.config.SESSAO_DIAS * 86_400_000);
    const token = `${PREFIXO[dono.tipo]}${tokenAleatorio(32)}`;
    const sessao = await this.banco
      .db()
      .insertInto('sessoes')
      .values({
        token_hash: hashDeToken(token),
        tipo: dono.tipo,
        usuario_id: dono.tipo === 'staff' ? dono.usuarioId : null,
        conta_id: dono.tipo === 'conta' ? dono.contaId : null,
        ultimo_uso_em: agora,
        expira_em: expiraEm,
        impersonacao_clinica_id: nova.impersonacao?.clinicaId ?? null,
        impersonacao_motivo: nova.impersonacao?.motivo ?? null,
        ip: nova.ip ?? null,
        agente: nova.agente?.slice(0, 300) ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { sessaoId: sessao.id, token, expiraEm };
  }

  /**
   * Confere o Bearer (antes da transação da requisição, numa transação
   * curta própria): a sessão existe, é do tipo da rota, não foi revogada,
   * não venceu, e a conta segue no ar. Estica o prazo (no máximo uma escrita
   * por hora; a impersonação não estica) e, com `clinica`, lê o vínculo com a
   * clínica pedida (`null` = a padrão). Qualquer problema na sessão: 401.
   */
  async conferir(
    token: string,
    tipo: TipoConta,
    clinica?: { pedida: string | null },
  ): Promise<{ sessao: SessaoConferida; acesso?: AcessoAClinica }> {
    if (!FORMATO_DO_TOKEN.test(token) || !token.startsWith(PREFIXO[tipo])) throw sessaoEncerrada();
    const agora = this.relogio.agora();
    const { requestId, ip } = this.contexto.atual();
    return this.banco
      .sistema()
      .transaction()
      .execute(async (trx) => {
        const { rows } = await sql<LinhaDaSessao>`
          select * from app.sessao_do_token(${hashDeToken(token)})`.execute(trx);
        const linha = rows[0];
        const donoId = linha?.tipo === 'staff' ? linha.usuario_id : linha?.conta_id;
        if (
          !linha ||
          !donoId ||
          linha.tipo !== tipo ||
          linha.revogada_em ||
          linha.expira_em.getTime() <= agora.getTime() ||
          linha.bloqueado ||
          linha.excluido ||
          // A impersonação morre junto com a flag do superadmin
          (linha.impersonacao_clinica_id && !linha.superadmin)
        ) {
          throw sessaoEncerrada();
        }
        const sessao: SessaoConferida = {
          sessaoId: linha.sessao_id,
          tipo,
          donoId,
          superadmin: linha.superadmin,
          emailVerificado: linha.email_verificado,
          impersonacaoClinicaId: linha.impersonacao_clinica_id,
        };
        await aplicarContexto(trx, {
          requestId,
          ip,
          usuarioId: donoId,
          tipoConta: tipo,
          sessaoId: sessao.sessaoId,
          impersonacao: sessao.impersonacaoClinicaId !== null,
        });
        await sql`select app.tocar_sessao(${sessao.sessaoId}::uuid, ${agora}::timestamptz, ${this.config.SESSAO_DIAS}::int)`.execute(
          trx,
        );
        // O superadmin fora da impersonação não tem clínica
        const resolver = clinica && tipo === 'staff' && (!sessao.superadmin || sessao.impersonacaoClinicaId);
        const acesso = resolver ? await lerAcessoAClinica(trx, donoId, clinica.pedida) : undefined;
        return { sessao, acesso };
      });
  }

  /** Encerra uma sessão (a própria, pela política `propria`, ou qualquer uma na plataforma). */
  async revogar(sessaoId: string, motivo: MotivoDeRevogacao): Promise<boolean> {
    const r = await this.banco
      .db()
      .updateTable('sessoes')
      .set({ revogada_em: sql<Date>`now()`, motivo_revogacao: motivo })
      .where('id', '=', sessaoId)
      .where('revogada_em', 'is', null)
      .executeTakeFirst();
    return r.numUpdatedRows > 0n;
  }

  /**
   * Todas as sessões abertas de quem está no contexto (a própria conta), menos
   * (opcionalmente) a atual: trocar a senha, sair de todas, o link do e-mail.
   */
  async revogarAsMinhas(dono: DonoDaSessao, motivo: MotivoDeRevogacao, exceto?: string): Promise<number> {
    let consulta = this.banco
      .db()
      .updateTable('sessoes')
      .set({ revogada_em: sql<Date>`now()`, motivo_revogacao: motivo })
      .where('revogada_em', 'is', null);
    consulta =
      dono.tipo === 'staff'
        ? consulta.where('usuario_id', '=', dono.usuarioId)
        : consulta.where('conta_id', '=', dono.contaId);
    if (exceto) consulta = consulta.where('id', '<>', exceto);
    const r = await consulta.executeTakeFirst();
    return Number(r.numUpdatedRows);
  }

  /**
   * As sessões de outra conta da equipe, por app.revogar_sessoes_de: a
   * plataforma (bloqueio, remoção, senha redefinida pelo superadmin), ou o
   * gestor quando o alvo ficou sem vínculo nenhum.
   */
  async revogarDeOutro(usuarioId: string, motivo: MotivoDeRevogacao): Promise<number> {
    const { rows } = await sql<{ revogadas: number }>`
      select app.revogar_sessoes_de(${usuarioId}::uuid, ${motivo}) as revogadas`.execute(this.banco.db());
    return rows[0]?.revogadas ?? 0;
  }

  /**
   * Depois de apagar um vínculo (o acesso removido, a ficha excluída): o
   * guard já recusa aquela clínica na próxima requisição; se a conta ficou
   * sem vínculo nenhum, todas as sessões dela caem (R1). Devolve quantas.
   */
  async aoRemoverAcesso(usuarioId: string): Promise<number> {
    const restam = await this.banco.lerComoPlataforma('vinculos-restantes', (db) =>
      db
        .selectFrom('membros_clinica')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('usuario_id', '=', usuarioId)
        .executeTakeFirstOrThrow(),
    );
    return Number(restam.n) > 0 ? 0 : this.revogarDeOutro(usuarioId, 'acesso_removido');
  }

  /**
   * A clínica saiu do ar (desativada ou excluída pela plataforma: a P5). O
   * guard já a recusa na próxima requisição; aqui caem as sessões de quem só
   * tinha vínculo com ela (nenhum outro vínculo numa clínica no ar) e as
   * impersonações abertas nela. Só no escopo da plataforma.
   */
  async aoTirarClinicaDoAr(
    clinicaId: string,
    motivo: Extract<MotivoDeRevogacao, 'clinica_desativada' | 'clinica_excluida'>,
  ): Promise<number> {
    if (this.contexto.atual().escopo !== 'plataforma') {
      throw new Error('Tirar uma clínica do ar é da plataforma');
    }
    const r = await sql`
      update sessoes s
         set revogada_em = now(), motivo_revogacao = ${motivo}
       where s.revogada_em is null
         and (
           s.impersonacao_clinica_id = ${clinicaId}::uuid
           or (
             s.impersonacao_clinica_id is null
             and s.usuario_id in (
               select m.usuario_id
                 from membros_clinica m
                where m.clinica_id = ${clinicaId}::uuid
                  and not exists (
                    select 1
                      from membros_clinica o
                      join clinicas oc on oc.id = o.clinica_id
                     where o.usuario_id = m.usuario_id
                       and o.clinica_id <> ${clinicaId}::uuid
                       and oc.ativa
                       and oc.excluida_em is null
                  )
             )
           )
         )`.execute(this.banco.db());
    return Number(r.numAffectedRows ?? 0n);
  }
}
