import { nomeDoDocumento, nomeLimpo } from './nomes.js';

describe('o nome que a pessoa deu ao arquivo', () => {
  it('sem caminho (de Unix ou Windows), sem caractere de controle, aspas nem "<>"', () => {
    expect(nomeLimpo('../../etc/Hemograma março.pdf', 'pdf', 'exame')).toBe('Hemograma março.pdf');
    expect(nomeLimpo('C:\\Users\\ana\\Documentos\\raio-x.png', 'png', 'exame')).toBe('raio-x.png');
    expect(nomeLimpo('  nota\x00"fiscal"<script>\r\n.xml  ', 'xml', 'arquivo')).toBe('notafiscalscript.xml');
  });

  it('no máximo 120 caracteres, guardando o fim (onde está a extensão)', () => {
    const longo = `${'a'.repeat(200)}.pdf`;
    expect(nomeLimpo(longo, 'pdf', 'exame')).toBe(longo.slice(-120));
    expect(nomeLimpo(longo, 'pdf', 'exame').endsWith('.pdf')).toBe(true);
  });

  it('sem nome que sobre: o nome que quem chama escolheu (o exame do paciente é "exame")', () => {
    // O que o envio de exame sempre gravou: "<>" ou só controle viram "exame.<extensão>"
    expect(nomeLimpo('<>', 'pdf', 'exame')).toBe('exame.pdf');
    expect(nomeLimpo('\x00\x01 ', 'png', 'exame')).toBe('exame.png');
    expect(nomeLimpo('pasta/', 'xlsx', 'arquivo')).toBe('arquivo.xlsx');
  });
});

describe('o nome do documento conferido pelo conteúdo', () => {
  it('termina sempre na extensão do tipo conferido: o arquivo baixado abre no programa certo', () => {
    expect(nomeDoDocumento('nota.html', 'xml')).toBe('nota.html.xml');
    expect(nomeDoDocumento('extrato.bat', 'csv')).toBe('extrato.bat.csv');
    expect(nomeDoDocumento('contrato.rtf', 'docx')).toBe('contrato.rtf.docx');
    expect(nomeDoDocumento('Extrato 01.02.2026', 'csv')).toBe('Extrato 01.02.2026.csv');
    expect(nomeDoDocumento('sem-extensao', 'pdf')).toBe('sem-extensao.pdf');
  });

  it('a extensão certa (em qualquer caixa, e jpeg/heif como sinônimos) fica como está', () => {
    expect(nomeDoDocumento('Balancete março.XLSX', 'xlsx')).toBe('Balancete março.XLSX');
    expect(nomeDoDocumento('foto.jpeg', 'jpg')).toBe('foto.jpeg');
    expect(nomeDoDocumento('foto.JPG', 'jpg')).toBe('foto.JPG');
    expect(nomeDoDocumento('foto.heif', 'heic')).toBe('foto.heif');
    expect(nomeDoDocumento('', 'pdf')).toBe('arquivo.pdf');
  });

  it('sem os caracteres invisíveis que invertem a direção do texto', () => {
    // "fatura\u202Efdp.exe" aparece na tela como "faturaexe.pdf"
    expect(nomeDoDocumento('fatura\u202efdp.exe', 'pdf')).toBe('faturafdp.exe.pdf');
    expect(nomeDoDocumento('a\u2066b\u2069\u200f.pdf', 'pdf')).toBe('ab.pdf');
  });
});
