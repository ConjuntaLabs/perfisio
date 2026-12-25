/**
 * O padrão do ILIKE para a busca livre (`q`) das listas públicas: o `%`, o `_`
 * e a barra do que a pessoa digitou viram literais (L2-19: `q=%` não lista
 * tudo). O Postgres usa a barra como escape padrão do LIKE.
 */
export function padraoDeBusca(q: string): string {
  return `%${q.replace(/[\\%_]/g, '\\$&')}%`;
}
