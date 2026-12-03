// Imagens montadas aqui, byte a byte (nenhum binário no repositório): só os
// cabeçalhos que o servidor lê (tipo e dimensões) e um miolo qualquer. Cada
// chamada com `marca` diferente dá bytes diferentes (o mesmo id com outro
// arquivo, nos testes de repetição).

const u16be = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const u32be = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const u16le = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const u24le = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff];

export function png(largura = 1080, altura = 1350, marca = 'a'): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([...u32be(13), 0x49, 0x48, 0x44, 0x52, ...u32be(largura), ...u32be(altura), 8, 2, 0, 0, 0, 1, 2, 3, 4]),
    // o miolo num bloco IDAT (um PNG que se lê bloco a bloco até o IEND, como a limpeza da foto exige)
    Buffer.from([...u32be(`miolo-${marca}`.length), 0x49, 0x44, 0x41, 0x54]),
    Buffer.from(`miolo-${marca}`),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from([...u32be(0), 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
  ]);
}

/** O segmento APP1 com o Exif (a posição do GPS, que não pode ir ao balde público) */
export const EXIF_COM_GPS = 'Exif\0\0GPSLatitude=-31.7654;GPSLongitude=-52.3376';

export function jpeg(largura = 1200, altura = 800, opcoes: { exif?: boolean; marca?: string } = {}): Buffer {
  const app1 = Buffer.from(EXIF_COM_GPS, 'latin1');
  const partes = [
    Buffer.from([0xff, 0xd8]),
    // APP0 (JFIF)
    Buffer.from([0xff, 0xe0, ...u16be(16), 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...(opcoes.exif === false ? [] : [Buffer.from([0xff, 0xe1, ...u16be(app1.length + 2)]), app1]),
    // SOF0: precisão, altura, largura, componentes
    Buffer.from([0xff, 0xc0, ...u16be(11), 8, ...u16be(altura), ...u16be(largura), 1, 1, 0x11, 0]),
    // SOS e os dados
    Buffer.from([0xff, 0xda, ...u16be(8), 1, 1, 0, 0, 0x3f, 0]),
    Buffer.from(`dados-${opcoes.marca ?? 'a'}`),
    Buffer.from([0xff, 0xd9]),
  ];
  return Buffer.concat(partes);
}

export function gif(largura = 480, altura = 480, resto = ''): Buffer {
  return Buffer.concat([
    Buffer.from('GIF89a'),
    Buffer.from([...u16le(largura), ...u16le(altura), 0, 0, 0]),
    Buffer.from(`;${resto}`),
  ]);
}

/** WebP estendido (VP8X): a tela tem a largura e a altura menos um, em 24 bits */
export function webp(largura = 1080, altura = 1080): Buffer {
  const vp8x = Buffer.from([
    0x56,
    0x50,
    0x38,
    0x58,
    10,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...u24le(largura - 1),
    ...u24le(altura - 1),
  ]);
  const corpo = Buffer.concat([Buffer.from('WEBP'), vp8x]);
  return Buffer.concat([Buffer.from('RIFF'), Buffer.from([...u24le(corpo.length), 0]), corpo]);
}

/** WebP sem perdas (VP8L): 14 bits de largura-1 e de altura-1 depois da assinatura 0x2f */
export function webpSemPerdas(largura: number, altura: number): Buffer {
  const w = largura - 1;
  const h = altura - 1;
  const bits = [w & 0xff, ((w >> 8) & 0x3f) | ((h & 0x03) << 6), (h >> 2) & 0xff, (h >> 10) & 0x0f];
  const vp8l = Buffer.from([0x56, 0x50, 0x38, 0x4c, 5, 0, 0, 0, 0x2f, ...bits]);
  const corpo = Buffer.concat([Buffer.from('WEBP'), vp8l]);
  return Buffer.concat([Buffer.from('RIFF'), Buffer.from([...u24le(corpo.length), 0]), corpo]);
}

export const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
export const HTML = Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>');
export const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(16)]);
export const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');

/** Um bloco do PNG (tamanho, nome, dados e uma CRC qualquer: o servidor não confere a CRC) */
export function blocoPng(nome: string, dados: Buffer | string): Buffer {
  const corpo = Buffer.from(dados);
  return Buffer.concat([
    Buffer.from(u32be(corpo.length)),
    Buffer.from(nome, 'latin1'),
    corpo,
    Buffer.from([9, 9, 9, 9]),
  ]);
}

/**
 * PNG com os metadados que o celular e os editores gravam: o eXIf (o Exif,
 * com o GPS), o iTXt (o XMP), o tEXt, o zTXt, o tIME e um bloco privado,
 * entre o IHDR e o IEND, e um texto colado depois do fim.
 */
export function pngComMetadados(largura = 800, altura = 600): Buffer {
  const base = png(largura, altura);
  const fimDoIhdr = 8 + 25;
  return Buffer.concat([
    base.subarray(0, fimDoIhdr),
    blocoPng('eXIf', `MM\0*${EXIF_COM_GPS}`),
    blocoPng('iTXt', 'XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta>GPSLatitude=-31.7</x:xmpmeta>'),
    blocoPng('tEXt', 'Author\0Dra. Fulana'),
    blocoPng('zTXt', 'Comment\0\0xyz'),
    blocoPng('tIME', Buffer.from([0x07, 0xea, 10, 28, 12, 0, 0])),
    blocoPng('prVt', 'GPSLatitude=-31.7 (bloco privado)'),
    blocoPng('pHYs', Buffer.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1])),
    base.subarray(fimDoIhdr),
    Buffer.from('GPSLatitude depois do fim'),
  ]);
}

/** Um bloco do WebP (RIFF): nome, tamanho em 32 bits e os dados, com o byte de enchimento no tamanho ímpar */
export function blocoWebp(nome: string, dados: Buffer | string): Buffer {
  const corpo = Buffer.from(dados);
  const tamanho = Buffer.alloc(4);
  tamanho.writeUInt32LE(corpo.length);
  return Buffer.concat([
    Buffer.from(nome, 'latin1'),
    tamanho,
    corpo,
    corpo.length % 2 ? Buffer.from([0]) : Buffer.alloc(0),
  ]);
}

/** WebP estendido com o EXIF (o GPS) e o XMP, com as duas marcas no VP8X, e um bloco que o servidor não conhece */
export function webpComMetadados(largura = 800, altura = 600): Buffer {
  const vp8x = blocoWebp('VP8X', Buffer.from([0x0c, 0, 0, 0, ...u24le(largura - 1), ...u24le(altura - 1)]));
  const corpo = Buffer.concat([
    Buffer.from('WEBP'),
    vp8x,
    blocoWebp('VP8L', Buffer.from([0x2f, 0, 0, 0, 0])),
    blocoWebp('EXIF', `MM\0*${EXIF_COM_GPS}`),
    blocoWebp('XMP ', '<x:xmpmeta>GPSLatitude=-31.7</x:xmpmeta>'),
    blocoWebp('ABCD', 'GPSLatitude=-31.7 (bloco desconhecido)'),
  ]);
  const tamanho = Buffer.alloc(4);
  tamanho.writeUInt32LE(corpo.length);
  return Buffer.concat([Buffer.from('RIFF'), tamanho, corpo, Buffer.from('GPSLatitude depois do fim')]);
}
