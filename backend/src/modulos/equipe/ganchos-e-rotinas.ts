import { Injectable, type OnModuleInit } from '@nestjs/common';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Ganchos } from '../../infra/ganchos/ganchos.js';
import { RotinasService } from '../../infra/rotinas/rotinas.service.js';
import { ConvitesService } from './convites.service.js';
import { SlugsService } from './slugs.service.js';

const DIA = 86_400_000;

/**
 * O que a P2 faz quando a identidade avisa (src/infra/ganchos), na
 * transação de quem dispara, e a rotina dos convites vencidos
 * (docs/desenho.md, 6):
 *
 * - `clinica-criada`: o slug da clínica e o username da ficha do gestor,
 *   únicos (o "-2", "-3"…), já no cadastro (R15: antes vinha depois do
 *   commit e podia responder 500 com a conta criada);
 * - `conta-staff-verificada`: a conta que provou o e-mail recebe os convites
 *   que esperavam por ele (R18).
 */
@Injectable()
export class GanchosDaEquipe implements OnModuleInit {
  constructor(
    private readonly ganchos: Ganchos,
    private readonly rotinas: RotinasService,
    private readonly banco: BancoService,
    private readonly slugs: SlugsService,
    private readonly convites: ConvitesService,
  ) {}

  onModuleInit(): void {
    this.ganchos.registrar('clinica-criada', ({ clinicaId, fichaId }) => this.slugsDaClinicaNova(clinicaId, fichaId));
    this.ganchos.registrar('conta-staff-verificada', ({ usuarioId, email }) =>
      this.convites.ligarAConta(usuarioId, email),
    );
    this.rotinas.registrar({ nome: 'convites-vencidos', intervaloMs: DIA, executar: () => this.convites.vencer() });
  }

  /** O cadastro roda no escopo da plataforma (cria um tenant): os nomes vêm da clínica e da ficha recém-criadas. */
  private async slugsDaClinicaNova(clinicaId: string, fichaId: string): Promise<void> {
    const { clinica, ficha } = await this.banco.lerComoPlataforma('slugs-da-clinica-nova', async (db) => ({
      clinica: await db.selectFrom('clinicas').select('nome').where('id', '=', clinicaId).executeTakeFirstOrThrow(),
      ficha: await db.selectFrom('fisios').select('nome').where('id', '=', fichaId).executeTakeFirstOrThrow(),
    }));
    await this.banco.lerComoPlataforma('slugs-da-clinica-nova', async () => {
      await this.slugs.gerarSlugDaClinica(clinicaId, clinica.nome);
      await this.slugs.gerarUsername(fichaId, ficha.nome);
    });
  }
}
