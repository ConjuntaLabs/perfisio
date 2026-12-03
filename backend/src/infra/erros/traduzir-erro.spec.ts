import { NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { ErroDeNegocio } from './erro-de-negocio.js';
import { traduzirErro } from './traduzir-erro.js';

// Simula o erro do node-postgres, com os campos que ele realmente traz
function erroDoPostgres(code: string, extras: Record<string, string> = {}) {
  return Object.assign(new Error(extras.message ?? 'mensagem técnica do postgres'), { code, ...extras });
}

describe('tradução de erros para o front', () => {
  it('CHECK conhecido vira a mensagem em português, nunca o texto do Postgres', () => {
    const r = traduzirErro(
      erroDoPostgres('23514', {
        constraint: 'idempotencia_chave_check',
        message: 'new row for relation "idempotencia" violates check constraint "idempotencia_chave_check"',
      }),
    );
    expect(r).toMatchObject({
      status: 422,
      corpo: { codigo: 'DADOS_INVALIDOS', erro: 'Chave de repetição inválida.' },
    });
    expect(r.corpo.erro).not.toMatch(/violates|constraint|relation/);
  });

  it('CHECK desconhecido cai na mensagem genérica, sem vazar o nome da regra', () => {
    const r = traduzirErro(
      erroDoPostgres('23514', {
        constraint: 'regra_que_ninguem_mapeou',
        message: 'violates check constraint "regra_que_ninguem_mapeou"',
      }),
    );
    expect(r.corpo).toEqual({ erro: 'Dados inválidos.', codigo: 'DADOS_INVALIDOS' });
  });

  it('referência de outra clínica (FK composta) vira 422, e apagar algo em uso vira 409', () => {
    expect(
      traduzirErro(
        erroDoPostgres('23503', {
          detail: 'Key (clinica_id, paciente_id)=(a, b) is not present in table "pacientes".',
        }),
      ),
    ).toMatchObject({
      status: 422,
      corpo: { codigo: 'REFERENCIA_INVALIDA' },
    });
    expect(
      traduzirErro(erroDoPostgres('23503', { detail: 'Key (id)=(x) is still referenced from table "pacientes".' })),
    ).toMatchObject({
      status: 409,
      corpo: { codigo: 'EM_USO' },
    });
  });

  it('a UNIQUE (23505) e a EXCLUDE (23P01) viram o 409 da unicidade, com a frase dela; a desconhecida, a genérica', () => {
    expect(
      traduzirErro(
        erroDoPostgres('23505', {
          constraint: 'idempotencia_pkey',
          message: 'duplicate key value violates unique constraint "idempotencia_pkey"',
        }),
      ),
    ).toEqual({
      status: 409,
      corpo: { codigo: 'DUPLICADO', erro: 'Esta chave de repetição já foi usada.' },
      interno: false,
    });
    expect(traduzirErro(erroDoPostgres('23505', { constraint: 'outra_unica' })).corpo).toEqual({
      codigo: 'DUPLICADO',
      erro: 'Esse registro já existe.',
    });
    expect(traduzirErro(erroDoPostgres('23P01', { constraint: 'outra_exclusao' })).corpo).toEqual({
      codigo: 'DUPLICADO',
      erro: 'Esse registro conflita com outro.',
    });
  });

  it('erro levantado de propósito no banco (P0001) chega como foi escrito', () => {
    const r = traduzirErro(erroDoPostgres('P0001', { message: 'Esse horário está bloqueado na agenda' }));
    expect(r).toMatchObject({
      status: 422,
      corpo: { codigo: 'REGRA_DE_NEGOCIO', erro: 'Esse horário está bloqueado na agenda' },
    });
  });

  it('a regra do banco com nome (using constraint) sai com o status e o código dela: o último gestor dá 409', () => {
    const r = traduzirErro(
      erroDoPostgres('P0001', { constraint: 'ultimo_gestor', message: 'A clínica precisa de pelo menos um gestor.' }),
    );
    expect(r).toEqual({
      status: 409,
      corpo: { codigo: 'ULTIMO_GESTOR', erro: 'A clínica precisa de pelo menos um gestor.' },
      interno: false,
    });
  });

  it('o e-mail repetido (a corrida de dois cadastros) dá 409 EMAIL_EM_USO, não o DUPLICADO genérico', () => {
    for (const constraint of ['usuarios_email_key', 'contas_email_key']) {
      expect(traduzirErro(erroDoPostgres('23505', { constraint }))).toMatchObject({
        status: 409,
        corpo: { codigo: 'EMAIL_EM_USO' },
      });
    }
  });

  it('permissão negada pelo banco vira 403', () => {
    // RLS ou privilégio barrando é bug ou ataque: 403 genérico e registro no log
    expect(traduzirErro(erroDoPostgres('42501'))).toMatchObject({
      status: 403,
      corpo: { codigo: 'SEM_PERMISSAO' },
      interno: true,
    });
  });

  it('banco fora do ar vira 503 e é marcado como falha interna (vai para o log)', () => {
    const r = traduzirErro(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5433'), { code: 'ECONNREFUSED' }));
    expect(r).toMatchObject({ status: 503, corpo: { codigo: 'BANCO_INDISPONIVEL' }, interno: true });
    expect(r.corpo.erro).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/);
  });

  it('erro inesperado vira 500 genérico, sem a mensagem interna', () => {
    const r = traduzirErro(new TypeError("Cannot read properties of undefined (reading 'id')"));
    expect(r).toMatchObject({ status: 500, corpo: { codigo: 'ERRO_INTERNO' }, interno: true });
    expect(r.corpo.erro).not.toMatch(/undefined|reading/);
  });

  it('rota inexistente responde em português, não com o "Cannot GET" do Express', () => {
    const r = traduzirErro(new NotFoundException('Cannot GET /api/nada'));
    expect(r.corpo).toEqual({ erro: 'Não encontrado.', codigo: 'NAO_ENCONTRADO' });
  });

  it('limite de requisições vira 429 com código estável', () => {
    expect(traduzirErro(new ThrottlerException())).toMatchObject({
      status: 429,
      corpo: { codigo: 'LIMITE_DE_REQUISICOES' },
    });
  });

  it('arquivo cortado pelo limite do multer responde como a recusa do serviço; outro 413 segue genérico', () => {
    expect(traduzirErro(new PayloadTooLargeException('File too large'))).toEqual({
      status: 413,
      corpo: { erro: 'O arquivo passa do tamanho permitido.', codigo: 'ARQUIVO_GRANDE_DEMAIS', campo: 'arquivo' },
      interno: false,
    });
    expect(traduzirErro(new PayloadTooLargeException())).toMatchObject({
      status: 413,
      corpo: { codigo: 'CONTEUDO_GRANDE_DEMAIS' },
    });
  });

  it('a recusa do body-parser (corpo grande, codificação) vira o status dela em português, fora do log', () => {
    // O erro do http-errors que o body-parser lança antes da rota: o Nest só
    // converte o JSON quebrado, e este chegava cru ao filtro como 500 interno
    const recusa = (status: number, type: string) =>
      Object.assign(new Error('mensagem técnica do body-parser'), { status, statusCode: status, expose: true, type });
    expect(traduzirErro(recusa(413, 'entity.too.large'))).toEqual({
      status: 413,
      corpo: { erro: 'O conteúdo enviado é grande demais.', codigo: 'CONTEUDO_GRANDE_DEMAIS' },
      interno: false,
    });
    expect(traduzirErro(recusa(415, 'encoding.unsupported'))).toMatchObject({
      status: 415,
      corpo: { codigo: 'TIPO_NAO_SUPORTADO' },
      interno: false,
    });
    // Um objeto qualquer com "status" não vira resposta do cliente: só o
    // erro exposto do http-errors (expose e type), e só de 4xx
    expect(traduzirErro(Object.assign(new Error('x'), { status: 413 }))).toMatchObject({ status: 500 });
    expect(traduzirErro(Object.assign(new Error('x'), { status: 502, expose: true, type: 'x' }))).toMatchObject({
      status: 500,
    });
  });

  it('erro de negócio preserva código, mensagem e campo', () => {
    const r = traduzirErro(new ErroDeNegocio('HORARIO_BLOQUEADO', 'Esse horário está bloqueado.', 409, 'hora'));
    expect(r).toEqual({
      status: 409,
      corpo: { erro: 'Esse horário está bloqueado.', codigo: 'HORARIO_BLOQUEADO', campo: 'hora' },
      interno: false,
    });
  });
});
