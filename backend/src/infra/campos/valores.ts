import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
} from 'class-validator';

// Mais regras de campo do contrato (docs/desenho.md, 0.2), para os campos
// opcionais dos cadastros: texto com limite, número com casas, cor e
// booleano. Num campo opcional, "" vira null (o CRUD antigo, S:3759), e null
// limpa; ausente não muda nada. O campo que não aceita null (uma coluna NOT
// NULL) usa `obrigatorioSePresente`: ausente passa, null não.

type Valor = { value: unknown };

const SEM_MARCACAO = /^[^<>]*$/;
const CONTROLE = /\p{Cc}/u;

/**
 * Sem caractere de controle: numa linha só (o nome, o bairro), nenhum; em
 * várias (a bio), só a quebra de linha e o tab.
 */
export function semControle(texto: string, variasLinhas: boolean): boolean {
  return !CONTROLE.test(variasLinhas ? texto.replace(/[\n\r\t]/g, '') : texto);
}

function maiuscula(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/** "" e só espaços viram null; o resto, aparado. */
function vazioViraNulo({ value }: Valor): unknown {
  if (typeof value !== 'string') return value;
  const aparado = value.trim();
  return aparado === '' ? null : aparado;
}

export interface OpcoesDoTexto {
  maximo: number;
  /** Recusa < e > (o campo que alguma tela mostra como nome) */
  semMarcacao?: boolean;
  /** Várias linhas (bio, observação); sem isto, uma linha só */
  variasLinhas?: boolean;
}

/** Texto opcional com teto, aparado; "" vira null (limpa). */
export function CampoTexto(rotulo: string, opcoes: OpcoesDoTexto): PropertyDecorator {
  return applyDecorators(
    Transform(vazioViraNulo),
    IsOptional(),
    IsString({ message: `${maiuscula(rotulo)} deve ser um texto.` }),
    MaxLength(opcoes.maximo, { message: `${maiuscula(rotulo)} pode ter até ${opcoes.maximo} caracteres.` }),
    ValidateBy({
      name: 'semControle',
      validator: {
        validate: (valor: unknown) => typeof valor !== 'string' || semControle(valor, opcoes.variasLinhas ?? false),
        defaultMessage: () => `${maiuscula(rotulo)} tem um caractere que não vale.`,
      },
    }),
    ...(opcoes.semMarcacao
      ? [Matches(SEM_MARCACAO, { message: `${maiuscula(rotulo)} não pode ter os caracteres < e >.` })]
      : []),
  );
}

export interface OpcoesDoNumero {
  minimo: number;
  maximo: number;
  /** Casas decimais aceitas */
  casas: number;
  /** A coluna é NOT NULL: ausente passa, null e "" não */
  obrigatorioSePresente?: boolean;
}

/**
 * Número (ou texto numérico, como "160,5" não: "160.5") opcional, com
 * mínimo, máximo e casas. Regra `dinheiro` com {0, 9999999.99, 2}; `percentual`
 * com {0, 100, 2}.
 */
export function CampoNumero(rotulo: string, opcoes: OpcoesDoNumero): PropertyDecorator {
  const obrigatorio = opcoes.obrigatorioSePresente ?? false;
  return applyDecorators(
    Transform(({ value }: Valor) => {
      if (typeof value !== 'string') return value;
      const aparado = value.trim();
      if (aparado === '') return null;
      return /^-?\d+(\.\d+)?$/.test(aparado) ? Number(aparado) : value;
    }),
    obrigatorio ? ValidateIf((_objeto, valor) => valor !== undefined) : IsOptional(),
    IsNumber(
      { allowNaN: false, allowInfinity: false, maxDecimalPlaces: opcoes.casas },
      {
        message: `${maiuscula(rotulo)} deve ser um número${opcoes.casas > 0 ? ` com até ${opcoes.casas} casas decimais` : ' inteiro'}.`,
      },
    ),
    Min(opcoes.minimo, { message: `${maiuscula(rotulo)} não pode ser menor que ${opcoes.minimo}.` }),
    Max(opcoes.maximo, { message: `${maiuscula(rotulo)} não pode passar de ${opcoes.maximo}.` }),
  );
}

/** Sim ou não, numa coluna NOT NULL: ausente não muda; null não vale. */
export function CampoBooleano(rotulo: string): PropertyDecorator {
  return applyDecorators(
    ValidateIf((_objeto, valor) => valor !== undefined),
    IsBoolean({ message: `${maiuscula(rotulo)} deve ser sim ou não (true ou false).` }),
  );
}

/** Regra `cor`: #RRGGBB, numa coluna NOT NULL (ausente não muda; null não vale). */
export function CampoCor(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: Valor) => (typeof value === 'string' ? value.trim() : value)),
    ValidateIf((_objeto, valor) => valor !== undefined),
    IsString({ message: 'Cor inválida: use o formato #RRGGBB.' }),
    Matches(/^#[0-9A-Fa-f]{6}$/, { message: 'Cor inválida: use o formato #RRGGBB.' }),
  );
}
