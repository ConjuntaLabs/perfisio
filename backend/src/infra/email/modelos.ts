// Os modelos de e-mail (tabela modelos_email) usam a sintaxe
// {{ .ConfirmationURL }}, {{ .Email }}… Aqui só existe substituição de
// variável, sem laço nem condição: é o que os modelos precisam.

const VARIAVEL = /\{\{\s*\.([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

function escaparHtml(valor: string): string {
  return valor
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Corpo em HTML: o valor da variável é escapado (um nome de clínica com "<"
 * não vira marcação). Variável sem valor fica vazia.
 */
export function renderizarHtml(modelo: string, variaveis: Record<string, string>): string {
  return modelo.replace(VARIAVEL, (_trecho, nome: string) => escaparHtml(variaveis[nome] ?? ''));
}

/** Assunto: texto puro, numa linha só (quebra de linha em header de e-mail é injeção). */
export function renderizarAssunto(modelo: string, variaveis: Record<string, string>): string {
  return modelo
    .replace(VARIAVEL, (_trecho, nome: string) => variaveis[nome] ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}
