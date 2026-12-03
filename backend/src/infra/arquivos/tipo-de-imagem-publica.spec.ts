import {
  gif,
  HEIC,
  HTML,
  jpeg,
  PDF,
  png,
  SVG,
  webp,
  webpSemPerdas,
  EXIF_COM_GPS,
  blocoPng,
  pngComMetadados,
  webpComMetadados,
} from '../../../test/apoio/imagens.js';
import { tipoDeImagemPublica, tirarExifDoJpeg, tirarMetadados } from './tipo-de-imagem-publica.js';

// O que vai para o balde público é lido por qualquer um, no domínio do CDN:
// só as quatro imagens que todo navegador abre, pelo conteúdo, nunca pelo
// nome. SVG e HTML ali seriam script; HEIC não abre na maioria dos
// navegadores; PDF não é imagem.

describe('tipoDeImagemPublica', () => {
  it('PNG, JPEG, WebP (com perdas estendido e sem perdas) e GIF, com as dimensões dos cabeçalhos', () => {
    expect(tipoDeImagemPublica(png(1080, 1350))).toEqual({
      tipo: 'image/png',
      extensao: 'png',
      largura: 1080,
      altura: 1350,
    });
    expect(tipoDeImagemPublica(jpeg(1200, 800))).toEqual({
      tipo: 'image/jpeg',
      extensao: 'jpg',
      largura: 1200,
      altura: 800,
    });
    expect(tipoDeImagemPublica(webp(1080, 1920))).toEqual({
      tipo: 'image/webp',
      extensao: 'webp',
      largura: 1080,
      altura: 1920,
    });
    expect(tipoDeImagemPublica(webpSemPerdas(640, 481))).toEqual({
      tipo: 'image/webp',
      extensao: 'webp',
      largura: 640,
      altura: 481,
    });
    expect(tipoDeImagemPublica(gif(300, 200))).toEqual({
      tipo: 'image/gif',
      extensao: 'gif',
      largura: 300,
      altura: 200,
    });
  });

  it('SVG, HTML com nome de imagem, HEIC e PDF ficam de fora', () => {
    for (const dados of [SVG, HTML, HEIC, PDF, Buffer.from('')]) expect(tipoDeImagemPublica(dados)).toBeNull();
  });

  it('o poliglota: GIF com HTML no fim continua image/gif (é servido como imagem, nunca como página)', () => {
    expect(tipoDeImagemPublica(gif(10, 10, '<script>alert(1)</script>'))?.tipo).toBe('image/gif');
  });

  it('cabeçalho cortado ou disfarçado não passa: PNG sem IHDR, JPEG sem o quadro (SOF), dimensão zero', () => {
    expect(tipoDeImagemPublica(png().subarray(0, 20))).toBeNull();
    const semIhdr = png();
    semIhdr.write('XXXX', 12, 'latin1');
    expect(tipoDeImagemPublica(semIhdr)).toBeNull();
    expect(tipoDeImagemPublica(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0]))).toBeNull();
    expect(tipoDeImagemPublica(png(0, 10))).toBeNull();
    expect(
      tipoDeImagemPublica(Buffer.concat([Buffer.from('RIFF0000WEBP'), Buffer.from('VP8 xxxxxxxxxxxxxxxx')])),
    ).toBeNull();
  });
});

describe('tirarExifDoJpeg', () => {
  it('o JPEG sai sem o APP1 (o GPS da foto) e continua uma imagem com as mesmas dimensões', () => {
    const original = jpeg(1200, 800);
    expect(original.includes(Buffer.from('GPSLatitude'))).toBe(true);
    const limpo = Buffer.from(tirarExifDoJpeg(original) as Uint8Array);
    expect(limpo.includes(Buffer.from('GPSLatitude'))).toBe(false);
    expect(limpo.length).toBe(original.length - (EXIF_COM_GPS.length + 4));
    expect(tipoDeImagemPublica(limpo)).toMatchObject({ tipo: 'image/jpeg', largura: 1200, altura: 800 });
    // o que vem depois do começo dos dados vai inteiro
    expect(limpo.subarray(-8)).toEqual(original.subarray(-8));
  });

  it('o que não é JPEG, e o JPEG sem Exif, voltam como vieram', () => {
    const p = png();
    expect(tirarExifDoJpeg(p)).toBe(p);
    expect(Buffer.from(tirarExifDoJpeg(jpeg(10, 10, { exif: false })) as Uint8Array)).toEqual(
      jpeg(10, 10, { exif: false }),
    );
  });

  it('o JPEG que não se lê até o fim (cortado antes dos dados, segmento malformado, sem o fim) dá nulo: o APP1 não passa', () => {
    const original = jpeg(1200, 800);
    const dados = original.indexOf(Buffer.from([0xff, 0xda]));
    // cortado no meio do quadro (SOF): o tipo ainda é JPEG, mas o APP1 iria inteiro
    const cortado = original.subarray(0, dados - 4);
    expect(cortado.includes(Buffer.from('GPSLatitude'))).toBe(true);
    expect(tirarExifDoJpeg(cortado)).toBeNull();
    // um segmento depois do APP1 com o tamanho além do arquivo
    const malformado = Buffer.from(original);
    malformado.writeUInt16BE(0xfff0, dados + 2);
    expect(tirarExifDoJpeg(malformado)).toBeNull();
    // os dados da imagem sem o fim (EOI)
    expect(tirarExifDoJpeg(original.subarray(0, original.length - 2))).toBeNull();
  });

  it('o que vem depois do fim (a imagem anexada do MPF, com o Exif dela, ou um HTML colado) não vai', () => {
    const anexada = jpeg(400, 300);
    const original = Buffer.concat([jpeg(1200, 800, { exif: false }), anexada, Buffer.from('<script>x</script>')]);
    const limpo = Buffer.from(tirarExifDoJpeg(original) as Uint8Array);
    expect(limpo).toEqual(jpeg(1200, 800, { exif: false }));
    expect(limpo.includes(Buffer.from('GPSLatitude'))).toBe(false);
    // o FF seguido de 00 e os marcadores de reinício (RSTn) são dados da imagem
    const comRst = Buffer.concat([
      original.subarray(0, original.indexOf(Buffer.from('dados-a'))),
      Buffer.from([0x11, 0xff, 0x00, 0x22, 0xff, 0xd0, 0x33]),
      Buffer.from([0xff, 0xd9]),
    ]);
    expect(Buffer.from(tirarExifDoJpeg(comRst) as Uint8Array)).toEqual(comRst);
  });
});

// Limpar só o JPEG deixaria o PNG (eXIf, iTXt com o XMP) e o WebP (EXIF,
// XMP) enviados direto pela API irem ao balde público com a posição do GPS
describe('tirarMetadados (a foto do perfil, nos três formatos)', () => {
  const nomesDoPng = (d: Uint8Array) => {
    const nomes: string[] = [];
    for (let i = 8; i + 8 <= d.length;) {
      const tamanho = Buffer.from(d).readUInt32BE(i);
      nomes.push(Buffer.from(d.subarray(i + 4, i + 8)).toString('latin1'));
      i += 12 + tamanho;
    }
    return nomes;
  };

  it('o PNG sai só com os blocos da imagem: sem o eXIf, os textos, o tIME, o bloco privado e o que vem depois do IEND', () => {
    const original = pngComMetadados(800, 600);
    expect(original.includes(Buffer.from('GPSLatitude'))).toBe(true);
    const limpo = tirarMetadados(original) as Uint8Array;
    expect(Buffer.from(limpo).includes(Buffer.from('GPSLatitude'))).toBe(false);
    expect(Buffer.from(limpo).includes(Buffer.from('Fulana'))).toBe(false);
    expect(nomesDoPng(limpo)).toEqual(['IHDR', 'pHYs', 'IDAT', 'IEND']);
    expect(tipoDeImagemPublica(limpo)).toMatchObject({ tipo: 'image/png', largura: 800, altura: 600 });
    // sem metadados, o PNG volta igual
    expect(Buffer.from(tirarMetadados(png(300, 200)) as Uint8Array)).toEqual(png(300, 200));
  });

  it('o PNG que não se lê bloco a bloco até o IEND dá nulo: os metadados não passam', () => {
    const original = pngComMetadados();
    // cortado antes do IEND
    expect(tirarMetadados(original.subarray(0, original.indexOf(Buffer.from('IEND')) - 4))).toBeNull();
    // um bloco com o tamanho além do arquivo
    const malformado = Buffer.from(original);
    malformado.writeUInt32BE(0x7fffffff, 8 + 25);
    expect(tirarMetadados(malformado)).toBeNull();
    // um bloco inteiro, mas com um nome que não é de quatro letras, e o IEND depois: o PNG não se lê assim
    const lixo = Buffer.concat([original.subarray(0, 33), blocoPng('01;3', 'x'), png().subarray(-12)]);
    expect(tirarMetadados(lixo)).toBeNull();
    expect(blocoPng('IEND', '').length).toBe(12);
  });

  it('o WebP sai sem o EXIF, o XMP e o bloco desconhecido, com as marcas do VP8X apagadas e o tamanho do RIFF refeito', () => {
    const original = webpComMetadados(800, 600);
    expect(original.includes(Buffer.from('GPSLatitude'))).toBe(true);
    const limpo = Buffer.from(tirarMetadados(original) as Uint8Array);
    expect(limpo.includes(Buffer.from('GPSLatitude'))).toBe(false);
    expect(limpo.includes(Buffer.from('EXIF'))).toBe(false);
    expect(limpo.includes(Buffer.from('XMP '))).toBe(false);
    expect(limpo.readUInt32LE(4)).toBe(limpo.length - 8);
    // as marcas do Exif (0x08) e do XMP (0x04) no VP8X
    expect(limpo[20]! & 0x0c).toBe(0);
    expect(tipoDeImagemPublica(limpo)).toMatchObject({ tipo: 'image/webp', largura: 800, altura: 600 });
    // sem metadados, o WebP volta igual
    expect(Buffer.from(tirarMetadados(webp(640, 480)) as Uint8Array)).toEqual(webp(640, 480));
    expect(Buffer.from(tirarMetadados(webpSemPerdas(640, 481)) as Uint8Array)).toEqual(webpSemPerdas(640, 481));
  });

  it('o WebP com um bloco além do RIFF, ou o RIFF além do arquivo, dá nulo', () => {
    const original = webpComMetadados();
    const malformado = Buffer.from(original);
    malformado.writeUInt32LE(0x7fffffff, 12 + 4);
    expect(tirarMetadados(malformado)).toBeNull();
    expect(tirarMetadados(original.subarray(0, 40))).toBeNull();
  });

  it('o JPEG passa pela limpeza do APP1; o que não é um dos três volta como veio', () => {
    const limpo = Buffer.from(tirarMetadados(jpeg(1200, 800)) as Uint8Array);
    expect(limpo.includes(Buffer.from('GPSLatitude'))).toBe(false);
    const g = gif(10, 10);
    expect(tirarMetadados(g)).toBe(g);
  });
});
