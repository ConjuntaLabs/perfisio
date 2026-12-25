import 'reflect-metadata';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ArrayMaxSize,
} from 'class-validator';
import { ErroDeNegocio } from './erro-de-negocio.js';
import { criarValidacao } from './validacao.js';

class SemMensagens {
  @IsString() @MaxLength(10) nome!: string;
  @IsOptional() @IsInt() @Min(1) @Max(5) nota?: number;
  @IsOptional() @IsIn(['a', 'b']) letra?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(2) @IsString({ each: true }) itens?: string[];
}

class ComMensagens {
  @IsString({ message: 'Diga o título.' }) @MaxLength(10, { message: 'Título longo demais.' }) titulo!: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(5) apelido?: string;
}

// Como os DTOs dos módulos escrevem: a frase da presença no @MinLength serve também ao campo ausente
class FormularioPublico {
  @IsString({ message: 'Informe o seu nome.' }) @MinLength(2, { message: 'Informe o seu nome.' }) nome!: string;
  @IsString() @MaxLength(120) email!: string;
}

class Cancelamento {
  @MinLength(3, { message: 'Diga por que o registro está sendo cancelado.' }) @MaxLength(500) motivo!: string;
}

async function falha(tipo: new () => object, corpo: Record<string, unknown>) {
  try {
    await criarValidacao().transform(corpo, { type: 'body', metatype: tipo });
  } catch (e) {
    if (e instanceof ErroDeNegocio) {
      const { erro } = e.getResponse() as { erro: string };
      return { mensagem: erro, codigo: e.codigo, campo: e.campo };
    }
    throw e;
  }
  throw new Error('passou sem erro');
}

describe('mensagens da validação de entrada', () => {
  it('campo ausente diz que falta, não o tamanho máximo (as regras de presença vêm antes)', async () => {
    expect(await falha(SemMensagens, {})).toEqual({
      mensagem: 'Campo obrigatório.',
      codigo: 'DADOS_INVALIDOS',
      campo: 'nome',
    });
    expect(await falha(SemMensagens, { nome: null })).toMatchObject({ mensagem: 'Campo obrigatório.' });
  });

  it('o motivo ausente responde com a frase do "pouco" do próprio DTO', async () => {
    expect(await falha(Cancelamento, {})).toMatchObject({
      mensagem: 'Diga por que o registro está sendo cancelado.',
      campo: 'motivo',
    });
  });

  it('formulário público: nome ausente pede o nome, em português', async () => {
    expect(await falha(FormularioPublico, { email: 'a@b.com' })).toMatchObject({
      mensagem: 'Informe o seu nome.',
      campo: 'nome',
    });
  });

  it('a regra sem mensagem própria sai em português, com o limite', async () => {
    expect((await falha(SemMensagens, { nome: 'x'.repeat(11) })).mensagem).toBe(
      'Texto longo demais (máximo de 10 caracteres).',
    );
    expect((await falha(SemMensagens, { nome: 5 })).mensagem).toBe('Deve ser um texto.');
    expect((await falha(SemMensagens, { nome: 'a', nota: 9 })).mensagem).toBe('O valor passa do máximo (5).');
    expect((await falha(SemMensagens, { nome: 'a', nota: 0 })).mensagem).toBe('O valor fica abaixo do mínimo (1).');
    expect((await falha(SemMensagens, { nome: 'a', nota: 2.5 })).mensagem).toBe('Deve ser um número inteiro.');
    expect((await falha(SemMensagens, { nome: 'a', letra: 'z' })).mensagem).toBe(
      'Valor não aceito. Use um destes: a, b.',
    );
    expect((await falha(SemMensagens, { nome: 'a', itens: ['1', '2', '3'] })).mensagem).toBe(
      'Itens demais (máximo de 2).',
    );
    expect((await falha(ComMensagens, { titulo: 'ok', apelido: 'ab' })).mensagem).toBe(
      'Texto curto demais (mínimo de 3 caracteres).',
    );
  });

  it('valor presente com dois defeitos: o de tipo explica primeiro', async () => {
    expect((await falha(SemMensagens, { nome: 'a', nota: 'muito' })).mensagem).toBe('Deve ser um número inteiro.');
  });

  it('a frase que o DTO escreveu continua valendo', async () => {
    expect((await falha(ComMensagens, {})).mensagem).toBe('Diga o título.');
    expect((await falha(ComMensagens, { titulo: 'x'.repeat(11) })).mensagem).toBe('Título longo demais.');
  });

  it('nenhuma resposta leva o texto padrão em inglês', async () => {
    for (const corpo of [
      {},
      { nome: 3 },
      { nome: 'x'.repeat(20) },
      { nome: 'a', nota: 'x' },
      { nome: 'a', letra: 1 },
    ]) {
      expect((await falha(SemMensagens, corpo)).mensagem).not.toMatch(/must|should|characters/);
    }
  });

  it('campo desconhecido sai do corpo, sem erro (o front manda campos a mais: desenho 0.1)', async () => {
    const limpo = await criarValidacao().transform(
      { nome: 'a', intruso: 1, preco: null },
      { type: 'body', metatype: SemMensagens },
    );
    expect(limpo).toEqual({ nome: 'a' });
    expect(limpo).toBeInstanceOf(SemMensagens);
  });
});
