import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';

// O que as rotas do prontuário dividem: a leitura auditada e a avaliação do
// tratamento.

export type ItensDoProntuario = 'evolucoes' | 'anexos' | 'tratamentos';

/**
 * A leitura do prontuário fica na auditoria (docs/desenho.md, 2.3, R9): uma
 * linha por requisição de lista, com o paciente quando a lista é de um só.
 */
@Injectable()
export class LeituraDoProntuario {
  constructor(private readonly auditoria: AuditoriaService) {}

  async registrar(itens: ItensDoProntuario, pacienteId: string | null | undefined): Promise<void> {
    await this.auditoria.registrar({
      acao: 'prontuario.ler',
      recurso: 'paciente',
      ...(pacienteId ? { recursoId: pacienteId } : {}),
      detalhes: { itens },
    });
  }
}

/** As chaves da anamnese e da conduta (app/prontuarios.html:682-685); a CHECK do banco é a mesma */
export const CHAVES_DA_AVALIACAO = [
  'diag_clinico',
  'diag_fisio',
  'queixa',
  'hma',
  'hmp',
  'exame',
  'sinais_vitais',
  'observacoes',
  'conduta',
] as const;

const TETO_DA_CHAVE = 10_000;

/**
 * A avaliação só com as chaves da tela, todas texto: o resto é descartado
 * (o front antigo lia `historia`, `diagnostico` e `plano`, que não existem
 * no banco novo). Texto acima de 10.000 caracteres dá 422 na chave.
 */
export function avaliacaoLimpa(avaliacao: Record<string, unknown> | null | undefined): Record<string, string> {
  const limpa: Record<string, string> = {};
  if (!avaliacao) return limpa;
  for (const chave of CHAVES_DA_AVALIACAO) {
    const valor = avaliacao[chave];
    if (typeof valor !== 'string') continue;
    if (valor.length > TETO_DA_CHAVE) {
      throw new ErroDeNegocio(
        'DADOS_INVALIDOS',
        `Cada campo da avaliação pode ter até ${TETO_DA_CHAVE.toLocaleString('pt-BR')} caracteres.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        `avaliacao.${chave}`,
      );
    }
    limpa[chave] = valor;
  }
  return limpa;
}
