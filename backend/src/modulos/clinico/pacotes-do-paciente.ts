import { Injectable } from '@nestjs/common';

/**
 * O catálogo de pacotes, do ponto de vista do paciente: o `pacote_nome` da
 * entrada vira o id do pacote da clínica, e o id volta a nome na saída
 * (docs/desenho.md, 2.3, R16: o pacote é guardado por id, e renomear o pacote
 * não solta o paciente).
 *
 * A tabela `pacotes` é da P4. Até lá, a clínica não tem pacote nenhum: o
 * nome de pacote que chegar é desconhecido (422) e a saída não tem nome. A P4
 * troca este provedor pelo que lê a tabela (o `ClinicoModule` liga um ao
 * outro), sem mexer nos serviços da P3.
 */
export abstract class PacotesDoPaciente {
  /** O id do pacote da clínica ativa com este nome (sem diferença de maiúsculas); null = não existe. */
  abstract idPeloNome(nome: string): Promise<string | null>;
  /** O nome de cada pacote da clínica ativa, por id. */
  abstract nomes(ids: readonly string[]): Promise<Map<string, string>>;
}

/** A P3 sem a P4: nenhum pacote. */
@Injectable()
export class SemPacotes extends PacotesDoPaciente {
  async idPeloNome(): Promise<string | null> {
    return null;
  }

  async nomes(): Promise<Map<string, string>> {
    return new Map();
  }
}
