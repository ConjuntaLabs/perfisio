import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { ArmazenamentoS3 } from '../../src/infra/arquivos/armazenamento.js';
import {
  apagarSobPrefixo,
  ArmazenamentoS3Publico,
  CACHE_DO_PUBLICO,
} from '../../src/infra/arquivos/armazenamento-publico.js';
import { configDeTeste } from '../apoio/app.js';
import { gif, png } from '../apoio/imagens.js';

// O balde público contra um SeaweedFS de verdade (a mesma imagem e o mesmo
// formato de s3.json do docker-compose, com a identidade anônima que só lê
// o balde público): o GET sem assinatura dá a imagem com o tipo e o cache de
// um ano; o mesmo GET no balde privado continua recusado. É o que o
// navegador do roteiro não prova quando o SeaweedFS de desenvolvimento ainda
// não leu o s3.json novo.

let container: StartedTestContainer;
let publico: ArmazenamentoS3Publico;
let privado: ArmazenamentoS3;
let endpoint: string;

const CHAVE_ID = 'teste-id';
const SEGREDO = 'teste-segredo-123';
const BALDE_PUBLICO = 'publico-teste';
const BALDE_PRIVADO = 'privado-teste';

beforeAll(async () => {
  const pasta = mkdtempSync(join(tmpdir(), 'seaweed-publico-'));
  const arquivo = join(pasta, 's3.json');
  writeFileSync(
    arquivo,
    JSON.stringify({
      identities: [
        {
          name: 'teste',
          credentials: [{ accessKey: CHAVE_ID, secretKey: SEGREDO }],
          actions: ['Admin', 'Read', 'Write', 'List'],
        },
        { name: 'anonymous', actions: [`Read:${BALDE_PUBLICO}`] },
      ],
    }),
  );
  container = await new GenericContainer('chrislusf/seaweedfs:4.48')
    .withCommand(['server', '-s3', '-s3.config=/etc/seaweedfs/s3.json', '-dir=/data', '-master.volumeSizeLimitMB=64'])
    .withCopyFilesToContainer([{ source: arquivo, target: '/etc/seaweedfs/s3.json' }])
    .withExposedPorts(8333)
    .withWaitStrategy(Wait.forListeningPorts())
    .start();
  endpoint = `http://${container.getHost()}:${container.getMappedPort(8333)}`;
  const config = configDeTeste('postgres://nao-usado', {
    ARQUIVOS_ENDPOINT: endpoint,
    ARQUIVOS_BALDE: BALDE_PRIVADO,
    ARQUIVOS_PUBLICO_BALDE: BALDE_PUBLICO,
    ARQUIVOS_PUBLICO_URL: `${endpoint}/${BALDE_PUBLICO}`,
    ARQUIVOS_CHAVE_ID: CHAVE_ID,
    ARQUIVOS_CHAVE_SEGREDO: SEGREDO,
  });
  publico = new ArmazenamentoS3Publico(config);
  privado = new ArmazenamentoS3(config);
  for (let tentativa = 0; ; tentativa++) {
    try {
      await publico.garantirBalde();
      await privado.garantirBalde();
      break;
    } catch (erro) {
      if (tentativa > 40) throw erro;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}, 180_000);

afterAll(async () => {
  await container?.stop();
});

describe('armazenamento público (SeaweedFS)', () => {
  it('o GET anônimo no público dá 200, com o Content-Type e o Cache-Control de um ano; o mesmo GET no privado continua 403', async () => {
    const chave = `perfil/${randomUUID()}/${randomUUID()}.png`;
    const dados = png(1080, 1350);
    await publico.guardar(chave, dados, 'image/png');
    const lido = await fetch(publico.urlPublica(chave));
    expect(lido.status).toBe(200);
    expect(lido.headers.get('content-type')).toBe('image/png');
    expect(lido.headers.get('cache-control')).toBe(CACHE_DO_PUBLICO);
    expect(Buffer.from(await lido.arrayBuffer())).toEqual(dados);

    const doExame = `anexos/${randomUUID()}/${randomUUID()}.pdf`;
    await privado.guardar(doExame, new TextEncoder().encode('%PDF-1.7 exame'), 'application/pdf');
    expect((await fetch(`${endpoint}/${BALDE_PRIVADO}/${doExame}`)).status).toBe(403);
    // o anônimo não grava nem lista o público
    expect((await fetch(`${endpoint}/${BALDE_PUBLICO}/perfil/x.png`, { method: 'PUT', body: 'x' })).status).toBe(403);
    expect((await fetch(`${endpoint}/${BALDE_PUBLICO}?list-type=2`)).status).toBe(403);
  });

  it('a API lista e apaga o que mora sob um dono (o anônimo continua sem listar); o vizinho fica', async () => {
    const produto = randomUUID();
    const vizinho = randomUUID();
    const deste = [`loja/${produto}/${randomUUID()}.png`, `loja/${produto}/${randomUUID()}.png`];
    const doVizinho = `loja/${vizinho}/${randomUUID()}.png`;
    for (const chave of [...deste, doVizinho]) await publico.guardar(chave, png(40, 40), 'image/png');
    expect((await publico.listar(`loja/${produto}/`)).sort()).toEqual([...deste].sort());
    expect((await fetch(`${endpoint}/${BALDE_PUBLICO}?list-type=2&prefix=loja/${produto}/`)).status).toBe(403);
    expect(await apagarSobPrefixo(publico, `loja/${produto}/`)).toBe(2);
    expect(await publico.listar(`loja/${produto}/`)).toEqual([]);
    expect(await publico.listar(`loja/${vizinho}/`)).toEqual([doVizinho]);
  });

  it('o GIF poliglota (HTML no fim) é servido como image/gif; apagar tira do balde', async () => {
    const chave = `perfil/${randomUUID()}/${randomUUID()}.gif`;
    await publico.guardar(chave, gif(10, 10, '<html><script>alert(1)</script></html>'), 'image/gif');
    const lido = await fetch(publico.urlPublica(chave));
    expect(lido.headers.get('content-type')).toBe('image/gif');
    await publico.apagar(chave);
    expect([403, 404]).toContain((await fetch(publico.urlPublica(chave))).status);
  });
});
