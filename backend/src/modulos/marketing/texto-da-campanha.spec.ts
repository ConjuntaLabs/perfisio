import { Cifra } from '../../infra/cripto/cripto.js';
import type { Config } from '../../config/config.js';
import {
  assinaturaDoDescadastro,
  assuntoDaCampanha,
  corpoDaCampanhaEmHtml,
  descadastroConfere,
  linkDeDescadastro,
  primeiroNome,
} from './texto-da-campanha.js';

// O texto da campanha (R18): o nome do paciente e o da clínica entram
// escapados no HTML. O nome com < e > nem chega ao banco (a regra `nome` e a
// CHECK recusam: a primeira barreira); aqui, a segunda, que vale mesmo assim.

const cifra = new Cifra(Buffer.alloc(32, 3).toString('base64'));

describe('o corpo da campanha em HTML', () => {
  it('o nome "<script>" sai escapado, e o texto da clínica também', () => {
    const html = corpoDaCampanhaEmHtml('Olá {{nome}}!\n<b>Promoção</b> da {{ CLINICA }}', {
      nome: '<script>alert(1)</script>',
      clinica: 'Clínica "A" & B',
    });
    expect(html).toBe(
      'Olá &lt;script&gt;alert(1)&lt;/script&gt;!<br>&lt;b&gt;Promoção&lt;/b&gt; da Clínica &quot;A&quot; &amp; B',
    );
    expect(html).not.toContain('<script>');
  });

  it('as quebras de linha de qualquer sistema viram <br>', () => {
    expect(corpoDaCampanhaEmHtml('a\r\nb\rc\nd', { nome: '', clinica: '' })).toBe('a<br>b<br>c<br>d');
  });

  it('"$&" no nome não vira padrão do replace (L2-18)', () => {
    expect(corpoDaCampanhaEmHtml('Oi {{nome}}', { nome: "$&$'$`", clinica: '' })).toBe('Oi $&amp;$&#39;$`');
    expect(assuntoDaCampanha('{{nome}}, oi', { nome: '$&', clinica: '' })).toBe('$&, oi');
  });

  it('o primeiro nome, como o antigo', () => {
    expect(primeiroNome('  Maria   da Silva ')).toBe('Maria');
  });
});

describe('o link de descadastro', () => {
  const config = { SITE_URL: 'https://www.perfisio.teste/' } as Config;
  const clinica = '7a1c7c6e-0000-4000-8000-000000000001';

  it('aponta a página do site com a clínica, o e-mail em minúsculas e o HMAC dos dois', () => {
    const link = new URL(linkDeDescadastro(config, cifra, clinica, ' Ana@Exemplo.com '));
    expect(`${link.origin}${link.pathname}`).toBe('https://www.perfisio.teste/descadastro');
    expect(link.searchParams.get('c')).toBe(clinica);
    expect(link.searchParams.get('e')).toBe('ana@exemplo.com');
    expect(link.searchParams.get('h')).toBe(assinaturaDoDescadastro(cifra, clinica, 'ana@exemplo.com'));
  });

  it('o HMAC confere só a mesma clínica e o mesmo e-mail (sem diferença de caixa)', () => {
    const h = assinaturaDoDescadastro(cifra, clinica, 'ana@exemplo.com');
    expect(descadastroConfere(cifra, clinica.toUpperCase(), 'ANA@exemplo.com', h.toUpperCase())).toBe(true);
    expect(descadastroConfere(cifra, clinica, 'bia@exemplo.com', h)).toBe(false);
    expect(descadastroConfere(cifra, '7a1c7c6e-0000-4000-8000-000000000002', 'ana@exemplo.com', h)).toBe(false);
    // Outra chave do servidor, outro HMAC
    const outra = new Cifra(Buffer.alloc(32, 4).toString('base64'));
    expect(descadastroConfere(outra, clinica, 'ana@exemplo.com', h)).toBe(false);
  });
});
