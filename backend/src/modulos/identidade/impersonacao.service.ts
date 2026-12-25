import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../../config/config.js';
import { SessoesService } from '../../infra/acesso/sessoes.service.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import type { Origem, UsuarioNaResposta } from './entrada.service.js';
import { clinicaInativa, naoEncontrado } from './erros.js';

/**
 * A impersonação: o superadmin vendo o sistema como gestor de uma clínica
 * (docs/desenho.md, 3.1). A sessão é própria (a do superadmin continua),
 * marcada, com prazo fixo de IMPERSONACAO_MINUTOS, e toda ação dentro dela
 * sai na auditoria com `impersonacao = true` e o id do superadmin. Ela não
 * lê prontuário, não mexe em acesso, senha nem assinatura, e não abre as
 * rotas da plataforma. A rota é da P5 (POST /api/admin/clinicas/:id/impersonar).
 */
@Injectable()
export class ImpersonacaoService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly sessoes: SessoesService,
    private readonly auditoria: AuditoriaService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Só numa rota @DaPlataforma (o superadmin, no escopo da plataforma). */
  async iniciar(
    clinicaId: string,
    motivo: string | null,
    origem: Origem,
  ): Promise<{ token: string; usuario: UsuarioNaResposta & { impersonando: true } }> {
    const { usuarioId, escopo, superadmin } = this.contexto.atual();
    if (!usuarioId || escopo !== 'plataforma' || !superadmin) {
      throw new Error('A impersonação começa só numa rota @DaPlataforma');
    }
    const db = this.banco.db();
    const clinica = await db
      .selectFrom('clinicas')
      .select(['id', 'nome', 'ativa', 'excluida_em'])
      .where('id', '=', clinicaId)
      .executeTakeFirst();
    if (!clinica) throw naoEncontrado();
    if (!clinica.ativa || clinica.excluida_em) throw clinicaInativa();
    const eu = await db
      .selectFrom('usuarios')
      .select(['id', 'nome', 'email'])
      .where('id', '=', usuarioId)
      .executeTakeFirstOrThrow();

    const motivoLimpo = motivo?.trim().slice(0, 300) || null;
    const sessao = await this.sessoes.criar(
      { tipo: 'staff', usuarioId },
      { ...origem, impersonacao: { clinicaId, motivo: motivoLimpo } },
    );
    await this.auditoria.registrar({
      acao: 'impersonacao.iniciar',
      recurso: 'sessao',
      recursoId: sessao.sessaoId,
      clinicaId,
      detalhes: {
        motivo: motivoLimpo,
        expira_em: sessao.expiraEm.toISOString(),
        minutos: this.config.IMPERSONACAO_MINUTOS,
      },
    });
    return {
      token: sessao.token,
      usuario: {
        id: eu.id,
        clinica_id: clinica.id,
        nome: eu.nome,
        email: eu.email,
        perfil: 'gestor',
        fisio_id: null,
        clinica_nome: clinica.nome,
        superadmin: false,
        email_verificado: true,
        impersonando: true,
      },
    };
  }
}
