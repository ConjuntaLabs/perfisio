import { Module } from '@nestjs/common';
import { IdentidadeModule } from '../identidade/identidade.module.js';
import { AcessosService } from './acessos.service.js';
import { ConvitesService } from './convites.service.js';
import { CriacaoDeFicha } from './criacao-de-ficha.js';
import {
  ConvitesDaClinicaController,
  ConvitesParaMimController,
  FisiosController,
  FotosPublicasController,
  GaleriaController,
  UsuariosController,
} from './equipe.controllers.js';
import { FichasService } from './fichas.service.js';
import { FotosService } from './fotos.service.js';
import { GanchosDaEquipe } from './ganchos-e-rotinas.js';
import { SlugsService } from './slugs.service.js';

/**
 * P2 — A equipe (docs/desenho.md, 4, P2): as fichas dos profissionais com o
 * perfil público, as contas e os acessos que a clínica dá, os usernames, a
 * foto e a galeria, e os convites entre clínicas. Os ganchos da identidade
 * (os slugs do cadastro, os convites da conta verificada) e a rotina dos
 * convites vencidos.
 */
@Module({
  imports: [IdentidadeModule],
  controllers: [
    UsuariosController,
    // O de /fisios/convites antes do de /fisios: as duas rotas fixas nunca caem num :id
    ConvitesDaClinicaController,
    FisiosController,
    GaleriaController,
    ConvitesParaMimController,
    FotosPublicasController,
  ],
  providers: [
    SlugsService,
    CriacaoDeFicha,
    AcessosService,
    FichasService,
    FotosService,
    ConvitesService,
    GanchosDaEquipe,
  ],
  // O admin da plataforma (P5) cria, altera e exclui fichas e contas com as mesmas regras
  exports: [FichasService, CriacaoDeFicha, SlugsService, AcessosService],
})
export class EquipeModule {}
