import { Global, Module } from '@nestjs/common';
import { ContextoService } from './contexto.js';

@Global()
@Module({
  providers: [ContextoService],
  exports: [ContextoService],
})
export class ContextoModule {}
