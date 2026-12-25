// O QR code do cartaz e do cartão (GET /api/public/qrcode/:slug.svg e
// /api/public/qrcode-clinica/:slug.svg). O desenho previa a biblioteca
// `qrcode`; a API gera o símbolo aqui, sem dependência nova: modo byte (UTF-8),
// correção de erro nível M (a do antigo), versões 1 a 40, a máscara de menor
// penalidade (ISO/IEC 18004:2015, 7.8.3) e o SVG com uma margem de 1 módulo
// (o `margin: 1` do antigo). Segue o algoritmo do gerador de referência de
// Nayuki (MIT), reescrito.

/** Os codewords de correção por bloco e o número de blocos, nível M, versões 1–40 (o índice 0 não existe) */
const ECC_POR_BLOCO_M = [
  -1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28,
  28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
];
const BLOCOS_M = [
  -1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33,
  35, 37, 38, 40, 43, 45, 47, 49,
];
/** Os bits do nível de correção no formato: M = 00 */
const BITS_DO_NIVEL_M = 0;

const PENALIDADE_N1 = 3;
const PENALIDADE_N2 = 3;
const PENALIDADE_N3 = 40;
const PENALIDADE_N4 = 10;

/** Quantos módulos de dado (sem os padrões de função) a versão tem */
function modulosDeDado(versao: number): number {
  let resultado = (16 * versao + 128) * versao + 64;
  if (versao >= 2) {
    const alinhamentos = Math.floor(versao / 7) + 2;
    resultado -= (25 * alinhamentos - 10) * alinhamentos - 55;
    if (versao >= 7) resultado -= 36;
  }
  return resultado;
}

/** Os codewords de dado (sem a correção) da versão, nível M */
function codewordsDeDado(versao: number): number {
  return Math.floor(modulosDeDado(versao) / 8) - (ECC_POR_BLOCO_M[versao] as number) * (BLOCOS_M[versao] as number);
}

/** A multiplicação no corpo de Galois GF(2^8) com o polinômio 0x11D */
function multiplicar(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

/** O divisor de Reed-Solomon de um grau */
function divisor(grau: number): number[] {
  const resultado: number[] = Array.from({ length: grau }, () => 0);
  resultado[grau - 1] = 1;
  let raiz = 1;
  for (let i = 0; i < grau; i++) {
    for (let j = 0; j < resultado.length; j++) {
      resultado[j] = multiplicar(resultado[j] as number, raiz);
      if (j + 1 < resultado.length) resultado[j] = (resultado[j] as number) ^ (resultado[j + 1] as number);
    }
    raiz = multiplicar(raiz, 0x02);
  }
  return resultado;
}

/** O resto de Reed-Solomon (os codewords de correção) do bloco */
function resto(dados: readonly number[], div: readonly number[]): number[] {
  const resultado = div.map(() => 0);
  for (const b of dados) {
    const fator = b ^ (resultado.shift() as number);
    resultado.push(0);
    div.forEach((coef, i) => {
      resultado[i] = (resultado[i] as number) ^ multiplicar(coef, fator);
    });
  }
  return resultado;
}

/** O símbolo: a matriz de módulos (true = escuro), linha a linha */
export interface SimboloQr {
  versao: number;
  mascara: number;
  tamanho: number;
  modulos: boolean[][];
}

class Matriz {
  readonly tamanho: number;
  readonly modulos: boolean[][];
  readonly funcao: boolean[][];

  constructor(readonly versao: number) {
    this.tamanho = versao * 4 + 17;
    this.modulos = Array.from({ length: this.tamanho }, () => Array.from({ length: this.tamanho }, () => false));
    this.funcao = Array.from({ length: this.tamanho }, () => Array.from({ length: this.tamanho }, () => false));
  }

  definir(x: number, y: number, escuro: boolean): void {
    (this.modulos[y] as boolean[])[x] = escuro;
    (this.funcao[y] as boolean[])[x] = true;
  }

  escuro(x: number, y: number): boolean {
    return (this.modulos[y] as boolean[])[x] as boolean;
  }

  desenharPadroes(): void {
    const n = this.tamanho;
    for (let i = 0; i < n; i++) {
      this.definir(6, i, i % 2 === 0);
      this.definir(i, 6, i % 2 === 0);
    }
    this.localizador(3, 3);
    this.localizador(n - 4, 3);
    this.localizador(3, n - 4);
    const posicoes = this.posicoesDeAlinhamento();
    const k = posicoes.length;
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) {
        // Os três cantos com o localizador ficam sem
        if ((i === 0 && j === 0) || (i === 0 && j === k - 1) || (i === k - 1 && j === 0)) continue;
        this.alinhamento(posicoes[i] as number, posicoes[j] as number);
      }
    }
    this.formato(0);
    this.desenharVersao();
  }

  private localizador(x: number, y: number): void {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const distancia = Math.max(Math.abs(dx), Math.abs(dy));
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && xx < this.tamanho && yy >= 0 && yy < this.tamanho) {
          this.definir(xx, yy, distancia !== 2 && distancia !== 4);
        }
      }
    }
  }

  private alinhamento(x: number, y: number): void {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) this.definir(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }

  private posicoesDeAlinhamento(): number[] {
    if (this.versao === 1) return [];
    const quantos = Math.floor(this.versao / 7) + 2;
    const passo = Math.floor((this.versao * 8 + quantos * 3 + 5) / (quantos * 4 - 4)) * 2;
    const resultado = [6];
    for (let pos = this.tamanho - 7; resultado.length < quantos; pos -= passo) resultado.splice(1, 0, pos);
    return resultado;
  }

  /** Os 15 bits do formato (nível e máscara, com o BCH), nas duas cópias, e o módulo escuro fixo */
  formato(mascara: number): void {
    const dados = (BITS_DO_NIVEL_M << 3) | mascara;
    let r = dados;
    for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
    const bits = ((dados << 10) | r) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) this.definir(8, i, bit(i));
    this.definir(8, 7, bit(6));
    this.definir(8, 8, bit(7));
    this.definir(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.definir(14 - i, 8, bit(i));
    const n = this.tamanho;
    for (let i = 0; i < 8; i++) this.definir(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.definir(8, n - 15 + i, bit(i));
    this.definir(8, n - 8, true);
  }

  private desenharVersao(): void {
    if (this.versao < 7) return;
    let r = this.versao;
    for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
    const bits = (this.versao << 12) | r;
    for (let i = 0; i < 18; i++) {
      const escuro = ((bits >>> i) & 1) !== 0;
      const a = this.tamanho - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.definir(a, b, escuro);
      this.definir(b, a, escuro);
    }
  }

  /** Os codewords em zigue-zague, de baixo para cima, duas colunas por vez, fora dos padrões */
  desenharCodewords(dados: readonly number[]): void {
    let i = 0;
    for (let direita = this.tamanho - 1; direita >= 1; direita -= 2) {
      if (direita === 6) direita = 5;
      for (let vertical = 0; vertical < this.tamanho; vertical++) {
        for (let j = 0; j < 2; j++) {
          const x = direita - j;
          const subindo = ((direita + 1) & 2) === 0;
          const y = subindo ? this.tamanho - 1 - vertical : vertical;
          if (!(this.funcao[y] as boolean[])[x] && i < dados.length * 8) {
            (this.modulos[y] as boolean[])[x] = (((dados[i >>> 3] as number) >>> (7 - (i & 7))) & 1) !== 0;
            i++;
          }
        }
      }
    }
  }

  /** Aplica (ou desfaz: é um XOR) a máscara nos módulos de dado */
  mascarar(mascara: number): void {
    for (let y = 0; y < this.tamanho; y++) {
      for (let x = 0; x < this.tamanho; x++) {
        let inverte: boolean;
        switch (mascara) {
          case 0:
            inverte = (x + y) % 2 === 0;
            break;
          case 1:
            inverte = y % 2 === 0;
            break;
          case 2:
            inverte = x % 3 === 0;
            break;
          case 3:
            inverte = (x + y) % 3 === 0;
            break;
          case 4:
            inverte = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
            break;
          case 5:
            inverte = ((x * y) % 2) + ((x * y) % 3) === 0;
            break;
          case 6:
            inverte = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
            break;
          default:
            inverte = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
        }
        const linha = this.modulos[y] as boolean[];
        if (!(this.funcao[y] as boolean[])[x] && inverte) linha[x] = !linha[x];
      }
    }
  }

  /** A penalidade do símbolo (N1 a N4) */
  penalidade(): number {
    const n = this.tamanho;
    let resultado = 0;
    const linhaOuColuna = (ler: (i: number) => boolean) => {
      let corDaCorrida = false;
      let corrida = 0;
      const historico = [0, 0, 0, 0, 0, 0, 0];
      for (let i = 0; i < n; i++) {
        if (ler(i) === corDaCorrida) {
          corrida++;
          if (corrida === 5) resultado += PENALIDADE_N1;
          else if (corrida > 5) resultado++;
        } else {
          this.historicoDoLocalizador(corrida, historico);
          if (!corDaCorrida) resultado += this.padroesDoLocalizador(historico) * PENALIDADE_N3;
          corDaCorrida = ler(i);
          corrida = 1;
        }
      }
      resultado += this.fecharLocalizador(corDaCorrida, corrida, historico) * PENALIDADE_N3;
    };
    for (let y = 0; y < n; y++) linhaOuColuna((x) => this.escuro(x, y));
    for (let x = 0; x < n; x++) linhaOuColuna((y) => this.escuro(x, y));
    for (let y = 0; y < n - 1; y++) {
      for (let x = 0; x < n - 1; x++) {
        const cor = this.escuro(x, y);
        if (cor === this.escuro(x + 1, y) && cor === this.escuro(x, y + 1) && cor === this.escuro(x + 1, y + 1)) {
          resultado += PENALIDADE_N2;
        }
      }
    }
    let escuros = 0;
    for (const linha of this.modulos) for (const m of linha) if (m) escuros++;
    const total = n * n;
    const k = Math.ceil(Math.abs(escuros * 20 - total * 10) / total) - 1;
    resultado += k * PENALIDADE_N4;
    return resultado;
  }

  private padroesDoLocalizador(historico: readonly number[]): number {
    const n = historico[1] as number;
    const [h0, , h2, h3, h4, h5, h6] = historico as [number, number, number, number, number, number, number];
    const miolo = n > 0 && h2 === n && h3 === n * 3 && h4 === n && h5 === n;
    return (miolo && h0 >= n * 4 && h6 >= n ? 1 : 0) + (miolo && h6 >= n * 4 && h0 >= n ? 1 : 0);
  }

  private fecharLocalizador(corDaCorrida: boolean, corrida: number, historico: number[]): number {
    let tamanho = corrida;
    if (corDaCorrida) {
      this.historicoDoLocalizador(tamanho, historico);
      tamanho = 0;
    }
    tamanho += this.tamanho;
    this.historicoDoLocalizador(tamanho, historico);
    return this.padroesDoLocalizador(historico);
  }

  private historicoDoLocalizador(corrida: number, historico: number[]): void {
    // A borda clara antes da primeira corrida conta
    const tamanho = historico[0] === 0 ? corrida + this.tamanho : corrida;
    historico.pop();
    historico.unshift(tamanho);
  }
}

/** Os bits do segmento em modo byte, o terminador e o preenchimento, em codewords */
function codewords(dados: Uint8Array, versao: number): number[] {
  const bits: number[] = [];
  const somar = (valor: number, quantos: number) => {
    for (let i = quantos - 1; i >= 0; i--) bits.push((valor >>> i) & 1);
  };
  somar(0b0100, 4);
  somar(dados.length, versao <= 9 ? 8 : 16);
  for (const b of dados) somar(b, 8);
  const capacidade = codewordsDeDado(versao) * 8;
  somar(0, Math.min(4, capacidade - bits.length));
  somar(0, (8 - (bits.length % 8)) % 8);
  for (let preenche = 0xec; bits.length < capacidade; preenche ^= 0xec ^ 0x11) somar(preenche, 8);
  const resultado: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | (bits[i + j] as number);
    resultado.push(b);
  }
  return resultado;
}

/** Os blocos com a correção, intercalados */
function comCorrecao(dados: readonly number[], versao: number): number[] {
  const blocos = BLOCOS_M[versao] as number;
  const eccPorBloco = ECC_POR_BLOCO_M[versao] as number;
  const brutos = Math.floor(modulosDeDado(versao) / 8);
  const curtos = blocos - (brutos % blocos);
  const tamanhoDoCurto = Math.floor(brutos / blocos);
  const div = divisor(eccPorBloco);
  const lista: number[][] = [];
  for (let i = 0, k = 0; i < blocos; i++) {
    const dat = dados.slice(k, k + tamanhoDoCurto - eccPorBloco + (i < curtos ? 0 : 1));
    k += dat.length;
    const ecc = resto(dat, div);
    if (i < curtos) dat.push(0);
    lista.push(dat.concat(ecc));
  }
  const resultado: number[] = [];
  for (let i = 0; i < (lista[0] as number[]).length; i++) {
    lista.forEach((bloco, j) => {
      if (i !== tamanhoDoCurto - eccPorBloco || j >= curtos) resultado.push(bloco[i] as number);
    });
  }
  return resultado;
}

/**
 * O QR code do texto: a menor versão em que cabe (modo byte, nível M) e a
 * máscara de menor penalidade, ou a pedida (`mascara`, para os testes).
 */
export function gerarQr(texto: string, mascara?: number): SimboloQr {
  const dados = new TextEncoder().encode(texto);
  let versao = 1;
  for (; versao <= 40; versao++) {
    const bitsNecessarios = 4 + (versao <= 9 ? 8 : 16) + dados.length * 8;
    if (bitsNecessarios <= codewordsDeDado(versao) * 8) break;
  }
  if (versao > 40) throw new Error('Texto longo demais para um QR code');
  const matriz = new Matriz(versao);
  matriz.desenharPadroes();
  matriz.desenharCodewords(comCorrecao(codewords(dados, versao), versao));
  let escolhida = mascara ?? -1;
  if (escolhida < 0) {
    let menor = Infinity;
    for (let m = 0; m < 8; m++) {
      matriz.mascarar(m);
      matriz.formato(m);
      const p = matriz.penalidade();
      if (p < menor) {
        menor = p;
        escolhida = m;
      }
      matriz.mascarar(m);
    }
  }
  matriz.mascarar(escolhida);
  matriz.formato(escolhida);
  return { versao, mascara: escolhida, tamanho: matriz.tamanho, modulos: matriz.modulos };
}

/** As cores do cartaz (o antigo: escuro #0F2A2E, claro #FFFFFF) */
const COR_ESCURA = '#0F2A2E';
const COR_CLARA = '#FFFFFF';

/**
 * O SVG do QR code, com 1 módulo de margem (o `margin: 1` do antigo): um
 * retângulo claro de fundo e um caminho com as corridas escuras de cada linha.
 */
export function qrEmSvg(texto: string): string {
  const { tamanho, modulos } = gerarQr(texto);
  const lado = tamanho + 2;
  const caminho: string[] = [];
  modulos.forEach((linha, y) => {
    for (let x = 0; x < tamanho; x++) {
      if (!linha[x]) continue;
      let fim = x;
      while (fim + 1 < tamanho && linha[fim + 1]) fim++;
      caminho.push(`M${x + 1} ${y + 1}h${fim - x + 1}v1h-${fim - x + 1}z`);
      x = fim;
    }
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${lado} ${lado}" shape-rendering="crispEdges">` +
    `<path fill="${COR_CLARA}" d="M0 0h${lado}v${lado}H0z"/>` +
    `<path fill="${COR_ESCURA}" d="${caminho.join('')}"/></svg>\n`
  );
}

/** O SVG vazio do 404 (= antigo) */
export const SVG_VAZIO = '<svg xmlns="http://www.w3.org/2000/svg"/>';
