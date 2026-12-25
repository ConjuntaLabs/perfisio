import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { ArmazenamentoS3 } from '../../src/infra/arquivos/armazenamento.js';
import { configDeTeste } from '../apoio/app.js';

// O adaptador S3 contra um SeaweedFS de verdade (a mesma imagem do
// docker-compose): assinatura, URL assinada e exclusão, sem a AWS.
let container: StartedTestContainer;
let s3: ArmazenamentoS3;

const CHAVE_ID = 'teste-id';
const SEGREDO = 'teste-segredo-123';

beforeAll(async () => {
  const pasta = mkdtempSync(join(tmpdir(), 'seaweed-'));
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
      ],
    }),
  );
  container = await new GenericContainer('chrislusf/seaweedfs:4.48')
    .withCommand(['server', '-s3', '-s3.config=/etc/seaweedfs/s3.json', '-dir=/data', '-master.volumeSizeLimitMB=64'])
    .withCopyFilesToContainer([{ source: arquivo, target: '/etc/seaweedfs/s3.json' }])
    .withExposedPorts(8333)
    .withWaitStrategy(Wait.forListeningPorts())
    .start();
  const endpoint = `http://${container.getHost()}:${container.getMappedPort(8333)}`;
  s3 = new ArmazenamentoS3(
    configDeTeste('postgres://nao-usado', {
      ARQUIVOS_ENDPOINT: endpoint,
      ARQUIVOS_BALDE: 'anexos-teste',
      ARQUIVOS_CHAVE_ID: CHAVE_ID,
      ARQUIVOS_CHAVE_SEGREDO: SEGREDO,
    }),
  );
  // O servidor S3 do SeaweedFS demora um pouco depois da porta abrir
  for (let tentativa = 0; ; tentativa++) {
    try {
      await s3.garantirBalde();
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

describe('armazenamento S3 (SeaweedFS)', () => {
  it('grava, lê pela URL assinada (com o nome do arquivo) e apaga', async () => {
    const conteudo = new TextEncoder().encode('%PDF-1.7 exame de teste');
    await s3.guardar('anexos/clinica-1/exame-1.pdf', conteudo, 'application/pdf');

    const url = await s3.urlAssinada('anexos/clinica-1/exame-1.pdf', 60, 'Exame março.pdf');
    expect(url).toContain('X-Amz-Signature=');
    const lido = await fetch(url);
    expect(lido.status).toBe(200);
    expect(lido.headers.get('content-type')).toBe('application/pdf');
    expect(lido.headers.get('content-disposition')).toContain("filename*=UTF-8''Exame%20mar%C3%A7o.pdf");
    expect(new Uint8Array(await lido.arrayBuffer())).toEqual(conteudo);

    await s3.apagar('anexos/clinica-1/exame-1.pdf');
    expect((await fetch(await s3.urlAssinada('anexos/clinica-1/exame-1.pdf', 60))).status).toBe(404);
  });

  it('attachment: o navegador só baixa, com o tipo dito pelo servidor; sem opções segue inline', async () => {
    const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const chave = 'documentos/clinica-1/doc-1.xlsx';
    // gravado com outro tipo: na leitura vale o que o servidor impõe
    await s3.guardar(chave, new TextEncoder().encode('PK planilha'), 'text/plain');

    const baixar = await fetch(
      await s3.urlAssinada(chave, 60, 'Relatório março.xlsx', { disposicao: 'attachment', tipo: XLSX }),
    );
    expect(baixar.status).toBe(200);
    expect(baixar.headers.get('content-disposition')).toBe(
      `attachment; filename="Relatorio marco.xlsx"; filename*=UTF-8''Relat%C3%B3rio%20mar%C3%A7o.xlsx`,
    );
    expect(baixar.headers.get('content-type')).toBe(XLSX);
    // sem nome, ainda attachment
    const semNome = await fetch(await s3.urlAssinada(chave, 60, undefined, { disposicao: 'attachment' }));
    expect(semNome.headers.get('content-disposition')).toBe('attachment');

    // o padrão (anexos): inline e o tipo gravado
    const abrir = await fetch(await s3.urlAssinada(chave, 60, 'Relatório março.xlsx'));
    expect(abrir.headers.get('content-disposition')).toMatch(/^inline; filename="Relatorio marco\.xlsx"/);
    expect(abrir.headers.get('content-type')).toBe('text/plain');
    expect((await fetch(await s3.urlAssinada(chave, 60))).headers.get('content-disposition')).toBeNull();

    // o tipo imposto vai na assinatura: trocado na URL, o balde não entrega
    const adulterada = new URL(await s3.urlAssinada(chave, 60, 'x.xlsx', { disposicao: 'attachment', tipo: XLSX }));
    adulterada.searchParams.set('response-content-type', 'text/html');
    expect((await fetch(adulterada)).status).toBe(403);
  });

  it('ler: o corpo em fluxo, igual ao gravado, em pedaços (quem repassa nunca carrega o arquivo inteiro); o que não está no balde, null', async () => {
    // Maior que um pedaço da rede: o corpo chega em vários
    const conteudo = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 31) % 251);
    await s3.guardar('anexos/clinica-1/grande.bin', conteudo, 'application/octet-stream');
    const lido = await s3.ler('anexos/clinica-1/grande.bin');
    expect(lido?.tamanho).toBe(conteudo.length);
    const pedacos: Uint8Array[] = [];
    for await (const p of lido?.corpo ?? []) pedacos.push(p);
    expect(pedacos.length).toBeGreaterThan(1);
    expect(Buffer.compare(Buffer.concat(pedacos), Buffer.from(conteudo))).toBe(0);
    expect(await s3.ler('anexos/clinica-1/nao-existe.bin')).toBeNull();
    await s3.apagar('anexos/clinica-1/grande.bin');
    expect(await s3.ler('anexos/clinica-1/grande.bin')).toBeNull();
  });

  it('sem assinatura, ou com a assinatura adulterada, o balde não entrega', async () => {
    await s3.guardar('anexos/clinica-1/exame-2.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'image/png');
    const url = new URL(await s3.urlAssinada('anexos/clinica-1/exame-2.png', 60));
    const semAssinatura = `${url.origin}${url.pathname}`;
    expect((await fetch(semAssinatura)).status).toBe(403);
    url.searchParams.set('X-Amz-Signature', '0'.repeat(64));
    expect((await fetch(url)).status).toBe(403);
  });

  it('a URL assinada vence: dentro do prazo entrega; depois, o balde recusa (R10)', async () => {
    await s3.guardar('anexos/clinica-1/exame-3.pdf', new TextEncoder().encode('%PDF-1.7 vence'), 'application/pdf');
    const url = await s3.urlAssinada('anexos/clinica-1/exame-3.pdf', 1);
    expect((await fetch(url)).status).toBe(200);
    // O prazo conta do segundo da assinatura (X-Amz-Date): 3 s cobrem o arredondamento
    await new Promise((r) => setTimeout(r, 3_000));
    expect((await fetch(url)).status).toBe(403);
  });

  it('credencial errada não grava', async () => {
    const intruso = new ArmazenamentoS3(
      configDeTeste('postgres://nao-usado', {
        ARQUIVOS_ENDPOINT: `http://${container.getHost()}:${container.getMappedPort(8333)}`,
        ARQUIVOS_BALDE: 'anexos-teste',
        ARQUIVOS_CHAVE_ID: CHAVE_ID,
        ARQUIVOS_CHAVE_SEGREDO: 'segredo-errado',
      }),
    );
    await expect(intruso.guardar('exames/x.pdf', new Uint8Array([1]), 'application/pdf')).rejects.toThrow(/recusou/);
  });

  it('sem credencial configurada, o adaptador nem nasce (nunca cai na cadeia padrão da AWS)', () => {
    expect(
      () =>
        new ArmazenamentoS3(
          configDeTeste('postgres://nao-usado', { ARQUIVOS_CHAVE_ID: '', ARQUIVOS_CHAVE_SEGREDO: '' }),
        ),
    ).toThrow(/sem credencial/);
  });
});
