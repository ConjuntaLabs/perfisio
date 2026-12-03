// A regra das migrations no CI: antes de a imagem
// sair, o que mudou em backend/migrations contra a base (o commit que está no
// ar, ou a branch de destino do PR).
//
//   node scripts/conferir-migracoes.mjs <base>      (de dentro de backend/)
//
// 1. Migration nova tem número maior que o maior da base: o migrador do Kysely
//    recusa fora de ordem, e o container novo nunca ficaria saudável.
// 2. Nenhuma migration que já existia na base mudou ou sumiu: aplicada não
//    se edita (README, "Convenções"); o banco da homologação e o da produção já a
//    rodaram, e um banco novo rodaria outra coisa.
// 3. O que contrai (drop table, drop column, rename, alter column … type,
//    set not null; drop de função, view, tipo, domínio ou sequência; rename
//    value de enum; revoke do pf_app; drop policy ou drop trigger que o mesmo
//    arquivo não recria com o mesmo nome) só com o comentário
//    `-- contrato: <motivo>`: durante a troca (start-first) e no rollback, a
//    imagem anterior roda sobre o esquema novo.
//    É uma peneira, não a prova: a CHECK nova numa tabela que já tem dado, a
//    troca de uma constraint e o revoke do PUBLIC numa função que já existe
//    passam por aqui e ficam para a revisão ("o dado que a imagem anterior
//    grava continua passando?").
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const NOME = /^(\d{4})_[a-z0-9_]+\.sql$/;
const CONTRAI =
  /\b(drop\s+table|drop\s+column|rename\s+(column\s+)?\w+\s+to|rename\s+to|rename\s+value|alter\s+column\s+\w+\s+(set\s+data\s+)?type|set\s+not\s+null|drop\s+(materialized\s+view|view|function|procedure|type|domain|sequence))\b/i;

/**
 * O drop policy e o drop trigger que o mesmo arquivo não recria com o mesmo
 * nome (o par drop + create é a troca da definição, não uma contração)
 */
function semRecriar(sql) {
  const achados = [];
  for (const m of sql.matchAll(/\bdrop\s+(policy|trigger)\s+(?:if\s+exists\s+)?"?([\w.]+)"?/gi)) {
    const tipo = m[1].toLowerCase();
    const nome = m[2].toLowerCase();
    const recria = new RegExp(
      `\\bcreate\\s+(?:or\\s+replace\\s+)?(?:constraint\\s+)?${tipo}\\s+"?${nome.replace(/\./g, '\\.')}"?\\b`,
      'i',
    );
    if (!recria.test(sql)) achados.push(`drop ${tipo} ${nome}`);
  }
  return achados;
}

/**
 * O revoke do pf_app (o papel da imagem anterior) em objeto que o mesmo
 * arquivo não cria: a imagem anterior grava ali e passa a levar "permission
 * denied". Na tabela que nasce no arquivo, é o endurecimento de sempre.
 */
function revogaDoQueJaExistia(sql) {
  const achados = [];
  for (const m of sql.matchAll(/\brevoke\s[^;]*?\son\s+(?:table\s+)?([^;]*?)\s+from\s+[^;]*?\bpf_app\b/gi)) {
    const objetos = m[1].split(',').map((o) => o.trim().replace(/"/g, '').toLowerCase());
    const novo = (o) =>
      /^[\w.]+$/.test(o) &&
      new RegExp(`\\bcreate\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?"?${o.replace(/\./g, '\\.')}"?[\\s(]`, 'i').test(
        sql,
      );
    if (!objetos.every(novo)) achados.push(`revoke … ${m[1].trim()} from pf_app`);
  }
  return achados;
}

function git(raiz, ...args) {
  return execFileSync('git', ['-C', raiz, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Os problemas das migrations de `pasta` (no disco) contra o commit `base` (no git), com o caminho `noGit` */
export function conferir(base, pasta = 'migrations', noGit = 'backend/migrations') {
  const problemas = [];
  const raiz = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  // Do topo do repositório: o ls-tree e o show leem os caminhos a partir daí
  const naBase = git(raiz, 'ls-tree', '--name-only', base, '--', `${noGit}/`)
    .split('\n')
    .map((n) => n.slice(noGit.length + 1))
    .filter((n) => n.endsWith('.sql'));
  const agora = readdirSync(pasta).filter((n) => n.endsWith('.sql'));
  const numero = (n) => Number(NOME.exec(n)?.[1] ?? NaN);
  const maiorDaBase = Math.max(0, ...naBase.map(numero).filter(Number.isFinite));

  const vistos = new Map();
  for (const arquivo of agora) {
    if (!NOME.test(arquivo)) problemas.push(`${arquivo}: nome fora do padrão 0001_nome_em_minusculas.sql`);
    const n = NOME.exec(arquivo)?.[1];
    if (n && vistos.has(n)) problemas.push(`${arquivo}: o número ${n} já é de ${vistos.get(n)}`);
    if (n) vistos.set(n, arquivo);
  }
  for (const arquivo of naBase) {
    if (!agora.includes(arquivo)) {
      problemas.push(`${arquivo}: sumiu (migration aplicada não se apaga: desfaça numa nova)`);
      continue;
    }
    const antes = git(raiz, 'show', `${base}:${noGit}/${arquivo}`);
    const depois = readFileSync(join(pasta, arquivo), 'utf8');
    if (antes !== depois) problemas.push(`${arquivo}: mudou (migration aplicada não se edita: ajuste numa nova)`);
  }
  for (const arquivo of agora.filter((a) => !naBase.includes(a))) {
    if (numero(arquivo) <= maiorDaBase) {
      problemas.push(
        `${arquivo}: número menor ou igual ao maior da base (${String(maiorDaBase).padStart(4, '0')}): o migrador recusa fora de ordem`,
      );
    }
    const sql = readFileSync(join(pasta, arquivo), 'utf8');
    // Os comentários de linha fora: só o SQL que roda conta, e o contrato vem num comentário
    const semComentarios = sql.replace(/--.*$/gm, '');
    const contracao =
      CONTRAI.exec(semComentarios)?.[0] ?? semRecriar(semComentarios)[0] ?? revogaDoQueJaExistia(semComentarios)[0];
    if (contracao && !/^\s*--\s*contrato:\s*\S/m.test(sql)) {
      problemas.push(`${arquivo}: contrai o esquema (${contracao}) sem o comentário "-- contrato: <motivo>"`);
    }
  }
  return { problemas, raiz, novas: agora.filter((a) => !naBase.includes(a)) };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const base = process.argv[2];
  if (!base) {
    console.error('Uso: node scripts/conferir-migracoes.mjs <base> (o commit no ar, ou origin/<branch do PR>)');
    process.exit(2);
  }
  const { problemas, novas } = conferir(base);
  if (problemas.length) {
    console.error(`✗ As migrations contra ${base}:`);
    for (const p of problemas) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(
    `✓ Migrations em ordem contra ${base}${novas.length ? ` (novas: ${novas.join(', ')})` : ' (nenhuma nova)'}.`,
  );
}
