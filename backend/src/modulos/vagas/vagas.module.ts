import { Module } from '@nestjs/common';
import { NotificacoesModule } from '../notificacoes/notificacoes.module.js';
import { CandidaturasService } from './candidaturas.service.js';
import {
  CandidaturaPublicaController,
  CandidaturasDaContaController,
  CandidaturasDoPainelController,
  VagasController,
  VagasPublicasController,
} from './vagas.controllers.js';
import { VagasService } from './vagas.service.js';

/**
 * P6 — As vagas (docs/desenho.md, 4, P6, rotas 25–34): o painel da clínica,
 * o quadro público (a vaga publicada, de clínica no ar, dentro do prazo pelo
 * dia de São Paulo), a candidatura (o perfil do candidato só de link nosso,
 * L2-12) e a página do código. O sino da clínica pelo AvisoNaClinica da P4.
 */
@Module({
  imports: [NotificacoesModule],
  controllers: [
    VagasController,
    CandidaturasDoPainelController,
    VagasPublicasController,
    CandidaturaPublicaController,
    CandidaturasDaContaController,
  ],
  providers: [VagasService, CandidaturasService],
  // O SEO da vaga (P7) lê a mesma vaga pública
  exports: [CandidaturasService],
})
export class VagasModule {}
