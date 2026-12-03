import { Global, Module } from '@nestjs/common';
import { CONFIG, type Config } from '../../config/config.js';
import { Cifra } from './cripto.js';

@Global()
@Module({
  providers: [{ provide: Cifra, inject: [CONFIG], useFactory: (config: Config) => new Cifra(config.CHAVE_CIFRAGEM) }],
  exports: [Cifra],
})
export class CriptoModule {}
