import { LimitadorEmMemoria } from './limitador.js';

describe('limitador em memória', () => {
  const regra = { limite: 3, janelaMs: 60_000 };
  let agora: number;
  let limitador: LimitadorEmMemoria;

  beforeEach(() => {
    agora = 1_000_000;
    limitador = new LimitadorEmMemoria(() => agora);
  });

  afterEach(() => limitador.onModuleDestroy());

  it('deixa até o limite e barra a seguinte, dizendo quanto esperar', async () => {
    for (let i = 0; i < 3; i++) expect((await limitador.registrar('k', regra)).permitido).toBe(true);
    const barrada = await limitador.registrar('k', regra);
    expect(barrada.permitido).toBe(false);
    expect(barrada.tentarEmSegundos).toBe(60);
  });

  it('a janela vence e a contagem recomeça', async () => {
    for (let i = 0; i < 4; i++) await limitador.registrar('k', regra);
    agora += 60_001;
    expect((await limitador.registrar('k', regra)).permitido).toBe(true);
  });

  it('consultar não conta; barra quando o limite já foi atingido', async () => {
    expect((await limitador.consultar('k', regra)).permitido).toBe(true);
    for (let i = 0; i < 3; i++) await limitador.registrar('k', regra);
    expect((await limitador.consultar('k', regra)).permitido).toBe(false);
  });

  it('chaves diferentes não se misturam e zerar libera', async () => {
    for (let i = 0; i < 4; i++) await limitador.registrar('a', regra);
    expect((await limitador.registrar('b', regra)).permitido).toBe(true);
    await limitador.zerar('a');
    expect((await limitador.registrar('a', regra)).permitido).toBe(true);
  });
});
