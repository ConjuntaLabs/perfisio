import type { Config } from '../config/config.js';
import type { BancoService } from '../infra/banco/banco.service.js';
import { slugificar } from '../modulos/equipe/slugs.js';
import { PRODUTOS_DE_TESTE } from '../modulos/loja/produtos-de-teste.js';

export type ResultadoDaSemente = { erro: string } | { criados: number; existentes: number };

/**
 * Os produtos de teste da loja (docs/desenho.md, 2.3, P6): só fora da
 * produção, marcados como teste, pelo papel da API no escopo da plataforma
 * (a política `plataforma` de produtos). Rodar de novo não duplica nada: o
 * slug do nome é único, e o que já existe fica como está (o superadmin pode
 * ter mudado o preço).
 */
export async function semearLoja(banco: BancoService, config: Config): Promise<ResultadoDaSemente> {
  if (config.AMBIENTE === 'producao') {
    return { erro: 'Os produtos de teste não entram na produção (AMBIENTE=producao).' };
  }
  return banco.comoPlataforma('comando:seed-loja', async () => {
    let criados = 0;
    for (const p of PRODUTOS_DE_TESTE) {
      const r = await banco
        .db()
        .insertInto('produtos')
        .values({
          slug: slugificar(p.nome),
          nome: p.nome,
          categoria: p.categoria,
          marca: p.marca,
          resumo: p.resumo,
          descricao: p.descricao,
          especificacoes: JSON.stringify(p.especificacoes),
          preco: p.preco,
          preco_de: p.preco_de,
          estoque: p.estoque,
          icone: p.icone,
          cor: p.cor,
          destaque: p.destaque,
          teste: true,
        })
        .onConflict((oc) => oc.column('slug').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (r) criados += 1;
    }
    return { criados, existentes: PRODUTOS_DE_TESTE.length - criados };
  });
}
