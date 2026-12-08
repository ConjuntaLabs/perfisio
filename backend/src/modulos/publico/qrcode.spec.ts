import { createHash } from 'node:crypto';
import { gerarQr, qrEmSvg } from './qrcode.js';

// O QR code feito aqui, sem a biblioteca `qrcode` do antigo. As impressões
// abaixo foram conferidas módulo a módulo contra a `qrcode` (1.5) com a mesma
// máscara, em todas as 8 máscaras e nas versões 1 a 40 (o modo byte, nível
// M): o mesmo símbolo. Se uma mudança no gerador as quebra, o QR impresso nos
// cartazes deixaria de ser lido.

function impressao(modulos: boolean[][]): string {
  const bits = modulos.map((linha) => linha.map((b) => (b ? '1' : '0')).join('')).join('\n');
  return createHash('sha256').update(bits).digest('hex');
}

describe('o QR code (modo byte, correção M)', () => {
  it('o símbolo de cada caso é o da biblioteca de referência (versão, tamanho e módulos)', () => {
    const casos: Array<[string, number, number, number, string]> = [
      ['https://perfis.io/ana', 4, 2, 25, '0b0067491af72ac979618c7f0b0160bb44f26720fa56ee305581fa26bbb54cb2'],
      [
        'https://www.perfisio.com.br/clinica/clinica-movimento',
        0,
        4,
        33,
        '8cd358a1f50dcf393886df58333572cf1458b7075c5f72b4c84d1cc1307920ea',
      ],
      // UTF-8: "á" e "ç" ocupam dois bytes
      ['Olá, ação', 7, 1, 21, 'de5ad9b5c9fbac25a722e557161e39e28818fa897695988ef954e91dca2a9e34'],
      // Um domínio de clínica longo: versão 12, com os bits de versão e vários blocos
      [
        `https://${'a'.repeat(240)}.com.br`,
        2,
        12,
        65,
        'd4505e728027c2c07bb970882c0908fa346963e0f20a3e166826378ab60103ff',
      ],
    ];
    for (const [texto, mascara, versao, tamanho, esperada] of casos) {
      const qr = gerarQr(texto, mascara);
      expect({
        texto: texto.slice(0, 30),
        versao: qr.versao,
        tamanho: qr.tamanho,
        impressao: impressao(qr.modulos),
      }).toEqual({ texto: texto.slice(0, 30), versao, tamanho, impressao: esperada });
    }
  });

  it('os três localizadores e o módulo escuro fixo estão no lugar; a máscara escolhida é uma das 8', () => {
    const qr = gerarQr('https://perfis.io/mariane-lapinski');
    const n = qr.tamanho;
    for (const [x0, y0] of [
      [0, 0],
      [n - 7, 0],
      [0, n - 7],
    ] as const) {
      // A borda de 7x7 escura, o anel claro e o miolo 3x3 escuro
      for (let i = 0; i < 7; i++) {
        expect(qr.modulos[y0]?.[x0 + i]).toBe(true);
        expect(qr.modulos[y0 + 6]?.[x0 + i]).toBe(true);
      }
      expect(qr.modulos[y0 + 1]?.[x0 + 1]).toBe(false);
      expect(qr.modulos[y0 + 3]?.[x0 + 3]).toBe(true);
    }
    expect(qr.modulos[n - 8]?.[8]).toBe(true);
    expect(qr.mascara).toBeGreaterThanOrEqual(0);
    expect(qr.mascara).toBeLessThan(8);
  });

  it('o texto define a versão (a menor em que cabe), até o limite da versão 40', () => {
    expect(gerarQr('x').versao).toBe(1);
    expect(gerarQr('a'.repeat(14)).versao).toBe(1);
    expect(gerarQr('a'.repeat(15)).versao).toBe(2);
    expect(gerarQr('a'.repeat(2331)).versao).toBe(40);
    expect(() => gerarQr('a'.repeat(2332))).toThrow(/longo demais/);
  });

  it('o SVG: o fundo claro, as corridas escuras e 1 módulo de margem', () => {
    const svg = qrEmSvg('https://perfis.io/ana');
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 27 27"/);
    expect(svg).toContain('fill="#FFFFFF" d="M0 0h27v27H0z"');
    // O localizador do canto de cima, a partir da margem
    expect(svg).toContain('M1 1h7v1h-7z');
    expect(svg).not.toMatch(/[<>]\s*script/i);
  });
});
