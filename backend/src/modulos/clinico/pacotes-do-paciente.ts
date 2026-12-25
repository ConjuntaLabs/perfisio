import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';

/**
 * O catálogo de pacotes, do ponto de vista do paciente: o `pacote_nome` da
 * entrada vira o id do pacote da clínica, e o id volta a nome na saída
 * (docs/desenho.md, 2.3, R16: o pacote é guardado por id, e renomear o pacote
 * não solta o paciente).
 *
 * A P3 nasceu sem a tabela `pacotes` (a P4 a cria) e falava com o catálogo
 * só por aqui; a P4 ligou a implementação que lê a tabela, sem mexer nos
 * serviços da P3.
 */
export abstract class PacotesDoPaciente {
  /** O id do pacote da clínica ativa com este nome (sem diferença de maiúsculas); null = não existe. */
  abstract idPeloNome(nome: string): Promise<string | null>;
  /** O nome de cada pacote da clínica ativa, por id. */
  abstract nomes(ids: readonly string[]): Promise<Map<string, string>>;
}

/**
 * O catálogo da clínica ativa (a tabela `pacotes`, da P4). O nome é único na
 * clínica sem diferença de maiúsculas (o índice pacotes_nome_por_clinica), e
 * a busca usa a mesma expressão do índice.
 */
@Injectable()
export class PacotesDaClinica extends PacotesDoPaciente {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
  ) {
    super();
  }

  async idPeloNome(nome: string): Promise<string | null> {
    const pacote = await this.banco
      .db()
      .selectFrom('pacotes')
      .select('id')
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where(sql`lower(nome)`, '=', sql`lower(${nome.trim()})`)
      .executeTakeFirst();
    return pacote?.id ?? null;
  }

  async nomes(ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const pacotes = await this.banco
      .db()
      .selectFrom('pacotes')
      .select(['id', 'nome'])
      .where('clinica_id', '=', this.contexto.clinicaObrigatoria())
      .where('id', 'in', [...ids])
      .execute();
    return new Map(pacotes.map((p) => [p.id, p.nome]));
  }
}
