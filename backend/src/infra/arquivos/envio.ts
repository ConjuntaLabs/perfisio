import { HttpStatus } from '@nestjs/common';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';
import type { Armazenamento } from './armazenamento.js';
import { nomeDoDocumento } from './nomes.js';
import { tipoDeDocumentoPeloConteudo, type TipoDeDocumento } from './tipo-de-documento.js';

/** O arquivo do multipart como o multer entrega (em memória). */
export interface ArquivoEnviado {
  buffer: Buffer;
  originalname: string;
  size: number;
}

export interface RegrasDoArquivo {
  /** Tamanho máximo em bytes: exatamente este tamanho passa */
  maxBytes: number;
  /** Os tipos que o módulo aceita, conferidos pelo conteúdo */
  permitidos: readonly TipoDeDocumento[];
  /**
   * Frase no lugar da lista de aceitos, quando o conteúdo não é de nenhum
   * deles. As recusas com motivo (macro, Office antigo, DOCTYPE) ficam.
   */
  mensagemDeTipo?: string;
}

export interface ArquivoConferido {
  tipo: TipoDeDocumento;
  extensao: string;
  /** O nome para guardar e baixar: limpo e terminando na extensão do tipo */
  nome: string;
}

/**
 * A conferência do envio, antes de abrir transação: arquivo presente, dentro
 * do tamanho e de um tipo aceito pelo conteúdo. Erros de campo `arquivo`.
 */
export function conferirArquivo(arquivo: ArquivoEnviado | undefined, regras: RegrasDoArquivo): ArquivoConferido {
  if (!arquivo || arquivo.size === 0) {
    throw new ErroDeNegocio('ARQUIVO_OBRIGATORIO', 'Escolha o arquivo.', HttpStatus.UNPROCESSABLE_ENTITY, 'arquivo');
  }
  if (arquivo.size > regras.maxBytes) {
    throw new ErroDeNegocio(
      'ARQUIVO_GRANDE_DEMAIS',
      `O arquivo passa de ${tamanhoLegivel(regras.maxBytes)}.`,
      HttpStatus.PAYLOAD_TOO_LARGE,
      'arquivo',
    );
  }
  const conferido = tipoDeDocumentoPeloConteudo(arquivo.buffer, regras.permitidos);
  if ('recusa' in conferido) {
    throw new ErroDeNegocio(
      'TIPO_DE_ARQUIVO_INVALIDO',
      conferido.foraDaLista && regras.mensagemDeTipo ? regras.mensagemDeTipo : conferido.recusa,
      HttpStatus.UNPROCESSABLE_ENTITY,
      'arquivo',
    );
  }
  return { ...conferido, nome: nomeDoDocumento(arquivo.originalname, conferido.extensao) };
}

/**
 * Guarda o objeto e grava a linha que aponta para ele. Se a gravação falhar
 * (conflito, regra do banco, queda), o objeto sai do balde e o erro segue:
 * arquivo sem linha não fica órfão.
 */
export async function guardarComLinha<T>(
  armazenamento: Armazenamento,
  chave: string,
  dados: Uint8Array,
  tipo: string,
  gravar: () => Promise<T>,
): Promise<T> {
  await armazenamento.guardar(chave, dados, tipo);
  try {
    return await gravar();
  } catch (erro) {
    await armazenamento.apagar(chave).catch(() => undefined);
    throw erro;
  }
}

function tamanhoLegivel(bytes: number): string {
  const numero = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  if (bytes >= 1024 * 1024) return `${numero(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${numero(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}
