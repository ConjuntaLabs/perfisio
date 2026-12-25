import { Global, Logger, Module } from '@nestjs/common';
import { CONFIG, type Config } from '../../config/config.js';
import { Armazenamento, ArmazenamentoS3 } from './armazenamento.js';
import { ArmazenamentoPublico, ArmazenamentoS3Publico } from './armazenamento-publico.js';
import { FilaDeRemocao } from './fila-de-remocao.js';

@Global()
@Module({
  providers: [
    {
      provide: Armazenamento,
      inject: [CONFIG],
      useFactory: (config: Config): Armazenamento => {
        const s3 = new ArmazenamentoS3(config);
        // O SeaweedFS de cada ambiente (o do docker-compose e o `arquivos` do
        // Dokploy, só do PerFisio, com a chave da API como Admin) nasce sem
        // balde: a API o garante a cada subida (HEAD e, se faltar, PUT). Sem o
        // armazenamento de pé, a API sobe mesmo assim: só o envio de arquivo falha.
        s3.garantirBalde().catch((erro: unknown) =>
          new Logger('Arquivos').warn(`Balde de arquivos indisponível: ${(erro as Error).message}`),
        );
        return s3;
      },
    },
    {
      // O balde público (foto do perfil, logo da clínica, loja, cursos)
      provide: ArmazenamentoPublico,
      inject: [CONFIG],
      useFactory: (config: Config): ArmazenamentoPublico => {
        const s3 = new ArmazenamentoS3Publico(config);
        s3.garantirBalde().catch((erro: unknown) =>
          new Logger('Arquivos').warn(`Balde público indisponível: ${(erro as Error).message}`),
        );
        return s3;
      },
    },
    // Os objetos que saíram de uso (foto trocada, logo apagado) e a rotina que os tira do balde
    FilaDeRemocao,
  ],
  exports: [Armazenamento, ArmazenamentoPublico, FilaDeRemocao],
})
export class ArquivosModule {}
