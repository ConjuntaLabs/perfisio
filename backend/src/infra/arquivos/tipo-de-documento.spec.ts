import { constants, crc32, deflateRawSync } from 'node:zlib';
import {
  EXTENSAO_DE_DOCUMENTO,
  opcoesParaAbrir,
  tipoDeDocumentoPeloConteudo,
  type TipoDeDocumento,
} from './tipo-de-documento.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FOTOS_E_PDF: TipoDeDocumento[] = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'];
// Duas listas de exemplo, como as que os módulos vão usar: planilhas e dados (XLSX, XML, OFX, CSV) e documentos (DOCX)
const PLANILHAS: TipoDeDocumento[] = [...FOTOS_E_PDF, XLSX, 'application/xml', 'application/x-ofx', 'text/csv'];
const DOCUMENTOS: TipoDeDocumento[] = [...FOTOS_E_PDF, DOCX];

const FORA_DAS_PLANILHAS = {
  recusa: 'Envie o arquivo como PDF, imagem (JPG, PNG, HEIC ou WebP), XLSX, XML, OFX ou CSV.',
  foraDaLista: true,
};
const FORA_DOS_DOCUMENTOS = {
  recusa: 'Envie o arquivo como PDF, imagem (JPG, PNG, HEIC ou WebP) ou DOCX.',
  foraDaLista: true,
};
const FORA_DE_FOTOS_E_PDF = {
  recusa: 'Envie o arquivo como PDF ou imagem (JPG, PNG, HEIC ou WebP).',
  foraDaLista: true,
};
const comMotivo = (recusa: string) => ({ recusa, foraDaLista: false });
const MACRO_NA_PLANILHA = comMotivo(
  'A planilha tem macros ou controles ActiveX, que não são aceitos. Salve como XLSX sem macros ou em PDF e envie de novo.',
);
const MACRO_NO_DOCUMENTO = comMotivo(
  'O documento tem macros ou controles ActiveX, que não são aceitos. Salve como DOCX sem macros ou em PDF e envie de novo.',
);
const CORROMPIDO = comMotivo('Não deu para ler o arquivo: ele parece corrompido. Salve de novo como XLSX e envie.');
const officeAntigo = (formatos: string) =>
  comMotivo(
    `Arquivo do Office antigo (XLS, DOC) ou protegido por senha não é aceito. Salve como ${formatos}, sem senha, e envie de novo.`,
  );
const EM_UTF16 = comMotivo('O arquivo de texto está em UTF-16. Salve em UTF-8 e envie de novo.');
const COM_DTD = comMotivo('XML com DOCTYPE ou ENTITY não é aceito. Envie o XML da nota como saiu do emissor.');
const FORA_DE_UTF8 = comMotivo('O XML não está em UTF-8. Salve em UTF-8 e envie de novo.');
const OFFICE_EM_XML = comMotivo(
  'Arquivo do Office salvo como XML não é aceito. Salve como XLSX ou PDF e envie de novo.',
);
const SYLK = comMotivo(
  'O CSV não pode começar com "ID": o Excel abre como outro formato (SYLK). ' +
    'Escreva o título da primeira coluna em minúsculas e envie de novo.',
);
const PLANILHA = { tipo: XLSX, extensao: 'xlsx' };
const DOCUMENTO = { tipo: DOCX, extensao: 'docx' };

const texto = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));
const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
const conferir = (dados: Uint8Array, permitidos = PLANILHAS) => tipoDeDocumentoPeloConteudo(dados, permitidos);

// ---------- um ZIP mínimo, montado aqui (nenhum binário no repositório) ----------

interface Parte {
  nome: string;
  conteudo?: string | Uint8Array;
  /** deflate (como o Excel grava); sem isso, guardado */
  comprimir?: boolean;
  /** Bytes já comprimidos (deflate), gravados como estão */
  deflate?: Uint8Array;
  /** Tamanho e CRC declarados no lugar dos verdadeiros */
  declarar?: { tamanho?: number; crc?: number };
  /** Como os gravadores em fluxo: tamanhos e CRC no descritor depois dos dados (bit 3) */
  descritor?: boolean;
  /** Comentário da entrada no diretório central */
  comentario?: string;
}

function zip(partes: Parte[], comentario = ''): Uint8Array {
  const blocos: Uint8Array[] = [];
  const centrais: Buffer[] = [];
  let deslocamento = 0;
  for (const parte of partes) {
    const nome = Buffer.from(parte.nome, 'utf8');
    const dados = Buffer.from(
      typeof parte.conteudo === 'string' ? texto(parte.conteudo) : (parte.conteudo ?? texto('<x/>')),
    );
    const gravado = parte.deflate ?? (parte.comprimir ? deflateRawSync(dados) : dados);
    const metodo = parte.deflate || parte.comprimir ? 8 : 0;
    const crc = parte.declarar?.crc ?? crc32(dados);
    const tamanho = parte.declarar?.tamanho ?? dados.length;
    const flags = 0x800 | (parte.descritor ? 0x08 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(metodo, 8);
    if (!parte.descritor) {
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(gravado.length, 18);
      local.writeUInt32LE(tamanho, 22);
    }
    local.writeUInt16LE(nome.length, 26);
    const descritor = Buffer.alloc(parte.descritor ? 16 : 0);
    if (parte.descritor) {
      descritor.writeUInt32LE(0x08074b50, 0);
      descritor.writeUInt32LE(crc, 4);
      descritor.writeUInt32LE(gravado.length, 8);
      descritor.writeUInt32LE(tamanho, 12);
    }
    const comentarioDaEntrada = Buffer.from(parte.comentario ?? '', 'latin1');
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(metodo, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(gravado.length, 20);
    central.writeUInt32LE(tamanho, 24);
    central.writeUInt16LE(nome.length, 28);
    central.writeUInt16LE(comentarioDaEntrada.length, 32);
    central.writeUInt32LE(deslocamento, 42);
    blocos.push(local, nome, gravado, descritor);
    centrais.push(central, nome, comentarioDaEntrada);
    deslocamento += 30 + nome.length + gravado.length + descritor.length;
  }
  const diretorio = Buffer.concat(centrais);
  const extra = Buffer.from(comentario, 'latin1');
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0);
  fim.writeUInt16LE(partes.length, 8);
  fim.writeUInt16LE(partes.length, 10);
  fim.writeUInt32LE(diretorio.length, 12);
  fim.writeUInt32LE(deslocamento, 16);
  fim.writeUInt16LE(extra.length, 20);
  return new Uint8Array(Buffer.concat([...blocos, diretorio, fim, extra]));
}

const TIPOS_DA_PLANILHA =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '</Types>';
const TIPOS_DO_DOCUMENTO = TIPOS_DA_PLANILHA.replace('/xl/workbook.xml', '/word/document.xml').replace(
  'spreadsheetml.sheet.main+xml',
  'wordprocessingml.document.main+xml',
);
// O que o Excel grava num .xlsm
const TIPOS_COM_MACRO = TIPOS_DA_PLANILHA.replace(
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
);
const comTipo = (tipo: string) => TIPOS_DA_PLANILHA.replace('</Types>', `${tipo}</Types>`);

interface Pacote {
  extras?: Parte[];
  tipos?: string | Uint8Array;
  /** [Content_Types].xml guardado em vez de comprimido */
  guardado?: boolean;
}

const planilha = ({ extras = [], tipos = TIPOS_DA_PLANILHA, guardado = false }: Pacote = {}) =>
  zip([
    { nome: '[Content_Types].xml', conteudo: tipos, comprimir: !guardado },
    { nome: '_rels/.rels' },
    { nome: 'xl/workbook.xml', conteudo: '<workbook/>' },
    ...extras,
  ]);
const documento = ({ extras = [], tipos = TIPOS_DO_DOCUMENTO }: Pacote = {}) =>
  zip([
    { nome: '[Content_Types].xml', conteudo: tipos, comprimir: true },
    { nome: '_rels/.rels' },
    { nome: 'word/document.xml', conteudo: '<w:document/>' },
    ...extras,
  ]);

const vista = (z: Uint8Array) => new DataView(z.buffer, z.byteOffset, z.byteLength);
/** Onde começa o registro do fim (ZIP sem comentário) */
const fimDo = (z: Uint8Array) => z.length - 22;
/** Onde começa a entrada `i` do diretório central */
function centralDe(z: Uint8Array, i: number): number {
  const v = vista(z);
  let p = v.getUint32(fimDo(z) + 16, true);
  for (let k = 0; k < i; k++)
    p += 46 + v.getUint16(p + 28, true) + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  return p;
}
/** Uma cópia do ZIP com um campo mudado */
function alterado(z: Uint8Array, mudar: (v: DataView, z: Uint8Array) => void): Uint8Array {
  const copia = z.slice();
  mudar(vista(copia), copia);
  return copia;
}

describe('documento pelo conteúdo: XLSX e DOCX pelo diretório do ZIP', () => {
  it('reconhece a planilha e o documento, com [Content_Types].xml comprimido (Excel) ou guardado', () => {
    expect(conferir(planilha())).toEqual(PLANILHA);
    expect(conferir(planilha({ guardado: true }))).toEqual(PLANILHA);
    expect(conferir(documento(), DOCUMENTOS)).toEqual(DOCUMENTO);
  });

  it('nomes sem distinção de maiúscula, comentário no fim, gravador em fluxo e buffer no meio de outro', () => {
    const maiusculas = zip([{ nome: '[CONTENT_TYPES].XML', conteudo: TIPOS_DA_PLANILHA }, { nome: 'XL/Workbook.xml' }]);
    expect(conferir(maiusculas)).toEqual(PLANILHA);
    expect(
      conferir(
        zip(
          [{ nome: '[Content_Types].xml', conteudo: TIPOS_DA_PLANILHA }, { nome: 'xl/workbook.xml' }],
          'gerado por X',
        ),
      ),
    ).toEqual(PLANILHA);
    // Assinatura do fim dentro do comentário, com o tamanho errado: vale o registro de verdade
    const comFalsoFim = zip(
      [{ nome: '[Content_Types].xml', conteudo: TIPOS_DA_PLANILHA }, { nome: 'xl/workbook.xml' }],
      'PK\x05\x06' + '\x00'.repeat(16) + '\x07\x00 resto',
    );
    expect(conferir(comFalsoFim)).toEqual(PLANILHA);
    const emFluxo = zip([
      { nome: '[Content_Types].xml', conteudo: TIPOS_DA_PLANILHA, comprimir: true, descritor: true },
      { nome: 'xl/workbook.xml', descritor: true },
    ]);
    expect(conferir(emFluxo)).toEqual(PLANILHA);
    // O multer entrega arquivo pequeno num pedaço do pool de Buffer (byteOffset > 0)
    const z = planilha();
    const pool = new Uint8Array(z.length + 100);
    pool.set(z, 37);
    expect(conferir(pool.subarray(37, 37 + z.length))).toEqual(PLANILHA);
  });

  it.each([
    'xl/vbaProject.bin',
    'XL/VBAPROJECT.BIN',
    'outra/pasta/vbaProject.bin',
    'vbaProject.bin',
    '/xl/vbaProject.bin',
    'xl\\vbaProject.bin',
    'xl/macrosheets/sheet1.xml',
    'XL/MacroSheets/sheet1.xml',
    'xl/activeX/activeX1.xml',
    'xl/activeX/activeX1.bin',
  ])('planilha com %s é recusada (macro ou ActiveX)', (nome) => {
    expect(conferir(planilha({ extras: [{ nome, conteudo: 'codigo' }] }))).toEqual(MACRO_NA_PLANILHA);
  });

  it.each(['word/vbaProject.bin', 'word/activeX/activeX1.xml'])('documento com %s é recusado', (nome) => {
    expect(conferir(documento({ extras: [{ nome, conteudo: 'codigo' }] }), DOCUMENTOS)).toEqual(MACRO_NO_DOCUMENTO);
  });

  it('macro declarada no [Content_Types].xml, com a parte em qualquer nome, também em UTF-16', () => {
    // .xlsm renomeado para .xlsx: o tipo principal diz macroEnabled (o .xlsm do Excel vem comprimido)
    expect(conferir(planilha({ tipos: TIPOS_COM_MACRO }))).toEqual(MACRO_NA_PLANILHA);
    expect(conferir(planilha({ tipos: TIPOS_COM_MACRO, guardado: true }))).toEqual(MACRO_NA_PLANILHA);
    const docm = TIPOS_DO_DOCUMENTO.replace(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
      'application/vnd.ms-word.document.macroEnabled.main+xml',
    );
    expect(conferir(documento({ tipos: docm }), DOCUMENTOS)).toEqual(MACRO_NO_DOCUMENTO);
    // VBA, Excel 4 e ActiveX com a parte num caminho qualquer: o tipo declarado entrega
    expect(
      conferir(
        planilha({
          tipos: comTipo('<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>'),
          extras: [{ nome: 'xl/codigo.bin' }],
        }),
      ),
    ).toEqual(MACRO_NA_PLANILHA);
    expect(
      conferir(
        planilha({
          tipos: comTipo(
            '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.ms-excel.macrosheet+xml"/>',
          ),
        }),
      ),
    ).toEqual(MACRO_NA_PLANILHA);
    expect(
      conferir(
        planilha({
          tipos: comTipo(
            '<Override PartName="/xl/controles/c1.xml" ContentType="application/vnd.ms-office.activeX+xml"/>',
          ),
        }),
      ),
    ).toEqual(MACRO_NA_PLANILHA);
    // O XML das partes pode vir em UTF-16 (um NUL entre cada letra)
    const emUtf16 = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(TIPOS_COM_MACRO, 'utf16le')]));
    expect(conferir(planilha({ tipos: emUtf16 }))).toEqual(MACRO_NA_PLANILHA);
    // e sem macro, em UTF-16, é planilha
    const limpoEmUtf16 = new Uint8Array(Buffer.from(TIPOS_DA_PLANILHA, 'utf16le'));
    expect(conferir(planilha({ tipos: limpoEmUtf16 }))).toEqual(PLANILHA);
  });

  it('referência numérica no [Content_Types].xml (macro&#69;nabled) não esconde a macro', () => {
    const escondido = TIPOS_COM_MACRO.replace('macroEnabled', 'macro&#69;nabled');
    expect(conferir(planilha({ tipos: escondido }))).toEqual(CORROMPIDO);
  });

  it('ZIP que não é planilha nem documento, ou de tipo fora da lista, cai na frase dos aceitos', () => {
    const zipComum = zip([
      { nome: 'foto.jpg', conteudo: 'x' },
      { nome: 'leia-me.txt', conteudo: 'oi' },
    ]);
    expect(conferir(zipComum)).toEqual(FORA_DAS_PLANILHAS);
    expect(conferir(zip([{ nome: '[Content_Types].xml', conteudo: TIPOS_DA_PLANILHA }]))).toEqual(FORA_DAS_PLANILHAS);
    // workbook sem [Content_Types].xml não é planilha
    expect(conferir(zip([{ nome: 'xl/workbook.xml' }, { nome: 'tipos.xml', conteudo: TIPOS_DA_PLANILHA }]))).toEqual(
      FORA_DAS_PLANILHAS,
    );
    // as duas coisas ao mesmo tempo
    expect(conferir(planilha({ extras: [{ nome: 'word/document.xml' }] }), [XLSX, DOCX])).toEqual({
      recusa: 'Envie o arquivo como XLSX ou DOCX.',
      foraDaLista: true,
    });
    // reconhecido, mas fora da lista do módulo
    expect(conferir(planilha(), DOCUMENTOS)).toEqual(FORA_DOS_DOCUMENTOS);
    expect(conferir(documento(), PLANILHAS)).toEqual(FORA_DAS_PLANILHAS);
    // DOCX com macro onde DOCX nem é aceito: a frase é a dos aceitos, não "salve sem macros"
    expect(conferir(documento({ extras: [{ nome: 'word/vbaProject.bin' }] }), PLANILHAS)).toEqual(FORA_DAS_PLANILHAS);
    // onde nenhum Office é aceito, nem lê o ZIP (nem diz "corrompido")
    expect(conferir(texto('PK\x03\x04 lixo'), FOTOS_E_PDF)).toEqual(FORA_DE_FOTOS_E_PDF);
    expect(conferir(planilha(), FOTOS_E_PDF)).toEqual(FORA_DE_FOTOS_E_PDF);
  });
});

describe('ZIP malformado: recusa, nunca exceção nem laço sem fim', () => {
  const base = () => zip([{ nome: '[Content_Types].xml', conteudo: TIPOS_DA_PLANILHA }, { nome: 'xl/workbook.xml' }]);

  it('truncado, só o cabeçalho, lixo depois da assinatura', () => {
    const z = base();
    expect(conferir(z.subarray(0, z.length - 1))).toEqual(CORROMPIDO);
    expect(conferir(z.subarray(0, z.length - 30))).toEqual(CORROMPIDO);
    expect(conferir(z.subarray(0, 40))).toEqual(CORROMPIDO);
    expect(conferir(texto('PK\x03\x04'))).toEqual(CORROMPIDO);
    expect(conferir(texto('PK\x03\x04' + 'lixo'.repeat(50)))).toEqual(CORROMPIDO);
  });

  it('registro do fim que não fecha com o diretório: tamanho, início fora do arquivo, ZIP64', () => {
    const z = base();
    const fim = fimDo(z);
    expect(conferir(alterado(z, (v) => v.setUint32(fim + 12, v.getUint32(fim + 12, true) + 1, true)))).toEqual(
      CORROMPIDO,
    );
    expect(conferir(alterado(z, (v) => v.setUint32(fim + 16, z.length + 1000, true)))).toEqual(CORROMPIDO);
    expect(
      conferir(
        alterado(z, (v) => {
          v.setUint16(fim + 8, 0xffff, true);
          v.setUint16(fim + 10, 0xffff, true);
          v.setUint32(fim + 12, 0xffffffff, true);
          v.setUint32(fim + 16, 0xffffffff, true);
        }),
      ),
    ).toEqual(CORROMPIDO);
    // o último registro do fim que fecha com o tamanho do arquivo é falso (comentário de 0 no final)
    const comFimFalsoNoFinal = zip(
      [{ nome: '[Content_Types].xml', conteudo: TIPOS_DA_PLANILHA }, { nome: 'xl/workbook.xml' }],
      'x' + 'PK\x05\x06' + '\x00'.repeat(18),
    );
    expect(conferir(comFimFalsoNoFinal)).toEqual(CORROMPIDO);
  });

  it('contagem de entradas absurda ou que lê além do diretório', () => {
    const z = base();
    const fim = fimDo(z);
    expect(
      conferir(
        alterado(z, (v) => {
          v.setUint16(fim + 8, 0xffff, true);
          v.setUint16(fim + 10, 0xffff, true);
        }),
      ),
    ).toEqual(CORROMPIDO);
    // A última entrada declara 0 de comentário, mas os 4 bytes dele ("PK\x01\x02") ficam: a
    // entrada a mais começaria a 4 bytes do fim e seria lida para fora do arquivo
    const comSobra = zip([
      { nome: '[Content_Types].xml', conteudo: TIPOS_DA_PLANILHA },
      { nome: 'xl/workbook.xml', comentario: 'PK\x01\x02' },
    ]);
    const ultima = centralDe(comSobra, 1);
    const sobraNoDiretorio = alterado(comSobra, (v) => v.setUint16(ultima + 32, 0, true));
    expect(conferir(sobraNoDiretorio)).toEqual(CORROMPIDO);
    const entradaAMais = alterado(sobraNoDiretorio, (v, c) => {
      v.setUint16(fimDo(c) + 8, 3, true);
      v.setUint16(fimDo(c) + 10, 3, true);
    });
    expect(conferir(entradaAMais)).toEqual(CORROMPIDO);
  });

  it.each([
    ['do [Content_Types].xml', 0],
    ['de outra entrada', 1],
  ])('cabeçalho local %s fora do arquivo', (_qual, indice) => {
    const z = base();
    const p = centralDe(z, indice);
    expect(conferir(alterado(z, (v) => v.setUint32(p + 42, z.length - 10, true)))).toEqual(CORROMPIDO);
    expect(conferir(alterado(z, (v) => v.setUint32(p + 42, 0xfffffff0, true)))).toEqual(CORROMPIDO);
  });

  it('nome com caractere de controle ou repetido (dois leitores, duas versões do pacote)', () => {
    expect(conferir(planilha({ extras: [{ nome: 'xl/vbaProject.bin\x00.xml' }] }))).toEqual(CORROMPIDO);
    expect(conferir(planilha({ extras: [{ nome: 'xl/workbook.xml' }] }))).toEqual(CORROMPIDO);
    expect(conferir(planilha({ extras: [{ nome: '[content_types].XML', conteudo: TIPOS_COM_MACRO }] }))).toEqual(
      CORROMPIDO,
    );
    expect(conferir(planilha({ extras: [{ nome: '/[Content_Types].xml', conteudo: TIPOS_COM_MACRO }] }))).toEqual(
      CORROMPIDO,
    );
  });

  it('[Content_Types].xml: até 1 MB é lido; 1 byte a mais é recusado (guardado ou comprimido)', () => {
    const MB = 1024 * 1024;
    const preenchido = (tamanho: number) => TIPOS_DA_PLANILHA + ' '.repeat(tamanho - TIPOS_DA_PLANILHA.length);
    expect(conferir(planilha({ tipos: preenchido(MB), guardado: true }))).toEqual(PLANILHA);
    expect(conferir(planilha({ tipos: preenchido(MB) }))).toEqual(PLANILHA);
    expect(conferir(planilha({ tipos: preenchido(MB + 1), guardado: true }))).toEqual(CORROMPIDO);
    expect(conferir(planilha({ tipos: preenchido(MB + 1) }))).toEqual(CORROMPIDO);
  });

  it('ZIP-bomba no [Content_Types].xml: recusado sem inflar tudo', () => {
    // Menos de 1 MB comprimido (passa do limite declarado) que infla para 1 GB: o mesmo
    // bloco de 1 MB de zeros repetido mil vezes, e o bloco final
    const bloco = deflateRawSync(Buffer.alloc(1024 * 1024), { finishFlush: constants.Z_SYNC_FLUSH });
    const bomba = Buffer.concat([...Array<Buffer>(1000).fill(bloco), deflateRawSync(Buffer.alloc(0))]);
    expect(bomba.length).toBeLessThan(1024 * 1024);
    const z = zip([
      { nome: '[Content_Types].xml', deflate: bomba, declarar: { tamanho: 500, crc: 1 } },
      { nome: 'xl/workbook.xml' },
    ]);
    const inicio = performance.now();
    expect(conferir(z)).toEqual(CORROMPIDO);
    // Com teto, para em 1 MB (milissegundos); sem teto, inflaria 1 GB (centenas de ms e 1 GB de memória)
    expect(performance.now() - inicio).toBeLessThan(200);
  });

  it('[Content_Types].xml ilegível: deflate quebrado, CRC errado, método desconhecido', () => {
    const quebrado = zip([
      { nome: '[Content_Types].xml', deflate: new Uint8Array([0xff, 0xff, 0xff, 0xff]), declarar: { tamanho: 10 } },
      { nome: 'xl/workbook.xml' },
    ]);
    expect(conferir(quebrado)).toEqual(CORROMPIDO);
    const crcErrado = zip([
      { nome: '[Content_Types].xml', conteudo: TIPOS_DA_PLANILHA, comprimir: true, declarar: { crc: 12345 } },
      { nome: 'xl/workbook.xml' },
    ]);
    expect(conferir(crcErrado)).toEqual(CORROMPIDO);
    const z = base();
    const bzip2 = alterado(z, (v) => {
      v.setUint16(centralDe(z, 0) + 10, 12, true);
      v.setUint16(8, 12, true);
    });
    expect(conferir(bzip2)).toEqual(CORROMPIDO);
  });

  it('guardado com tamanho declarado diferente do gravado: outro leitor leria outros bytes', () => {
    // O diretório e o local dizem 50 bytes a mais que os gravados: quem confia no tamanho
    // leria também o começo da entrada seguinte
    const z = zip([
      {
        nome: '[Content_Types].xml',
        conteudo: TIPOS_DA_PLANILHA,
        declarar: { tamanho: TIPOS_DA_PLANILHA.length + 50 },
      },
      { nome: 'xl/workbook.xml' },
    ]);
    expect(conferir(z)).toEqual(CORROMPIDO);
  });

  it('cabeçalho local que diz outra coisa que o diretório central', () => {
    // O [Content_Types].xml por último, como o LibreOffice grava: o local dele fica no meio do arquivo
    const z = zip([{ nome: 'xl/workbook.xml' }, { nome: '[Content_Types].xml', conteudo: TIPOS_DA_PLANILHA }]);
    expect(conferir(z)).toEqual(PLANILHA);
    const central = centralDe(z, 1);
    const local = vista(z).getUint32(central + 42, true);
    // nome: o local diz "[Content_Types].xmL"
    expect(conferir(alterado(z, (_v, c) => (c[local + 30 + '[Content_Types].xm'.length] = 0x4c)))).toEqual(CORROMPIDO);
    // método
    expect(conferir(alterado(z, (v) => v.setUint16(local + 8, 8, true)))).toEqual(CORROMPIDO);
    // tamanhos e CRC (sem descritor, vale o que o local diz)
    const somar = (campo: number) => (v: DataView) =>
      v.setUint32(local + campo, v.getUint32(local + campo, true) + 1, true);
    expect(conferir(alterado(z, somar(22)))).toEqual(CORROMPIDO);
    expect(conferir(alterado(z, somar(18)))).toEqual(CORROMPIDO);
    expect(conferir(alterado(z, somar(14)))).toEqual(CORROMPIDO);
    // assinatura do local
    expect(conferir(alterado(z, (v) => v.setUint32(local, 0x04034b51, true)))).toEqual(CORROMPIDO);
    // e o diretório apontando para o local da outra entrada
    expect(conferir(alterado(z, (v) => v.setUint32(central + 42, 0, true)))).toEqual(CORROMPIDO);
  });

  it('ZIP adulterado ao acaso nunca lança: ou é a planilha, ou é recusa', () => {
    const bases = [
      planilha({ extras: [{ nome: 'xl/worksheets/sheet1.xml', conteudo: '<worksheet/>' }] }),
      planilha({ guardado: true }),
    ];
    // xorshift com semente fixa: a mesma sequência em toda execução
    let estado = 20261005;
    const sortear = (maximo: number) => {
      estado ^= estado << 13;
      estado ^= estado >>> 17;
      estado ^= estado << 5;
      return (estado >>> 0) % maximo;
    };
    const extremos = (z: Uint8Array) => [0, 1, 0xffff, 0xffffffff, z.length, z.length - 22, 0x02014b50, 0x06054b50];
    const falhas: string[] = [];
    for (let n = 0; n < 4000; n++) {
      const original = bases[n % bases.length] as Uint8Array;
      let z = original.slice();
      const modo = sortear(4);
      if (modo === 0) {
        for (let k = 0; k <= sortear(4); k++) z[sortear(z.length)] = sortear(256);
      } else if (modo === 1) {
        // a metade final: o diretório central e o registro do fim
        const meio = Math.floor(z.length / 2);
        for (let k = 0; k <= sortear(4); k++) z[meio + sortear(z.length - meio)] = sortear(256);
      } else if (modo === 2) {
        const valores = extremos(z);
        vista(z).setUint32(sortear(z.length - 4), valores[sortear(valores.length)] as number, true);
      } else {
        z = z.subarray(0, sortear(z.length));
      }
      try {
        const r = conferir(z);
        if ('tipo' in r && r.tipo !== XLSX) falhas.push(`${n}: virou ${r.tipo}`);
      } catch (erro) {
        falhas.push(`${n}: ${(erro as Error).message}`);
      }
    }
    expect(falhas).toEqual([]);
  });
});

describe('Office antigo (OLE2): XLS, DOC e o OOXML com senha', () => {
  // a assinatura do formato composto, e o resto do primeiro setor em zeros
  const ole2 = new Uint8Array(512);
  ole2.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

  it('recusado com o que salvar no lugar, conforme a lista do módulo', () => {
    expect(conferir(ole2, PLANILHAS)).toEqual(officeAntigo('XLSX ou PDF'));
    expect(conferir(ole2, DOCUMENTOS)).toEqual(officeAntigo('DOCX ou PDF'));
    expect(conferir(ole2, ['application/pdf', XLSX, DOCX])).toEqual(officeAntigo('XLSX, DOCX ou PDF'));
    expect(conferir(ole2, [XLSX])).toEqual(officeAntigo('XLSX'));
    // onde Office nenhum é aceito, a frase é a dos aceitos
    expect(conferir(ole2, FOTOS_E_PDF)).toEqual(FORA_DE_FOTOS_E_PDF);
  });
});

describe('XML de nota fiscal e OFX', () => {
  const NFE =
    '<?xml version="1.0" encoding="UTF-8"?>\n<nfeProc versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe">' +
    '<NFe><infNFe Id="NFe4325"><ide><cUF>43</cUF></ide></infNFe><Signature xmlns="http://www.w3.org/2000/09/xmldsig#">' +
    '<SignatureValue>abc&#13;\ndef</SignatureValue></Signature></NFe></nfeProc>';
  const XML = { tipo: 'application/xml', extensao: 'xml' };
  const OFX = { tipo: 'application/x-ofx', extensao: 'ofx' };

  it('aceita NF-e, CT-e e NFS-e: com BOM e espaço antes, sem declaração, com comentário, em Latin-1 declarado', () => {
    expect(conferir(texto(NFE))).toEqual(XML);
    expect(conferir(texto('\ufeff\r\n  ' + NFE))).toEqual(XML);
    expect(conferir(texto('<cteProc versao="4.00"><CTe/></cteProc>'))).toEqual(XML);
    expect(conferir(texto('<!-- exportado --><?proc x?>\n<CompNfse><Nfse/></CompNfse>'))).toEqual(XML);
    expect(
      conferir(
        latin1("<?xml version='1.0' encoding='ISO-8859-1'?><ConsultarNfseResposta>São Paulo</ConsultarNfseResposta>"),
      ),
    ).toEqual(XML);
    expect(conferir(texto('<?xml version="1.0" encoding="windows-1252"?><nfeProc/>'))).toEqual(XML);
    expect(conferir(latin1('<?xml version="1.0" encoding="ISO-8859-15"?><CompNfse>Bras\xedlia</CompNfse>'))).toEqual(
      XML,
    );
  });

  it.each([
    [
      'DOCTYPE',
      '<?xml version="1.0"?><!DOCTYPE nfeProc [<!ENTITY x SYSTEM "file:///etc/passwd">]><nfeProc>&x;</nfeProc>',
    ],
    ['doctype minúsculo', '<!doctype nfeProc SYSTEM "http://atacante/x.dtd"><nfeProc/>'],
    ['ENTITY solto', '<nfeProc><!ENTITY x "y"></nfeProc>'],
    // a DTD depois de um comentário de 70 KB no prólogo
    ['DTD depois de 64 KB', `<?xml version="1.0"?><!--${'x'.repeat(70_000)}--><!DOCTYPE a [<!entity b "c">]><a/>`],
  ])('XML com %s é recusado (XXE e "billion laughs" no programa de quem abrir)', (_caso, conteudo) => {
    expect(conferir(texto(conteudo))).toEqual(COM_DTD);
  });

  it.each([
    ['html', '<html><body><script>alert(1)</script></body></html>'],
    ['HTML com BOM', '\ufeff\n<HTML><BODY/></HTML>'],
    ['html com prefixo', '<h:html xmlns:h="urn:x"><h:body/></h:html>'],
    ['xhtml', '<xhtml/>'],
    ['svg', '<?xml version="1.0"?><svg onload="alert(1)"/>'],
    ['svg com prefixo', '<s:SVG xmlns:s="urn:x"/>'],
    ['página com DOCTYPE', '<!DOCTYPE html><html><script>alert(1)</script></html>'],
    ['sem raiz', '<?xml version="1.0"?>'],
    ['comentário sem fim', '\n\n<!-- sem fim'],
    ['instrução sem fim', '  <?xml version="1.0"'],
    ['não é XML', '<<<'],
    // "<!-->" e "<!--->" abrem um comentário que só fecha no "-->" seguinte: a raiz de verdade é a do fim
    ['svg depois de "<!-->"', '<!--><nfeProc/>--><svg onload="alert(1)"/>'],
    ['html depois de "<!--->"', '<?xml version="1.0"?><!---><nfeProc/>--><html><script>alert(1)</script></html>'],
  ])('%s não é XML aceito: cai na frase dos aceitos', (_caso, conteudo) => {
    expect(conferir(texto(conteudo))).toEqual(FORA_DAS_PLANILHAS);
  });

  it('comentário vazio ("<!---->") fecha onde fecha: a raiz depois dele vale', () => {
    expect(conferir(texto('<!----><nfeProc/>'))).toEqual(XML);
    expect(conferir(texto('<?xml version="1.0"?>\n<!---->\n<!-- - -->\n<CompNfse/>'))).toEqual(XML);
  });

  // Word e Excel abrem estes .xml pelo conteúdo (no Windows, a instrução <?mso-application?> leva o
  // arquivo ao programa do Office): com o projeto VBA, a fórmula DDE ou o formulário do InfoPath junto
  const FLAT_OPC =
    '<?xml version="1.0" standalone="yes"?>\n<?mso-application progid="Word.Document"?>\n' +
    '<pkg:package xmlns:pkg="http://schemas.microsoft.com/office/2006/xmlPackage">' +
    '<pkg:part pkg:name="/word/document.xml" pkg:contentType="application/vnd.ms-word.document.macroEnabled.main+xml">' +
    '<pkg:xmlData><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/></pkg:xmlData></pkg:part>' +
    '<pkg:part pkg:name="/word/vbaProject.bin" pkg:contentType="application/vnd.ms-office.vbaProject">' +
    '<pkg:binaryData>0M8R4KGxGuEAAAAAAAAAAAAAAAAAAAAAPgADAP7/CQAG</pkg:binaryData></pkg:part></pkg:package>';
  const WORD_2003 =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<?mso-application progid="Word.Document"?>\n' +
    '<w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml"><w:docSuppData>' +
    '<w:binData w:name="editdata.mso">QWN0aXZlTWltZQAAAfAEAAAA</w:binData></w:docSuppData><w:body/></w:wordDocument>';
  const EXCEL_2003 =
    '<?xml version="1.0"?>\n<?mso-application progid="Excel.Sheet"?>\n' +
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
    '<Worksheet ss:Name="a"><Table><Row><Cell ss:Formula="=cmd|\' /C calc\'!A0"/></Row></Table></Worksheet></Workbook>';
  const semInstrucao = (xml: string) => xml.replace(/<\?mso-application[^?]*\?>/, '');

  it.each([
    ['Flat OPC do Word com o projeto VBA', FLAT_OPC],
    ['Word 2003 XML com o VBA em editdata.mso', WORD_2003],
    ['planilha XML do Excel 2003 com fórmula DDE', EXCEL_2003],
    // Sem a instrução, o namespace ainda diz que é Office (quem abre no Word ou no Excel vê o documento)
    ['Word 2003 sem a instrução', semInstrucao(WORD_2003)],
    ['Excel 2003 sem a instrução', semInstrucao(EXCEL_2003)],
    [
      'Visio XML',
      '<VisioDocument xmlns="http://schemas.microsoft.com/visio/2003/core"><VBProjectData/></VisioDocument>',
    ],
    // O LibreOffice também escolhe pelo conteúdo: ODF plano, com macro Basic em <office:scripts>
    [
      'ODF plano do LibreOffice com macro',
      '<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
        'xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0">' +
        '<office:scripts><office:script script:language="ooo:Basic"/></office:scripts>' +
        '<office:body><office:text/></office:body></office:document>',
    ],
    // Como o LibreOffice grava o .fods: a raiz declara também XHTML, XLink e MathML, e a frase que
    // ajuda é a do Office, não a lista de aceitos (que diz que XML é aceito)
    [
      'ODF plano como o LibreOffice grava',
      '<?xml version="1.0" encoding="UTF-8"?>\n<office:document ' +
        'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:xhtml="http://www.w3.org/1999/xhtml" ' +
        'xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:math="http://www.w3.org/1998/Math/MathML" ' +
        'office:mimetype="application/vnd.oasis.opendocument.spreadsheet"><office:body><office:spreadsheet/>' +
        '</office:body></office:document>',
    ],
    // A instrução sozinha já leva ao Office; a do InfoPath busca o formulário (com código) no endereço dela
    ['só a instrução do Office', '<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook/>'],
    ['instrução do InfoPath', '<?mso-infoPathSolution href="http://atacante/f.xsn"?><my:campos xmlns:my="urn:x"/>'],
    // O namespace com referência numérica é o mesmo namespace para o Word
    [
      'namespace escrito com &#...;',
      '<pkg:package xmlns:pkg="http://schemas.microsoft.com/&#111;ffice/2006/xmlPackage"><pkg:part/></pkg:package>',
    ],
  ])('%s é recusado: é documento do Office, não XML de nota', (_caso, conteudo) => {
    expect(conferir(texto(conteudo))).toEqual(OFFICE_EM_XML);
  });

  it.each([
    ['vbaProject', '<pacote><parte nome="/word/vbaProject.bin"/></pacote>'],
    ['vbaProject com referência numérica', '<pacote><parte nome="/word/vba&#80;roject.bin"/></pacote>'],
    ['macroEnabled', '<pacote><parte tipo="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></pacote>'],
    ['macrosheet', '<pacote><parte tipo="application/vnd.ms-excel.macrosheet+xml"/></pacote>'],
    ['ActiveX', '<pacote><parte tipo="application/vnd.ms-office.activeX+xml"/></pacote>'],
  ])('XML que declara parte de macro (%s), sem namespace do Office, também é recusado', (_caso, conteudo) => {
    expect(conferir(texto(conteudo))).toEqual(OFFICE_EM_XML);
  });

  it('a frase do Office em XML só sugere o que a lista aceita; o que não é do Office segue aceito', () => {
    expect(conferir(texto(FLAT_OPC), ['application/xml', DOCX])).toEqual(
      comMotivo('Arquivo do Office salvo como XML não é aceito. Salve como DOCX e envie de novo.'),
    );
    expect(conferir(texto(FLAT_OPC), ['application/xml'])).toEqual(
      comMotivo('Arquivo do Office salvo como XML não é aceito.'),
    );
    // NFS-e de prefeitura com serviço em .NET (WCF) traz namespace da Microsoft que não é do Office
    const nfseWcf =
      '<ConsultarNfseResult xmlns="http://schemas.datacontract.org/2004/07/Nfse" ' +
      'xmlns:a="http://schemas.microsoft.com/2003/10/Serialization/Arrays"><a:string>1</a:string></ConsultarNfseResult>';
    expect(conferir(texto(nfseWcf))).toEqual(XML);
    // "ActiveX" no texto do extrato (nome de loja) não é controle ActiveX
    const ofxComLoja = '<OFX><BANKMSGSRSV1><STMTTRN><MEMO>ACADEMIA ACTIVEX</MEMO></STMTTRN></BANKMSGSRSV1></OFX>';
    expect(conferir(texto(ofxComLoja))).toEqual(OFX);
  });

  it.each([
    'http://www.w3.org/1999/xhtml',
    'http://www.w3.org/2000/svg',
    'http://www.w3.org/1998/Math/MathML',
    'http://www.w3.org/1999/xlink',
    'http://www.w3.org/2001/XInclude',
  ])('namespace que o navegador executa ou busca (%s) é recusado em qualquer elemento', (ns) => {
    expect(conferir(texto(`<nfeProc><x xmlns="${ns}"><script>alert(1)</script></x></nfeProc>`))).toEqual(
      FORA_DAS_PLANILHAS,
    );
  });

  it('namespace escrito com referência numérica, e folha de estilo, também', () => {
    expect(conferir(texto('<nfeProc><x xmlns="http://www.w3.org/1999/&#x78;html"><script/></x></nfeProc>'))).toEqual(
      FORA_DAS_PLANILHAS,
    );
    expect(conferir(texto('<nfeProc><x xmlns="http://www.w3.org/2000/&#115;vg"/></nfeProc>'))).toEqual(
      FORA_DAS_PLANILHAS,
    );
    expect(conferir(texto('<a xmlns="http://www.w3.org/1999/&#88;HTML"/>'))).toEqual(FORA_DAS_PLANILHAS);
    expect(conferir(texto('<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="x.xsl"?><nfeProc/>'))).toEqual(
      FORA_DAS_PLANILHAS,
    );
    // referência enorme não derruba nada
    expect(conferir(texto('<nfeProc>&#99999999999999999999;&#xffffffffff;</nfeProc>'))).toEqual(XML);
  });

  it('XML em outra codificação declarada (UTF-7 esconde o DOCTYPE de quem lê byte a byte)', () => {
    const utf7 = '<?xml version="1.0" encoding="UTF-7"?>+ADw-!DOCTYPE a+AD4-<nfeProc/>';
    expect(conferir(texto(utf7))).toEqual(FORA_DE_UTF8);
    expect(conferir(texto("<?xml version='1.0' encoding='utf-16'?><nfeProc/>"))).toEqual(FORA_DE_UTF8);
    // a declaração esticada não esconde a codificação
    expect(conferir(texto(`<?xml version="1.0"${' '.repeat(300)}encoding="UTF-7"?><nfeProc/>`))).toEqual(FORA_DE_UTF8);
  });

  it('XML e CSV num pedaço de um buffer maior (o multer usa o pool para arquivo pequeno)', () => {
    // O resto do pool é de outra requisição: o que está fora do pedaço não conta
    const pool = Buffer.alloc(8192, 0x20);
    pool.write('<!DOCTYPE de outra requisição><html>\x00', 0, 'latin1');
    const nfe = Buffer.from(NFE);
    nfe.copy(pool, 1000);
    expect(conferir(pool.subarray(1000, 1000 + nfe.length))).toEqual(XML);
    const csv = Buffer.from('a;b\n1;2\n');
    csv.copy(pool, 3000);
    expect(conferir(pool.subarray(3000, 3000 + csv.length))).toEqual({ tipo: 'text/csv', extensao: 'csv' });
  });

  it('XML com NUL não é XML', () => {
    expect(conferir(texto('<nfeProc>\x00</nfeProc>'))).toEqual(FORA_DAS_PLANILHAS);
  });

  it('OFX 2 (XML com <?OFX ...?> ou raiz OFX) é OFX, não XML; OFX 1 pelo cabeçalho', () => {
    const v2 =
      '<?xml version="1.0" encoding="UTF-8"?>\n<?OFX OFXHEADER="200" VERSION="211" SECURITY="NONE"?>\n<OFX><BANKMSGSRSV1/></OFX>';
    expect(conferir(texto(v2))).toEqual(OFX);
    expect(conferir(texto('<?xml version="1.0"?><?OFX OFXHEADER="200"?><extrato/>'))).toEqual(OFX);
    expect(conferir(texto('<OFX><SIGNONMSGSRSV1/></OFX>'))).toEqual(OFX);
    const v1 = 'OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1>\r\n</OFX>';
    expect(conferir(latin1(v1))).toEqual(OFX);
    expect(conferir(texto('\ufeff\r\n' + v1))).toEqual(OFX);
    expect(conferir(latin1(v1 + '\x00'))).toEqual(FORA_DAS_PLANILHAS);
    expect(conferir(latin1(v1.replace('<OFX>', '<!DOCTYPE OFX><OFX>')))).toEqual(COM_DTD);
    // e o OFX 2 com DOCTYPE é recusado como qualquer XML
    expect(conferir(texto(v2.replace('<OFX>', '<!DOCTYPE OFX><OFX>')))).toEqual(COM_DTD);
  });

  it('cada um só onde a lista aceita', () => {
    expect(conferir(texto(NFE), DOCUMENTOS)).toEqual(FORA_DOS_DOCUMENTOS);
    expect(conferir(texto('<OFX/>'), ['application/xml'])).toEqual({
      recusa: 'Envie o arquivo como XML.',
      foraDaLista: true,
    });
    expect(conferir(texto(NFE), ['application/x-ofx'])).toEqual({
      recusa: 'Envie o arquivo como OFX.',
      foraDaLista: true,
    });
    expect(conferir(texto('OFXHEADER:100\r\n<OFX>'), ['application/xml', 'text/csv'])).toEqual({
      recusa: 'Envie o arquivo como XML ou CSV.',
      foraDaLista: true,
    });
  });
});

describe('CSV', () => {
  const CSV = { tipo: 'text/csv', extensao: 'csv' };

  it('aceita ponto e vírgula, vírgula e tab; UTF-8 com BOM; Latin-1 do Excel antigo; CRLF', () => {
    expect(conferir(texto('\ufeffdata;descrição;valor\r\n01/10/2026;Aluguel;1500,00\r\n'))).toEqual(CSV);
    expect(conferir(texto('data,valor\n2026-10-01,10.00\n'))).toEqual(CSV);
    expect(conferir(texto('data\tvalor\n01/10\t10\n'))).toEqual(CSV);
    expect(conferir(latin1('Data;Histórico;Valor\r\n01/10/2026;Tarifa ção;-12,50\r\n'))).toEqual(CSV);
    // "<" depois da primeira linha não importa
    expect(conferir(texto('a;b\n<c>;d\n'))).toEqual(CSV);
    // UTF-8 válido pode ter caractere de controle (só o Latin-1 é que não)
    expect(conferir(texto('a;b\n\x0cquebra de página;1\n'))).toEqual(CSV);
  });

  it.each([
    ['NUL no fim', texto('a;b\n1;2\n\x00')],
    ['Latin-1 com caractere de controle', latin1('a;b\nAção\x01;2\n')],
    ['primeira linha sem separador', texto('relatorio\na;b\n')],
    ['"<" na primeira linha', texto('a;<b>\n1;2\n')],
    ['vazio antes da primeira quebra', texto('\na;b\n')],
    [
      'RTF do Word (tem ";" na primeira linha)',
      texto('{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fnil Calibri;}}\n'),
    ],
    ['RTF com BOM', texto('\ufeff{\\rtvpn1 a;b}\n')],
  ])('%s não é CSV', (_caso, dados) => {
    expect(conferir(dados)).toEqual(FORA_DAS_PLANILHAS);
  });

  it('CSV que começa com "ID" é recusado: o Excel abre como SYLK, que roda macro do Excel 4', () => {
    // SYLK de verdade: Auto_open chamando EXEC
    const sylk = 'ID;P\r\nO;E\r\nNN;NAuto_open;ER101C1\r\nC;X1;Y101;EEXEC("calc.exe")\r\nC;X1;Y102;EHALT()\r\nE\r\n';
    expect(conferir(texto(sylk))).toEqual(SYLK);
    // O Excel decide pelas duas primeiras letras, maiúsculas: vale para qualquer coluna que comece com "ID"
    expect(conferir(texto('ID;Nome;Valor\r\n1;Ana;10\r\n'))).toEqual(SYLK);
    expect(conferir(texto('IDADE,NOME\n30,Ana\n'))).toEqual(SYLK);
    // e com o BOM antes (não dá para contar que o Excel pule o SYLK por causa dele)
    expect(conferir(texto('﻿ID;P\r\nC;X1;Y1;K1\r\nE\r\n'))).toEqual(SYLK);
    // Em minúsculas não é SYLK: segue CSV
    expect(conferir(texto('Id;Nome\n1;Ana\n'))).toEqual(CSV);
    expect(conferir(texto('idade;nome\n30;Ana\n'))).toEqual(CSV);
    // onde CSV nem é aceito, a frase é a dos aceitos
    expect(conferir(texto(sylk), DOCUMENTOS)).toEqual(FORA_DOS_DOCUMENTOS);
  });

  it('UTF-16 é recusado com o caminho para UTF-8 (onde algum texto é aceito)', () => {
    const le = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a;b\n1;2\n', 'utf16le')]));
    const be = new Uint8Array(
      Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('a;b\n1;2\n', 'utf16le').swap16()]),
    );
    expect(conferir(le)).toEqual(EM_UTF16);
    expect(conferir(be)).toEqual(EM_UTF16);
    expect(conferir(le, ['application/xml'])).toEqual(EM_UTF16);
    expect(conferir(le, DOCUMENTOS)).toEqual(FORA_DOS_DOCUMENTOS);
  });

  it('PDF, foto e ZIP nunca viram CSV, mesmo com separador na primeira linha', () => {
    const soCsv: TipoDeDocumento[] = ['text/csv'];
    const foraDoCsv = { recusa: 'Envie o arquivo como CSV.', foraDaLista: true };
    expect(conferir(texto('%PDF-1.7;a,b\n1;2\n'), soCsv)).toEqual(foraDoCsv);
    expect(conferir(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x3b, 0x2c]), soCsv)).toEqual(
      foraDoCsv,
    );
    expect(conferir(latin1('\xff\xd8\xff;a,b'), soCsv)).toEqual(foraDoCsv);
    expect(conferir(planilha(), soCsv)).toEqual(foraDoCsv);
    expect(conferir(texto('PK\x03\x04;a,b\n'), soCsv)).toEqual(foraDoCsv);
  });
});

describe('a lista do módulo manda', () => {
  it('foto e PDF reconhecidos só passam se estiverem na lista', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
    const pdf = texto('%PDF-1.7\n');
    expect(conferir(jpeg)).toEqual({ tipo: 'image/jpeg', extensao: 'jpg' });
    expect(conferir(pdf, DOCUMENTOS)).toEqual({ tipo: 'application/pdf', extensao: 'pdf' });
    expect(conferir(pdf, ['text/csv'])).toEqual({ recusa: 'Envie o arquivo como CSV.', foraDaLista: true });
    expect(conferir(jpeg, ['application/pdf'])).toEqual({ recusa: 'Envie o arquivo como PDF.', foraDaLista: true });
    expect(conferir(jpeg, ['application/pdf', 'image/png'])).toEqual({
      recusa: 'Envie o arquivo como PDF ou imagem (PNG).',
      foraDaLista: true,
    });
    expect(conferir(texto('MZ\x90\x00 executável'))).toEqual(FORA_DAS_PLANILHAS);
    expect(conferir(new Uint8Array(0))).toEqual(FORA_DAS_PLANILHAS);
  });

  it('lista vazia é erro de programação', () => {
    expect(() => tipoDeDocumentoPeloConteudo(texto('%PDF-1.7'), [])).toThrow();
  });

  it('a extensão de cada tipo e como cada um abre', () => {
    expect(EXTENSAO_DE_DOCUMENTO).toEqual({
      'application/pdf': 'pdf',
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/heic': 'heic',
      [XLSX]: 'xlsx',
      [DOCX]: 'docx',
      'application/xml': 'xml',
      'application/x-ofx': 'ofx',
      'text/csv': 'csv',
    });
    for (const tipo of FOTOS_E_PDF) expect(opcoesParaAbrir(tipo)).toEqual({ disposicao: 'inline', tipo });
    for (const tipo of [XLSX, DOCX, 'application/xml', 'application/x-ofx', 'text/csv', 'toString', 'image/svg+xml']) {
      expect(opcoesParaAbrir(tipo)).toEqual({ disposicao: 'attachment', tipo });
    }
  });
});
