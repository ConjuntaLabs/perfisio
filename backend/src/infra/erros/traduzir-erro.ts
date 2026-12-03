import { HttpException, HttpStatus, PayloadTooLargeException } from '@nestjs/common';
import { ErroDeNegocio } from './erro-de-negocio.js';
import {
  CODIGOS_DE_UNICIDADE,
  MENSAGENS_DE_CHECK,
  MENSAGENS_DE_UNICIDADE,
  REGRAS_DO_BANCO,
} from './mensagens-do-banco.js';

export interface CorpoDeErro {
  /** A frase para a tela: o front lê `data.erro` (assets/js/api.js, assets/js/conta.js) */
  erro: string;
  codigo: string;
  campo?: string;
  detalhes?: Record<string, unknown>;
}

export interface ErroTraduzido {
  status: number;
  corpo: CorpoDeErro;
  /** true = falha nossa: vai para o log com detalhe; o cliente vê só o genérico */
  interno: boolean;
}

const GENERICO: ErroTraduzido = {
  status: HttpStatus.INTERNAL_SERVER_ERROR,
  corpo: { erro: 'Algo deu errado. Tente de novo em instantes.', codigo: 'ERRO_INTERNO' },
  interno: true,
};

// Erro do node-postgres: tem `code` (SQLSTATE de 5 caracteres) e, conforme
// o caso, `constraint`, `column` e `detail`.
interface ErroDoPostgres {
  code: string;
  constraint?: string;
  column?: string;
  detail?: string;
  message: string;
}

function ehErroDoPostgres(erro: unknown): erro is ErroDoPostgres {
  return (
    typeof erro === 'object' &&
    erro !== null &&
    typeof (erro as { code?: unknown }).code === 'string' &&
    /^[0-9A-Z]{5}$/.test((erro as { code: string }).code)
  );
}

const ERROS_DE_CONEXAO = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  '57P01',
  '57P03',
  '08006',
  '08001',
  '08004',
]);

function traduzirPostgres(erro: ErroDoPostgres): ErroTraduzido {
  const r = (status: number, codigo: string, frase: string, campo?: string): ErroTraduzido => ({
    status,
    corpo: { erro: frase, codigo, ...(campo ? { campo } : {}) },
    interno: false,
  });

  switch (erro.code) {
    case '23505':
      return r(
        HttpStatus.CONFLICT,
        (erro.constraint && CODIGOS_DE_UNICIDADE[erro.constraint]) ?? 'DUPLICADO',
        (erro.constraint && MENSAGENS_DE_UNICIDADE[erro.constraint]) ?? 'Esse registro já existe.',
      );
    case '23P01':
      // A EXCLUDE é a unicidade de outro jeito: o mesmo 409
      return r(
        HttpStatus.CONFLICT,
        'DUPLICADO',
        (erro.constraint && MENSAGENS_DE_UNICIDADE[erro.constraint]) ?? 'Esse registro conflita com outro.',
      );
    case '23503':
      // No DELETE, a linha ainda é referenciada (FK RESTRICT); no INSERT ou
      // UPDATE, a referência não existe ou é de outra clínica (FK composta).
      return erro.detail?.includes('is still referenced')
        ? r(HttpStatus.CONFLICT, 'EM_USO', 'Não dá para apagar: há registros ligados a este.')
        : r(
            HttpStatus.UNPROCESSABLE_ENTITY,
            'REFERENCIA_INVALIDA',
            'Um dos itens escolhidos não existe ou não é desta clínica.',
          );
    case '23514':
      return r(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'DADOS_INVALIDOS',
        (erro.constraint && MENSAGENS_DE_CHECK[erro.constraint]) ?? 'Dados inválidos.',
      );
    case '23502':
      return r(HttpStatus.UNPROCESSABLE_ENTITY, 'CAMPO_OBRIGATORIO', 'Faltou um campo obrigatório.', erro.column);
    case '22P02':
      return r(HttpStatus.BAD_REQUEST, 'IDENTIFICADOR_INVALIDO', 'Identificador inválido.');
    case '22001':
    case '22003':
    case '22007':
    case '22008':
      return r(HttpStatus.UNPROCESSABLE_ENTITY, 'DADOS_INVALIDOS', 'Dados inválidos.');
    case 'P0001': {
      // Erro levantado de propósito no banco, já escrito para o usuário; a
      // regra com nome (using constraint) tem status e código próprios
      const regra = erro.constraint ? REGRAS_DO_BANCO[erro.constraint] : undefined;
      return regra
        ? r(regra.status, regra.codigo, erro.message)
        : r(HttpStatus.UNPROCESSABLE_ENTITY, 'REGRA_DE_NEGOCIO', erro.message);
    }
    case '42501':
      // Privilégio ou RLS de fronteira barrou: o guard e o serviço deveriam
      // ter barrado antes. É bug (ou ataque) e vai para o log.
      return { ...r(HttpStatus.FORBIDDEN, 'SEM_PERMISSAO', 'Você não tem permissão para isso.'), interno: true };
    case '40001':
    case '40P01':
      return r(
        HttpStatus.CONFLICT,
        'CONFLITO_CONCORRENCIA',
        'Outra alteração aconteceu ao mesmo tempo. Tente de novo.',
      );
    case '57014':
      return {
        ...r(HttpStatus.SERVICE_UNAVAILABLE, 'TEMPO_ESGOTADO', 'A operação demorou demais. Tente de novo.'),
        interno: true,
      };
    default:
      if (ERROS_DE_CONEXAO.has(erro.code)) {
        return {
          ...r(
            HttpStatus.SERVICE_UNAVAILABLE,
            'BANCO_INDISPONIVEL',
            'Serviço indisponível no momento. Tente de novo em instantes.',
          ),
          interno: true,
        };
      }
      return GENERICO;
  }
}

/** A mensagem com que o Nest repassa o LIMIT_FILE_SIZE do multer (PayloadTooLargeException). */
const ARQUIVO_ACIMA_DO_LIMITE_DO_MULTER = 'File too large';

const POR_STATUS: Record<number, [string, string]> = {
  400: ['REQUISICAO_INVALIDA', 'Requisição inválida.'],
  401: ['NAO_AUTENTICADO', 'Entre na sua conta para continuar.'],
  403: ['SEM_PERMISSAO', 'Você não tem permissão para isso.'],
  404: ['NAO_ENCONTRADO', 'Não encontrado.'],
  405: ['METODO_NAO_PERMITIDO', 'Operação não permitida.'],
  409: ['CONFLITO', 'Conflito com o estado atual do registro.'],
  413: ['CONTEUDO_GRANDE_DEMAIS', 'O conteúdo enviado é grande demais.'],
  415: ['TIPO_NAO_SUPORTADO', 'Formato de conteúdo não suportado.'],
  422: ['DADOS_INVALIDOS', 'Dados inválidos.'],
  429: ['LIMITE_DE_REQUISICOES', 'Muitas tentativas. Espere um pouco e tente de novo.'],
};

/** O erro exposto do http-errors (expose e type), de 4xx: nunca um objeto qualquer com "status". */
function ehRecusaDoBodyParser(erro: unknown): erro is { status: number } {
  if (typeof erro !== 'object' || erro === null) return false;
  const { status, expose, type } = erro as { status?: unknown; expose?: unknown; type?: unknown };
  return expose === true && typeof type === 'string' && typeof status === 'number' && status >= 400 && status < 500;
}

/**
 * Converte qualquer erro no corpo que o front entende. Mensagem interna
 * (do Postgres, do Node, de biblioteca) nunca chega ao cliente.
 */
export function traduzirErro(erro: unknown): ErroTraduzido {
  if (erro instanceof ErroDeNegocio) {
    return {
      status: erro.getStatus(),
      corpo: {
        erro: erro.mensagem,
        codigo: erro.codigo,
        ...(erro.campo ? { campo: erro.campo } : {}),
        ...(erro.detalhes ? { detalhes: erro.detalhes } : {}),
      },
      interno: false,
    };
  }
  // O multer corta o arquivo acima do limite da rota antes de o serviço
  // vê-lo: a resposta é a mesma de quando o serviço recusa (código do
  // arquivo e o campo), não a genérica de corpo grande demais
  if (erro instanceof PayloadTooLargeException && erro.message === ARQUIVO_ACIMA_DO_LIMITE_DO_MULTER) {
    return {
      status: HttpStatus.PAYLOAD_TOO_LARGE,
      corpo: { erro: 'O arquivo passa do tamanho permitido.', codigo: 'ARQUIVO_GRANDE_DEMAIS', campo: 'arquivo' },
      interno: false,
    };
  }
  // A recusa do body-parser antes da rota (corpo acima de 1 MB, codificação
  // ou charset que ele não lê): o erro do http-errors, que o Nest não
  // converte (só o JSON quebrado). É do cliente: o status dele, fora do log
  if (ehRecusaDoBodyParser(erro)) {
    const [codigo, mensagem] = POR_STATUS[erro.status] ?? ['REQUISICAO_INVALIDA', 'Requisição inválida.'];
    return { status: erro.status, corpo: { erro: mensagem, codigo }, interno: false };
  }
  if (erro instanceof HttpException) {
    const status = erro.getStatus();
    const [codigo, mensagem] =
      POR_STATUS[status] ??
      (status >= 500 ? ['ERRO_INTERNO', GENERICO.corpo.erro] : ['ERRO', 'Não foi possível concluir.']);
    return { status, corpo: { erro: mensagem, codigo }, interno: status >= 500 };
  }
  if (ehErroDoPostgres(erro)) {
    return traduzirPostgres(erro);
  }
  if (
    typeof erro === 'object' &&
    erro !== null &&
    typeof (erro as { code?: unknown }).code === 'string' &&
    ERROS_DE_CONEXAO.has((erro as { code: string }).code)
  ) {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      corpo: { erro: 'Serviço indisponível no momento. Tente de novo em instantes.', codigo: 'BANCO_INDISPONIVEL' },
      interno: true,
    };
  }
  return GENERICO;
}
