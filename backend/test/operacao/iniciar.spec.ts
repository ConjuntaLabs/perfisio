import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A subida do container (scripts/iniciar.sh), com o shell de verdade e um `node` de mentira no lugar do
// migrador e da API: o que se prova aqui é o roteiro da subida. O processo
// real dentro da imagem (/proc/1/environ) se confere no CI, quando houver.

const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'iniciar.sh');

interface Rodada {
  codigo: number | null;
  pid: number | undefined;
  saida: string;
  /** O que a "API" viu ao subir (nada = ela não subiu) */
  api?: { pid: number; variaveis: string[] };
  migrou: boolean;
}

/** Uma pasta como a /app da imagem: scripts/iniciar.sh, dist/scripts/migrar.js e dist/src/main.js */
function pastaDaImagem(migracaoFalha: boolean): string {
  const raiz = mkdtempSync(join(tmpdir(), 'iniciar-'));
  mkdirSync(join(raiz, 'scripts'));
  mkdirSync(join(raiz, 'dist', 'scripts'), { recursive: true });
  mkdirSync(join(raiz, 'dist', 'src'), { recursive: true });
  copyFileSync(SCRIPT, join(raiz, 'scripts', 'iniciar.sh'));
  writeFileSync(
    join(raiz, 'dist', 'scripts', 'migrar.js'),
    `require('node:fs').writeFileSync(${JSON.stringify(join(raiz, 'migrou'))}, '1');
     process.exit(${migracaoFalha ? 1 : 0});`,
  );
  writeFileSync(
    join(raiz, 'dist', 'src', 'main.js'),
    `require('node:fs').writeFileSync(${JSON.stringify(join(raiz, 'api.json'))},
       JSON.stringify({ pid: process.pid, variaveis: Object.keys(process.env) }));`,
  );
  return raiz;
}

async function subir(ambiente: Record<string, string>, migracaoFalha = false): Promise<Rodada> {
  const raiz = pastaDaImagem(migracaoFalha);
  // Rodado de outra pasta: o script acha a dele sozinho (na imagem, /app)
  const filho = spawn('sh', [join(raiz, 'scripts', 'iniciar.sh')], {
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? '', ...ambiente },
  });
  let saida = '';
  filho.stdout.on('data', (d) => (saida += String(d)));
  filho.stderr.on('data', (d) => (saida += String(d)));
  const codigo = await new Promise<number | null>((ok) => filho.on('close', ok));
  const arquivoDaApi = join(raiz, 'api.json');
  return {
    codigo,
    pid: filho.pid,
    saida,
    migrou: existsSync(join(raiz, 'migrou')),
    ...(existsSync(arquivoDaApi)
      ? { api: JSON.parse(readFileSync(arquivoDaApi, 'utf8')) as { pid: number; variaveis: string[] } }
      : {}),
  };
}

const DO_CONTAINER = {
  DATABASE_URL: 'postgres://pf_app:x@db:5432/perfisio',
  DATABASE_URL_MIGRACOES: 'postgres://pf_dono:segredo-do-dono@db:5432/perfisio',
};

describe('iniciar.sh (a subida do container)', () => {
  it('a API sobe sem a credencial do dono no ambiente (a RLS não vale para o dono), e o Node é o processo do container (exec)', async () => {
    const r = await subir({ ...DO_CONTAINER });
    expect(r.codigo, r.saida).toBe(0);
    expect(r.migrou).toBe(true);
    expect(r.api?.variaveis).toContain('DATABASE_URL');
    expect(r.api?.variaveis).not.toContain('DATABASE_URL_MIGRACOES');
    // com exec, o Node herda o pid do shell: o SIGTERM do deploy chega nele
    expect(r.api?.pid).toBe(r.pid);
  });

  it('a migration que falha: sai com código diferente de zero e a API nunca sobe (a porta não abre)', async () => {
    const r = await subir({ ...DO_CONTAINER }, true);
    expect(r.codigo).not.toBe(0);
    expect(r.migrou).toBe(true);
    expect(r.api).toBeUndefined();
    expect(r.saida).toContain('As migrations falharam');
  });

  it('migrar na subida sem DATABASE_URL_MIGRACOES: recusa em vez de subir a API com o esquema velho', async () => {
    const r = await subir({ DATABASE_URL: DO_CONTAINER.DATABASE_URL });
    expect(r.codigo).toBe(1);
    expect(r.migrou).toBe(false);
    expect(r.api).toBeUndefined();
    expect(r.saida).toContain('Falta DATABASE_URL_MIGRACOES');
  });

  it('MIGRAR_NA_SUBIDA=0: não migra, sobe a API (que confere sozinha o que está pendente) e ainda sem a credencial do dono', async () => {
    const r = await subir({ ...DO_CONTAINER, MIGRAR_NA_SUBIDA: '0' });
    expect(r.codigo).toBe(0);
    expect(r.migrou).toBe(false);
    expect(r.api?.variaveis).not.toContain('DATABASE_URL_MIGRACOES');
  });
});

describe('a API subida sem o iniciar.sh', () => {
  it('em produção, o main.js com DATABASE_URL_MIGRACOES no ambiente (o Command do Dokploy, a subida à mão) recusa antes de abrir o banco', async () => {
    const backend = join(import.meta.dirname, '..', '..');
    // Da pasta do backend (o --import acha o tsx no node_modules); o .env não é lido em produção
    const filho = spawn(process.execPath, ['--import', 'tsx', join(backend, 'src', 'main.ts')], {
      cwd: backend,
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'production', ...DO_CONTAINER },
    });
    let saida = '';
    filho.stdout.on('data', (d) => (saida += String(d)));
    filho.stderr.on('data', (d) => (saida += String(d)));
    const codigo = await new Promise<number | null>((ok) => filho.on('close', ok));
    expect(codigo).toBe(1);
    expect(saida).toContain('A API não sobe com DATABASE_URL_MIGRACOES no ambiente do processo');
  }, 60_000);
});
