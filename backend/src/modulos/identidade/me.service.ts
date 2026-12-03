import { Injectable } from '@nestjs/common';
import { clinicaDesativada, sessaoEncerrada } from '../../infra/acesso/erros.js';
import { lerAcessoAClinica } from '../../infra/acesso/sessoes.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { semClinica } from './erros.js';

export interface Vinculo {
  fisio_id: string | null;
  clinica_id: string;
  clinica_nome: string;
  cor: string | null;
  ativo: boolean | null;
  /** O papel nesta clínica (acrescentado: gestor numa, fisio noutra) */
  papel: string;
}

/** GET /api/me (= antigo L1 §3.2, mais `impersonando` e o `papel` de cada vínculo) */
export interface RespostaDoMe {
  id: string;
  clinica_id: string | null;
  nome: string;
  email: string;
  perfil: string | null;
  fisio_id: string | null;
  superadmin: boolean;
  email_verificado: boolean;
  clinica_nome: string | null;
  clinica_origem: string | null;
  vinculos: Vinculo[];
  impersonando: boolean;
}

/**
 * Quem está logado, na clínica ativa: o `perfil` e o `fisio_id` são os do
 * vínculo nela (gestor numa, fisio noutra), e `vinculos` lista as clínicas
 * da pessoa para a troca na barra lateral (assets/js/sidebar.js).
 */
@Injectable()
export class MeService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
  ) {}

  async eu(): Promise<RespostaDoMe> {
    const { usuarioId, clinicaId, papel, fisioId, impersonacao } = this.contexto.atual();
    if (!usuarioId) throw new Error('/api/me sem a conta no contexto');
    const db = this.banco.db();
    const eu = await db
      .selectFrom('usuarios')
      .select(['id', 'nome', 'email', 'superadmin', 'email_verificado_em'])
      .where('id', '=', usuarioId)
      .executeTakeFirstOrThrow();
    const base = { id: eu.id, nome: eu.nome, email: eu.email, email_verificado: eu.email_verificado_em !== null };

    if (impersonacao && clinicaId) {
      // O superadmin vendo o sistema como gestor desta clínica, e de nenhuma outra
      const clinica = await db
        .selectFrom('clinicas')
        .select('nome')
        .where('id', '=', clinicaId)
        .executeTakeFirstOrThrow();
      return {
        ...base,
        clinica_id: clinicaId,
        perfil: 'gestor',
        fisio_id: null,
        superadmin: false,
        email_verificado: true,
        clinica_nome: clinica.nome,
        clinica_origem: clinicaId,
        vinculos: [],
        impersonando: true,
      };
    }
    if (eu.superadmin) {
      return {
        ...base,
        clinica_id: null,
        perfil: 'superadmin',
        fisio_id: null,
        superadmin: true,
        clinica_nome: null,
        clinica_origem: null,
        vinculos: [],
        impersonando: false,
      };
    }

    // A clínica padrão (sem o X-Clinica): é para ela que o front volta ("clinica_origem")
    const padrao = await lerAcessoAClinica(db, usuarioId, null);
    if (!clinicaId) {
      // Nenhuma clínica no ar para esta conta: a mesma resposta do login
      if (!padrao) throw semClinica();
      if (padrao.excluida || (padrao.papel === 'fisio' && padrao.fichaExcluida)) throw sessaoEncerrada();
      throw clinicaDesativada();
    }
    const clinica = await db
      .selectFrom('clinicas')
      .select('nome')
      .where('id', '=', clinicaId)
      .executeTakeFirstOrThrow();
    return {
      ...base,
      clinica_id: clinicaId,
      perfil: papel ?? null,
      fisio_id: fisioId ?? null,
      superadmin: false,
      clinica_nome: clinica.nome,
      clinica_origem: padrao?.clinicaId ?? clinicaId,
      vinculos: await this.vinculos(usuarioId),
      impersonando: false,
    };
  }

  /**
   * As clínicas no ar em que a pessoa tem vínculo, na ordem em que entrou. A
   * leitura cruza clínicas de propósito (a ficha e o nome de cada uma), é
   * estreita (só os vínculos desta conta) e passa pelo escopo da plataforma.
   */
  private async vinculos(usuarioId: string): Promise<Vinculo[]> {
    return this.banco.lerComoPlataforma('meus-vinculos', (db) =>
      db
        .selectFrom('membros_clinica as m')
        .innerJoin('clinicas as c', 'c.id', 'm.clinica_id')
        .leftJoin('fisios as f', (j) => j.onRef('f.clinica_id', '=', 'm.clinica_id').onRef('f.id', '=', 'm.fisio_id'))
        .select(['m.fisio_id', 'm.clinica_id', 'c.nome as clinica_nome', 'f.cor', 'f.ativo', 'm.papel'])
        .where('m.usuario_id', '=', usuarioId)
        .where('c.ativa', '=', true)
        .where('c.excluida_em', 'is', null)
        .where((eb) => eb.or([eb('f.id', 'is', null), eb('f.excluido_em', 'is', null)]))
        .orderBy('m.criado_em')
        .orderBy('m.id')
        .execute(),
    );
  }
}
