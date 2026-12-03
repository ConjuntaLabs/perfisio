import { Module } from '@nestjs/common';
import { ClinicaController, DominioController, LogoPublicoController } from './clinica.controllers.js';
import { ClinicaService } from './clinica.service.js';
import { DominioService } from './dominio.service.js';
import { ResolvedorDeDns, ResolvedorDoNode } from './dominios.js';

/**
 * P2 — A clínica (docs/desenho.md, 4, P2, rotas 1–5 e 28–31): o cadastro e
 * o perfil público, o logo e o domínio próprio.
 */
@Module({
  controllers: [ClinicaController, LogoPublicoController, DominioController],
  providers: [ClinicaService, DominioService, { provide: ResolvedorDeDns, useClass: ResolvedorDoNode }],
})
export class ClinicaModule {}
