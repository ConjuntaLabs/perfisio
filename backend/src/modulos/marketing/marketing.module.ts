import { Module } from '@nestjs/common';
import { CampanhasService } from './campanhas.service.js';
import { DescadastroService } from './descadastro.service.js';
import { EnvioDeCampanhas } from './envio-de-campanhas.js';
import {
  AdminSocialController,
  CampanhasController,
  DescadastroController,
  MarketingController,
  SocialController,
} from './marketing.controllers.js';
import { SocialService } from './social.service.js';

/**
 * P4 — Marketing e redes sociais (docs/desenho.md, 4, P4, rotas 26–37): as
 * campanhas de e-mail em fila (a rotina `campanhas` manda), o descadastro
 * pelo link do rodapé, e os posts que a plataforma prepara para a clínica
 * aprovar, com a imagem no balde privado.
 */
@Module({
  controllers: [
    MarketingController,
    CampanhasController,
    DescadastroController,
    SocialController,
    AdminSocialController,
  ],
  providers: [CampanhasService, EnvioDeCampanhas, DescadastroService, SocialService],
})
export class MarketingModule {}
