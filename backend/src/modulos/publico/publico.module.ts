import { Module, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Ganchos } from '../../infra/ganchos/ganchos.js';
import { CursosModule } from '../cursos/cursos.module.js';
import { LojaModule } from '../loja/loja.module.js';
import { NotificacoesModule } from '../notificacoes/notificacoes.module.js';
import { VagasModule } from '../vagas/vagas.module.js';
import { AgendamentoOnlineService } from './agendamento.service.js';
import { AvaliacoesService } from './avaliacoes.service.js';
import { DiretorioService } from './diretorio.service.js';
import { DominiosNoCors } from './dominios-no-cors.js';
import { LeadsPublicosService } from './leads-publicos.service.js';
import {
  AgendamentoPublicoController,
  AvaliacoesDaContaController,
  AvaliacoesPublicasController,
  DiretorioPublicoController,
  LeadsPublicosController,
  QrCodesController,
  SeoController,
} from './publico.controllers.js';
import { QrCodesService } from './qrcodes.service.js';
import { SeoService } from './seo.service.js';

/**
 * P7 — O público e o SEO (docs/desenho.md, 4.7.1): o diretório e os perfis,
 * o agendamento online com a reserva pelo código e a rotina dos lembretes,
 * os contatos do site, as avaliações, os QR codes, os dados das páginas de
 * SEO que o `front` monta e os domínios próprios das clínicas no CORS.
 */
@Module({
  imports: [NotificacoesModule, CursosModule, VagasModule, LojaModule],
  controllers: [
    DiretorioPublicoController,
    QrCodesController,
    AgendamentoPublicoController,
    LeadsPublicosController,
    AvaliacoesPublicasController,
    AvaliacoesDaContaController,
    SeoController,
  ],
  providers: [
    DiretorioService,
    AgendamentoOnlineService,
    LeadsPublicosService,
    AvaliacoesService,
    QrCodesService,
    SeoService,
    DominiosNoCors,
  ],
  exports: [DominiosNoCors],
})
export class PublicoModule implements OnModuleInit {
  constructor(
    private readonly ganchos: Ganchos,
    private readonly banco: BancoService,
  ) {}

  /**
   * A clínica nova nasce com a agenda online ligada: a tela de configurações
   * já a mostrava ligada (`agenda_online !== false`), e o agendamento online
   * passa a exigi-la (docs/desenho.md, 10, item 10). O banco começa vazio
   * (decisão 11): nenhuma clínica fica sem a opção gravada.
   */
  onModuleInit(): void {
    this.ganchos.registrar('clinica-criada', async ({ clinicaId }) => {
      await sql`
        update clinicas set perfil = jsonb_set(perfil, '{agenda_online}', 'true'::jsonb)
         where id = ${clinicaId}::uuid and not perfil ? 'agenda_online'`.execute(this.banco.db());
    });
  }
}
