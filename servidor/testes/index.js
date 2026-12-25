// `node --test servidor/testes/` roda os testes do `front`.
//
// Do Node 21 em diante, o argumento do --test é um padrão de ARQUIVO, não uma
// pasta a varrer, e o Node resolve "servidor/testes/" como módulo: cai neste
// arquivo, que carrega os *.test.mjs da pasta (cada um registra os próprios
// testes). `node --test servidor/testes/*.test.mjs` também serve, com um
// processo por arquivo.
const { readdirSync } = require('node:fs');

for (const nome of readdirSync(__dirname).sort()) {
  if (nome.endsWith('.test.mjs')) import(`./${nome}`);
}
