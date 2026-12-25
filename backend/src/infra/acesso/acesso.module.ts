import { Global, Module } from '@nestjs/common';
import { AcessoGuard } from './acesso.guard.js';
import { SessoesService } from './sessoes.service.js';

// O AcessoGuard é registrado como guard global no AppModule, depois do
// limite de requisições: uma enxurrada sem login para no limite, antes de
// custar consulta ao banco. As sessões ficam aqui porque o guard as confere
// a cada requisição; a identidade (login, cadastro, senhas) as cria.
@Global()
@Module({
  providers: [AcessoGuard, SessoesService],
  exports: [AcessoGuard, SessoesService],
})
export class AcessoModule {}
