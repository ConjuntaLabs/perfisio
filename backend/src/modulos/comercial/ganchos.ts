import { Injectable, type OnModuleInit } from '@nestjs/common';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Ganchos } from '../../infra/ganchos/ganchos.js';
import { PacotesService } from './pacotes.service.js';

/**
 * O que a P4 faz quando a identidade avisa (src/infra/ganchos), na
 * transação de quem dispara: a clínica que acabou de nascer (o cadastro, o
 * Google, o admin) ganha os 5 pacotes de exemplo (S:530–536), como no
 * antigo. O cadastro roda no escopo da plataforma; a gravação vai no mesmo
 * escopo, presa à clínica nova pela própria linha.
 */
@Injectable()
export class GanchosDoComercial implements OnModuleInit {
  constructor(
    private readonly ganchos: Ganchos,
    private readonly banco: BancoService,
    private readonly pacotes: PacotesService,
  ) {}

  onModuleInit(): void {
    this.ganchos.registrar('clinica-criada', ({ clinicaId }) =>
      this.banco.lerComoPlataforma('pacotes-da-clinica-nova', () => this.pacotes.semearExemplos(clinicaId)),
    );
  }
}
