// O privilegios.sql: os GRANT e REVOKE de um banco recém-migrado, para
// reaplicar depois de restaurar um backup. O backup do Dokploy é --no-acl, e
// o pg_restore como postgres devolve o EXECUTE a PUBLIC nas funções que as
// migrations revogaram: este arquivo é o que traz de volta.
//
// Gerado (npm run privilegios), nunca à mão; o teste de sincronia
// (test/operacao/banco.spec.ts) falha quando uma migration muda privilégio
// sem regerar.

/** Quem roda um comando no container do Postgres (o Testcontainers, no gerador e no teste) */
export interface ExecutorNoPostgres {
  exec(comando: string[]): Promise<{ exitCode: number; stdout: string; output: string }>;
}

const LINHA_DE_PRIVILEGIO = /^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES)\b/;

/** As linhas de privilégio de um `pg_dump --schema-only`, na ordem do dump (que é estável). */
export function extrairPrivilegios(dump: string): string[] {
  return dump.split('\n').filter((linha) => LINHA_DE_PRIVILEGIO.test(linha));
}

export function montarPrivilegiosSql(ultimaMigracao: string, linhas: readonly string[]): string {
  return [
    '-- ============================================================',
    '-- Os privilégios das migrations (GRANT e REVOKE), para depois de restaurar',
    '-- um backup (psql -f privilegios.sql). GERADO: npm run privilegios.',
    '-- Não edite à mão; o teste de sincronia falha se ficar diferente do que',
    '-- as migrations dão a um banco recém-migrado.',
    '--',
    `-- ultima-migracao: ${ultimaMigracao}`,
    '-- ============================================================',
    '\\set ON_ERROR_STOP on',
    'begin;',
    ...linhas,
    'commit;',
    '',
  ].join('\n');
}

/** O privilegios.sql de um banco já migrado, pelo pg_dump do próprio container (a versão do servidor). */
export async function privilegiosDoBanco(postgres: ExecutorNoPostgres, banco: string): Promise<string> {
  const dump = await postgres.exec(['pg_dump', '-U', 'postgres', '--schema-only', '--no-owner', banco]);
  if (dump.exitCode !== 0) throw new Error(`pg_dump falhou:\n${dump.output}`);
  const ultima = await postgres.exec([
    'psql',
    '-X',
    '-At',
    '-U',
    'postgres',
    '-d',
    banco,
    '-c',
    'select max(name) from migracoes.kysely_migration',
  ]);
  if (ultima.exitCode !== 0) throw new Error(`psql falhou:\n${ultima.output}`);
  return montarPrivilegiosSql(ultima.stdout.trim(), extrairPrivilegios(dump.stdout));
}
