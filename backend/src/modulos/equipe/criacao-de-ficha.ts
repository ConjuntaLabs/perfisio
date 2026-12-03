import { Injectable } from '@nestjs/common';
import type { Insertable } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import type { Fisios } from '../../infra/banco/tipos.gerados.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { SlugsService } from './slugs.service.js';

export type ValoresDaFichaNova = Omit<Insertable<Fisios>, 'clinica_id' | 'slug' | 'id'> & { nome: string };

/**
 * A ficha nova na clínica ativa (POST /api/fisios e o fisio criado em POST
 * /api/usuarios), já com o username gerado do nome, na mesma transação
 * (R15: antes, o slug vinha depois do commit e podia deixar a resposta em 500).
 */
@Injectable()
export class CriacaoDeFicha {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly slugs: SlugsService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async criar(valores: ValoresDaFichaNova): Promise<{ id: string; slug: string }> {
    const ficha = await this.banco
      .db()
      .insertInto('fisios')
      .values({ ...valores, clinica_id: this.contexto.clinicaObrigatoria() })
      .returning('id')
      .executeTakeFirstOrThrow();
    const slug = await this.slugs.gerarUsername(ficha.id, valores.nome);
    await this.auditoria.registrar({
      acao: 'ficha.criar',
      recurso: 'ficha',
      recursoId: ficha.id,
      detalhes: { campos: Object.keys(valores).sort() },
    });
    return { id: ficha.id, slug };
  }
}
