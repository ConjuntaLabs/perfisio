import { comeca } from './tipo-pelo-conteudo.js';

/**
 * As imagens que vão para o armazenamento público (foto do perfil, logo da
 * clínica, loja, cursos), conferidas pelos primeiros bytes: PNG, JPEG, WebP e
 * GIF, os quatro que todo navegador abre. Separado de `tipoPeloConteudo`
 * (anexos) para não abrir o GIF aos anexos nem o HEIC (que a maioria dos
 * navegadores não mostra) à página pública. SVG, HTML, PDF e o resto ficam
 * de fora: no balde público, um SVG ou um HTML seria script no domínio do CDN.
 *
 * A largura e a altura saem dos cabeçalhos de cada formato, sem biblioteca
 * (o IHDR do PNG, o SOF do JPEG, o VP8/VP8L/VP8X do WebP, a tela lógica do
 * GIF). Cabeçalho que não se lê até as dimensões é arquivo cortado ou
 * disfarçado: nulo, como o tipo desconhecido.
 */
export type TipoDeImagemPublica = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

export const EXTENSAO_DA_IMAGEM_PUBLICA: Record<TipoDeImagemPublica, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export interface ImagemPublica {
  tipo: TipoDeImagemPublica;
  extensao: string;
  largura: number;
  altura: number;
}

const ascii = (dados: Uint8Array, inicio: number, fim: number) => String.fromCharCode(...dados.subarray(inicio, fim));
const be16 = (d: Uint8Array, i: number) => ((d[i] ?? 0) << 8) | (d[i + 1] ?? 0);
const le16 = (d: Uint8Array, i: number) => (d[i] ?? 0) | ((d[i + 1] ?? 0) << 8);
const le24 = (d: Uint8Array, i: number) => (d[i] ?? 0) | ((d[i + 1] ?? 0) << 8) | ((d[i + 2] ?? 0) << 16);
const be32 = (d: Uint8Array, i: number) =>
  (((d[i] ?? 0) << 24) >>> 0) + ((d[i + 1] ?? 0) << 16) + ((d[i + 2] ?? 0) << 8) + (d[i + 3] ?? 0);

function imagem(tipo: TipoDeImagemPublica, largura: number, altura: number): ImagemPublica | null {
  if (!(largura > 0 && altura > 0)) return null;
  return { tipo, extensao: EXTENSAO_DA_IMAGEM_PUBLICA[tipo], largura, altura };
}

function png(d: Uint8Array): ImagemPublica | null {
  // assinatura (8) + o primeiro bloco, que precisa ser o IHDR: tamanho (4), nome (4), largura e altura (4 + 4)
  if (d.length < 24 || ascii(d, 12, 16) !== 'IHDR') return null;
  return imagem('image/png', be32(d, 16), be32(d, 20));
}

function gif(d: Uint8Array): ImagemPublica | null {
  if (d.length < 10) return null;
  return imagem('image/gif', le16(d, 6), le16(d, 8));
}

function webp(d: Uint8Array): ImagemPublica | null {
  const bloco = ascii(d, 12, 16);
  if (bloco === 'VP8 ') {
    // quadro-chave: 3 bytes de cabeçalho, o código 9d 01 2a e as dimensões (14 bits cada)
    if (d.length < 30 || !comeca(d, [0x9d, 0x01, 0x2a], 23)) return null;
    return imagem('image/webp', le16(d, 26) & 0x3fff, le16(d, 28) & 0x3fff);
  }
  if (bloco === 'VP8L') {
    if (d.length < 25 || d[20] !== 0x2f) return null;
    const [b0, b1, b2, b3] = [d[21] ?? 0, d[22] ?? 0, d[23] ?? 0, d[24] ?? 0];
    return imagem(
      'image/webp',
      1 + (((b1 & 0x3f) << 8) | b0),
      1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
    );
  }
  if (bloco === 'VP8X') {
    if (d.length < 30) return null;
    return imagem('image/webp', 1 + le24(d, 24), 1 + le24(d, 27));
  }
  return null;
}

// Os SOF (início de quadro) que trazem as dimensões: C0–CF menos DHT (C4), JPG (C8) e DAC (CC)
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function jpeg(d: Uint8Array): ImagemPublica | null {
  let i = 2;
  while (i + 3 < d.length) {
    if (d[i] !== 0xff) return null;
    const marca = d[i + 1] ?? 0;
    // bytes de enchimento
    if (marca === 0xff) {
      i += 1;
      continue;
    }
    // marcas sem tamanho: RSTn, SOI, TEM
    if ((marca >= 0xd0 && marca <= 0xd8) || marca === 0x01) {
      i += 2;
      continue;
    }
    // o fim da imagem ou o começo dos dados sem ter passado por um SOF: não é uma imagem que se mostre
    if (marca === 0xd9 || marca === 0xda) return null;
    const tamanho = be16(d, i + 2);
    if (tamanho < 2) return null;
    if (SOF.has(marca)) {
      if (i + 9 > d.length) return null;
      return imagem('image/jpeg', be16(d, i + 7), be16(d, i + 5));
    }
    i += 2 + tamanho;
  }
  return null;
}

/** O tipo e as dimensões da imagem pelos primeiros bytes, ou nulo (não é uma das quatro, ou está cortada). */
export function tipoDeImagemPublica(dados: Uint8Array): ImagemPublica | null {
  if (comeca(dados, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return png(dados);
  if (comeca(dados, [0xff, 0xd8, 0xff])) return jpeg(dados);
  if (dados.length >= 6 && (ascii(dados, 0, 6) === 'GIF87a' || ascii(dados, 0, 6) === 'GIF89a')) return gif(dados);
  if (dados.length >= 16 && ascii(dados, 0, 4) === 'RIFF' && ascii(dados, 8, 12) === 'WEBP') return webp(dados);
  return null;
}

/**
 * O JPEG sem os segmentos APP1 (Exif, com a posição do GPS e o aparelho, e o
 * XMP) antes de ir para o balde público: a foto tirada no consultório
 * diz onde ele fica e quando foi tirada. O resto do arquivo vai como veio (a
 * orientação do Exif se perde junto: a arte exportada já vem de pé), até o
 * fim da imagem (EOI): o que vem depois dele (outra imagem anexada, como a do
 * MPF, com o Exif dela, ou qualquer coisa colada no fim) não vai. Outro tipo
 * volta como veio. O JPEG que não se lê até o fim (um segmento malformado, o
 * arquivo cortado) dá nulo: quem chama recusa, porque o APP1 iria junto.
 */
export function tirarExifDoJpeg(dados: Uint8Array): Uint8Array | null {
  if (!comeca(dados, [0xff, 0xd8, 0xff])) return dados;
  const partes: Uint8Array[] = [dados.subarray(0, 2)];
  let i = 2;
  for (;;) {
    if (i + 1 >= dados.length || dados[i] !== 0xff) return null;
    // os FF de enchimento antes do marcador
    if (dados[i + 1] === 0xff) {
      i += 1;
      continue;
    }
    const marca = dados[i + 1] ?? 0;
    if (marca === 0xd9) {
      partes.push(dados.subarray(i, i + 2));
      return juntar(partes);
    }
    if ((marca >= 0xd0 && marca <= 0xd8) || marca === 0x01) {
      partes.push(dados.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 3 >= dados.length) return null;
    const tamanho = be16(dados, i + 2);
    if (tamanho < 2 || i + 2 + tamanho > dados.length) return null;
    if (marca !== 0xe1) partes.push(dados.subarray(i, i + 2 + tamanho));
    i += 2 + tamanho;
    if (marca === 0xda) {
      // os dados da imagem vão como vieram, até o próximo marcador (FF seguido de 00 ou de um RSTn é dado)
      const inicio = i;
      while (i + 1 < dados.length) {
        const proximo = dados[i + 1] ?? 0;
        if (dados[i] === 0xff && proximo !== 0x00 && !(proximo >= 0xd0 && proximo <= 0xd7)) break;
        i += 1;
      }
      partes.push(dados.subarray(inicio, i));
    }
  }
}

// Os blocos do PNG que desenham a imagem (os críticos, a transparência, a cor, a densidade e a animação
// do APNG). O resto sai: o eXIf (o Exif, com o GPS), o tEXt, o zTXt e o iTXt (o XMP, o autor, o aparelho),
// o tIME e qualquer bloco que o servidor não conheça
const BLOCOS_DO_PNG = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'cHRM',
  'gAMA',
  'iCCP',
  'sBIT',
  'sRGB',
  'cICP',
  'mDCV',
  'cLLI',
  'bKGD',
  'hIST',
  'pHYs',
  'sPLT',
  'acTL',
  'fcTL',
  'fdAT',
]);

/**
 * O PNG só com os blocos de imagem (BLOCOS_DO_PNG), até o IEND: o que vem
 * depois dele não vai. Bloco que não cabe no arquivo, ou o arquivo sem o
 * IEND, é PNG que não se lê até o fim: nulo (quem chama recusa, como no
 * JPEG). A CRC de cada bloco vai como veio.
 */
function tirarMetadadosDoPng(dados: Uint8Array): Uint8Array | null {
  const partes: Uint8Array[] = [dados.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= dados.length) {
    const tamanho = be32(dados, i);
    const nome = ascii(dados, i + 4, i + 8);
    const fim = i + 12 + tamanho;
    if (!/^[A-Za-z]{4}$/.test(nome) || fim > dados.length) return null;
    if (BLOCOS_DO_PNG.has(nome)) partes.push(dados.subarray(i, fim));
    if (nome === 'IEND') return juntar(partes);
    i = fim;
  }
  return null;
}

// Os blocos do WebP que desenham a imagem. O EXIF e o XMP saem (e as marcas deles no VP8X)
const BLOCOS_DO_WEBP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

/**
 * O WebP (RIFF) só com os blocos de imagem (BLOCOS_DO_WEBP), sem o EXIF, o
 * XMP e o que o servidor não conheça; no VP8X, as marcas do Exif (0x08) e
 * do XMP (0x04) se apagam, e o tamanho do RIFF é refeito. O que vem depois
 * do RIFF não vai. Bloco que não cabe: nulo.
 */
function tirarMetadadosDoWebp(dados: Uint8Array): Uint8Array | null {
  const fimDoRiff =
    8 + ((dados[4] ?? 0) | ((dados[5] ?? 0) << 8) | ((dados[6] ?? 0) << 16)) + (dados[7] ?? 0) * 2 ** 24;
  if (fimDoRiff > dados.length) return null;
  const partes: Uint8Array[] = [];
  let i = 12;
  while (i < fimDoRiff) {
    if (i + 8 > fimDoRiff) return null;
    const nome = ascii(dados, i, i + 4);
    const tamanho =
      (dados[i + 4] ?? 0) + ((dados[i + 5] ?? 0) << 8) + ((dados[i + 6] ?? 0) << 16) + (dados[i + 7] ?? 0) * 2 ** 24;
    if (i + 8 + tamanho > fimDoRiff) return null;
    // o bloco de tamanho ímpar leva um byte de enchimento (o último bloco pode vir sem ele)
    const fim = Math.min(i + 8 + tamanho + (tamanho % 2), fimDoRiff);
    if (BLOCOS_DO_WEBP.has(nome)) {
      const bloco = dados.slice(i, fim);
      if (nome === 'VP8X' && bloco.length > 8) bloco[8] = (bloco[8] ?? 0) & ~0x0c;
      partes.push(bloco);
    }
    i = fim;
  }
  const corpo = juntar(partes);
  const total = 4 + corpo.length;
  const cabecalho = new Uint8Array([
    0x52,
    0x49,
    0x46,
    0x46,
    total & 0xff,
    (total >>> 8) & 0xff,
    (total >>> 16) & 0xff,
    (total >>> 24) & 0xff,
    0x57,
    0x45,
    0x42,
    0x50,
  ]);
  return juntar([cabecalho, corpo]);
}

/**
 * A imagem sem os metadados, nos três formatos da foto: o JPEG sem o APP1
 * (tirarExifDoJpeg), o PNG sem o eXIf e os blocos de texto, o WebP sem o
 * EXIF e o XMP. Limpar só o JPEG deixaria o PNG ou o WebP enviado direto
 * pela API levar a posição do GPS para o balde público. Nulo é a imagem que
 * não se lê até o fim: quem chama recusa. Outro tipo volta como veio.
 */
export function tirarMetadados(dados: Uint8Array): Uint8Array | null {
  if (comeca(dados, [0xff, 0xd8, 0xff])) return tirarExifDoJpeg(dados);
  if (comeca(dados, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return tirarMetadadosDoPng(dados);
  if (dados.length >= 12 && ascii(dados, 0, 4) === 'RIFF' && ascii(dados, 8, 12) === 'WEBP') {
    return tirarMetadadosDoWebp(dados);
  }
  return dados;
}

function juntar(partes: Uint8Array[]): Uint8Array {
  const total = partes.reduce((n, p) => n + p.length, 0);
  const saida = new Uint8Array(total);
  let posicao = 0;
  for (const parte of partes) {
    saida.set(parte, posicao);
    posicao += parte.length;
  }
  return saida;
}
