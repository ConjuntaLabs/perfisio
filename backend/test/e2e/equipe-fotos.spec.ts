import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { RotinasService } from '../../src/infra/rotinas/rotinas.service.js';
import { armazenamentoPublico, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { emBase64, montarEquipe, type Equipe } from '../apoio/equipe.js';
import { cadastrar, comToken } from '../apoio/identidade.js';
import { gif, HEIC, HTML, jpeg, PDF, png, SVG, webp, webpComMetadados } from '../apoio/imagens.js';

// A foto do perfil e a galeria (docs/desenho.md, 4, P2, rotas 16–22), no
// balde público: o tipo pelo conteúdo, sem metadados, até 4 MB (R19); 12
// fotos no máximo, mesmo com envios ao mesmo tempo (R15); a leitura pública
// só da ficha pública de uma clínica no ar, por 302 para o CDN.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let equipe: Equipe;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  equipe = await montarEquipe(app, 'Clínica Fotos');
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  armazenamentoPublico(app).falharAoApagar = false;
});

const http = () => request(app.getHttpServer());
const CDN = 'https://midia.teste/publico/';

async function fichaNova(nome: string): Promise<string> {
  const r = await http().post('/api/fisios').set(comToken(equipe.gestora.token)).send({ nome }).expect(200);
  return r.body.id as string;
}

describe('a foto do perfil', () => {
  it('o tipo vem do conteúdo (o mime declarado é ignorado), sem o Exif; a lista mostra tem_foto, foto_mime e foto_url', async () => {
    const id = await fichaNova('Foto Perfil');
    await http()
      .post(`/api/fisios/${id}/foto`)
      .set(comToken(equipe.gestora.token))
      .send(emBase64(webpComMetadados(), 'image/jpeg'))
      .expect(200, { ok: true });
    const lista = await http().get('/api/fisios').set(comToken(equipe.gestora.token)).expect(200);
    const ficha = lista.body.find((f: { id: string }) => f.id === id);
    expect(ficha).toMatchObject({ tem_foto: true, foto_mime: 'image/webp' });
    const chave = String(ficha.foto_url).replace(CDN, '');
    expect(chave).toMatch(new RegExp(`^perfil/${id}/[0-9a-f-]{36}\\.webp$`));
    const guardado = armazenamentoPublico(app).arquivos.get(chave);
    expect(Buffer.from(guardado?.dados ?? []).toString('latin1')).not.toContain('GPSLatitude');
  });

  it('trocar põe a anterior na fila e a tira do balde depois do commit; apagar faz o mesmo', async () => {
    const id = await fichaNova('Troca Foto');
    const balde = armazenamentoPublico(app);
    await http().post(`/api/fisios/${id}/foto`).set(comToken(equipe.gestora.token)).send(emBase64(jpeg())).expect(200);
    const primeira = await chaveDaFoto(id);
    await http().post(`/api/fisios/${id}/foto`).set(comToken(equipe.gestora.token)).send(emBase64(png())).expect(200);
    const segunda = await chaveDaFoto(id);
    expect(segunda).not.toBe(primeira);
    expect(balde.arquivos.has(primeira as string)).toBe(false);
    expect(balde.arquivos.has(segunda as string)).toBe(true);
    await http().delete(`/api/fisios/${id}/foto`).set(comToken(equipe.gestora.token)).expect(200, { ok: true });
    expect(balde.arquivos.has(segunda as string)).toBe(false);
    expect(await chaveDaFoto(id)).toBeNull();
    const fila = await banco.dono
      .selectFrom('arquivos_a_remover')
      .select(['chave', 'motivo', 'removido_em'])
      .where('chave', 'in', [primeira as string, segunda as string])
      .orderBy('criado_em')
      .execute();
    expect(fila).toEqual([
      { chave: primeira, motivo: 'foto_trocada', removido_em: expect.any(Date) },
      { chave: segunda, motivo: 'foto_removida', removido_em: expect.any(Date) },
    ]);
  });

  it('R19: HTML com mime de PNG, SVG, GIF, HEIC e PDF dão 422; 4 MB + 1 dá 413; e nada vai ao balde', async () => {
    const id = await fichaNova('Truques');
    const balde = armazenamentoPublico(app);
    const antes = balde.arquivos.size;
    for (const dados of [HTML, SVG, gif(), HEIC, PDF]) {
      const r = await http()
        .post(`/api/fisios/${id}/foto`)
        .set(comToken(equipe.gestora.token))
        .send(emBase64(dados, 'image/png'))
        .expect(422);
      expect(r.body).toMatchObject({ codigo: 'TIPO_DE_ARQUIVO_INVALIDO', campo: 'dados' });
    }
    // O JPEG cortado no meio do cabeçalho: não se lê até o fim, e o Exif iria junto
    const cortado = jpeg().subarray(0, 30);
    const ilegivel = await http()
      .post(`/api/fisios/${id}/foto`)
      .set(comToken(equipe.gestora.token))
      .send(emBase64(cortado))
      .expect(422);
    expect(ilegivel.body.codigo).toMatch(/TIPO_DE_ARQUIVO_INVALIDO|IMAGEM_ILEGIVEL/);
    const grande = Buffer.concat([jpeg(), Buffer.alloc(4 * 1024 * 1024 + 1 - jpeg().length)]);
    const r = await http()
      .post(`/api/fisios/${id}/foto`)
      .set(comToken(equipe.gestora.token))
      .send(emBase64(grande))
      .expect(413);
    expect(r.body.codigo).toBe('ARQUIVO_GRANDE_DEMAIS');
    expect(balde.arquivos.size).toBe(antes);
    expect(await chaveDaFoto(id)).toBeNull();
  });

  it('a ficha de outra clínica dá 404, sem objeto no balde; a recepção e o fisio não mexem na foto', async () => {
    const outra = await cadastrar(app);
    const balde = armazenamentoPublico(app);
    const antes = balde.arquivos.size;
    await http()
      .post(`/api/fisios/${outra.fichaId}/foto`)
      .set(comToken(equipe.gestora.token))
      .send(emBase64(jpeg()))
      .expect(404);
    await http().delete(`/api/fisios/${outra.fichaId}/foto`).set(comToken(equipe.gestora.token)).expect(404);
    expect(balde.arquivos.size).toBe(antes);
    for (const membro of [equipe.recepcao, equipe.fisio]) {
      await http()
        .post(`/api/fisios/${equipe.fisio.fichaId}/foto`)
        .set(comToken(membro.token))
        .send(emBase64(jpeg()))
        .expect(403);
      await http().delete(`/api/fisios/${equipe.fisio.fichaId}/foto`).set(comToken(membro.token)).expect(403);
    }
  });

  it('GET /api/public/fisio-foto/:id: 302 para o CDN só da ficha pública de uma clínica no ar (senão 404)', async () => {
    const clinica = await cadastrar(app);
    await http()
      .post(`/api/fisios/${clinica.fichaId}/foto`)
      .set(comToken(clinica.token))
      .send(emBase64(jpeg()))
      .expect(200);
    await http().get(`/api/public/fisio-foto/${clinica.fichaId}`).expect(404);
    await http().put(`/api/fisios/${clinica.fichaId}`).set(comToken(clinica.token)).send({ publico: true }).expect(200);
    const r = await http().get(`/api/public/fisio-foto/${clinica.fichaId}?v=1`).expect(302);
    expect(r.headers.location).toBe(`${CDN}${await chaveDaFoto(clinica.fichaId)}`);
    expect(r.headers['cache-control']).toBe('public, max-age=60');
    await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', clinica.clinicaId).execute();
    await http().get(`/api/public/fisio-foto/${clinica.fichaId}`).expect(404);
    await http().get('/api/public/fisio-foto/nao-e-uuid').expect(400);
  });
});

describe('a galeria', () => {
  it('lista, envia e apaga: os shapes do antigo, com a url do CDN; a chave apagada sai do balde', async () => {
    const id = await fichaNova('Galeria Viva');
    const enviada = await http()
      .post(`/api/fisios/${id}/galeria`)
      .set(comToken(equipe.gestora.token))
      .send({ ...emBase64(webp()), nome: 'C:\\fotos\\sala<1>.webp' })
      .expect(200);
    expect(enviada.body).toEqual({ id: expect.any(String), nome: 'C:\\fotos\\sala1.webp' });
    const lista = await http().get(`/api/fisios/${id}/galeria`).set(comToken(equipe.recepcao.token)).expect(200);
    expect(lista.body).toEqual([
      {
        id: enviada.body.id,
        nome: 'C:\\fotos\\sala1.webp',
        criado_em: expect.any(String),
        url: expect.stringMatching(new RegExp(`^${CDN}perfil/${id}/${enviada.body.id}\\.webp$`)),
      },
    ]);
    const chave = String(lista.body[0].url).replace(CDN, '');
    expect(armazenamentoPublico(app).arquivos.has(chave)).toBe(true);
    await http().delete(`/api/fisio-galeria/${enviada.body.id}`).set(comToken(equipe.gestora.token)).expect(200, {
      ok: true,
    });
    expect(armazenamentoPublico(app).arquivos.has(chave)).toBe(false);
    await http().get(`/api/fisios/${id}/galeria`).set(comToken(equipe.gestora.token)).expect(200, []);
    await http().delete(`/api/fisio-galeria/${enviada.body.id}`).set(comToken(equipe.gestora.token)).expect(404);
  });

  it('R15: 13 envios ao mesmo tempo terminam em 12 fotos, um 409 GALERIA_CHEIA, e nenhum objeto órfão no balde', async () => {
    const id = await fichaNova('Galeria Cheia');
    const respostas = await Promise.all(
      Array.from({ length: 13 }, (_, i) =>
        http()
          .post(`/api/fisios/${id}/galeria`)
          .set(comToken(equipe.gestora.token))
          .send({ ...emBase64(png(100 + i, 100)), nome: `foto-${i}.png` }),
      ),
    );
    const status = respostas.map((r) => r.status).sort();
    expect(status).toEqual([...Array(12).fill(200), 409]);
    expect(respostas.find((r) => r.status === 409)?.body.codigo).toBe('GALERIA_CHEIA');
    const linhas = await banco.dono.selectFrom('fisio_fotos').select('chave').where('fisio_id', '=', id).execute();
    expect(linhas).toHaveLength(12);
    const noBalde = await armazenamentoPublico(app).listar(`perfil/${id}/`);
    expect(noBalde.sort()).toEqual(linhas.map((l) => l.chave).sort());
  });

  it('a recepção lê mas não envia nem apaga; o fisio não lê; a foto e a ficha de outra clínica dão 404', async () => {
    const id = await fichaNova('Galeria Papeis');
    const foto = await http()
      .post(`/api/fisios/${id}/galeria`)
      .set(comToken(equipe.gestora.token))
      .send(emBase64(jpeg()))
      .expect(200);
    await http()
      .post(`/api/fisios/${id}/galeria`)
      .set(comToken(equipe.recepcao.token))
      .send(emBase64(jpeg()))
      .expect(403);
    await http().delete(`/api/fisio-galeria/${foto.body.id}`).set(comToken(equipe.recepcao.token)).expect(403);
    await http().get(`/api/fisios/${id}/galeria`).set(comToken(equipe.fisio.token)).expect(403);
    const outra = await cadastrar(app);
    await http().get(`/api/fisios/${id}/galeria`).set(comToken(outra.token)).expect(404);
    await http().post(`/api/fisios/${id}/galeria`).set(comToken(outra.token)).send(emBase64(jpeg())).expect(404);
    await http().delete(`/api/fisio-galeria/${foto.body.id}`).set(comToken(outra.token)).expect(404);
    const continua = await banco.dono.selectFrom('fisio_fotos').select('id').where('id', '=', foto.body.id).execute();
    expect(continua).toHaveLength(1);
  });

  it('GET /api/public/galeria-foto/:id: 302 só para a foto de uma ficha pública', async () => {
    const id = await fichaNova('Galeria Pública');
    const foto = await http()
      .post(`/api/fisios/${id}/galeria`)
      .set(comToken(equipe.gestora.token))
      .send(emBase64(jpeg()))
      .expect(200);
    await http().get(`/api/public/galeria-foto/${foto.body.id}`).expect(404);
    await http().put(`/api/fisios/${id}`).set(comToken(equipe.gestora.token)).send({ publico: true }).expect(200);
    const r = await http().get(`/api/public/galeria-foto/${foto.body.id}`).expect(302);
    expect(r.headers.location).toMatch(new RegExp(`^${CDN}perfil/${id}/${foto.body.id}\\.jpg$`));
  });
});

describe('a rotina arquivos-a-remover', () => {
  it('o que o balde recusou depois do commit fica na fila (com a tentativa contada) e sai na rodada seguinte', async () => {
    const id = await fichaNova('Balde Fora');
    const balde = armazenamentoPublico(app);
    await http().post(`/api/fisios/${id}/foto`).set(comToken(equipe.gestora.token)).send(emBase64(jpeg())).expect(200);
    const chave = (await chaveDaFoto(id)) as string;
    balde.falharAoApagar = true;
    await http().delete(`/api/fisios/${id}/foto`).set(comToken(equipe.gestora.token)).expect(200);
    expect(balde.arquivos.has(chave)).toBe(true);
    const presa = await banco.dono
      .selectFrom('arquivos_a_remover')
      .select(['tentativas', 'removido_em'])
      .where('chave', '=', chave)
      .executeTakeFirstOrThrow();
    expect(presa).toEqual({ tentativas: 1, removido_em: null });

    balde.falharAoApagar = false;
    const rodada = await app.get(RotinasService).executarAgora('arquivos-a-remover');
    expect(rodada).toMatchObject({ executou: true, resultado: { pendentes: expect.any(Number) } });
    expect(balde.arquivos.has(chave)).toBe(false);
    const solta = await banco.dono
      .selectFrom('arquivos_a_remover')
      .select('removido_em')
      .where('chave', '=', chave)
      .executeTakeFirstOrThrow();
    expect(solta.removido_em).toBeInstanceOf(Date);
  });
});

async function chaveDaFoto(fichaId: string): Promise<string | null> {
  const ficha = await banco.dono
    .selectFrom('fisios')
    .select('foto_chave')
    .where('id', '=', fichaId)
    .executeTakeFirstOrThrow();
  return ficha.foto_chave;
}
