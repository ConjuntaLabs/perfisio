import { Module } from '@nestjs/common';
import { NotificacoesModule } from '../notificacoes/notificacoes.module.js';
import { StripeModule } from '../stripe/stripe.module.js';
import {
  CursosController,
  CursosDaContaController,
  CursosPublicosController,
  EncontrosController,
  InscricaoPublicaController,
  InscricoesDoPainelController,
} from './cursos.controllers.js';
import { CursosService } from './cursos.service.js';
import { InscricoesService } from './inscricoes.service.js';

/**
 * P6 — Os cursos (docs/desenho.md, 4, P6, rotas 13–24): o painel da clínica
 * com o add-on, o diretório público (sem o link da aula: L2-3), a inscrição
 * com a lotação travada (L2-10), a página do código, o pagamento pelo
 * Checkout avulso confirmado no webhook e a rotina `inscricoes-pendentes`.
 */
@Module({
  imports: [StripeModule, NotificacoesModule],
  controllers: [
    CursosController,
    InscricoesDoPainelController,
    EncontrosController,
    CursosPublicosController,
    InscricaoPublicaController,
    CursosDaContaController,
  ],
  providers: [CursosService, InscricoesService],
  // O SEO do curso (P7) lê o mesmo curso público
  exports: [InscricoesService],
})
export class CursosModule {}
