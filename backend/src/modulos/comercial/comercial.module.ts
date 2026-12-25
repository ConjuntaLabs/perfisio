import { Module } from '@nestjs/common';
import { ClinicoModule } from '../clinico/clinico.module.js';
import { ComissoesService } from './comissoes.service.js';
import { ConveniosService } from './convenios.service.js';
import { DespesasService } from './despesas.service.js';
import {
  ComissoesController,
  ConveniosController,
  DespesasController,
  PagamentosController,
} from './financeiro.controllers.js';
import { GanchosDoComercial } from './ganchos.js';
import { LeadsController } from './leads.controller.js';
import { LeadsService } from './leads.service.js';
import { PacotesController, PacotesDaFichaController } from './pacotes.controller.js';
import { PacotesService } from './pacotes.service.js';
import { PagamentosService } from './pagamentos.service.js';

/**
 * P4 — Comercial e financeiro (docs/desenho.md, 4, P4, rotas 1–25): o CRM
 * (leads e a conversão em paciente), o catálogo de pacotes e os do perfil de
 * cada profissional, as contas a receber (pagamentos, com a venda atômica do
 * pacote), os convênios, as contas a pagar (despesas) e as comissões. O
 * gancho clinica-criada semeia os pacotes de exemplo. Os relatórios seguem
 * calculados no navegador, a partir destas listas.
 */
@Module({
  imports: [ClinicoModule],
  controllers: [
    LeadsController,
    PacotesController,
    PacotesDaFichaController,
    PagamentosController,
    ConveniosController,
    DespesasController,
    ComissoesController,
  ],
  providers: [
    LeadsService,
    PacotesService,
    PagamentosService,
    ConveniosService,
    DespesasService,
    ComissoesService,
    GanchosDoComercial,
  ],
})
export class ComercialModule {}
