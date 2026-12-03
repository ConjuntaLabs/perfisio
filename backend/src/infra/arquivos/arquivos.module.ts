import { Global, Logger, Module } from '@nestjs/common';
import { CONFIG, type Config } from '../../config/config.js';
import { Armazenamento, ArmazenamentoS3 } from './armazenamento.js';
import { ArmazenamentoPublico, ArmazenamentoS3Publico } from './armazenamento-publico.js';

@Global()
@Module({
  providers: [
    {
      provide: Armazenamento,
      inject: [CONFIG],
      useFactory: (config: Config): Armazenamento => {
        const s3 = new ArmazenamentoS3(config);
        if (config.NODE_ENV === 'development') {
          // O SeaweedFS do docker-compose começa sem balde. Sem ele de pé, a
          // API sobe mesmo assim: só o envio de arquivo falha.
          s3.garantirBalde().catch((erro: unknown) =>
            new Logger('Arquivos').warn(`Balde de arquivos indisponível: ${(erro as Error).message}`),
          );
        }
        return s3;
      },
    },
    {
      // O balde público (foto do perfil, logo da clínica, loja, cursos)
      provide: ArmazenamentoPublico,
      inject: [CONFIG],
      useFactory: (config: Config): ArmazenamentoPublico => {
        const s3 = new ArmazenamentoS3Publico(config);
        if (config.NODE_ENV === 'development') {
          s3.garantirBalde().catch((erro: unknown) =>
            new Logger('Arquivos').warn(`Balde público indisponível: ${(erro as Error).message}`),
          );
        }
        return s3;
      },
    },
  ],
  exports: [Armazenamento, ArmazenamentoPublico],
})
export class ArquivosModule {}
