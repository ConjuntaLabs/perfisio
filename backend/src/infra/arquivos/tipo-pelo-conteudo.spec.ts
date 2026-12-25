import { tipoDeAudioPeloConteudo, tipoPeloConteudo } from './tipo-pelo-conteudo.js';

const bytes = (...valores: number[]) => new Uint8Array(valores);
const texto = (s: string) => new TextEncoder().encode(s);

describe('tipo do arquivo pelo conteúdo', () => {
  it('reconhece os tipos aceitos pelos primeiros bytes', () => {
    expect(tipoPeloConteudo(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0))).toBe('image/jpeg');
    expect(tipoPeloConteudo(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe('image/png');
    expect(tipoPeloConteudo(texto('RIFF\x00\x00\x00\x00WEBPVP8 '))).toBe('image/webp');
    expect(tipoPeloConteudo(texto('%PDF-1.4\n'))).toBe('application/pdf');
    expect(tipoPeloConteudo(texto('\x00\x00\x00\x18ftypheic\x00\x00'))).toBe('image/heic');
    expect(tipoPeloConteudo(texto('\x00\x00\x00\x18ftypmif1\x00\x00'))).toBe('image/heic');
  });

  it('recusa o resto, inclusive o que só tem o nome certo', () => {
    expect(tipoPeloConteudo(texto('<html><script>'))).toBeUndefined();
    expect(tipoPeloConteudo(texto('MZ\x90\x00'))).toBeUndefined(); // executável
    expect(tipoPeloConteudo(texto('PK\x03\x04'))).toBeUndefined(); // zip / docx
    expect(tipoPeloConteudo(texto('RIFF\x00\x00\x00\x00WAVE'))).toBeUndefined(); // áudio, não WebP
    expect(tipoPeloConteudo(texto('\x00\x00\x00\x18ftypmp42\x00\x00'))).toBeUndefined(); // vídeo MP4
    expect(tipoPeloConteudo(bytes(0xff, 0xd8))).toBeUndefined(); // curto demais
    expect(tipoPeloConteudo(bytes())).toBeUndefined();
  });
});

describe('tipo de áudio pelo conteúdo', () => {
  const bytes = (...partes: (number[] | string)[]) =>
    new Uint8Array(partes.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));

  it('reconhece WebM, MP4 do Safari e Ogg', () => {
    expect(
      tipoDeAudioPeloConteudo(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01], 'B\x82\x84webm')),
    ).toBe('audio/webm');
    expect(tipoDeAudioPeloConteudo(bytes([0, 0, 0, 0x20], 'ftypiso5', [0, 0, 2, 0]))).toBe('audio/mp4');
    expect(tipoDeAudioPeloConteudo(bytes([0, 0, 0, 0x20], 'ftypM4A ', [0, 0, 0, 0]))).toBe('audio/mp4');
    expect(tipoDeAudioPeloConteudo(bytes('OggS', [0, 2, 0, 0]))).toBe('audio/ogg');
  });

  it('recusa PDF, imagem, Matroska que não é WebM e foto HEIC', () => {
    expect(tipoDeAudioPeloConteudo(bytes('%PDF-1.7'))).toBeUndefined();
    expect(tipoDeAudioPeloConteudo(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBeUndefined();
    expect(tipoDeAudioPeloConteudo(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86], 'matroska'))).toBeUndefined();
    expect(tipoDeAudioPeloConteudo(bytes([0, 0, 0, 0x18], 'ftypheic', [0, 0, 0, 0]))).toBeUndefined();
    expect(tipoPeloConteudo(bytes('OggS', [0, 2, 0, 0]))).toBeUndefined();
  });
});
