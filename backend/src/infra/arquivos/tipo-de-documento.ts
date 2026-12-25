import { isUtf8 } from 'node:buffer';
import { crc32, inflateRawSync } from 'node:zlib';
import type { OpcoesDaUrl } from './armazenamento.js';
import { comeca, EXTENSAO, tipoPeloConteudo, type TipoDeArquivo } from './tipo-pelo-conteudo.js';

/**
 * Os documentos que os módulos trocam com a clínica: o que o anexo do
 * paciente aceita (foto e PDF) mais planilha XLSX, documento
 * DOCX, XML de nota fiscal, extrato OFX e CSV. O tipo sai do conteúdo, nunca
 * do nome nem do que o navegador declarou, e só vale se estiver na lista do
 * módulo. O servidor não abre o arquivo para mais nada: só lê o bastante para
 * dizer o tipo e recusar o que leva código (macro, ActiveX, DTD, documento do
 * Office salvo como XML, SYLK disfarçado de CSV).
 */
export type TipoDeDocumento =
  | TipoDeArquivo
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'application/xml'
  | 'application/x-ofx'
  | 'text/csv';

export const EXTENSAO_DE_DOCUMENTO: Record<TipoDeDocumento, string> = {
  ...EXTENSAO,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/xml': 'xml',
  'application/x-ofx': 'ofx',
  'text/csv': 'csv',
};

/** O tipo aceito, com a extensão da chave no balde. */
export interface TipoConferido {
  tipo: TipoDeDocumento;
  extensao: string;
}

/**
 * A recusa, numa frase que a API mostra como está. `foraDaLista`: o conteúdo
 * não é de nenhum tipo aceito e a frase só lista os aceitos (quem chama pode
 * trocá-la pela sua); falso quando a frase explica o problema do arquivo
 * (macro, Office antigo, DOCTYPE...).
 */
export interface RecusaDoTipo {
  recusa: string;
  foraDaLista: boolean;
}

const PDF = 'application/pdf' as const;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' as const;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' as const;
const XML = 'application/xml' as const;
const OFX = 'application/x-ofx' as const;
const CSV = 'text/csv' as const;

/** PDF e foto abrem na aba; o resto (planilha, DOCX, XML, OFX, CSV) só baixa, com o tipo dito pelo servidor. */
export function opcoesParaAbrir(tipo: string): OpcoesDaUrl {
  return Object.hasOwn(EXTENSAO, tipo) ? { disposicao: 'inline', tipo } : { disposicao: 'attachment', tipo };
}

export function tipoDeDocumentoPeloConteudo(
  dados: Uint8Array,
  permitidos: readonly TipoDeDocumento[],
): TipoConferido | RecusaDoTipo {
  if (permitidos.length === 0) throw new Error('Nenhum tipo de documento permitido');
  const aceita = new Set(permitidos);
  const c: Conferencia = { aceita, fora: { recusa: fraseDosAceitos(aceita), foraDaLista: true } };

  // Os binários primeiro: PDF, foto, OLE2 e ZIP nunca chegam às regras de texto
  const simples = tipoPeloConteudo(dados);
  if (simples) return decidir(c, simples);
  const office = [XLSX, DOCX].filter((t) => aceita.has(t));
  if (comeca(dados, OLE2)) {
    // XLS e DOC antigos, e o XLSX ou DOCX com senha (que vai cifrado dentro de um OLE2)
    if (office.length === 0) return c.fora;
    const formatos = [...office, ...(aceita.has(PDF) ? [PDF] : [])].map((t) => ROTULO[t]);
    return recusar(
      `Arquivo do Office antigo (XLS, DOC) ou protegido por senha não é aceito. ` +
        `Salve como ${emLista(formatos)}, sem senha, e envie de novo.`,
    );
  }
  if (comeca(dados, ZIP)) return office.length === 0 ? c.fora : ooxml(dados, c);
  if (comeca(dados, [0xff, 0xfe]) || comeca(dados, [0xfe, 0xff])) {
    return TEXTO.some((t) => aceita.has(t))
      ? recusar('O arquivo de texto está em UTF-16. Salve em UTF-8 e envie de novo.')
      : c.fora;
  }
  return texto(dados, c);
}

interface Conferencia {
  aceita: ReadonlySet<TipoDeDocumento>;
  /** A recusa de quando o conteúdo não é de nenhum tipo aceito */
  fora: RecusaDoTipo;
}

function decidir(c: Conferencia, tipo: TipoDeDocumento): TipoConferido | RecusaDoTipo {
  return c.aceita.has(tipo) ? { tipo, extensao: EXTENSAO_DE_DOCUMENTO[tipo] } : c.fora;
}

function recusar(recusa: string): RecusaDoTipo {
  return { recusa, foraDaLista: false };
}

const ROTULO: Record<TipoDeDocumento, string> = {
  'application/pdf': 'PDF',
  'image/jpeg': 'JPG',
  'image/png': 'PNG',
  'image/heic': 'HEIC',
  'image/webp': 'WebP',
  [XLSX]: 'XLSX',
  [DOCX]: 'DOCX',
  [XML]: 'XML',
  [OFX]: 'OFX',
  [CSV]: 'CSV',
};
const IMAGENS: TipoDeDocumento[] = ['image/jpeg', 'image/png', 'image/heic', 'image/webp'];
const OUTROS: TipoDeDocumento[] = [XLSX, DOCX, XML, OFX, CSV];
const TEXTO: TipoDeDocumento[] = [XML, OFX, CSV];

/** "Envie o arquivo como PDF, imagem (JPG, PNG, HEIC ou WebP), XLSX, XML, OFX ou CSV." */
function fraseDosAceitos(aceita: ReadonlySet<TipoDeDocumento>): string {
  const imagens = IMAGENS.filter((t) => aceita.has(t)).map((t) => ROTULO[t]);
  const partes = [
    ...(aceita.has(PDF) ? [ROTULO[PDF]] : []),
    ...(imagens.length > 0 ? [`imagem (${emLista(imagens)})`] : []),
    ...OUTROS.filter((t) => aceita.has(t)).map((t) => ROTULO[t]),
  ];
  return `Envie o arquivo como ${emLista(partes)}.`;
}

function emLista(itens: string[]): string {
  return itens.length > 1 ? `${itens.slice(0, -1).join(', ')} ou ${itens[itens.length - 1]}` : (itens[0] ?? '');
}

// ---------- XLSX e DOCX: o diretório central do ZIP ----------

const OLE2 = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const ASSINATURA_DO_FIM = 0x06054b50;
const ASSINATURA_CENTRAL = 0x02014b50;
const ASSINATURA_LOCAL = 0x04034b50;
// O registro do fim tem 22 bytes mais um comentário de até 65.535
const COMENTARIO_MAXIMO = 0xffff;
// Só o [Content_Types].xml é aberto, e só até este tamanho
const LIMITE_DOS_TIPOS = 1024 * 1024;

interface EntradaDoZip {
  /** Minúsculo, com "/" e sem barra no começo: as partes do Office não distinguem maiúscula */
  nome: string;
  nomeBruto: Uint8Array;
  metodo: number;
  crc: number;
  comprimido: number;
  tamanho: number;
  local: number;
}

function ooxml(dados: Uint8Array, c: Conferencia): TipoConferido | RecusaDoTipo {
  const formatos = [XLSX, DOCX].filter((t) => c.aceita.has(t)).map((t) => ROTULO[t]);
  const corrompido = recusar(
    `Não deu para ler o arquivo: ele parece corrompido. Salve de novo como ${emLista(formatos)} e envie.`,
  );
  const vista = new DataView(dados.buffer, dados.byteOffset, dados.byteLength);
  const diretorio = diretorioDoZip(dados, vista);
  if (!diretorio) return corrompido;
  const nomes = diretorio.entradas.map((e) => e.nome);
  // Nome repetido: cada leitor pode ficar com uma das cópias
  if (new Set(nomes).size !== nomes.length) return corrompido;
  const tipos = diretorio.entradas.find((e) => e.nome === '[content_types].xml');
  const planilha = tipos !== undefined && nomes.includes('xl/workbook.xml');
  const documento = tipos !== undefined && nomes.includes('word/document.xml');
  // ZIP comum (ou as duas coisas ao mesmo tempo): não é planilha nem documento
  if (!tipos || planilha === documento) return c.fora;
  const tipo = planilha ? XLSX : DOCX;
  if (!c.aceita.has(tipo)) return c.fora;

  const comMacro = recusar(
    `${tipo === XLSX ? 'A planilha' : 'O documento'} tem macros ou controles ActiveX, que não são aceitos. ` +
      `Salve como ${ROTULO[tipo]} sem macros${c.aceita.has(PDF) ? ' ou em PDF' : ''} e envie de novo.`,
  );
  if (nomes.some(caminhoDeMacro)) return comMacro;
  const conteudo = lerEntrada(dados, vista, tipos);
  if (!conteudo) return corrompido;
  // Sem os NUL, o XML em UTF-16 vira ASCII e a busca vale para as duas codificações
  const declarados = minusculo(conteudo.filter((b) => b !== 0));
  // Referência numérica (macro&#69;nabled) esconderia o tipo da busca
  if (declarados.includes('&#')) return corrompido;
  if (/macroenabled|vbaproject|macrosheet|activex/.test(declarados)) return comMacro;
  return decidir(c, tipo);
}

/** VBA (em qualquer pasta), planilha de macro do Excel 4 e controle ActiveX. */
function caminhoDeMacro(nome: string): boolean {
  const partes = nome.split('/');
  return partes[partes.length - 1] === 'vbaproject.bin' || partes.includes('macrosheets') || partes.includes('activex');
}

/**
 * O diretório central, lido com cada limite conferido; undefined quando algo
 * não fecha (truncado, deslocamento fora do arquivo, contagem absurda, ZIP64,
 * sobra entre o diretório e o fim). Nunca lê fora do arquivo nem anda para trás.
 */
function diretorioDoZip(dados: Uint8Array, vista: DataView): { entradas: EntradaDoZip[]; inicio: number } | undefined {
  // O registro do fim, de trás para frente: o comentário dele vai até o último byte
  let fim = -1;
  for (let p = dados.length - 22; p >= 0 && p >= dados.length - 22 - COMENTARIO_MAXIMO; p--) {
    if (vista.getUint32(p, true) === ASSINATURA_DO_FIM && p + 22 + vista.getUint16(p + 20, true) === dados.length) {
      fim = p;
      break;
    }
  }
  if (fim < 0) return undefined;
  const total = vista.getUint16(fim + 10, true);
  const tamanho = vista.getUint32(fim + 12, true);
  const inicio = vista.getUint32(fim + 16, true);
  // O diretório termina onde o registro do fim começa (ZIP64 e vários discos não fecham aqui)
  if (inicio + tamanho !== fim) return undefined;
  const entradas: EntradaDoZip[] = [];
  let p = inicio;
  for (let i = 0; i < total; i++) {
    if (p + 46 > fim || vista.getUint32(p, true) !== ASSINATURA_CENTRAL) return undefined;
    const flags = vista.getUint16(p + 8, true);
    const comprimido = vista.getUint32(p + 20, true);
    const tamanhoDoNome = vista.getUint16(p + 28, true);
    const local = vista.getUint32(p + 42, true);
    // O cabeçalho local e os dados dele ficam antes do diretório
    if (local + 30 + comprimido > inicio) return undefined;
    const nomeBruto = dados.subarray(p + 46, p + 46 + tamanhoDoNome);
    // Caractere de controle no nome ("vbaProject.bin\0.xml") engana quem corta no NUL
    if (nomeBruto.some((b) => b < 0x20 || b === 0x7f)) return undefined;
    entradas.push({
      nome: Buffer.from(nomeBruto)
        .toString(flags & 0x800 ? 'utf8' : 'latin1')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .toLowerCase(),
      nomeBruto,
      metodo: vista.getUint16(p + 10, true),
      crc: vista.getUint32(p + 16, true),
      comprimido,
      tamanho: vista.getUint32(p + 24, true),
      local,
    });
    p += 46 + tamanhoDoNome + vista.getUint16(p + 30, true) + vista.getUint16(p + 32, true);
  }
  // Sobra dentro do diretório: um leitor que vá até o fim veria entradas que esta contagem não vê
  return p === fim ? { entradas, inicio } : undefined;
}

/**
 * O conteúdo de uma entrada pequena (guardada ou deflate), conferido contra o
 * cabeçalho local, o tamanho e o CRC; undefined se qualquer coisa diverge. A
 * saída do inflate tem teto: um ZIP-bomba para em 1 MB.
 */
function lerEntrada(dados: Uint8Array, vista: DataView, e: EntradaDoZip): Uint8Array | undefined {
  if (e.tamanho > LIMITE_DOS_TIPOS || e.comprimido > LIMITE_DOS_TIPOS) return undefined;
  if (vista.getUint32(e.local, true) !== ASSINATURA_LOCAL) return undefined;
  const flags = vista.getUint16(e.local + 6, true);
  const tamanhoDoNome = vista.getUint16(e.local + 26, true);
  const nome = dados.subarray(e.local + 30, e.local + 30 + tamanhoDoNome);
  // O cabeçalho local diz o mesmo que o diretório: quem lê pelo local não vê outro conteúdo
  if (vista.getUint16(e.local + 8, true) !== e.metodo || !iguais(nome, e.nomeBruto)) return undefined;
  const semDescritor = (flags & 0x08) === 0;
  if (
    semDescritor &&
    (vista.getUint32(e.local + 14, true) !== e.crc ||
      vista.getUint32(e.local + 18, true) !== e.comprimido ||
      vista.getUint32(e.local + 22, true) !== e.tamanho)
  ) {
    return undefined;
  }
  const inicio = e.local + 30 + tamanhoDoNome + vista.getUint16(e.local + 28, true);
  const bruto = dados.subarray(inicio, inicio + e.comprimido);
  let conteudo: Uint8Array;
  if (e.metodo === 0) {
    conteudo = bruto;
  } else if (e.metodo === 8) {
    try {
      conteudo = inflateRawSync(bruto, { maxOutputLength: LIMITE_DOS_TIPOS });
    } catch {
      return undefined;
    }
  } else {
    return undefined;
  }
  // O lido tem o tamanho declarado: guardado com "comprimido" diferente do
  // tamanho faria outro leitor ler bytes a mais ou a menos
  return conteudo.length === e.tamanho && crc32(conteudo) === e.crc ? conteudo : undefined;
}

function iguais(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

// ---------- XML, OFX e CSV ----------

const BOM_UTF8 = [0xef, 0xbb, 0xbf];
const ESPACOS = [0x20, 0x09, 0x0d, 0x0a];
const OFX_V1 = [...'OFXHEADER:'].map((letra) => letra.charCodeAt(0));
const RTF = [...'{\\rt'].map((letra) => letra.charCodeAt(0));
// Namespaces que fazem o navegador rodar ou buscar coisa (HTML, SVG, MathML, XLink, XInclude)
const NAMESPACES_ATIVOS = [
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1998/math/mathml',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/2001/xinclude',
];
const RAIZES_DE_PAGINA = ['html', 'xhtml', 'svg'];
// Documento do Office salvo como XML (Flat OPC do Word e do PowerPoint, Word e Excel 2003, Visio,
// InfoPath, o ODF plano do LibreOffice): no Windows a instrução mso-application leva o .xml ao
// programa do Office, e o Office e o LibreOffice o reconhecem pelo namespace, com macro e tudo. As
// partes de macro declaradas como no ZIP também entregam
const MARCAS_DO_OFFICE = [
  'mso-application',
  'mso-infopath',
  'schemas.microsoft.com/office/',
  'schemas.microsoft.com/visio/',
  'urn:schemas-microsoft-com:office:',
  'urn:oasis:names:tc:opendocument:xmlns:',
  'vbaproject',
  'macroenabled',
  'macrosheet',
  'vnd.ms-office.activex',
];
// O que pode vir antes da raiz, com o seu fecho: instrução (a declaração é uma) e comentário
const ANTES_DA_RAIZ: ReadonlyArray<readonly [string, string]> = [
  ['<?', '?>'],
  ['<!--', '-->'],
];
// As que escrevem "<!DOCTYPE" com os mesmos bytes do ASCII: a busca por DTD vale para elas
const CODIFICACOES = /^(utf-?8|us-ascii|ascii|iso-?8859-(1|15)|latin-?(1|9)|windows-1252|cp1252)$/;
// O Excel abre como SYLK (formato que roda macro do Excel 4) o texto que começa com "ID", mesmo num .csv
const SYLK = [0x49, 0x44];

function minusculo(dados: Uint8Array): string {
  return Buffer.from(dados.buffer, dados.byteOffset, dados.byteLength).toString('latin1').toLowerCase();
}

function texto(dados: Uint8Array, c: Conferencia): TipoConferido | RecusaDoTipo {
  let i = comeca(dados, BOM_UTF8) ? BOM_UTF8.length : 0;
  while (i < dados.length && ESPACOS.includes(dados[i] as number)) i++;
  if (comeca(dados, OFX_V1, i)) return ofxV1(dados, c);
  if (dados[i] === 0x3c) return xml(dados, i, c);
  return csv(dados, c);
}

/** DOCTYPE ou ENTITY em qualquer ponto: XXE e "billion laughs" no programa de quem abrir. */
function temDtd(t: string): boolean {
  return /<!(doctype|entity)/.test(t);
}

const DTD = 'XML com DOCTYPE ou ENTITY não é aceito. Envie o XML da nota como saiu do emissor.';

/** Extrato OFX 1.x: cabeçalho SGML ("OFXHEADER:100", "DATA:OFXSGML") e o corpo em tags. */
function ofxV1(dados: Uint8Array, c: Conferencia): TipoConferido | RecusaDoTipo {
  if (!c.aceita.has(OFX) || dados.includes(0)) return c.fora;
  if (temDtd(minusculo(dados))) return recusar(DTD);
  return decidir(c, OFX);
}

/** XML (NF-e, CT-e, NFS-e) ou OFX 2.x, que é XML com a instrução <?OFX ...?> ou a raiz OFX. */
function xml(dados: Uint8Array, inicio: number, c: Conferencia): TipoConferido | RecusaDoTipo {
  if ((!c.aceita.has(XML) && !c.aceita.has(OFX)) || dados.includes(0)) return c.fora;
  const t = minusculo(dados);
  // Página da web com DOCTYPE: não é XML de nota, é página
  if (/^<!doctype\s+html/.test(t.slice(inicio, inicio + 32))) return c.fora;
  if (temDtd(t)) return recusar(DTD);
  const codificacao = /^<\?xml\s[^?]*?encoding\s*=\s*["']([^"']*)["']/.exec(t.slice(inicio))?.[1];
  if (codificacao !== undefined && !CODIFICACOES.test(codificacao)) {
    // UTF-7 e companhia escondem "<!DOCTYPE" de quem lê byte a byte
    return recusar('O XML não está em UTF-8. Salve em UTF-8 e envie de novo.');
  }
  // Namespace e marca do Office também valem escritos com &#...;
  const semReferencias = t.replace(/&#(x[0-9a-f]+|[0-9]+);/g, (_, n: string) =>
    String.fromCodePoint(Math.min(n.startsWith('x') ? parseInt(n.slice(1), 16) : Number(n), 0x10ffff)).toLowerCase(),
  );
  // O Office antes do namespace ativo: o ODF do LibreOffice declara também XHTML e XLink, e a frase
  // que ajuda quem enviou é a do Office
  if (MARCAS_DO_OFFICE.some((marca) => semReferencias.includes(marca))) {
    const formatos = [XLSX, DOCX, PDF].filter((tipo) => c.aceita.has(tipo)).map((tipo) => ROTULO[tipo]);
    return recusar(
      'Arquivo do Office salvo como XML não é aceito.' +
        (formatos.length > 0 ? ` Salve como ${emLista(formatos)} e envie de novo.` : ''),
    );
  }
  // Folha de estilo (XSLT roda no navegador) e namespace ativo
  if (t.includes('<?xml-stylesheet') || NAMESPACES_ATIVOS.some((ns) => semReferencias.includes(ns))) return c.fora;

  // A raiz: depois da declaração, das instruções e dos comentários
  let p = inicio;
  let instrucaoOfx = false;
  for (;;) {
    while (p < t.length && ' \t\r\n'.includes(t[p] as string)) p++;
    const par = ANTES_DA_RAIZ.find(([abertura]) => t.startsWith(abertura, p));
    if (!par) break;
    const [abertura, fecho] = par;
    if (t.startsWith('<?ofx', p)) instrucaoOfx = true;
    // O fecho só vale depois da abertura inteira: "<!-->" e "<!--->" deixam o comentário aberto
    const fim = t.indexOf(fecho, p + abertura.length);
    if (fim < 0) return c.fora;
    p = fim + fecho.length;
  }
  const raiz = /^<([a-z_:][^\s/>]*)/.exec(t.slice(p, p + 256))?.[1];
  if (!raiz) return c.fora;
  const local = raiz.slice(raiz.lastIndexOf(':') + 1);
  if (RAIZES_DE_PAGINA.includes(local)) return c.fora;
  return decidir(c, instrucaoOfx || local === 'ofx' ? OFX : XML);
}

/**
 * CSV: texto em UTF-8 (ou Latin-1, sem caractere de controle além de tab, CR
 * e LF), sem NUL, com separador (; , ou tab) na primeira linha e sem "<" nela.
 * RTF disfarçado (que tem ";" na primeira linha) não passa, nem o que o Excel
 * abriria como SYLK.
 */
function csv(dados: Uint8Array, c: Conferencia): TipoConferido | RecusaDoTipo {
  if (!c.aceita.has(CSV) || dados.includes(0)) return c.fora;
  const inicio = comeca(dados, BOM_UTF8) ? BOM_UTF8.length : 0;
  if (comeca(dados, RTF, inicio)) return c.fora;
  // Com o BOM antes também: não dá para contar que o Excel deixe de ver o SYLK por causa dele
  if (comeca(dados, SYLK, inicio)) {
    return recusar(
      'O CSV não pode começar com "ID": o Excel abre como outro formato (SYLK). ' +
        'Escreva o título da primeira coluna em minúsculas e envie de novo.',
    );
  }
  let fim = inicio;
  while (fim < dados.length && dados[fim] !== 0x0a && dados[fim] !== 0x0d) fim++;
  const primeira = dados.subarray(inicio, fim);
  if (primeira.includes(0x3c) || !primeira.some((b) => b === 0x3b || b === 0x2c || b === 0x09)) return c.fora;
  if (!isUtf8(dados)) {
    for (const b of dados) {
      if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) return c.fora;
    }
  }
  return decidir(c, CSV);
}
