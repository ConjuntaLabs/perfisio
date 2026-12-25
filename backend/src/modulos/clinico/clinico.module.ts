import { Module } from '@nestjs/common';
import { AgendaController } from './agenda.controller.js';
import { AgendaService } from './agenda.service.js';
import { AnexosService } from './anexos.service.js';
import { EvolucoesService } from './evolucoes.service.js';
import { PacientesController } from './pacientes.controller.js';
import { PacientesService } from './pacientes.service.js';
import { PacotesDaClinica, PacotesDoPaciente } from './pacotes-do-paciente.js';
import { AnexosController, EvolucoesController, TratamentosController } from './prontuario.controller.js';
import { LeituraDoProntuario } from './prontuario.js';
import { TratamentosService } from './tratamentos.service.js';

/**
 * P3 — Clínico (docs/desenho.md, 4): os pacientes, a agenda (/api/sessoes,
 * com o choque entre clínicas, as ocupadas e o saldo do pacote) e o
 * prontuário (tratamentos, evoluções e anexos no balde privado).
 *
 * `PacotesDoPaciente`: o catálogo de pacotes da clínica (a tabela da P4), por
 * onde o paciente e o saldo da agenda leem e gravam o pacote pelo nome.
 */
@Module({
  controllers: [PacientesController, AgendaController, TratamentosController, EvolucoesController, AnexosController],
  providers: [
    { provide: PacotesDoPaciente, useClass: PacotesDaClinica },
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
