import { randomUUID } from 'node:crypto';
import { ArmazenamentoEmMemoria } from './armazenamento.js';
import {
  apagarSobPrefixo,
  ArmazenamentoPublicoEmMemoria,
  chavePublica,
  chavePublicaValida,
  PREFIXOS_PUBLICOS,
} from './armazenamento-publico.js';

// Os dois armazenamentos não se confundem: o público, lido por qualquer um
// atrás do CDN, só aceita imagens sob os prefixos dele, com a chave do
// servidor; o privado (anexos de paciente, documentos) recusa esses
// prefixos. Trocar um pelo outro num serviço, ou montar a chave com o que
// veio do navegador, falha alto em vez de gravar.

const dono = randomUUID();
const id = randomUUID();
const BYTES = new Uint8Array([1, 2, 3]);

describe('armazenamento público', () => {
  it('guarda e dá a URL do CDN para cada prefixo público', async () => {
    const publico = new ArmazenamentoPublicoEmMemoria('https://midia.teste/publico');
    for (const prefixo of PREFIXOS_PUBLICOS) {
      const chave = chavePublica(prefixo, dono, id, 'image/png');
      expect(chave).toBe(`${prefixo}${dono}/${id}.png`);
      await publico.guardar(chave, BYTES, 'image/png');
      expect(publico.arquivos.get(chave)).toEqual({ dados: BYTES, tipo: 'image/png' });
      expect(publico.urlPublica(chave)).toBe(`https://midia.teste/publico/${chave}`);
    }
    expect(chavePublica('loja/', dono, id, 'image/jpeg')).toBe(`loja/${dono}/${id}.jpg`);
  });

  it('recusa chave fora do formato: outro prefixo, "..", dono ou id que não é uuid, extensão que não é de imagem', async () => {
    const publico = new ArmazenamentoPublicoEmMemoria();
    const ruins = [
      `anexos/${dono}/${id}.png`,
      `perfil/${dono}/../${id}.png`,
      `perfil/../anexos/${id}.png`,
      `perfil/abc/${id}.png`,
      `perfil/${dono}/nome-do-fisio.png`,
      `loja/${dono}/${id}.svg`,
      `loja/${dono}/${id}.html`,
      `/perfil/${dono}/${id}.png`,
      `perfil/${dono.toUpperCase()}/${id}.png`,
    ];
    for (const chave of ruins) {
      expect(chavePublicaValida(chave), chave).toBe(false);
      await expect(publico.guardar(chave, BYTES, 'image/png'), chave).rejects.toThrow(/fora do armazenamento público/);
      expect(() => publico.urlPublica(chave), chave).toThrow(/fora do armazenamento público/);
    }
    expect(publico.arquivos.size).toBe(0);
  });

  it('só serve imagem: outro tipo declarado não é gravado', async () => {
    const publico = new ArmazenamentoPublicoEmMemoria();
    await expect(publico.guardar(`perfil/${dono}/${id}.png`, BYTES, 'text/html')).rejects.toThrow(/não serve/);
  });

  it('lista e apaga só sob um dono (`perfil/<fisio>/`), nunca o balde inteiro', async () => {
    const publico = new ArmazenamentoPublicoEmMemoria();
    const outro = randomUUID();
    const deste = [`perfil/${dono}/${id}.png`, `perfil/${dono}/${randomUUID()}.jpg`];
    for (const chave of [...deste, `perfil/${outro}/${id}.png`, `loja/${dono}/${id}.png`]) {
      await publico.guardar(chave, BYTES, chave.endsWith('.jpg') ? 'image/jpeg' : 'image/png');
    }
    // Uma chave fora do formato do servidor (não gravada por nós) fica
    publico.arquivos.set(`perfil/${dono}/estranha.svg`, { dados: BYTES, tipo: 'image/svg+xml' });
    expect(await publico.listar(`perfil/${dono}/`)).toEqual([...deste, `perfil/${dono}/estranha.svg`].sort());
    expect(await apagarSobPrefixo(publico, `perfil/${dono}/`)).toBe(2);
    expect([...publico.arquivos.keys()].sort()).toEqual(
      [`loja/${dono}/${id}.png`, `perfil/${dono}/estranha.svg`, `perfil/${outro}/${id}.png`].sort(),
    );
    for (const ruim of [
      '',
      'perfil/',
      `perfil/${dono}`,
      `anexos/${dono}/`,
      `perfil/${dono}/../`,
      `perfil/abc/`,
      `/perfil/${dono}/`,
    ]) {
      await expect(publico.listar(ruim), ruim).rejects.toThrow(/Prefixo fora do armazenamento público/);
    }
  });
});

describe('armazenamento privado', () => {
  it('recusa os prefixos do público e chave com ".."', async () => {
    const privado = new ArmazenamentoEmMemoria();
    for (const chave of [
      ...PREFIXOS_PUBLICOS.map((p) => `${p}${dono}/${id}.png`),
      `anexos/${dono}/../perfil/${id}.png`,
    ]) {
      await expect(privado.guardar(chave, BYTES, 'image/png'), chave).rejects.toThrow(/público no privado/);
    }
    await privado.guardar(`anexos/${dono}/${id}.pdf`, BYTES, 'application/pdf');
    expect(privado.arquivos.size).toBe(1);
  });
});
