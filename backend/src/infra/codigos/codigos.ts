import { randomBytes } from 'node:crypto';
import { Global, HttpStatus, Injectable, Module } from '@nestjs/common';
import { ContextoService } from '../contexto/contexto.js';
import { Cifra, hashDeToken } from '../cripto/cripto.js';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';
import { erroDeLimite, HORA, Limitador, type RegraDeLimite } from '../limites/limitador.js';
import { ReenvioDeCodigo } from './reenvio.js';

// Os códigos públicos (docs/desenho.md, 2.1 e 4, P6, decisão 8): a credencial
// sem senha que abre o pedido (PED-), a inscrição (CUR-), a candidatura (VAG-)
// a reserva (PF-, P7) e o pedido de claim do diretório (CLI-, o `main`). Prefixo, hífen e 26 caracteres em base32 de Crockford
// (130 bits de crypto.randomBytes). No banco, só o SHA-256 do código (a busca)
// e o código cifrado com a CHAVE_CIFRAGEM (o painel de quem é dono decifra).
// O código aparece só na resposta 201 de quem criou, no e-mail e no painel.

/** O alfabeto de Crockford: sem I, L, O e U (não se confundem com 1, 0 e V) */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CORPO = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export type PrefixoDoCodigo = 'PED' | 'CUR' | 'VAG' | 'PF' | 'CLI';

/** `caracteres` de base32 de Crockford tirados dos bits de `bytes`, do primeiro em diante */
export function emBase32(bytes: Buffer, caracteres: number): string {
  let saida = '';
  let valor = 0;
  let bits = 0;
  for (const byte of bytes) {
    valor = (valor << 8) | byte;
    bits += 8;
    while (bits >= 5 && saida.length < caracteres) {
      saida += CROCKFORD[(valor >>> (bits - 5)) & 31];
      bits -= 5;
    }
    valor &= (1 << bits) - 1;
    if (saida.length === caracteres) break;
  }
  if (saida.length < caracteres) throw new Error('Bytes de menos para o código');
  return saida;
}

/** Um código novo: PREFIXO-<26 base32> (130 bits) */
export function gerarCodigo(prefixo: PrefixoDoCodigo): string {
  return `${prefixo}-${emBase32(randomBytes(17), 26)}`;
}

/** Uma referência curta, que não abre nada (a conversa marcada): PREFIXO-<n base32> */
export function referenciaCurta(prefixo: string, caracteres = 8): string {
  return `${prefixo}-${emBase32(randomBytes(Math.ceil((caracteres * 5) / 8)), caracteres)}`;
}

/**
 * O código como a pessoa digitou, no formato canônico: maiúsculas, sem
 * espaço, e no corpo I e L viram 1 e O vira 0 (os enganos de quem copia à
 * mão). Com outro prefixo, ou fora do formato, null.
 */
export function normalizarCodigo(bruto: unknown, prefixo: PrefixoDoCodigo): string | null {
  if (typeof bruto !== 'string' || bruto.length > 80) return null;
  const limpo = bruto.replace(/\s+/g, '').toUpperCase();
  const hifen = limpo.indexOf('-');
  if (hifen < 0 || limpo.slice(0, hifen) !== prefixo) return null;
  const corpo = limpo
    .slice(hifen + 1)
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  return CORPO.test(corpo) ? `${prefixo}-${corpo}` : null;
}

/** O que vai para a coluna `codigo_hash`: o SHA-256 do código canônico */
export function hashDoCodigo(codigo: string): string {
  return hashDeToken(codigo);
}

export interface CodigoNovo {
  codigo: string;
  hash: string;
  cifrado: string;
}

/** As buscas por código e as erradas, por IP (docs/desenho.md, 4, P6, "Códigos públicos") */
export const BUSCAS_POR_IP: RegraDeLimite = { limite: 60, janelaMs: HORA };
export const ERROS_POR_IP: RegraDeLimite = { limite: 20, janelaMs: HORA };

function naoEncontrado(frase: string): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', frase, HttpStatus.NOT_FOUND);
}

/**
 * Os códigos públicos para os serviços: o novo (com o hash e o cifrado), o
 * decifrado para o painel e a busca com os limites. A busca conta 60 por IP
 * por hora e, à parte, 20 erros por IP por hora: errar dá 404 e conta, e a
 * 21ª errada dá 429 (L2-7, R11). Os limites valem juntos para o pedido, a
 * inscrição, a candidatura e o painel de quem apresenta.
 */
@Injectable()
export class CodigosPublicos {
  constructor(
    private readonly cifra: Cifra,
    private readonly limitador: Limitador,
    private readonly contexto: ContextoService,
  ) {}

  novo(prefixo: PrefixoDoCodigo): CodigoNovo {
    const codigo = gerarCodigo(prefixo);
    return { codigo, hash: hashDoCodigo(codigo), cifrado: this.cifra.cifrar(codigo) };
  }

  /** Um segredo de link (o painel de quem apresenta): 256 bits, em hash e cifrado */
  novaChave(): { chave: string; hash: string; cifrado: string } {
    const chave = randomBytes(32).toString('base64url');
    return { chave, hash: hashDeToken(chave), cifrado: this.cifra.cifrar(chave) };
  }

  decifrar(cifrado: string): string {
    return this.cifra.decifrar(cifrado);
  }

  /**
   * Antes de buscar: conta a busca e confere os erros do IP (429 acima de
   * qualquer um dos dois). Devolve o hash do código canônico, ou, com o
   * código fora do formato, conta o erro e dá 404.
   */
  async hashParaBuscar(
    bruto: unknown,
    prefixo: PrefixoDoCodigo,
    frase: string,
  ): Promise<{ hash: string; codigo: string }> {
    await this.antesDeBuscar();
    const codigo = normalizarCodigo(bruto, prefixo);
    if (!codigo) throw await this.errou(frase);
    return { hash: hashDoCodigo(codigo), codigo };
  }

  /** O mesmo, para a chave do painel (256 bits em base64url, sem normalizar) */
  async hashDaChave(bruto: unknown, frase: string): Promise<string> {
    await this.antesDeBuscar();
    if (typeof bruto !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(bruto)) throw await this.errou(frase);
    return hashDeToken(bruto);
  }

  /** A busca não achou: conta o erro do IP e devolve o 404 para lançar */
  async errou(frase: string): Promise<ErroDeNegocio> {
    await this.limitador.registrar(`codigo:erro:${this.ip()}`, ERROS_POR_IP);
    return naoEncontrado(frase);
  }

  private async antesDeBuscar(): Promise<void> {
    const ip = this.ip();
    const buscas = await this.limitador.registrar(`codigo:busca:${ip}`, BUSCAS_POR_IP);
    if (!buscas.permitido) throw erroDeLimite(buscas);
    const erros = await this.limitador.consultar(`codigo:erro:${ip}`, ERROS_POR_IP);
    if (!erros.permitido) throw erroDeLimite(erros);
  }

  private ip(): string {
    return this.contexto.atual().ip ?? 'desconhecido';
  }
}

@Global()
@Module({ providers: [CodigosPublicos, ReenvioDeCodigo], exports: [CodigosPublicos, ReenvioDeCodigo] })
export class CodigosModule {}
