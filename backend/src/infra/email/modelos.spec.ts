import { renderizarAssunto, renderizarHtml } from './modelos.js';

describe('modelos de e-mail', () => {
  it('troca as variáveis na sintaxe {{ .Nome }}, com ou sem espaços', () => {
    expect(
      renderizarHtml('<a href="{{ .ConfirmationURL }}">{{.Email}}</a>', {
        ConfirmationURL: 'https://x/y',
        Email: 'a@b',
      }),
    ).toBe('<a href="https://x/y">a@b</a>');
  });

  it('escapa o valor no HTML: nome de clínica não vira marcação', () => {
    expect(renderizarHtml('<b>{{ .Clinica }}</b>', { Clinica: '<script>alert(1)</script> & "Cia"' })).toBe(
      '<b>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Cia&quot;</b>',
    );
  });

  it('variável sem valor fica vazia, sem sobrar a marcação', () => {
    expect(renderizarHtml('Oi {{ .Nome }}!', {})).toBe('Oi !');
  });

  it('assunto é uma linha só: quebra de linha em header de e-mail seria injeção', () => {
    expect(renderizarAssunto('Convite da {{ .Clinica }}', { Clinica: 'X\r\nBcc: alguem@exemplo.invalid' })).toBe(
      'Convite da X Bcc: alguem@exemplo.invalid',
    );
  });
});
