import { HttpStatus } from '@nestjs/common';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';
import { tipoDeImagemPublica, tirarMetadados, type TipoDeImagemPublica } from './tipo-de-imagem-publica.js';

// A imagem que chega no corpo JSON, em base64 (`{dados, mime, nome?}`, como
// o front de hoje manda: a foto do perfil, o logo da clínica, a galeria).
// O tipo sai do conteúdo; o `mime` declarado é ignorado. Só JPEG, PNG e
// WebP (o GIF fica de fora, como hoje), até o tamanho da rota, sem os
// metadados (o Exif com a posição do GPS) antes de ir ao balde público.

/** As imagens das fotos e do logo: as três que a tela converte, nunca o GIF */
export type TipoDaFoto = Exclude<TipoDeImagemPublica, 'image/gif'>;
const TIPOS_DA_FOTO = new Set<TipoDeImagemPublica>(['image/jpeg', 'image/png', 'image/webp']);

/** A foto, o logo e a galeria: até 4 MB depois de decodificados (= antigo) */
export const TAMANHO_MAXIMO_DA_FOTO = 4 * 1024 * 1024;

/**
 * O limite do corpo das rotas que recebem a imagem em base64 (docs/desenho.md,
 * 0.1): 4 MB viram cerca de 5,4 MB em base64, mais o resto do JSON. Aplicado
 * antes do parser geral de 1 MB (src/configurar-app.ts).
 */
export const LIMITE_DO_CORPO_COM_FOTO = '6mb';

export interface ImagemConferida {
  /** Os bytes que vão ao balde: sem os metadados */
  dados: Uint8Array;
  tipo: TipoDaFoto;
  largura: number;
  altura: number;
}

// base64 comum, com o "=" do fim; o prefixo data: da tela é aceito e sai
const DATA_URL = /^data:[^,]{0,100};base64,/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function recusa(codigo: string, frase: string, status = HttpStatus.UNPROCESSABLE_ENTITY): ErroDeNegocio {
  return new ErroDeNegocio(codigo, frase, status, 'dados');
}

/**
 * Decodifica e confere a imagem, antes de abrir transação: presente, dentro
 * do tamanho, JPEG, PNG ou WebP pelo conteúdo e legível até o fim (a que não
 * se lê levaria os metadados junto). Erros de campo `dados`.
 */
export function conferirImagemEmBase64(
  base64: string | undefined,
  maxBytes: number = TAMANHO_MAXIMO_DA_FOTO,
): ImagemConferida {
  const limpo = (base64 ?? '').replace(DATA_URL, '').replace(/\s+/g, '');
  if (!limpo) throw recusa('ARQUIVO_OBRIGATORIO', 'Escolha a imagem.');
  // O tamanho antes de decodificar: 4 caracteres de base64 são 3 bytes
  if (Math.floor((limpo.length * 3) / 4) - (limpo.endsWith('==') ? 2 : limpo.endsWith('=') ? 1 : 0) > maxBytes) {
    throw recusa('ARQUIVO_GRANDE_DEMAIS', 'A imagem passa de 4 MB.', HttpStatus.PAYLOAD_TOO_LARGE);
  }
  if (!BASE64.test(limpo) || limpo.length % 4 === 1) {
    throw recusa('TIPO_DE_ARQUIVO_INVALIDO', 'Não consegui ler esta imagem. Envie um JPG, PNG ou WebP.');
  }
  const bytes = new Uint8Array(Buffer.from(limpo, 'base64'));
  if (bytes.length === 0) throw recusa('ARQUIVO_OBRIGATORIO', 'Escolha a imagem.');
  const imagem = tipoDeImagemPublica(bytes);
  if (!imagem || !TIPOS_DA_FOTO.has(imagem.tipo)) {
    throw recusa('TIPO_DE_ARQUIVO_INVALIDO', 'Envie uma imagem JPG, PNG ou WebP.');
  }
  const dados = tirarMetadados(bytes);
  if (!dados) {
    throw recusa('IMAGEM_ILEGIVEL', 'Não consegui ler esta imagem até o fim. Exporte-a de novo e envie outra vez.');
  }
  return { dados, tipo: imagem.tipo as TipoDaFoto, largura: imagem.largura, altura: imagem.altura };
}

/**
 * Grava a imagem nova no balde público dentro de uma transação aberta aqui
 * (a rota é @SemTransacao): `gravar` trava a linha, confere o dono e chama
 * `guardar` (o objeto vai ao balde) antes de gravar a chave na linha. Se
 * qualquer coisa falhar depois do envio, inclusive o commit, o objeto novo
 * sai do balde: imagem sem linha não fica órfã. A anterior, quem grava põe
 * na fila de remoção (sai depois do commit).
 */
export async function transacaoComImagemNova<T>(
  banco: { transacao<R>(fn: () => Promise<R>): Promise<R> },
  publico: {
    guardar(chave: string, dados: Uint8Array, tipo: string): Promise<void>;
    apagar(chave: string): Promise<void>;
  },
  chave: string,
  imagem: ImagemConferida,
  gravar: (guardar: () => Promise<void>) => Promise<T>,
): Promise<T> {
  let guardado = false;
  const guardar = async () => {
    await publico.guardar(chave, imagem.dados, imagem.tipo);
    guardado = true;
  };
  try {
    return await banco.transacao(() => gravar(guardar));
  } catch (erro) {
    if (guardado) await publico.apagar(chave).catch(() => undefined);
    throw erro;
  }
}
