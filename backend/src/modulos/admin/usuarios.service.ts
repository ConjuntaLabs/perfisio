import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { SessoesService } from '../../infra/acesso/sessoes.service.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { EmailService } from '../../infra/email/email.service.js';
import { AcessosService } from '../equipe/acessos.service.js';
import { exigirSenhaValida, hashSenha } from '../identidade/senhas.js';
import { clinicaDesconhecida, naClinica, senhaDeSuperadmin, usuarioNaoEncontrado } from './comum.js';
import type { CriarUsuarioAdminDto } from './dto.js';

/**
 * As contas da equipe no painel do superadmin (docs/desenho.md, 4, P5, rotas
 * 25 e 26). Criar usa a mesma regra do POST /api/usuarios (P2), com o vínculo
 * de origem `plataforma`; a senha do superadmin nunca é trocada por aqui.
 */
@Injectable()
export class AdminUsuariosService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly acessos: AcessosService,
    private readonly sessoes: SessoesService,
    private readonly auditoria: AuditoriaService,
    private readonly email: EmailService,
  ) {}

  /**
   * POST /api/admin/usuarios: a conta nova na clínica, com a senha dada (8 ou
   * mais, R22) e o perfil da lista (422 fora dela, L2-15); o fisio ganha a
   * ficha. E-mail que já tem conta: 409 EMAIL_EM_USO (e só ele dá 409).
   */
  async criar(dto: CriarUsuarioAdminDto): Promise<{ id: string; nome: string; email: string }> {
    exigirSenhaValida(dto.senha);
    const clinica = await this.banco
      .db()
      .selectFrom('clinicas')
      .select('id')
      .where('id', '=', dto.clinica_id)
      .executeTakeFirst();
    if (!clinica) throw clinicaDesconhecida();
    const criado = await naClinica(this.banco, this.contexto, clinica.id, () =>
      this.acessos.criarUsuario(
        { nome: dto.nome, email: dto.email, senha: dto.senha, perfil: dto.perfil, fisio_id: null },
        'plataforma',
      ),
    );
    return { id: criado.id, nome: criado.nome, email: criado.email };
  }

  /**
   * PUT /api/admin/usuarios/:id/senha: a senha nova (8 ou mais), as sessões
   * do usuário revogadas e o aviso `senha_alterada` para o dono. Nunca a de
   * um superadmin (403).
   */
  async trocarSenha(usuarioId: string, senha: string): Promise<{ ok: true }> {
    exigirSenhaValida(senha);
    const db = this.banco.db();
    const usuario = await db
      .selectFrom('usuarios')
      .select(['id', 'nome', 'email', 'superadmin'])
      .where('id', '=', usuarioId)
      .forUpdate()
      .executeTakeFirst();
    if (!usuario) throw usuarioNaoEncontrado();
    if (usuario.superadmin) throw senhaDeSuperadmin();
    await db
      .updateTable('usuarios')
      .set({ senha_hash: await hashSenha(senha), senha_alterada_em: sql<Date>`now()` })
      .where('id', '=', usuario.id)
      .execute();
    const revogadas = await this.sessoes.revogarDeOutro(usuario.id, 'senha_redefinida');
    await this.auditoria.registrar({
      acao: 'usuario.senha_definida',
      recurso: 'usuario',
      recursoId: usuario.id,
      detalhes: { via: 'plataforma', sessoes_revogadas: revogadas },
    });
    await this.email.enviarModelo('senha_alterada', usuario.email, { Nome: usuario.nome });
    return { ok: true };
  }
}
