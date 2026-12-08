import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDefined,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateBy,
  ValidateIf,
} from 'class-validator';
import { minusculo } from '../ids/ids.js';

// Mais regras de campo do contrato (docs/desenho.md, 0.2): texto com limite,
// número com casas, cor, booleano, data, hora, duração, id e lista fechada.
// O campo é opcional por padrão: "" vira null (o CRUD antigo, S:3759), e
// null limpa; ausente não muda nada. O campo que não aceita null (uma coluna
// NOT NULL, no PUT) usa `obrigatorioSePresente`: ausente passa, null não. O
// que tem de vir (o POST) usa `obrigatorio`.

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

/** "" e só espaços continuam texto, aparado: o campo exigido recusa o vazio */
function aparado({ value }: Valor): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * Presença do campo. Sem nada, opcional: ausente e null passam, e "" vira
 * null. `obrigatorio`: tem de vir. `obrigatorioSePresente`: ausente passa (o
 * PUT não muda), null não (a coluna é NOT NULL).
 */
export interface Presenca {
  obrigatorio?: boolean;
  obrigatorioSePresente?: boolean;
}

function exigido(p: Presenca): boolean {
  return p.obrigatorio === true || p.obrigatorioSePresente === true;
}

/** O ""-vira-null do opcional (aparado no exigido) e a regra de presença */
function presenca(p: Presenca): PropertyDecorator[] {
  if (p.obrigatorio) return [Transform(aparado)];
  if (p.obrigatorioSePresente) {
    return [Transform(aparado), ValidateIf((_objeto: object, valor: unknown) => valor !== undefined)];
  }
  return [Transform(vazioViraNulo), IsOptional()];
}

export interface OpcoesDoTexto extends Presenca {
  maximo: number;
  /** Pelo menos tantos caracteres, depois de aparado (o exigido: 1) */
  minimo?: number;
  /** Recusa < e > (o campo que alguma tela mostra como nome) */
  semMarcacao?: boolean;
  /** Várias linhas (bio, observação, SOAP); sem isto, uma linha só */
  variasLinhas?: boolean;
}

/** Texto com teto, aparado. Opcional por padrão: "" vira null (limpa). */
export function CampoTexto(rotulo: string, opcoes: OpcoesDoTexto): PropertyDecorator {
  const minimo = opcoes.minimo ?? (exigido(opcoes) ? 1 : 0);
  return applyDecorators(
    ...presenca(opcoes),
    IsString({ message: exigido(opcoes) ? `Informe ${rotulo}.` : `${maiuscula(rotulo)} deve ser um texto.` }),
    ...(minimo > 0
      ? [
          MinLength(minimo, {
            message:
              minimo > 1 ? `${maiuscula(rotulo)} precisa de pelo menos ${minimo} caracteres.` : `Informe ${rotulo}.`,
          }),
        ]
      : []),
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
  /** Tem de vir (o POST): ausente, null e "" não passam */
  obrigatorio?: boolean;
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
    ...(opcoes.obrigatorio
      ? [IsDefined({ message: `Informe ${rotulo}.` })]
      : [obrigatorio ? ValidateIf((_objeto, valor) => valor !== undefined) : IsOptional()]),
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

/** 'AAAA-MM-DD' que existe no calendário (2026-02-30 não). */
export function dataValida(valor: unknown): valor is string {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const [ano, mes, dia] = valor.split('-').map(Number) as [number, number, number];
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return ano >= 1900 && ano <= 2999 && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

/** Regra `data`: `AAAA-MM-DD` válida. */
export function CampoData(rotulo: string, opcoes: Presenca = {}): PropertyDecorator {
  return applyDecorators(
    ...presenca(opcoes),
    ValidateBy({
      name: 'data',
      validator: {
        validate: dataValida,
        defaultMessage: () => `${maiuscula(rotulo)} precisa ser uma data válida (AAAA-MM-DD).`,
      },
    }),
  );
}

/** Regra `hora`: `HH:MM`, de 00:00 a 23:59. */
export function CampoHora(rotulo: string, opcoes: Presenca = {}): PropertyDecorator {
  return applyDecorators(
    ...presenca(opcoes),
    ValidateBy({
      name: 'hora',
      validator: {
        validate: (valor: unknown) => typeof valor === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(valor),
        defaultMessage: () => `${maiuscula(rotulo)} precisa ser uma hora válida (HH:MM, de 00:00 a 23:59).`,
      },
    }),
  );
}

/**
 * A duração em minutos, pela regra `duracao`: "30 min", "50 min", "N min"
 * (de 5 a 480) ou "Nh" (de 1 a 8). Fora disso, null.
 */
export function minutosDaDuracao(texto: unknown): number | null {
  if (typeof texto !== 'string') return null;
  const t = texto.trim().toLowerCase();
  const minutos = /^(\d{1,3})\s*min$/.exec(t);
  if (minutos) {
    const n = Number(minutos[1]);
    return n >= 5 && n <= 480 ? n : null;
  }
  const horas = /^(\d)\s*h$/.exec(t);
  if (horas) {
    const n = Number(horas[1]);
    return n >= 1 && n <= 8 ? n * 60 : null;
  }
  return null;
}

/** A duração como o antigo devolvia: "1h" para 60; "N min" para os outros valores. */
export function duracaoComoTexto(minutos: number): string {
  return minutos === 60 ? '1h' : `${minutos} min`;
}

/** Regra `duracao`: o texto da tela ("50 min", "1h"); o serviço converte com minutosDaDuracao. */
export function CampoDuracao(opcoes: Presenca = {}): PropertyDecorator {
  return applyDecorators(
    ...presenca(opcoes),
    ValidateBy({
      name: 'duracao',
      validator: {
        validate: (valor: unknown) => minutosDaDuracao(valor) !== null,
        defaultMessage: () => 'Duração inválida: use "N min" (de 5 a 480) ou "Nh" (de 1 a 8).',
      },
    }),
  );
}

/** Um id (uuid) do corpo ou da consulta, em minúsculas (src/infra/ids/ids.ts). */
export function CampoId(rotulo: string, opcoes: Presenca = {}): PropertyDecorator {
  return applyDecorators(
    ...presenca(opcoes),
    Transform(minusculo),
    IsUUID('all', { message: `${maiuscula(rotulo)}: identificador inválido.` }),
  );
}

/** Regra `enum`: uma lista fechada, a mesma da CHECK do banco. */
export function CampoLista(rotulo: string, valores: readonly string[], opcoes: Presenca = {}): PropertyDecorator {
  return applyDecorators(
    ...presenca(opcoes),
    IsIn([...valores], { message: `${maiuscula(rotulo)} inválido: use ${valores.join(', ')}.` }),
  );
}

/** 'AAAA-MM' com o mês de 01 a 12 (a competência de uma despesa, o mês das comissões). */
export function mesValido(valor: unknown): valor is string {
  return typeof valor === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(valor);
}

/** Regra `mes`: `AAAA-MM`. */
export function CampoMes(rotulo: string, opcoes: Presenca = {}): PropertyDecorator {
  return applyDecorators(
    ...presenca(opcoes),
    ValidateBy({
      name: 'mes',
      validator: {
        validate: mesValido,
        defaultMessage: () => `${maiuscula(rotulo)} precisa ser um mês válido (AAAA-MM).`,
      },
    }),
  );
}

/**
 * A URL que vai para um href (regra `url` e `url_https`, 0.2): só http e
 * https (com `soHttps`, só https), até 500 caracteres, sem espaço nem os
 * caracteres que fecham o atributo. `javascript:` e `data:` nunca passam (L2-8).
 */
export function urlValida(valor: unknown, soHttps: boolean): boolean {
  if (typeof valor !== 'string' || valor.length > 500 || !/^[^\s<>"'`]+$/.test(valor)) return false;
  if (!(soHttps ? /^https:\/\//i : /^https?:\/\//i).test(valor)) return false;
  try {
    const url = new URL(valor);
    return (url.protocol === 'https:' || (!soHttps && url.protocol === 'http:')) && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Regra `url` (http ou https) ou `url_https` (só https). Opcional por padrão: "" vira null. */
export function CampoUrl(rotulo: string, opcoes: Presenca & { soHttps?: boolean } = {}): PropertyDecorator {
  const soHttps = opcoes.soHttps ?? false;
  return applyDecorators(
    ...presenca(opcoes),
    ValidateBy({
      name: 'url',
      validator: {
        validate: (valor: unknown) => urlValida(valor, soHttps),
        defaultMessage: () =>
          `${maiuscula(rotulo)} precisa ser um endereço ${soHttps ? 'https://' : 'http:// ou https://'} válido.`,
      },
    }),
  );
}

/**
 * O nome de um ícone de assets/img/icones.svg (o produto, o curso): vai para
 * um href (`#icone`), então só letras minúsculas, números e hífen. Numa
 * coluna NOT NULL: ausente não muda; null não vale.
 */
export function CampoIcone(): PropertyDecorator {
  return applyDecorators(
    ValidateIf((_objeto, valor) => valor !== undefined),
    IsString({ message: 'Ícone inválido: use o nome de um ícone (letras minúsculas, números e hífen).' }),
    Matches(/^[a-z0-9-]{1,40}$/, {
      message: 'Ícone inválido: use o nome de um ícone (letras minúsculas, números e hífen).',
    }),
  );
}
