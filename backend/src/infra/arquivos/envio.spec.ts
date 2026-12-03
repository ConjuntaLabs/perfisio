import { HttpStatus } from '@nestjs/common';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';
import { ArmazenamentoEmMemoria } from './armazenamento.js';
import { conferirArquivo, guardarComLinha, type ArquivoEnviado, type RegrasDoArquivo } from './envio.js';

const PDF = Buffer.from('%PDF-1.7\n%âãÏÓ\nbalancete');
const CSV = Buffer.from('data;valor\n01/10/2026;10,00\n');
const MB = 1024 * 1024;
const REGRAS: RegrasDoArquivo = { maxBytes: 20 * MB, permitidos: ['application/pdf', 'text/csv'] };

const arquivo = (buffer: Buffer, originalname = 'documento.pdf', size = buffer.length): ArquivoEnviado => ({
  buffer,
  originalname,
  size,
});

/** O erro que a conferência lança, com o status e o corpo que a API devolve. */
function recusa(fn: () => unknown): { status: number; corpo: unknown } {
  try {
    fn();
  } catch (erro) {
    if (erro instanceof ErroDeNegocio) return { status: erro.getStatus(), corpo: erro.getResponse() };
    throw erro;
  }
  throw new Error('a conferência deixou passar');
}

describe('conferência do arquivo enviado', () => {
  it('sem arquivo, ou com arquivo vazio: 422 ARQUIVO_OBRIGATORIO no campo arquivo', () => {
    const esperado = {
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      corpo: { error: 'Escolha o arquivo.', codigo: 'ARQUIVO_OBRIGATORIO', campo: 'arquivo' },
    };
    expect(recusa(() => conferirArquivo(undefined, REGRAS))).toEqual(esperado);
    expect(recusa(() => conferirArquivo(arquivo(Buffer.alloc(0)), REGRAS))).toEqual(esperado);
  });

  it('exatamente o tamanho máximo passa; um byte a mais é 413 ARQUIVO_GRANDE_DEMAIS', () => {
    expect(conferirArquivo(arquivo(PDF), { ...REGRAS, maxBytes: PDF.length }).tipo).toBe('application/pdf');
    expect(recusa(() => conferirArquivo(arquivo(PDF), { ...REGRAS, maxBytes: PDF.length - 1 }))).toEqual({
      status: HttpStatus.PAYLOAD_TOO_LARGE,
      corpo: {
        error: `O arquivo passa de ${PDF.length - 1} bytes.`,
        codigo: 'ARQUIVO_GRANDE_DEMAIS',
        campo: 'arquivo',
      },
    });
    // o tamanho que o multer contou (sem alocar 20 MB no teste)
    expect(recusa(() => conferirArquivo(arquivo(PDF, 'x.pdf', 20 * MB + 1), REGRAS)).corpo).toMatchObject({
      error: 'O arquivo passa de 20 MB.',
    });
    expect(conferirArquivo(arquivo(PDF, 'x.pdf', 20 * MB), REGRAS).tipo).toBe('application/pdf');
    expect(
      recusa(() => conferirArquivo(arquivo(PDF, 'x.pdf', 30 * MB + 1), { ...REGRAS, maxBytes: 30 * MB })).corpo,
    ).toMatchObject({ error: 'O arquivo passa de 30 MB.' });
    expect(
      recusa(() => conferirArquivo(arquivo(PDF, 'x.pdf', 2 * MB), { ...REGRAS, maxBytes: 1.5 * MB })).corpo,
    ).toMatchObject({ error: 'O arquivo passa de 1,5 MB.' });
  });

  it('o tipo sai do conteúdo, nunca do nome: página chamada .pdf é 422; CSV chamado .pdf é CSV', () => {
    expect(recusa(() => conferirArquivo(arquivo(Buffer.from('<html><script>'), 'nota.pdf'), REGRAS))).toEqual({
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      corpo: { error: 'Envie o arquivo como PDF ou CSV.', codigo: 'TIPO_DE_ARQUIVO_INVALIDO', campo: 'arquivo' },
    });
    expect(conferirArquivo(arquivo(CSV, 'extrato.pdf'), REGRAS)).toEqual({
      tipo: 'text/csv',
      extensao: 'csv',
      nome: 'extrato.pdf.csv',
    });
  });

  it('mensagemDeTipo troca só a frase dos aceitos; a recusa com motivo fica', () => {
    const regras = { ...REGRAS, mensagemDeTipo: 'Envie o extrato em CSV ou o PDF do banco.' };
    expect(recusa(() => conferirArquivo(arquivo(Buffer.from('MZ\x90\x00')), regras)).corpo).toEqual({
      error: 'Envie o extrato em CSV ou o PDF do banco.',
      codigo: 'TIPO_DE_ARQUIVO_INVALIDO',
      campo: 'arquivo',
    });
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a;b\n', 'utf16le')]);
    expect(recusa(() => conferirArquivo(arquivo(utf16), regras)).corpo).toEqual({
      error: 'O arquivo de texto está em UTF-16. Salve em UTF-8 e envie de novo.',
      codigo: 'TIPO_DE_ARQUIVO_INVALIDO',
      campo: 'arquivo',
    });
  });

  it('devolve o nome para guardar e baixar: sem caminho e terminando na extensão do tipo', () => {
    expect(conferirArquivo(arquivo(PDF, '../../etc/Balancete março.pdf'), REGRAS).nome).toBe('Balancete março.pdf');
    expect(conferirArquivo(arquivo(CSV, 'nota.html'), REGRAS).nome).toBe('nota.html.csv');
    expect(conferirArquivo(arquivo(PDF, ''), REGRAS).nome).toBe('arquivo.pdf');
  });
});

/** Armazenamento em memória que registra a ordem das operações. */
class ArmazenamentoQueAnota extends ArmazenamentoEmMemoria {
  readonly operacoes: string[] = [];
  falharAoGuardar = false;
  falharAoApagar = false;

  override async guardar(chave: string, conteudo: Uint8Array, tipo: string): Promise<void> {
    this.operacoes.push(`guardar ${chave}`);
    if (this.falharAoGuardar) throw new Error('balde fora do ar');
    await super.guardar(chave, conteudo, tipo);
  }

  override async apagar(chave: string): Promise<void> {
    this.operacoes.push(`apagar ${chave}`);
    if (this.falharAoApagar) throw new Error('balde fora do ar');
    await super.apagar(chave);
  }
}

describe('guardar o objeto junto com a linha', () => {
  const CHAVE = 'documentos/clinica-1/doc-1.pdf';

  it('guarda antes de gravar e devolve o que a gravação devolveu', async () => {
    const balde = new ArmazenamentoQueAnota();
    const linha = await guardarComLinha(balde, CHAVE, PDF, 'application/pdf', async () => {
      // a linha só é gravada com o objeto já no balde
      expect(balde.arquivos.get(CHAVE)?.tipo).toBe('application/pdf');
      return { id: 'doc-1' };
    });
    expect(linha).toEqual({ id: 'doc-1' });
    expect(balde.operacoes).toEqual([`guardar ${CHAVE}`]);
    expect(Buffer.from(balde.arquivos.get(CHAVE)!.conteudo).equals(PDF)).toBe(true);
  });

  it('a gravação falhou: o objeto sai do balde e o mesmo erro segue', async () => {
    const balde = new ArmazenamentoQueAnota();
    const conflito = new ErroDeNegocio('ID_EM_USO', 'Este id já foi usado.', HttpStatus.CONFLICT);
    await expect(
      guardarComLinha(balde, CHAVE, PDF, 'application/pdf', async () => {
        throw conflito;
      }),
    ).rejects.toBe(conflito);
    expect(balde.arquivos.has(CHAVE)).toBe(false);
    expect(balde.operacoes).toEqual([`guardar ${CHAVE}`, `apagar ${CHAVE}`]);
  });

  it('a exclusão também falhou: o erro que segue é o da gravação', async () => {
    const balde = new ArmazenamentoQueAnota();
    balde.falharAoApagar = true;
    const doBanco = Object.assign(new Error('violates check constraint'), { code: '23514' });
    await expect(
      guardarComLinha(balde, CHAVE, PDF, 'application/pdf', async () => {
        throw doBanco;
      }),
    ).rejects.toBe(doBanco);
  });

  it('o balde recusou: a linha nem é gravada', async () => {
    const balde = new ArmazenamentoQueAnota();
    balde.falharAoGuardar = true;
    const gravar = vi.fn(async () => 'linha');
    await expect(guardarComLinha(balde, CHAVE, PDF, 'application/pdf', gravar)).rejects.toThrow('balde fora do ar');
    expect(gravar).not.toHaveBeenCalled();
    expect(balde.operacoes).toEqual([`guardar ${CHAVE}`]);
  });
});
