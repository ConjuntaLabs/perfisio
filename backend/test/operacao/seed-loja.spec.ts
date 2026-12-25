import type { NestExpressApplication } from '@nestjs/platform-express';
import { semearLoja } from '../../src/comandos/semear-loja.js';
import { BancoService } from '../../src/infra/banco/banco.service.js';
import { PRODUTOS_DE_TESTE } from '../../src/modulos/loja/produtos-de-teste.js';
import { configDeTeste, criarAppDeTeste } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

// Os produtos de teste da loja (docs/desenho.md, 2.3, P6): não entram por
// migration nem no boot (o antigo semeava a cada subida), só pelo comando
// `npm run seed:loja`, fora da produção, pelo papel da API no escopo da
// plataforma. Rodar de novo não duplica.

let banco: BancoDeTeste;
let app: NestExpressApplication;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

describe('o comando seed:loja', () => {
  it('a migration não traz produto nenhum; o comando cria os de teste, marcados, e rodar de novo não duplica', async () => {
    expect(await banco.dono.selectFrom('produtos').select('id').execute()).toEqual([]);
    const config = configDeTeste(banco.urlApp);
    expect(await semearLoja(app.get(BancoService, { strict: false }), config)).toEqual({
      criados: PRODUTOS_DE_TESTE.length,
      existentes: 0,
    });
    expect(PRODUTOS_DE_TESTE).toHaveLength(36);
    const produtos = await banco.dono.selectFrom('produtos').select(['slug', 'teste', 'ativo', 'preco']).execute();
    expect(produtos).toHaveLength(36);
    expect(produtos.every((p) => p.teste && p.ativo)).toBe(true);
    expect(produtos).toContainEqual({ slug: 'maca-eletrica-2-motores', teste: true, ativo: true, preco: '4790.00' });
    expect(await semearLoja(app.get(BancoService, { strict: false }), config)).toEqual({ criados: 0, existentes: 36 });
  });

  it('na produção, recusa sem tocar no banco', async () => {
    const config = { ...configDeTeste(banco.urlApp), AMBIENTE: 'producao' as const };
    expect(await semearLoja(app.get(BancoService, { strict: false }), config)).toEqual({
      erro: 'Os produtos de teste não entram na produção (AMBIENTE=producao).',
    });
  });
});
