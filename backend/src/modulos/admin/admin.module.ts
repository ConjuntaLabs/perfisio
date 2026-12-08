import { Module } from '@nestjs/common';
import { EquipeModule } from '../equipe/equipe.module.js';
import { IdentidadeModule } from '../identidade/identidade.module.js';
import { StripeModule } from '../stripe/stripe.module.js';
import { AdminClinicasController, AdminFichasController, AdminUsuariosController } from './admin.controllers.js';
import { AdminClinicasService } from './clinicas.service.js';
import { AdminFichasService } from './fichas.service.js';
import { IndicadoresComerciais } from './indicadores.js';
import { AdminUsuariosService } from './usuarios.service.js';

/**
 * P5 — O painel do superadmin (docs/desenho.md, 4, P5, rotas 10–26): as
 * clínicas (com a impersonação), as fichas e as contas de todas as clínicas,
 * no escopo da plataforma. Reusa a identidade (o cadastro, a impersonação),
 * a equipe (fichas, usernames, contas) e a assinatura (o cancelamento da
 * clínica excluída). Os leads e a receita das contagens vêm das tabelas da P4
 * (IndicadoresComerciais).
 */
@Module({
  imports: [IdentidadeModule, EquipeModule, StripeModule],
  controllers: [AdminClinicasController, AdminFichasController, AdminUsuariosController],
  providers: [IndicadoresComerciais, AdminClinicasService, AdminFichasService, AdminUsuariosService],
})
export class AdminModule {}
