import { Module } from '@nestjs/common';
import { AgendaController } from './agenda.controller.js';
import { AgendaService } from './agenda.service.js';
import { AnexosService } from './anexos.service.js';
import { EvolucoesService } from './evolucoes.service.js';
import { PacientesController } from './pacientes.controller.js';
import { PacientesService } from './pacientes.service.js';
import { PacotesDoPaciente, SemPacotes } from './pacotes-do-paciente.js';
import { AnexosController, EvolucoesController, TratamentosController } from './prontuario.controller.js';
import { LeituraDoProntuario } from './prontuario.js';
import { TratamentosService } from './tratamentos.service.js';

/**
 * P3 — Clínico (docs/desenho.md, 4): os pacientes, a agenda (/api/sessoes,
 * com o choque entre clínicas, as ocupadas e o saldo do pacote) e o
 * prontuário (tratamentos, evoluções e anexos no balde privado).
 *
 * `PacotesDoPaciente`: sem a P4, a clínica não tem pacote nenhum (SemPacotes);
 * a P4 liga aqui o catálogo dela.
 */
@Module({
  controllers: [PacientesController, AgendaController, TratamentosController, EvolucoesController, AnexosController],
  providers: [
    { provide: PacotesDoPaciente, useClass: SemPacotes },
    PacientesService,
    AgendaService,
    TratamentosService,
    EvolucoesService,
    AnexosService,
    LeituraDoProntuario,
  ],
  exports: [PacientesService, AgendaService],
})
export class ClinicoModule {}
