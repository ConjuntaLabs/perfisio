import { AwsClient } from 'aws4fetch';
import type { Config } from '../../config/config.js';
import { exigirChavePrivada } from './armazenamento-publico.js';
import { listarChavesDoBalde } from './listagem-s3.js';

/**
 * Onde moram os arquivos privados (anexos de paciente, documentos): qualquer
 * serviço compatível com S3. A chave é sempre montada pelo servidor; o
 * navegador nunca escolhe onde grava nem lê direto do balde, só por URL
 * assinada e curta.
 */
export abstract class Armazenamento {
  abstract guardar(chave: string, conteudo: Uint8Array, tipo: string): Promise<void>;
  /**
   * URL de leitura que vale por `segundos`, com o nome que o navegador mostra
   * ao baixar. Sem `opcoes`, o arquivo abre na aba (inline).
   */
  abstract urlAssinada(chave: string, segundos: number, nomeParaBaixar?: string, opcoes?: OpcoesDaUrl): Promise<string>;
  abstract apagar(chave: string): Promise<void>;
  /**
   * O arquivo em fluxo (para quem o repassa sem carregar inteiro na
   * memória, como uma exportação). null = não está no balde.
   */
  abstract ler(chave: string): Promise<ArquivoLido | null>;
  /**
   * As chaves guardadas com este prefixo (conferir que nada de uma clínica
   * ficou no balde: `anexos/<clinica>/`…).
   */
  abstract listar(prefixo: string): Promise<string[]>;
}

/** O corpo de um arquivo do balde, em fluxo, e o tamanho que o balde informou. */
export interface ArquivoLido {
  corpo: ReadableStream<Uint8Array>;
  tamanho: number;
}

// Até a resposta do balde começar; o corpo, depois, corre no ritmo de quem lê
const ESPERA_DA_LEITURA_MS = 30_000;

/** Como o navegador recebe o arquivo da URL assinada. */
export interface OpcoesDaUrl {
  /** inline (o padrão): abre na aba; attachment: só baixa (planilha, DOCX, XML, OFX, CSV) */
  disposicao?: 'inline' | 'attachment';
  /** Content-Type imposto pelo servidor na resposta; sem ele, vale o gravado no envio */
  tipo?: string;
}

function disposicao(nome: string, modo: 'inline' | 'attachment'): string {
  // ASCII simples no nome tradicional; o nome real (com acento) no filename*
  const simples =
    nome
      .normalize('NFD')
      .replace(/[^\x20-\x7e]/g, '')
      .replace(/["\\]/g, '') || 'arquivo';
  return `${modo}; filename="${simples}"; filename*=UTF-8''${encodeURIComponent(nome)}`;
}

/**
 * S3 por assinatura SigV4 (aws4fetch), com a credencial da configuração.
 * Nenhuma cadeia padrão da AWS entra aqui: nem ~/.aws, nem variáveis AWS_*,
 * nem perfil. Sem credencial configurada, nada é enviado.
 */
export class ArmazenamentoS3 extends Armazenamento {
  private readonly cliente: AwsClient;
  private readonly base: string;

  constructor(config: Config) {
    super();
    if (!config.ARQUIVOS_CHAVE_ID || !config.ARQUIVOS_CHAVE_SEGREDO) {
      throw new Error('Armazenamento de arquivos sem credencial (ARQUIVOS_CHAVE_ID / ARQUIVOS_CHAVE_SEGREDO)');
    }
    this.cliente = new AwsClient({
      accessKeyId: config.ARQUIVOS_CHAVE_ID,
      secretAccessKey: config.ARQUIVOS_CHAVE_SEGREDO,
      region: config.ARQUIVOS_REGIAO,
      service: 's3',
    });
    const endpoint = new URL(config.ARQUIVOS_ENDPOINT);
    this.base = config.ARQUIVOS_POR_CAMINHO
      ? `${endpoint.origin}/${config.ARQUIVOS_BALDE}`
      : `${endpoint.protocol}//${config.ARQUIVOS_BALDE}.${endpoint.host}`;
  }

  async guardar(chave: string, conteudo: Uint8Array, tipo: string): Promise<void> {
    exigirChavePrivada(chave);
    const resposta = await this.cliente.fetch(this.url(chave), {
      method: 'PUT',
      // Buffer do upload: memória comum (ArrayBuffer), nunca compartilhada
      body: conteudo as Uint8Array<ArrayBuffer>,
      headers: { 'Content-Type': tipo },
      signal: AbortSignal.timeout(30_000),
    });
    if (!resposta.ok) throw new Error(`Armazenamento recusou a gravação (${resposta.status})`);
  }

  async urlAssinada(
    chave: string,
    segundos: number,
    nomeParaBaixar?: string,
    opcoes: OpcoesDaUrl = {},
  ): Promise<string> {
    const url = new URL(this.url(chave));
    url.searchParams.set('X-Amz-Expires', String(segundos));
    const modo = opcoes.disposicao ?? 'inline';
    if (nomeParaBaixar) url.searchParams.set('response-content-disposition', disposicao(nomeParaBaixar, modo));
    else if (modo === 'attachment') url.searchParams.set('response-content-disposition', 'attachment');
    if (opcoes.tipo) url.searchParams.set('response-content-type', opcoes.tipo);
    const assinado = await this.cliente.sign(url.toString(), { method: 'GET', aws: { signQuery: true } });
    return assinado.url;
  }

  async apagar(chave: string): Promise<void> {
    const resposta = await this.cliente.fetch(this.url(chave), {
      method: 'DELETE',
      signal: AbortSignal.timeout(15_000),
    });
    if (!resposta.ok && resposta.status !== 404)
      throw new Error(`Armazenamento recusou a exclusão (${resposta.status})`);
  }

  async ler(chave: string): Promise<ArquivoLido | null> {
    const controle = new AbortController();
    const prazo = setTimeout(() => controle.abort(), ESPERA_DA_LEITURA_MS);
    try {
      const resposta = await this.cliente.fetch(this.url(chave), { method: 'GET', signal: controle.signal });
      if (resposta.status === 404) {
        await resposta.body?.cancel();
        return null;
      }
      if (!resposta.ok || !resposta.body) {
        await resposta.body?.cancel();
        throw new Error(`Armazenamento recusou a leitura (${resposta.status})`);
      }
      return { corpo: resposta.body, tamanho: Number(resposta.headers.get('content-length') ?? 0) };
    } finally {
      clearTimeout(prazo);
    }
  }

  async listar(prefixo: string): Promise<string[]> {
    return listarChavesDoBalde(this.cliente, this.base, prefixo, 'Armazenamento');
  }

  /** Cria o balde se ainda não existir (a API chama a cada subida). */
  async garantirBalde(): Promise<void> {
    const resposta = await this.cliente.fetch(this.base, { method: 'PUT', signal: AbortSignal.timeout(10_000) });
    if (!resposta.ok && resposta.status !== 409) throw new Error(`Não deu para criar o balde (${resposta.status})`);
  }

  private url(chave: string): string {
    return `${this.base}/${chave.split('/').map(encodeURIComponent).join('/')}`;
  }
}

/** Para os testes de HTTP: guarda na memória e assina URLs falsas reconhecíveis. */
export class ArmazenamentoEmMemoria extends Armazenamento {
  readonly arquivos = new Map<string, { conteudo: Uint8Array; tipo: string }>();

  async guardar(chave: string, conteudo: Uint8Array, tipo: string): Promise<void> {
    exigirChavePrivada(chave);
    this.arquivos.set(chave, { conteudo, tipo });
  }

  async urlAssinada(
    chave: string,
    segundos: number,
    nomeParaBaixar?: string,
    opcoes: OpcoesDaUrl = {},
  ): Promise<string> {
    const url = new URL(`https://arquivos.teste/${chave}`);
    url.searchParams.set('expira', String(segundos));
    if (nomeParaBaixar) url.searchParams.set('nome', nomeParaBaixar);
    // O que o navegador faria com a URL de verdade (sempre presente: o padrão
    // é inline), para o teste de HTTP conferir sem S3
    url.searchParams.set('disposicao', opcoes.disposicao ?? 'inline');
    if (opcoes.tipo) url.searchParams.set('tipo', opcoes.tipo);
    return url.toString();
  }

  async apagar(chave: string): Promise<void> {
    this.arquivos.delete(chave);
  }

  async ler(chave: string): Promise<ArquivoLido | null> {
    const arquivo = this.arquivos.get(chave);
    if (!arquivo) return null;
    const { conteudo } = arquivo;
    return {
      corpo: new ReadableStream<Uint8Array>({
        start(controle) {
          controle.enqueue(conteudo);
          controle.close();
        },
      }),
      tamanho: conteudo.length,
    };
  }

  async listar(prefixo: string): Promise<string[]> {
    return [...this.arquivos.keys()].filter((chave) => chave.startsWith(prefixo)).sort();
  }
}
