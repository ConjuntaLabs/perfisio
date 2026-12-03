import type { Config } from '../../config/config.js';
import { configurarLogs } from './logs.js';

// O log da aplicação não pode levar o que é credencial: o Authorization, o
// cookie, um token de e-mail na query nem o que vai no corpo.

type Serializador = (valor: unknown) => unknown;

describe('log da aplicação', () => {
  const opcoes = configurarLogs({ LOG_NIVEL: 'info', NODE_ENV: 'test' } as Config).pinoHttp as {
    serializers: { req: Serializador; res: Serializador };
    redact: { paths: string[] };
  };

  it('a requisição sai só com id, método e rota: sem query, cabeçalhos nem corpo', () => {
    const saida = opcoes.serializers.req({
      id: 'req-1',
      method: 'POST',
      url: '/api/auth/nova-senha?retorno=x&token=segredo-da-query',
      headers: {
        authorization: 'Bearer abc',
        cookie: 'sessao=abc',
        origin: 'https://clinica.exemplo',
      },
      body: { senha: 'senha-que-nao-pode-vazar', nascimento: '1975-03-09' },
      raw: { body: { senha: 'senha-que-nao-pode-vazar' } },
    });
    expect(saida).toEqual({ id: 'req-1', metodo: 'POST', rota: '/api/auth/nova-senha' });
    const texto = JSON.stringify(saida);
    for (const segredo of ['Bearer', 'sessao=abc', 'senha-que-nao-pode-vazar', '1975', 'segredo-da-query']) {
      expect(texto).not.toContain(segredo);
    }
  });

  it('a resposta sai só com o status', () => {
    expect(opcoes.serializers.res({ statusCode: 201, headers: { 'set-cookie': 'x' }, body: { token: 't' } })).toEqual({
      status: 201,
    });
  });

  it('o que escapar para um objeto do log tem a credencial censurada', () => {
    expect(opcoes.redact.paths).toEqual(
      expect.arrayContaining(['req.headers.authorization', 'req.headers.cookie', '*.senha', '*.token']),
    );
  });
});
