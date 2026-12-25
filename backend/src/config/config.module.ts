import { Global, Logger, Module } from '@nestjs/common';
import { avisosDaConfig, CONFIG, lerConfig } from './config.js';

@Global()
@Module({
  providers: [
    {
      provide: CONFIG,
      useFactory: () => {
        const config = lerConfig();
        for (const aviso of avisosDaConfig(config)) new Logger('Configuração').warn(aviso);
        return config;
      },
    },
  ],
  exports: [CONFIG],
})
export class ConfigModule {}
