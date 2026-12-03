import { Global, Module } from '@nestjs/common';
import { AcessoGuard } from './acesso.guard.js';

// O AcessoGuard é registrado como guard global no AppModule, depois do
// limite de requisições: uma enxurrada sem login para no limite, antes de
// custar consulta ao banco.
@Global()
@Module({
  providers: [AcessoGuard],
  exports: [AcessoGuard],
})
export class AcessoModule {}
