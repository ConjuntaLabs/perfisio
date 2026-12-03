import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Erro que o usuário pode ler: mensagem em português e um código estável,
 * que o front usa para decidir o que fazer (nunca o texto da mensagem).
 */
export class ErroDeNegocio extends HttpException {
  constructor(
    readonly codigo: string,
    readonly mensagem: string,
    status: number = HttpStatus.UNPROCESSABLE_ENTITY,
    readonly campo?: string,
    /** O que a tela precisa para decidir (ex.: com o que o horário conflita) */
    readonly detalhes?: Record<string, unknown>,
  ) {
    super({ error: mensagem, codigo, ...(campo ? { campo } : {}), ...(detalhes ? { detalhes } : {}) }, status);
  }
}
