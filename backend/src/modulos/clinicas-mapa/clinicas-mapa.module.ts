import { Module } from '@nestjs/common';
import {
  AdminClinicasMapaController,
  AdminCrmController,
  ClaimPublicoController,
  ClinicasMapaPublicoController,
  SeoDoDiretorioController,
} from './clinicas-mapa.controllers.js';
import { ClinicasMapaService } from './clinicas-mapa.service.js';
import { CrmService } from './crm.service.js';

/**
 * O diretório de clínicas do `main` do antigo, depois do levantamento (as
 * migrations 0075 e 0076): as 23 mil fichas importadas pelo comando `npm run
 * importar:clinicas-mapa`, o quadro público, o claim (que o cadastro e o
 * Google fecham pelo gancho `clinica-criada`) e o CRM do superadmin.
 */
@Module({
  controllers: [
    ClinicasMapaPublicoController,
    ClaimPublicoController,
    SeoDoDiretorioController,
    AdminClinicasMapaController,
    AdminCrmController,
  ],
  providers: [ClinicasMapaService, CrmService],
})
export class ClinicasMapaModule {}
