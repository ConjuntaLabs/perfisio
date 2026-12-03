import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import pg from 'pg';
import request from 'supertest';
import { inject } from 'vitest';
import { criarBanco, type Banco } from '../../src/infra/banco/banco.js';
import {
  estadoDasMigracoes,
  PASTA_DAS_MIGRACOES,
  respondeuComErro,
} from '../../src/infra/banco/conferencia-das-migracoes.js';
import { esperarOBanco, migrarParaUltima } from '../../src/infra/banco/migrador.js';
import { configDeTeste, criarAppDeTeste } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { apagarBanco, urlDe } from '../apoio/postgres.js';

// O migrador no deploy: o container novo migra ao lado do antigo, então a
// ordem, a trava e o "tudo ou nada" precisam valer de verdade; e a API não
// sobe com migration pendente (a conferência das migrations).

const PASTA_MIGRATIONS = join(import.meta.dirname, '..', '..', 'migrations');
const info = inject('postgres');
const vazios: string[] = [];

/** Um banco vazio, do pf_dono (como o de produção antes da primeira migration) */
async function bancoVazio(): Promise<{ nome: string; dono: Banco }> {
  const nome = `pf_vazio_${randomBytes(5).toString('hex')}`;
  const cliente = new pg.Client({
    host: info.host,
    port: info.porta,
    user: info.superusuario.usuario,
    password: info.superusuario.senha,
    database: 'postgres',
  });
  await cliente.connect();
  try {
    await cliente.query(`create database ${nome} owner pf_dono`);
  } finally {
    await cliente.end();
  }
  vazios.push(nome);
  return { nome, dono: criarBanco(urlDe(info, 'pf_dono', nome), 3) };
}

async function pastaCom(arquivos: Record<string, string>): Promise<string> {
  const pasta = await mkdtemp(join(tmpdir(), 'pf-migrador-'));
  for (const [nome, conteudo] of Object.entries(arquivos)) await writeFile(join(pasta, nome), conteudo);
  return pasta;
}

async function aplicadas(db: Banco): Promise<string[]> {
  const { rows } = await sql<{ name: string }>`select name from migracoes.kysely_migration order by name`.execute(db);
  return rows.map((r) => r.name);
}

async function existeTabela(db: Banco, tabela: string): Promise<boolean> {
  const { rows } = await sql<{ existe: boolean }>`select to_regclass(${tabela}) is not null as existe`.execute(db);
  return rows[0]?.existe ?? false;
}

afterAll(async () => {
  for (const nome of vazios) await apagarBanco(info, nome);
});

describe('migrador no deploy', () => {
  it('fora de ordem: com 0001 e 0003 aplicadas, a 0002 que aparece depois é recusada e nada mais se aplica', async () => {
    const { dono } = await bancoVazio();
    try {
      const pasta = await pastaCom({
        '0001_a.sql': 'create table um (id int);',
        '0003_c.sql': 'create table tres (id int);',
      });
      expect((await migrarParaUltima(dono, pasta)).error).toBeUndefined();
      await writeFile(join(pasta, '0002_b.sql'), 'create table dois (id int);');
      await writeFile(join(pasta, '0004_d.sql'), 'create table quatro (id int);');
      const { error } = await migrarParaUltima(dono, pasta);
      expect(String(error)).toMatch(/0002_b/);
      expect(await aplicadas(dono)).toEqual(['0001_a', '0003_c']);
      expect(await existeTabela(dono, 'dois')).toBe(false);
      expect(await existeTabela(dono, 'quatro')).toBe(false);
      await rm(pasta, { recursive: true, force: true });
    } finally {
      await dono.destroy();
    }
  });

  it('dois migradores ao mesmo tempo num banco novo (o container novo ao lado do antigo): os dois terminam sem erro e cada migration entra uma vez', async () => {
    const { nome, dono } = await bancoVazio();
    const outro = criarBanco(urlDe(info, 'pf_dono', nome), 3);
    try {
      const pasta = await pastaCom({
        '0001_tabela.sql': 'create table contagem (n int); insert into contagem values (1);',
        '0002_devagar.sql': 'select pg_sleep(1); insert into contagem values (2);',
      });
      const [a, b] = await Promise.all([migrarParaUltima(dono, pasta), migrarParaUltima(outro, pasta)]);
      expect(a.error).toBeUndefined();
      expect(b.error).toBeUndefined();
      expect(await aplicadas(dono)).toEqual(['0001_tabela', '0002_devagar']);
      const { rows } = await sql<{ n: number }>`select n from contagem order by n`.execute(dono);
      expect(rows.map((r) => r.n)).toEqual([1, 2]);
      await rm(pasta, { recursive: true, force: true });
    } finally {
      await outro.destroy();
      await dono.destroy();
    }
  });

  it('a segunda de três falha no meio: nenhuma das três fica, nem a tabela da primeira (todas numa transação)', async () => {
    const { dono } = await bancoVazio();
    try {
      const pasta = await pastaCom({
        '0001_primeira.sql': 'create table primeira (id int);',
        '0002_quebrada.sql': 'insert into tabela_que_nao_existe values (1);',
        '0003_terceira.sql': 'create table terceira (id int);',
      });
      const { error } = await migrarParaUltima(dono, pasta);
      expect(error).toBeDefined();
      expect(await existeTabela(dono, 'primeira')).toBe(false);
      expect(await existeTabela(dono, 'terceira')).toBe(false);
      expect(await aplicadas(dono)).toEqual([]);
      await rm(pasta, { recursive: true, force: true });
    } finally {
      await dono.destroy();
    }
  });
});

// O rollback: a imagem anterior sobe sobre o banco que a seguinte migrou; o
// Kysely recusa toda aplicada que não está na pasta, e sem o tratamento o
// iniciar.sh sairia com 1 (a anterior nunca subiria).

const BACKEND = join(import.meta.dirname, '..', '..');

interface Subida {
  codigo: number | null;
  saida: string;
  /** A "API" subiu (o iniciar.sh chegou ao exec) */
  subiu: boolean;
}

/**
 * Uma pasta como a /app da imagem, com o iniciar.sh e o migrar de verdade
 * (scripts/migrar.ts e o migrador, pelo tsx; o dist/scripts/migrar.js só o
 * chama), as migrations dadas e uma "API" que só anota que subiu.
 */
async function imagemCom(migracoes: Record<string, string>): Promise<string> {
  const raiz = await mkdtemp(join(tmpdir(), 'pf-imagem-'));
  await mkdir(join(raiz, 'src', 'infra', 'banco'), { recursive: true });
  await mkdir(join(raiz, 'dist', 'scripts'), { recursive: true });
  await mkdir(join(raiz, 'dist', 'src'), { recursive: true });
  await mkdir(join(raiz, 'migrations'));
  await mkdir(join(raiz, 'scripts'));
  await copyFile(join(BACKEND, 'scripts', 'iniciar.sh'), join(raiz, 'scripts', 'iniciar.sh'));
  await copyFile(join(BACKEND, 'scripts', 'migrar.ts'), join(raiz, 'scripts', 'migrar.ts'));
  await copyFile(
    join(BACKEND, 'src', 'infra', 'banco', 'migrador.ts'),
    join(raiz, 'src', 'infra', 'banco', 'migrador.ts'),
  );
  await symlink(join(BACKEND, 'node_modules'), join(raiz, 'node_modules'));
  await writeFile(join(raiz, 'package.json'), '{ "type": "module" }\n');
  await writeFile(
    join(raiz, 'dist', 'scripts', 'migrar.js'),
    `import { spawnSync } from 'node:child_process';
     const r = spawnSync(process.execPath, ['--import', 'tsx', ${JSON.stringify(join(raiz, 'scripts', 'migrar.ts'))}], { stdio: 'inherit' });
     process.exit(r.status ?? 1);`,
  );
  await writeFile(
    join(raiz, 'dist', 'src', 'main.js'),
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(raiz, 'subiu'))}, '1');`,
  );
  for (const [nome, conteudo] of Object.entries(migracoes)) await writeFile(join(raiz, 'migrations', nome), conteudo);
  return raiz;
}

async function subirImagem(raiz: string, ambiente: Record<string, string>): Promise<Subida> {
  const filho = spawn('sh', [join(raiz, 'scripts', 'iniciar.sh')], {
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? '', NODE_ENV: 'production', ...ambiente },
  });
  let saida = '';
  filho.stdout.on('data', (d) => (saida += String(d)));
  filho.stderr.on('data', (d) => (saida += String(d)));
  const codigo = await new Promise<number | null>((ok) => filho.on('close', ok));
  return { codigo, saida, subiu: existsSync(join(raiz, 'subiu')) };
}

/** Uma porta livre agora (o banco "fora do ar" é ela, sem ninguém escutando) */
async function portaLivre(): Promise<number> {
  const servidor = createServer();
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  const { port } = servidor.address() as AddressInfo;
  await new Promise((ok) => servidor.close(ok));
  return port;
}

describe('o rollback: a imagem anterior sobe sobre o banco à frente', () => {
  const V1 = { '0001_a.sql': 'create table um (id int);' };
  const V2 = { ...V1, '0002_b.sql': 'create table dois (id int);' };

  it('a pasta sem a última (o banco à frente): o migrar não chama o Kysely, não aplica nada e devolve o aviso, sem erro', async () => {
    const { dono } = await bancoVazio();
    try {
      expect((await migrarParaUltima(dono, await pastaCom(V2))).error).toBeUndefined();
      const r = await migrarParaUltima(dono, await pastaCom(V1));
      expect(r.error).toBeUndefined();
      expect(r.results).toEqual([]);
      expect(r.aFrente).toEqual(['0002_b']);
      expect(await aplicadas(dono)).toEqual(['0001_a', '0002_b']);
    } finally {
      await dono.destroy();
    }
  });

  it('a desconhecida no meio das migrations da versão, ou a dela que falta no banco à frente: recusa, sem aplicar nada', async () => {
    const { dono } = await bancoVazio();
    try {
      expect((await migrarParaUltima(dono, await pastaCom(V2))).error).toBeUndefined();
      // 0002_b aplicada, a pasta só com 0001 e 0003: a 0002 não é rollback, está no meio
      const noMeio = await migrarParaUltima(
        dono,
        await pastaCom({ ...V1, '0003_c.sql': 'create table tres (id int);' }),
      );
      expect(String(noMeio.error)).toMatch(/não conhece no meio das dela: 0002_b/);
      expect(await existeTabela(dono, 'tres')).toBe(false);
      // a versão com uma migration que o banco à frente não tem
      const outro = await bancoVazio();
      try {
        expect(
          (await migrarParaUltima(outro.dono, await pastaCom({ ...V1, '0003_c.sql': 'create table tres (id int);' })))
            .error,
        ).toBeUndefined();
        const falta = await migrarParaUltima(outro.dono, await pastaCom(V2));
        expect(String(falta.error)).toMatch(/à frente desta versão \(0003_c\) e não tem migration dela: 0002_b/);
        expect(await existeTabela(outro.dono, 'dois')).toBe(false);
        expect(await aplicadas(outro.dono)).toEqual(['0001_a', '0003_c']);
      } finally {
        await outro.dono.destroy();
      }
    } finally {
      await dono.destroy();
    }
  });

  it('o iniciar.sh da imagem anterior, com o migrar de verdade, sobe sobre o banco à frente (sai 0, aviso no log); a desconhecida no meio não sobe', async () => {
    const { nome, dono } = await bancoVazio();
    try {
      expect((await migrarParaUltima(dono, await pastaCom(V2))).error).toBeUndefined();
      const ambiente = { DATABASE_URL_MIGRACOES: urlDe(info, 'pf_dono', nome), DATABASE_URL: 'postgres://x' };
      const anterior = await subirImagem(await imagemCom(V1), ambiente);
      expect(anterior.codigo, anterior.saida).toBe(0);
      expect(anterior.subiu).toBe(true);
      expect(anterior.saida).toMatch(/à frente desta versão \(rollback\?\): 0002_b/);
      expect(await aplicadas(dono)).toEqual(['0001_a', '0002_b']);

      const errada = await subirImagem(
        await imagemCom({ ...V1, '0003_c.sql': 'create table tres (id int);' }),
        ambiente,
      );
      expect(errada.codigo).not.toBe(0);
      expect(errada.subiu).toBe(false);
      expect(errada.saida).toMatch(/não conhece no meio das dela: 0002_b/);
      expect(await existeTabela(dono, 'tres')).toBe(false);
    } finally {
      await dono.destroy();
    }
  }, 60_000);
});

describe('o banco fora do ar na subida', () => {
  it('o migrar.js espera o banco que demora a voltar (o reboot da VM) e migra, em vez de derrubar a subida', async () => {
    const { nome, dono } = await bancoVazio();
    const porta = await portaLivre();
    let ponte: Server | undefined;
    // O "banco" volta depois de umas tentativas: a ponte para o Postgres do teste
    const volta = setTimeout(() => {
      ponte = createServer((cliente) => {
        const banco = connect(info.porta, info.host);
        cliente.pipe(banco).pipe(cliente);
        cliente.on('error', () => banco.destroy());
        banco.on('error', () => cliente.destroy());
      }).listen(porta, '127.0.0.1');
    }, 1500);
    try {
      const url = urlDe(info, 'pf_dono', nome).replace(`${info.host}:${info.porta}`, `127.0.0.1:${porta}`);
      const r = await subirImagem(await imagemCom({ '0001_a.sql': 'create table um (id int);' }), {
        DATABASE_URL_MIGRACOES: url,
        DATABASE_URL: 'postgres://x',
        MIGRAR_ESPERA_MS: '300',
      });
      expect(r.codigo, r.saida).toBe(0);
      expect(r.subiu).toBe(true);
      expect(r.saida).toMatch(/O banco não respondeu .*\(1\/24\)/);
      expect(await aplicadas(dono)).toEqual(['0001_a']);
    } finally {
      clearTimeout(volta);
      ponte?.close();
      await dono.destroy();
    }
  }, 60_000);

  it('o banco que não volta: desiste depois das 24 tentativas, com 1, e a API não sobe; o que responde com erro não espera', async () => {
    const porta = await portaLivre();
    const r = await subirImagem(await imagemCom({ '0001_a.sql': 'select 1;' }), {
      DATABASE_URL_MIGRACOES: `postgres://pf_dono:x@127.0.0.1:${porta}/nada`,
      DATABASE_URL: 'postgres://x',
      MIGRAR_ESPERA_MS: '20',
    });
    expect(r.codigo).not.toBe(0);
    expect(r.subiu).toBe(false);
    expect(r.saida).toMatch(/\(23\/24\)/);
    expect(r.saida).not.toMatch(/\(24\/24\)/);

    let tentativas = 0;
    const senhaErrada = Object.assign(new Error('password authentication failed'), { code: '28P01' });
    await expect(
      esperarOBanco(
        async () => {
          tentativas++;
          throw senhaErrada;
        },
        { tentativas: 24, intervaloMs: 1 },
      ),
    ).rejects.toBe(senhaErrada);
    expect(tentativas).toBe(1);
  }, 60_000);
});

describe('a conferência das migrations na subida: a API não sobe com migration pendente', () => {
  let banco: BancoDeTeste;
  let pastaComUmaAMais: string;

  beforeAll(async () => {
    banco = await criarBancoDeTeste();
    pastaComUmaAMais = await mkdtemp(join(tmpdir(), 'pf-pendente-'));
    await cp(PASTA_MIGRATIONS, pastaComUmaAMais, { recursive: true });
    await writeFile(join(pastaComUmaAMais, '9999_ainda_nao_aplicada.sql'), 'select 1;');
  });

  afterAll(async () => {
    await banco.destruir();
    await rm(pastaComUmaAMais, { recursive: true, force: true });
  });

  it('um arquivo a mais na pasta: a subida falha com o nome dele (o código novo sobre o esquema velho daria "column does not exist" na tela)', async () => {
    await expect(
      criarAppDeTeste(configDeTeste(banco.urlApp), [], [[PASTA_DAS_MIGRACOES, pastaComUmaAMais]]),
    ).rejects.toThrow(/migration pendente: 9999_ainda_nao_aplicada/);
  });

  it('o banco à frente do código (o rollback para a imagem anterior) sobe: a pasta sem a última migration só gera aviso', async () => {
    const pastaAnterior = await mkdtemp(join(tmpdir(), 'pf-anterior-'));
    const arquivos = (await readdir(PASTA_MIGRATIONS)).sort();
    for (const arquivo of arquivos.slice(0, -1))
      await cp(join(PASTA_MIGRATIONS, arquivo), join(pastaAnterior, arquivo));
    const estado = await estadoDasMigracoes(banco.app, pastaAnterior);
    expect(estado.pendentes).toEqual([]);
    expect(estado.aFrente).toEqual([arquivos.at(-1)?.replace(/\.sql$/, '')]);
    let app: NestExpressApplication | undefined;
    try {
      app = await criarAppDeTeste(configDeTeste(banco.urlApp), [], [[PASTA_DAS_MIGRACOES, pastaAnterior]]);
      // O /api/saude diz a migration do banco (a última aplicada), não a da imagem
      const r = await request(app.getHttpServer()).get('/api/saude').expect(200);
      expect(r.body.migracao).toBe(arquivos.at(-1)?.replace(/\.sql$/, ''));
    } finally {
      await app?.close();
      await rm(pastaAnterior, { recursive: true, force: true });
    }
  });

  it('com tudo aplicado, a conferência passa e a API sobe; o /api/saude mostra a última migration', async () => {
    const estado = await estadoDasMigracoes(banco.app, PASTA_MIGRATIONS);
    const ultimaNoDisco = (await readdir(PASTA_MIGRATIONS))
      .sort()
      .at(-1)
      ?.replace(/\.sql$/, '');
    expect(estado).toEqual({ pendentes: [], aFrente: [], desconhecidas: [], ultima: ultimaNoDisco });
    const app = await criarAppDeTeste(configDeTeste(banco.urlApp));
    try {
      const r = await request(app.getHttpServer()).get('/api/saude').expect(200);
      const ultima = (await readdir(PASTA_MIGRATIONS))
        .sort()
        .at(-1)
        ?.replace(/\.sql$/, '');
      expect(r.body).toMatchObject({ status: 'ok', banco: 'ok', migracao: ultima });
    } finally {
      await app.close();
    }
  });

  it('em produção, o DATABASE_URL com o dono ou com o superusuário (passam por cima da RLS) não sobe; com o pf_app, sobe', async () => {
    const producao = { NODE_ENV: 'production' } as const;
    await expect(criarAppDeTeste(configDeTeste(banco.urlDono, producao))).rejects.toThrow(
      /papel pf_dono no DATABASE_URL: .*é dono do banco/,
    );
    const { usuario, senha } = info.superusuario;
    const comoSuperusuario = `postgres://${usuario}:${senha}@${info.host}:${info.porta}/${banco.nome}`;
    await expect(criarAppDeTeste(configDeTeste(comoSuperusuario, producao))).rejects.toThrow(/é superusuário/);
    const app = await criarAppDeTeste(configDeTeste(banco.urlApp, producao));
    await app.close();
    // fora de produção a conferência não roda (o desenvolvimento escolhe o papel)
    const local = await criarAppDeTeste(configDeTeste(banco.urlDono));
    await local.close();
  });

  it('a desconhecida no meio (aplicada no banco, antes da última da pasta, e fora dela) não é rollback: a API não sobe, com o nome dela', async () => {
    // Uma aplicada que esta versão não conhece, com nome menor que a última da pasta
    const doMeio = '0000_que_a_pasta_nao_tem';
    await sql`insert into migracoes.kysely_migration (name, timestamp) values (${doMeio}, ${new Date().toISOString()})`.execute(
      banco.dono,
    );
    try {
      const estado = await estadoDasMigracoes(banco.app, PASTA_MIGRATIONS);
      expect(estado.desconhecidas).toEqual([doMeio]);
      expect(estado.aFrente).toEqual([]);
      expect(estado.pendentes).toEqual([]);
      await expect(criarAppDeTeste(configDeTeste(banco.urlApp))).rejects.toThrow(
        new RegExp(`não conhece no meio das dela: ${doMeio}`),
      );
    } finally {
      await sql`delete from migracoes.kysely_migration where name = ${doMeio}`.execute(banco.dono);
    }
  });

  it('o pf_app lê só os nomes pela função da 0001: o schema migracoes continua fora do alcance dele (não apaga o histórico)', async () => {
    const estado = await estadoDasMigracoes(banco.app, PASTA_MIGRATIONS);
    expect(estado.pendentes).toEqual([]);
    expect(estado.ultima).toMatch(/^\d{4}_[a-z0-9_]+$/);
    await expect(sql`select name from migracoes.kysely_migration`.execute(banco.app)).rejects.toThrow(
      /permission denied/,
    );
    await expect(sql`delete from migracoes.kysely_migration`.execute(banco.app)).rejects.toThrow(/permission denied/);
  });

  it('o banco fora do ar não derruba a subida (o /api/saude acusa); o banco que responde com erro, sim', () => {
    expect(respondeuComErro(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))).toBe(false);
    expect(respondeuComErro(Object.assign(new Error('the database system is starting up'), { code: '57P03' }))).toBe(
      false,
    );
    expect(respondeuComErro(Object.assign(new Error('password authentication failed'), { code: '28P01' }))).toBe(true);
    expect(
      respondeuComErro(new Error('a função não existe', { cause: Object.assign(new Error('x'), { code: '42883' }) })),
    ).toBe(true);
  });
});

describe('/api/saude/vivo (o HEALTHCHECK da imagem)', () => {
  it('responde sem tocar o banco: com o banco fora, o /api/saude dá 503 e o vivo dá 200 (o Swarm não reinicia a API em laço)', async () => {
    const semBanco = await criarAppDeTeste(configDeTeste('postgres://pf_app:pf_app@127.0.0.1:1/nada'));
    try {
      await request(semBanco.getHttpServer()).get('/api/saude').expect(503);
      const r = await request(semBanco.getHttpServer()).get('/api/saude/vivo').expect(200);
      expect(r.body).toEqual({ status: 'ok' });
      expect(r.headers['cache-control']).toBe('no-store');
    } finally {
      await semBanco.close();
    }
  });

  it('o HEALTHCHECK da imagem bate numa rota que responde 200 com o banco fora, e a imagem sobe pelo iniciar.sh (o que o iniciar.spec prova)', async () => {
    const dockerfile = await readFile(join(import.meta.dirname, '..', '..', 'Dockerfile'), 'utf8');
    // A instrução inteira: a linha do HEALTHCHECK e as que continuam (terminadas em "\")
    const linhas = dockerfile.split('\n');
    let verificacao = '';
    for (let i = linhas.findIndex((l) => l.startsWith('HEALTHCHECK')); i >= 0 && i < linhas.length; i++) {
      verificacao += `${linhas[i]}\n`;
      if (!linhas[i]?.trimEnd().endsWith('\\')) break;
    }
    const rota = /http:\/\/127\.0\.0\.1:\$\{PORTA:-3200\}(\/[^"'\s]+)/.exec(verificacao)?.[1];
    expect(rota, verificacao).toBeDefined();
    expect(verificacao).toContain('wget');
    expect(dockerfile).toMatch(/^CMD \["sh", "scripts\/iniciar\.sh"\]$/m);
    const semBanco = await criarAppDeTeste(configDeTeste('postgres://pf_app:pf_app@127.0.0.1:1/nada'));
    try {
      await request(semBanco.getHttpServer())
        .get(rota ?? '/sem-rota')
        .expect(200);
    } finally {
      await semBanco.close();
    }
  });
});

// O `alter table` atrás de uma leitura longa (uma exportação, uma rotina) esperaria sem prazo segurando
// a trava de outra tabela que ele já alterou, e todo pedido da API no ar pararia atrás dele
describe('a migration atrás de uma leitura longa (o lock_timeout)', () => {
  async function esperarAte(condicao: () => Promise<boolean>, rotulo: string, ms = 20_000): Promise<void> {
    for (const fim = Date.now() + ms; Date.now() < fim;) {
      if (await condicao()) return;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    throw new Error(`não chegou: ${rotulo}`);
  }

  it('desiste da trava em segundos (a leitura de outra conexão não fica parada atrás dela) e o migrar.js tenta de novo até a tabela soltar', async () => {
    const { nome, dono } = await bancoVazio();
    const url = urlDe(info, 'pf_dono', nome);
    const V1 = {
      '0001_a.sql': 'create table sessoes_x (id int); create table quente (id int); insert into quente values (1);',
    };
    expect((await migrarParaUltima(dono, await pastaCom(V1))).error).toBeUndefined();
    // A leitura longa: uma transação aberta que leu a tabela que a migration altera
    const longa = new pg.Client({ connectionString: url });
    await longa.connect();
    await longa.query('begin');
    await longa.query('select * from quente');
    try {
      const imagem = await imagemCom({
        ...V1,
        '0002_b.sql': 'alter table sessoes_x add column a int; alter table quente add column b int;',
      });
      const subida = subirImagem(imagem, {
        DATABASE_URL_MIGRACOES: url,
        DATABASE_URL: 'postgres://x',
        MIGRAR_ESPERA_MS: '200',
      });
      // A migration parada na trava de `quente`, já com a de `sessoes_x`
      await esperarAte(async () => {
        const { rows } = await sql<{ esperando: boolean }>`
          select exists (select 1 from pg_stat_activity
                          where datname = ${nome} and wait_event_type = 'Lock' and query ilike '%alter table quente%') as esperando`.execute(
          dono,
        );
        return rows[0]?.esperando ?? false;
      }, 'a migration esperando a trava');
      // Outra conexão lê `sessoes_x` (o guard da API lendo a sessão): espera no máximo o prazo da trava
      const leitor = new pg.Client({ connectionString: url, statement_timeout: 10_000 });
      await leitor.connect();
      const inicio = Date.now();
      try {
        await leitor.query('select count(*) from sessoes_x');
      } finally {
        await leitor.end();
      }
      expect(Date.now() - inicio).toBeLessThan(5_000);
      // A leitura longa termina: a próxima tentativa passa
      await longa.query('commit');
      const r = await subida;
      expect(r.codigo, r.saida).toBe(0);
      expect(r.subiu).toBe(true);
      expect(r.saida).toMatch(/Uma tabela da migration está ocupada .*nada foi aplicado; de novo em 0.2 s \(1\/24\)/);
      expect(await aplicadas(dono)).toEqual(['0001_a', '0002_b']);
    } finally {
      await longa.end().catch(() => undefined);
      await dono.destroy();
    }
  }, 60_000);
});
