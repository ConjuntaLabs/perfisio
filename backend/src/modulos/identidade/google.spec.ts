import { googleDeTeste } from '../../../test/apoio/google.js';
import type { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { nomeDoGoogle, VerificadorDoGoogleJose } from './google.js';

// A conferência do ID token no servidor (docs/desenho.md, P1): a assinatura
// pelo JWKS, o emissor, o aud do nosso client, o prazo e o e-mail verificado.
// As chaves são de um JWKS falso; a conferência é a de produção.

describe('VerificadorDoGoogleJose', () => {
  it('aceita o token assinado pelas chaves, para o nosso client, e devolve o que o login usa', async () => {
    const google = await googleDeTeste();
    const token = await google.emitir({
      sub: '1234567890',
      email: 'Ana@Gmail.com',
      name: 'Ana Souza',
      picture: 'https://lh3.googleusercontent.com/a/foto',
    });
    expect(await google.verificador.verificar(token)).toEqual({
      sub: '1234567890',
      email: 'ana@gmail.com',
      nome: 'Ana Souza',
      foto: 'https://lh3.googleusercontent.com/a/foto',
    });
  });

  it('recusa com 401 GOOGLE_INVALIDO: outro client, outro emissor, vencido, outra chave, e-mail não verificado, lixo', async () => {
    const google = await googleDeTeste();
    const base = { sub: '1', email: 'a@gmail.com' };
    const ruins = [
      await google.emitir(base, { aud: 'outro-client.apps.googleusercontent.com' }),
      await google.emitir(base, { iss: 'https://accounts.google.com.mal.example' }),
      await google.emitir(base, { exp: Math.floor(Date.now() / 1000) - 60 }),
      await google.emitir(base, { chaveDeFora: true }),
      await google.emitir({ ...base, email_verified: false }),
      'nao-e-um-jwt',
    ];
    for (const token of ruins) {
      await expect(google.verificador.verificar(token)).rejects.toSatisfy(
        (erro: ErroDeNegocio) => erro.codigo === 'GOOGLE_INVALIDO' && erro.getStatus() === 401,
      );
    }
  });

  it('o emissor sem https (accounts.google.com) também é do Google', async () => {
    const google = await googleDeTeste();
    const token = await google.emitir({ sub: '2', email: 'b@gmail.com' }, { iss: 'accounts.google.com' });
    await expect(google.verificador.verificar(token)).resolves.toMatchObject({ sub: '2' });
  });

  it('sem o GOOGLE_CLIENT_ID, 503 INTEGRACAO_DESLIGADA (sem ir ao Google)', async () => {
    await expect(new VerificadorDoGoogleJose('').verificar('qualquer')).rejects.toSatisfy(
      (erro: ErroDeNegocio) => erro.codigo === 'INTEGRACAO_DESLIGADA' && erro.getStatus() === 503,
    );
  });

  it('o nome cabe na regra `nome`: sem < >, até 120, ou a parte do e-mail', () => {
    const identidade = { sub: '1', email: 'maria.silva@gmail.com', foto: null };
    expect(nomeDoGoogle({ ...identidade, nome: '<b>Maria</b>' })).toBe('b Maria /b');
    expect(nomeDoGoogle({ ...identidade, nome: '' })).toBe('maria.silva');
    expect(nomeDoGoogle({ ...identidade, nome: 'x'.repeat(200) })).toHaveLength(120);
  });
});
