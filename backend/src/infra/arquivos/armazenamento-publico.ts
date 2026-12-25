import { AwsClient } from 'aws4fetch';
import type { Config } from '../../config/config.js';
import { listarChavesDoBalde } from './listagem-s3.js';
import { EXTENSAO_DA_IMAGEM_PUBLICA, type TipoDeImagemPublica } from './tipo-de-imagem-publica.js';

/**
 * O que mora no balde público: as imagens que o site mostra a qualquer um,
 * lidas sem assinatura atrás do CDN. No sistema antigo, elas moravam no
 * banco (bytea): a foto e a galeria do fisioterapeuta (`perfil/<fisio>/`), o
 * logo da clínica (`clinicas/<clínica>/`), as imagens dos posts
 * (`posts/<clínica>/`), da loja (`loja/<produto>/`) e dos cursos
 * (`cursos/<curso>/`). Qualquer um lê; por isso só imagem conferida pelo
 * conteúdo, com chave do servidor, e nada de dado de paciente. A parte que
 * guardar outra coisa aqui acrescenta o prefixo nesta lista.
 *
 * A defesa contra trocar um armazenamento pelo outro está nos dois lados: o
 * público só aceita estes prefixos, no formato de chave do servidor; o
 * privado (anexos de paciente, documentos) recusa todos eles.
 */
export const PREFIXOS_PUBLICOS = ['perfil/', 'clinicas/', 'posts/', 'loja/', 'cursos/'] as const;
export type PrefixoPublico = (typeof PREFIXOS_PUBLICOS)[number];

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const NOMES = PREFIXOS_PUBLICOS.map((p) => p.slice(0, -1)).join('|');
const CHAVE_PUBLICA = new RegExp(`^(${NOMES})/${UUID}/${UUID}\\.(png|jpg|webp|gif)$`);
const TIPOS = new Set<string>(Object.keys(EXTENSAO_DA_IMAGEM_PUBLICA));

/** A chave no formato do público: um dos prefixos, o dono (uuid), o id (uuid) e a extensão de imagem. */
export function chavePublicaValida(chave: string): boolean {
  return CHAVE_PUBLICA.test(chave);
}

/** Erro de programação (chave montada errado ou do armazenamento errado): falha alto, nada é gravado. */
export function exigirChavePublica(chave: string): void {
  if (!chavePublicaValida(chave)) throw new Error(`Chave fora do armazenamento público: ${JSON.stringify(chave)}`);
}

const PREFIXO_PUBLICO = new RegExp(`^(${NOMES})/${UUID}/$`);

/** A listagem do público é sempre a de um dono (`perfil/<fisio>/`, `loja/<produto>/`): nunca o balde inteiro. */
export function exigirPrefixoPublico(prefixo: string): void {
  if (!PREFIXO_PUBLICO.test(prefixo))
    throw new Error(`Prefixo fora do armazenamento público: ${JSON.stringify(prefixo)}`);
}

/** O privado não guarda o que é do público, nem chave com "..". */
export function exigirChavePrivada(chave: string): void {
  if (chave.split('/').includes('..') || PREFIXOS_PUBLICOS.some((p) => chave.startsWith(p))) {
    throw new Error(`Chave do armazenamento público no privado: ${JSON.stringify(chave)}`);
  }
}

/** A chave de uma imagem pública: o prefixo, o dono, um id novo e a extensão do tipo conferido. */
export function chavePublica(prefixo: PrefixoPublico, donoId: string, id: string, tipo: TipoDeImagemPublica): string {
  return `${prefixo}${donoId}/${id}.${EXTENSAO_DA_IMAGEM_PUBLICA[tipo]}`;
}

/**
 * O armazenamento público. A URL é fixa (o endereço do CDN mais a chave),
 * sem prazo nem assinatura: o objeto nunca muda depois de gravado (chave
 * nova a cada envio), e o cache pode durar um ano.
 */
export abstract class ArmazenamentoPublico {
  abstract guardar(chave: string, dados: Uint8Array, tipo: string): Promise<void>;
  abstract apagar(chave: string): Promise<void>;
  abstract urlPublica(chave: string): string;
  /**
   * As chaves sob um dono (`perfil/<fisio>/`, `loja/<produto>/`), com a
   * credencial da API: o leitor anônimo continua sem listar. É o que acha o
   * que nenhuma linha guarda (uma imagem trocada cuja linha já mudou).
   */
  abstract listar(prefixo: string): Promise<string[]>;
}

/**
 * Apaga tudo o que mora sob um dono (`perfil/<fisio>/`, `loja/<produto>/`),
 * para quem apaga o dono: o 404 não é erro. Uma chave fora do formato do
 * servidor não foi gravada por nós e fica. Devolve quantas saíram.
 */
export async function apagarSobPrefixo(publico: ArmazenamentoPublico, prefixo: string): Promise<number> {
  const chaves = (await publico.listar(prefixo)).filter(chavePublicaValida);
  for (const chave of chaves) await publico.apagar(chave);
  return chaves.length;
}

function conferirEntrada(chave: string, tipo: string): void {
  exigirChavePublica(chave);
  if (!TIPOS.has(tipo)) throw new Error(`Tipo que o armazenamento público não serve: ${JSON.stringify(tipo)}`);
}

/** Em cache por um ano no navegador e no CDN: a chave muda a cada envio. */
export const CACHE_DO_PUBLICO = 'public, max-age=31536000, immutable';

/**
 * O balde público num serviço S3 (SeaweedFS no desenvolvimento, o da Magalu
 * em produção), com a mesma credencial da configuração que o privado e outro
 * balde (a configuração recusa os dois iguais).
 */
export class ArmazenamentoS3Publico extends ArmazenamentoPublico {
  private readonly cliente: AwsClient;
  private readonly base: string;
  private readonly enderecoPublico: string;

  constructor(config: Config) {
    super();
    if (!config.ARQUIVOS_CHAVE_ID || !config.ARQUIVOS_CHAVE_SEGREDO) {
      throw new Error('Armazenamento público sem credencial (ARQUIVOS_CHAVE_ID / ARQUIVOS_CHAVE_SEGREDO)');
    }
    this.cliente = new AwsClient({
      accessKeyId: config.ARQUIVOS_CHAVE_ID,
      secretAccessKey: config.ARQUIVOS_CHAVE_SEGREDO,
      region: config.ARQUIVOS_REGIAO,
      service: 's3',
    });
    const endpoint = new URL(config.ARQUIVOS_ENDPOINT);
    this.base = config.ARQUIVOS_POR_CAMINHO
      ? `${endpoint.origin}/${config.ARQUIVOS_PUBLICO_BALDE}`
      : `${endpoint.protocol}//${config.ARQUIVOS_PUBLICO_BALDE}.${endpoint.host}`;
    this.enderecoPublico = config.ARQUIVOS_PUBLICO_URL.replace(/\/+$/, '');
  }

  async guardar(chave: string, dados: Uint8Array, tipo: string): Promise<void> {
    conferirEntrada(chave, tipo);
    const resposta = await this.cliente.fetch(`${this.base}/${chave}`, {
      method: 'PUT',
      body: dados as Uint8Array<ArrayBuffer>,
      headers: { 'Content-Type': tipo, 'Cache-Control': CACHE_DO_PUBLICO },
      signal: AbortSignal.timeout(30_000),
    });
    if (!resposta.ok) throw new Error(`Armazenamento público recusou a gravação (${resposta.status})`);
  }

  async apagar(chave: string): Promise<void> {
    exigirChavePublica(chave);
    const resposta = await this.cliente.fetch(`${this.base}/${chave}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(15_000),
    });
    if (!resposta.ok && resposta.status !== 404)
      throw new Error(`Armazenamento público recusou a exclusão (${resposta.status})`);
  }

  urlPublica(chave: string): string {
    exigirChavePublica(chave);
    return `${this.enderecoPublico}/${chave}`;
  }

  async listar(prefixo: string): Promise<string[]> {
    exigirPrefixoPublico(prefixo);
    return listarChavesDoBalde(this.cliente, this.base, prefixo, 'Armazenamento público');
  }

  /** Cria o balde se ainda não existir (a API chama a cada subida). */
  async garantirBalde(): Promise<void> {
    const resposta = await this.cliente.fetch(this.base, { method: 'PUT', signal: AbortSignal.timeout(10_000) });
    if (!resposta.ok && resposta.status !== 409)
      throw new Error(`Não deu para criar o balde público (${resposta.status})`);
  }
}

/** Para os testes de HTTP: na memória, com URLs reconhecíveis do CDN de teste. */
export class ArmazenamentoPublicoEmMemoria extends ArmazenamentoPublico {
  readonly arquivos = new Map<string, { dados: Uint8Array; tipo: string }>();
  /** Liga para o teste provar que a falha do balde é refeita depois (a rotina) */
  falharAoApagar = false;

  constructor(private readonly endereco = 'https://midia.teste/publico') {
    super();
  }

  async guardar(chave: string, dados: Uint8Array, tipo: string): Promise<void> {
    conferirEntrada(chave, tipo);
    this.arquivos.set(chave, { dados, tipo });
  }

  async apagar(chave: string): Promise<void> {
    exigirChavePublica(chave);
    if (this.falharAoApagar) throw new Error('Armazenamento público recusou a exclusão (503)');
    this.arquivos.delete(chave);
  }

  urlPublica(chave: string): string {
    exigirChavePublica(chave);
    return `${this.endereco}/${chave}`;
  }

  async listar(prefixo: string): Promise<string[]> {
    exigirPrefixoPublico(prefixo);
    return [...this.arquivos.keys()].filter((chave) => chave.startsWith(prefixo)).sort();
  }
}
