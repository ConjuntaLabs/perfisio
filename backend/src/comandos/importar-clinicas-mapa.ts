// O diretório de clínicas (o `main` do antigo): importa ou atualiza as fichas
// de /clinicas a partir do CSV em gzip (o arquivo do repositório, ou outro).
//
//   npm run importar:clinicas-mapa
//   npm run importar:clinicas-mapa -- --arquivo outra-planilha.csv.gz
//   node dist/src/comandos/importar-clinicas-mapa.js   (no container: o arquivo vai na imagem, em dados/)
//
// Usa o DATABASE_URL (o pf_app, no escopo da plataforma). Idempotente: rodar
// de novo atualiza o que mudou e não duplica nada; a planilha nova só
// acrescenta (o REIMPORTAR_CLINICAS_MAPA do antigo não é mais preciso). Roda
// compilado (o npm script compila antes): a injeção de dependência do Nest
// precisa dos metadados de decorator que o tsc emite e o tsx não.
import 'reflect-metadata';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { BancoService } from '../infra/banco/banco.service.js';
import { ARQUIVO_DO_MAPA, importarClinicasMapa } from '../modulos/clinicas-mapa/importacao.js';

const { values } = parseArgs({ options: { arquivo: { type: 'string' } } });
const caminho = resolve(values.arquivo ?? ARQUIVO_DO_MAPA);

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
try {
  const r = await importarClinicasMapa(app.get(BancoService), caminho);
  console.log(
    `✓ Diretório: ${r.lidas} fichas lidas de ${caminho}: ${r.novas} novas (${r.ocultas} ocultas pelo nome), ` +
      `${r.atualizadas} atualizadas, ${r.traduzidas} categorias traduzidas, ${r.ignoradas} linhas ignoradas.`,
  );
} catch (erro) {
  console.error('A importação do diretório falhou:', erro instanceof Error ? erro.message : erro);
  process.exitCode = 1;
} finally {
  await app.close();
}
