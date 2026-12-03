import { HttpStatus, ValidationPipe, type ValidationError } from '@nestjs/common';
import { ErroDeNegocio } from './erro-de-negocio.js';

interface Falha {
  campo: string;
  valor: unknown;
  restricoes: Record<string, string>;
}

function primeiroErro(erros: ValidationError[], prefixo = ''): Falha | undefined {
  for (const erro of erros) {
    const campo = prefixo ? `${prefixo}.${erro.property}` : erro.property;
    if (erro.constraints && Object.keys(erro.constraints).length) {
      return { campo, valor: erro.value, restricoes: erro.constraints };
    }
    const filho = primeiroErro(erro.children ?? [], campo);
    if (filho) return filho;
  }
  return undefined;
}

/**
 * As regras que dizem o que falta antes das que medem o valor. O
 * class-validator junta as que falharam na ordem em que rodam (a escrita mais
 * perto do campo primeiro): um campo ausente com `@IsString() @MaxLength(300)`
 * respondia com a frase do tamanho máximo.
 */
const PRESENCA_E_TIPO = [
  'isDefined',
  'isNotEmpty',
  'arrayNotEmpty',
  'isString',
  'isInt',
  'isNumber',
  'isNumberString',
  'isBoolean',
  'isArray',
  'isObject',
  'isUuid',
  'isEmail',
  'isDateString',
  'isIso8601',
  'isEnum',
  'isIn',
];

/** A mensagem padrão do class-validator (em inglês), para quando o DTO não escreveu a dele. */
const PADRAO_EM_INGLES = /\b(must|should)\b/;

const numero = (mensagem: string) => /(\d+)/.exec(mensagem)?.[1];

/**
 * A frase em português de uma regra sem mensagem própria. Os limites vêm do
 * texto em inglês (o único lugar em que o class-validator os devolve). O
 * campo vai à parte na resposta, para a tela marcar o lugar.
 */
function emPortugues(regra: string, mensagem: string): string {
  const n = numero(mensagem);
  switch (regra) {
    case 'isDefined':
    case 'isNotEmpty':
    case 'arrayNotEmpty':
      return 'Campo obrigatório.';
    case 'isString':
      return 'Deve ser um texto.';
    case 'maxLength':
      return n ? `Texto longo demais (máximo de ${n} caracteres).` : 'Texto longo demais.';
    case 'minLength':
      return n ? `Texto curto demais (mínimo de ${n} caracteres).` : 'Texto curto demais.';
    case 'max':
      return n ? `O valor passa do máximo (${n}).` : 'O valor passa do máximo.';
    case 'min':
      return n ? `O valor fica abaixo do mínimo (${n}).` : 'O valor fica abaixo do mínimo.';
    case 'isInt':
      return 'Deve ser um número inteiro.';
    case 'isNumber':
    case 'isNumberString':
      return 'Deve ser um número.';
    case 'isBoolean':
      return 'Deve ser sim ou não (true ou false).';
    case 'isIn':
    case 'isEnum': {
      const valores = /following values:\s*(.+)$/.exec(mensagem)?.[1];
      return valores ? `Valor não aceito. Use um destes: ${valores}.` : 'Valor não aceito.';
    }
    case 'isEmail':
      return 'E-mail inválido.';
    case 'isUuid':
      return 'Identificador inválido.';
    case 'isDateString':
    case 'isIso8601':
      return 'Data inválida.';
    case 'isArray':
      return 'Deve ser uma lista.';
    case 'arrayMaxSize':
      return n ? `Itens demais (máximo de ${n}).` : 'Itens demais.';
    case 'arrayMinSize':
      return n ? `Itens de menos (mínimo de ${n}).` : 'Itens de menos.';
    default:
      return 'Formato inválido.';
  }
}

/** As regras de "pouco", cuja frase própria também serve ao campo ausente ("Informe o seu nome."). */
const POUCO = ['minLength', 'arrayMinSize'];

/** A regra que explica a falha e a frase dela, sempre em português. */
export function mensagemDaFalha(valor: unknown, restricoes: Record<string, string>): string {
  const propria = (regra: string) => regra in restricoes && !PADRAO_EM_INGLES.test(restricoes[regra] ?? '');
  if (valor === undefined || valor === null) {
    // Ausente: a frase que o DTO escreveu para presença, tipo ou "pouco"; senão, obrigatório
    const regra = PRESENCA_E_TIPO.find(propria) ?? POUCO.find(propria);
    return regra ? (restricoes[regra] ?? 'Campo obrigatório.') : 'Campo obrigatório.';
  }
  const regra = PRESENCA_E_TIPO.find((r) => r in restricoes) ?? Object.keys(restricoes)[0];
  if (!regra) return 'Dados inválidos.';
  const mensagem = restricoes[regra] ?? '';
  return PADRAO_EM_INGLES.test(mensagem) ? emPortugues(regra, mensagem) : mensagem;
}

/**
 * Validação de entrada (regra 7 do checklist): só passam os campos que o
 * DTO declara; campo desconhecido dá 422 em vez de ser ignorado em silêncio.
 * As mensagens das regras ficam em português no próprio DTO; a regra sem
 * mensagem própria ganha a frase de `emPortugues`.
 */
export function criarValidacao(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY,
    exceptionFactory: (erros) => {
      const erro = primeiroErro(erros);
      if (!erro) {
        return new ErroDeNegocio('DADOS_INVALIDOS', 'Dados inválidos.');
      }
      if (erro.restricoes.whitelistValidation) {
        return new ErroDeNegocio(
          'CAMPO_NAO_PERMITIDO',
          'Campo não permitido.',
          HttpStatus.UNPROCESSABLE_ENTITY,
          erro.campo,
        );
      }
      return new ErroDeNegocio(
        'DADOS_INVALIDOS',
        mensagemDaFalha(erro.valor, erro.restricoes),
        HttpStatus.UNPROCESSABLE_ENTITY,
        erro.campo,
      );
    },
  });
}
