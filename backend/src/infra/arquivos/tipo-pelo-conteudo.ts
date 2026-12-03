/**
 * O tipo do arquivo pelos primeiros bytes, não pelo nome nem pelo que o
 * navegador declarou (um .pdf pode ser qualquer coisa). Só os tipos que a
 * anexo do paciente aceita: foto (JPEG, PNG, WebP, HEIC) e PDF.
 */
export type TipoDeArquivo = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | 'application/pdf';

export const EXTENSAO: Record<TipoDeArquivo, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'application/pdf': 'pdf',
};

// "ftyp" + marca: as do HEIF/HEIC que os celulares gravam
const MARCAS_HEIC = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);

export function comeca(dados: Uint8Array, bytes: number[], deslocamento = 0): boolean {
  if (dados.length < deslocamento + bytes.length) return false;
  return bytes.every((b, i) => dados[deslocamento + i] === b);
}

function ascii(dados: Uint8Array, inicio: number, fim: number): string {
  return String.fromCharCode(...dados.subarray(inicio, fim));
}

export function tipoPeloConteudo(dados: Uint8Array): TipoDeArquivo | undefined {
  if (comeca(dados, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (comeca(dados, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (dados.length >= 12 && ascii(dados, 0, 4) === 'RIFF' && ascii(dados, 8, 12) === 'WEBP') return 'image/webp';
  if (comeca(dados, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  if (dados.length >= 12 && ascii(dados, 4, 8) === 'ftyp' && MARCAS_HEIC.has(ascii(dados, 8, 12))) return 'image/heic';
  return undefined;
}

/**
 * Áudio gravado no navegador, também pelos primeiros bytes: WebM (Chrome,
 * Edge, Android), MP4/M4A (Safari) e Ogg (Firefox). Separado do de anexos
 * para um não aceitar o tipo do outro.
 */
export type TipoDeAudio = 'audio/webm' | 'audio/mp4' | 'audio/ogg';

export const EXTENSAO_DE_AUDIO: Record<TipoDeAudio, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
};

// Marcas de "ftyp" de áudio em MP4: as do Safari (iso5/mp42) e as de M4A
const MARCAS_MP4 = new Set(['M4A ', 'M4B ', 'isom', 'iso2', 'iso5', 'iso6', 'mp41', 'mp42', 'dash']);

export function tipoDeAudioPeloConteudo(dados: Uint8Array): TipoDeAudio | undefined {
  // EBML (Matroska) com DocType "webm" logo no cabeçalho
  if (comeca(dados, [0x1a, 0x45, 0xdf, 0xa3]) && ascii(dados, 0, Math.min(dados.length, 64)).includes('webm')) {
    return 'audio/webm';
  }
  if (dados.length >= 12 && ascii(dados, 4, 8) === 'ftyp' && MARCAS_MP4.has(ascii(dados, 8, 12))) return 'audio/mp4';
  if (comeca(dados, [0x4f, 0x67, 0x67, 0x53])) return 'audio/ogg';
  return undefined;
}
