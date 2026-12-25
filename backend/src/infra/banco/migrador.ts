import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type Kysely } from 'kysely';
import { Migrator, type Migration, type MigrationProvider, type MigrationResultSet } from 'kysely/migration';

// As migrations são arquivos .sql numerados: 0001_baseline.sql, 0002_….sql.
const NOME_VALIDO = /^(\d{4})_[a-z0-9_]+\.sql$/;

/**
 * Tabelas de controle das migrations ficam fora do schema public: o
 * `grant ... on all tables in schema public` dado ao papel da API não
 * pode alcançá-las, senão a API conseguiria apagar o histórico.
 */
export const SCHEMA_MIGRACOES = 'migracoes';

/**
 * Quanto uma migration espera por uma trava. O `alter table` pede ACCESS
 * EXCLUSIVE; atrás de uma leitura longa (uma exportação, uma rotina) ele
 * esperaria segurando as travas que já pegou, e todo pedido da API no ar
 * pararia atrás dele. Com o prazo, a migration desiste, tudo volta (uma
 * transação só), e o migrar.js tenta de novo.
 */
export const ESPERA_POR_TRAVA = '3s';

/** A migration desistiu de uma trava (lock_timeout, SQLSTATE 55P03): a tabela estava ocupada */
export function travaOcupada(erro: unknown): boolean {
  const causa = (erro as { cause?: unknown } | null)?.cause ?? erro;
  return (causa as { code?: unknown } | null)?.code === '55P03';
}

/**
 * Lê os arquivos .sql da pasta e entrega ao Kysely em ordem de nome.
 *
 * Recusa dois arquivos com o mesmo número: as duas colidiriam no histórico e
 * a ordem passaria a depender do resto do nome.
 */
export class ProvedorMigracoesSql implements MigrationProvider {
  constructor(private readonly pasta: string) {}

  async getMigrations(): Promise<Record<string, Migration>> {
    const arquivos = (await readdir(this.pasta)).filter((nome) => nome.endsWith('.sql')).sort();

    const vistos = new Map<string, string>();
    for (const arquivo of arquivos) {
      const numero = NOME_VALIDO.exec(arquivo)?.[1];
      if (!numero) {
        throw new Error(`Nome de migration inválido: ${arquivo} (use 0001_nome_em_minusculas.sql)`);
      }
      const anterior = vistos.get(numero);
      if (anterior) {
        throw new Error(`Duas migrations com o número ${numero}: ${anterior} e ${arquivo}`);
      }
      vistos.set(numero, arquivo);
    }

    const migracoes: Record<string, Migration> = {};
    for (const arquivo of arquivos) {
      const conteudo = await readFile(join(this.pasta, arquivo), 'utf8');
      migracoes[arquivo.replace(/\.sql$/, '')] = {
        up: async (db) => {
          // Só nesta transação (local): a trava ocupada desiste em vez de enfileirar a API atrás
          await sql.raw(`set local lock_timeout = '${ESPERA_POR_TRAVA}'`).execute(db);
          // Sem parâmetros, o node-postgres usa o protocolo simples, que
          // aceita vários comandos no mesmo texto
          await sql.raw(conteudo).execute(db);
        },
      };
    }
    return migracoes;
  }
}

/** As migrations da pasta (a versão do código) contra as aplicadas no banco */
export interface ComparacaoDasMigracoes {
  /** Da pasta, ainda não aplicadas */
  pendentes: string[];
  /**
   * Aplicadas que a pasta não conhece, todas depois da última da pasta: a
   * imagem anterior sobre o banco que a seguinte migrou (o rollback). Só aviso.
   */
  aFrente: string[];
  /** Aplicadas que a pasta não conhece no meio das dela (nome menor que a última da pasta): recusa */
  desconhecidas: string[];
}

export function compararMigracoes(naPasta: readonly string[], noBanco: readonly string[]): ComparacaoDasMigracoes {
  const pasta = new Set(naPasta);
  const banco = new Set(noBanco);
  const ultimaDaPasta = [...naPasta].sort().at(-1) ?? '';
  const estranhas = noBanco.filter((nome) => !pasta.has(nome)).sort();
  return {
    pendentes: naPasta.filter((nome) => !banco.has(nome)).sort(),
    aFrente: estranhas.filter((nome) => nome > ultimaDaPasta),
    desconhecidas: estranhas.filter((nome) => nome <= ultimaDaPasta),
  };
}

/**
 * O erro veio do Postgres (SQLSTATE de 5 caracteres), não da rede (os
 * códigos do Node são E…). Conexão caída (classe 08) e banco subindo ou
 * desligando (57P0x) contam como fora do ar.
 */
export function respondeuComErro(erro: unknown): boolean {
  const causa = (erro as { cause?: unknown }).cause ?? erro;
  const codigo = (causa as { code?: unknown }).code;
  if (typeof codigo !== 'string' || !/^[0-9A-Z]{5}$/.test(codigo) || /^E[A-Z]+$/.test(codigo)) return false;
  return !codigo.startsWith('08') && !codigo.startsWith('57P');
}

/**
 * Espera o banco responder: num reboot da VM, o Postgres ainda em
 * recuperação recusa a conexão, e o migrar.js que saísse na primeira
 * tentativa derrubaria a subida. Só o banco fora do ar espera; o que
 * responde com erro (senha errada, banco que não existe) falha na hora.
 */
export async function esperarOBanco(
  consultar: () => Promise<unknown>,
  opcoes: { tentativas: number; intervaloMs: number; aoEsperar?: (tentativa: number, erro: unknown) => void },
): Promise<void> {
  for (let tentativa = 1; ; tentativa++) {
    try {
      await consultar();
      return;
    } catch (erro) {
      if (respondeuComErro(erro) || tentativa >= opcoes.tentativas) throw erro;
      opcoes.aoEsperar?.(tentativa, erro);
      await new Promise((ok) => setTimeout(ok, opcoes.intervaloMs));
    }
  }
}

export interface ResultadoDaMigracao extends MigrationResultSet {
  /** Aplicadas que esta versão não conhece, depois da última dela (o rollback): nada aplicado, só aviso */
  aFrente: string[];
}

/**
 * Aplica as migrations pendentes, todas numa transação (DDL no Postgres é
 * transacional): ou entram todas, ou nenhuma. Deve rodar com o dono do
 * schema, nunca com o papel da API.
 *
 * O banco à frente da versão (o rollback: a imagem anterior sobe sobre o
 * banco que a seguinte migrou): com todas as migrations da pasta aplicadas e
 * as que sobram com nome maior que a última dela, não há nada a fazer, e o
 * Kysely, que recusa toda aplicada que não está na pasta, nem é chamado. A
 * migration da pasta faltando no banco à frente, ou uma desconhecida no meio
 * das da pasta, continuam recusadas.
 */
export async function migrarParaUltima<T>(db: Kysely<T>, pasta: string): Promise<ResultadoDaMigracao> {
  // Dois containers subindo juntos num banco novo (o deploy start-first, o
  // teste da imagem no CI): o `if not exists` do Postgres não protege da
  // corrida e um dos dois recebe "duplicate key". O schema que o outro criou serve.
  try {
    await sql`create schema if not exists ${sql.id(SCHEMA_MIGRACOES)}`.execute(db);
  } catch (erro) {
    const { rows } = await sql<{ existe: boolean }>`
      select exists (select 1 from pg_namespace where nspname = ${SCHEMA_MIGRACOES}) as existe`.execute(db);
    if (!rows[0]?.existe) throw erro;
  }
  const provedor = new ProvedorMigracoesSql(pasta);
  // Fora da trava do Kysely: o que já está aplicado só cresce, então o banco
  // visto à frente continua à frente; nos outros casos, o Kysely confere de
  // novo dentro da trava
  const { rows: tabela } = await sql<{ existe: boolean }>`
    select to_regclass(${`${SCHEMA_MIGRACOES}.kysely_migration`}) is not null as existe`.execute(db);
  const noBanco = tabela[0]?.existe
    ? (
        await sql<{ name: string }>`select name from ${sql.table(`${SCHEMA_MIGRACOES}.kysely_migration`)}`.execute(db)
      ).rows.map((r) => r.name)
    : [];
  const { pendentes, aFrente, desconhecidas } = compararMigracoes(Object.keys(await provedor.getMigrations()), noBanco);
  if (desconhecidas.length > 0) {
    const mensagem =
      `o banco tem migration que esta versão não conhece no meio das dela: ${desconhecidas.join(', ')} ` +
      '(a do rollback tem nome maior que a última desta versão)';
    return { aFrente, results: [], error: new Error(mensagem) };
  }
  if (aFrente.length > 0) {
    if (pendentes.length === 0) return { aFrente, results: [] };
    const mensagem = `o banco está à frente desta versão (${aFrente.join(', ')}) e não tem migration dela: ${pendentes.join(', ')}`;
    return { aFrente, results: [], error: new Error(mensagem) };
  }
  const migrador = new Migrator({ db, provider: provedor, migrationTableSchema: SCHEMA_MIGRACOES });
  return { aFrente, ...(await migrador.migrateToLatest()) };
}
