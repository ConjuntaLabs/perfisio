import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { BancoService } from './banco.service.js';
import { compararMigracoes, respondeuComErro } from './migrador.js';

export { respondeuComErro };

/** A pasta das migrations que a API confere na subida (trocável nos testes). */
export const PASTA_DAS_MIGRACOES = Symbol('PASTA_DAS_MIGRACOES');

/**
 * A pasta migrations/ ao lado do código: `backend/migrations` rodando o .ts
 * (src/infra/banco) e `/app/migrations` na imagem (dist/src/infra/banco).
 */
export function pastaDasMigracoes(aqui = import.meta.dirname): string {
  const candidatas = [join(aqui, '..', '..', '..', 'migrations'), join(aqui, '..', '..', '..', '..', 'migrations')];
  const pasta = candidatas.find(existsSync);
  if (!pasta) throw new Error(`Pasta migrations/ não encontrada (procurei em ${candidatas.join(' e ')})`);
  return pasta;
}

export interface EstadoDasMigracoes {
  /** Arquivos da pasta que o banco ainda não aplicou: a API não sobe */
  pendentes: string[];
  /** Aplicadas no banco que esta versão do código não conhece, depois da última dela (a imagem anterior num rollback): só aviso */
  aFrente: string[];
  /** Aplicadas que esta versão não conhece no meio das dela: a API não sobe */
  desconhecidas: string[];
  /** A última aplicada (o /api/saude mostra) */
  ultima: string | null;
}

/** As migrations aplicadas, pela função da 0001 (o pf_app não lê o schema migracoes). */
export async function migracoesAplicadas<T>(db: Kysely<T>): Promise<string[]> {
  const { rows } = await sql<{ nome: string }>`select app.migracoes_aplicadas() as nome`.execute(db);
  return rows.map((r) => r.nome);
}

export async function estadoDasMigracoes<T>(db: Kysely<T>, pasta: string): Promise<EstadoDasMigracoes> {
  const arquivos = (await readdir(pasta))
    .filter((nome) => nome.endsWith('.sql'))
    .map((nome) => nome.replace(/\.sql$/, ''))
    .sort();
  let aplicadas: string[];
  try {
    aplicadas = await migracoesAplicadas(db);
  } catch (erro) {
    // Banco ainda vazio (a função da 0001 não existe): diz o que fazer
    if ((erro as { code?: string }).code === '42883') {
      throw new Error(
        'A função app.migracoes_aplicadas() não existe: o banco não foi migrado. Rode as migrations (npm run migrar, ou node dist/scripts/migrar.js na imagem).',
        { cause: erro },
      );
    }
    throw erro;
  }
  return { ...compararMigracoes(arquivos, aplicadas), ultima: aplicadas.at(-1) ?? null };
}

/**
 * A API não sobe com migration pendente: o código novo sobre o
 * esquema velho falha só quando alguém usa a tela, com "column does not
 * exist". O `iniciar.sh` migra antes; com MIGRAR_NA_SUBIDA=0 (ou a
 * migration à mão esquecida), a subida para aqui, com a lista do que falta.
 *
 * O banco à frente do código sobe, com aviso: é o rollback (a imagem
 * anterior sobre o esquema novo, que só acrescenta). Só vale para o que vem
 * depois da última migration desta versão: uma desconhecida no meio das
 * dela não é rollback, e a API não sobe.
 */
@Injectable()
export class ConferenciaDasMigracoes implements OnApplicationBootstrap {
  private readonly logger = new Logger('Migrations');

  constructor(
    private readonly banco: BancoService,
    @Inject(PASTA_DAS_MIGRACOES) private readonly pasta: string,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    let estado: EstadoDasMigracoes;
    try {
      estado = await estadoDasMigracoes(this.banco.sistema(), this.pasta);
    } catch (erro) {
      // O banco fora do ar não derruba a subida (o Swarm reiniciaria em laço
      // durante a queda): o /api/saude acusa. O banco que respondeu
      // com erro (senha errada, função ausente) para a subida.
      if (!respondeuComErro(erro)) {
        this.logger.error(`Não deu para conferir as migrations: o banco não respondeu (${(erro as Error).message})`);
        return;
      }
      throw erro;
    }
    if (estado.pendentes.length > 0) {
      throw new Error(
        `A API não sobe com migration pendente: ${estado.pendentes.join(', ')}. ` +
          'Rode node dist/scripts/migrar.js (ou suba com MIGRAR_NA_SUBIDA=1).',
      );
    }
    if (estado.desconhecidas.length > 0) {
      throw new Error(
        `A API não sobe: o banco tem migration que esta versão não conhece no meio das dela: ${estado.desconhecidas.join(', ')}.`,
      );
    }
    if (estado.aFrente.length > 0) {
      this.logger.warn(`O banco tem migrations que esta versão não conhece (rollback?): ${estado.aFrente.join(', ')}`);
    }
  }
}
