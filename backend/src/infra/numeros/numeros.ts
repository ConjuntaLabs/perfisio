// O `numeric` do Postgres na saída da API (docs/desenho.md, 0.3): texto,
// como o `pg` do servidor antigo devolvia ("160", "140.5"), nunca número de
// ponto flutuante. O banco guarda com as casas da coluna ("160.00"); aqui
// saem os zeros do fim, para o front ver o mesmo texto de antes.

/** "160.00" → "160"; "140.50" → "140.5"; "-23.550520" → "-23.55052"; nulo fica nulo. */
export function numeroComoAntes(valor: string | number | null | undefined): string | null {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor);
  if (!texto.includes('.')) return texto;
  const semZeros = texto.replace(/0+$/, '').replace(/\.$/, '');
  return semZeros === '-0' ? '0' : semZeros;
}

/** O valor em reais como a página pública mostrava ("R$ 160", "R$ 140,50"; precoExibido, S:4571). */
export function reaisComoAntes(valor: string | number): string {
  const numero = Number(valor);
  return `R$ ${numero.toLocaleString('pt-BR', {
    minimumFractionDigits: numero % 1 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}
