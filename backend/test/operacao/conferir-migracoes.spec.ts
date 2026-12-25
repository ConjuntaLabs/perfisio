import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A regra das migrations no CI (scripts/conferir-migracoes.mjs): a imagem
// não sai com migration fora de ordem (o container
// novo nunca ficaria saudável), com migration aplicada editada ou apagada (o
// banco de produção já rodou a outra), nem com o que contrai sem o
// comentário de contrato (a imagem anterior roda sobre o esquema novo na troca).

const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'conferir-migracoes.mjs');
let repo: string;
let migracoes: string;
let base: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

function conferir(): { codigo: number | null; saida: string } {
  const r = spawnSync(process.execPath, [SCRIPT, base], { cwd: join(repo, 'backend'), encoding: 'utf8' });
  return { codigo: r.status, saida: `${r.stdout}${r.stderr}` };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'conferir-migracoes-'));
  migracoes = join(repo, 'backend', 'migrations');
  mkdirSync(migracoes, { recursive: true });
  git('init', '-q');
  git('config', 'user.email', 'teste@exemplo.invalid');
  git('config', 'user.name', 'Teste');
  writeFileSync(join(migracoes, '0001_inicio.sql'), 'create table a (id int);\n');
  writeFileSync(join(migracoes, '0002_mais.sql'), 'alter table a add column b int;\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  base = git('rev-parse', 'HEAD');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('conferir-migracoes.mjs', () => {
  it('a migration nova com o número seguinte passa', () => {
    writeFileSync(join(migracoes, '0003_nova.sql'), 'alter table a add column c text;\n');
    const r = conferir();
    expect(r.codigo, r.saida).toBe(0);
    expect(r.saida).toContain('novas: 0003_nova.sql');
  });

  it('a migration que já existia e mudou (ou sumiu) recusa: aplicada não se edita', () => {
    writeFileSync(join(migracoes, '0002_mais.sql'), 'alter table a add column b bigint;\n');
    rmSync(join(migracoes, '0001_inicio.sql'));
    const r = conferir();
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain('0002_mais.sql: mudou');
    expect(r.saida).toContain('0001_inicio.sql: sumiu');
  });

  it('o número menor ou igual ao maior da base, ou repetido, recusa (o migrador recusa fora de ordem)', () => {
    writeFileSync(join(migracoes, '0002_outra.sql'), 'select 1;\n');
    const r = conferir();
    expect(r.codigo).toBe(1);
    expect(r.saida).toMatch(/0002_outra\.sql: número menor ou igual ao maior da base \(0002\)/);
    expect(r.saida).toMatch(/o número 0002 já é de 0002_mais\.sql/);
  });

  it('o que contrai (drop column, set not null, rename) só passa com o comentário "-- contrato:"', () => {
    writeFileSync(join(migracoes, '0003_contrai.sql'), 'alter table a drop column b;\n');
    writeFileSync(join(migracoes, '0004_obriga.sql'), '-- tira o nulo\nalter table a alter column b set not null;\n');
    const sem = conferir();
    expect(sem.codigo).toBe(1);
    expect(sem.saida).toContain('0003_contrai.sql: contrai o esquema (drop column)');
    expect(sem.saida).toContain('0004_obriga.sql: contrai o esquema (set not null)');
    writeFileSync(
      join(migracoes, '0003_contrai.sql'),
      '-- contrato: a coluna b saiu do código na 0002 (deploy anterior)\nalter table a drop column b;\n',
    );
    writeFileSync(
      join(migracoes, '0004_obriga.sql'),
      '-- contrato: o código já grava b desde o deploy anterior\nalter table a alter column b set not null;\n',
    );
    const com = conferir();
    expect(com.codigo, com.saida).toBe(0);
  });

  it('a peneira pega também o drop de função, view e tipo, o rename value, o revoke do pf_app no que já existia e o drop policy sem recriar', () => {
    writeFileSync(join(migracoes, '0003_funcao.sql'), 'drop function app.f(int);\n');
    writeFileSync(join(migracoes, '0004_view.sql'), 'drop view if exists v;\n');
    writeFileSync(join(migracoes, '0005_valor.sql'), "alter type situacao rename value 'a' to 'b';\n");
    writeFileSync(join(migracoes, '0006_revoga.sql'), 'revoke update on a from pf_app;\n');
    writeFileSync(join(migracoes, '0007_policy.sql'), 'drop policy fronteira on a;\n');
    writeFileSync(join(migracoes, '0008_tipo.sql'), 'drop type situacao;\n');
    const r = conferir();
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain('0003_funcao.sql: contrai o esquema (drop function)');
    expect(r.saida).toContain('0004_view.sql: contrai o esquema (drop view)');
    expect(r.saida).toContain('0005_valor.sql: contrai o esquema (rename value)');
    expect(r.saida).toContain('0006_revoga.sql: contrai o esquema (revoke … a from pf_app)');
    expect(r.saida).toContain('0007_policy.sql: contrai o esquema (drop policy fronteira)');
    expect(r.saida).toContain('0008_tipo.sql: contrai o esquema (drop type)');
  });

  it('o que não contrai passa: a policy trocada no mesmo arquivo, o revoke na tabela que nasce nele, o revoke do PUBLIC', () => {
    writeFileSync(
      join(migracoes, '0003_troca.sql'),
      [
        'drop policy if exists fronteira on a;',
        'create policy fronteira on a using (true);',
        'create table nova (id int);',
        'revoke update, delete on nova from pf_app;',
        'create function app.g() returns int language sql as $$ select 1 $$;',
        'revoke all on function app.g() from public;',
        '',
      ].join('\n'),
    );
    const r = conferir();
    expect(r.codigo, r.saida).toBe(0);
  });

  it('o "drop column" dentro de um comentário não conta', () => {
    writeFileSync(
      join(migracoes, '0003_comentario.sql'),
      '-- um dia vamos dar drop column b\nalter table a add column d int;\n',
    );
    expect(conferir().codigo).toBe(0);
  });
});
