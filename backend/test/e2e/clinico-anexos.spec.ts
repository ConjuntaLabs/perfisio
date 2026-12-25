import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { armazenamento, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import {
  de,
  membro,
  montarEquipe,
  novoAnexo,
  novoPaciente,
  novoTratamento,
  pdf,
  type Equipe,
} from '../apoio/clinico.js';
import { png } from '../apoio/imagens.js';

// /api/anexos (docs/desenho.md, 4, P3, rotas 19–22): fotos e exames no balde
// privado. O arquivo abre só por URL assinada e curta (o `?t=` com o token na
// URL não vale mais, R10); o tipo sai do conteúdo, com limite de tamanho e
// cota por clínica (R19); a exclusão é lógica e o arquivo fica no balde (R9).

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;

const http = () => request(app.getHttpServer());
const base64 = (dados: Buffer) => dados.toString('base64');

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

function params(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams);
}

describe('POST /api/anexos', () => {
  it('guarda no balde privado, com a chave do servidor e o tipo pelo conteúdo (o mime declarado não vale); devolve a url', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const tratamento = await novoTratamento(banco.dono, eq.clinicaA, paciente);
    const foto = png(800, 600, 'ombro');
    const r = await http()
      .post('/api/anexos')
      .set(de(eq.fisio))
      .send({
        paciente_id: paciente,
        tratamento_id: tratamento,
        nome: 'ombro.png',
        mime: 'application/pdf',
        dados: base64(foto),
      })
      .expect(200);
    expect(Object.keys(r.body).sort()).toEqual(['criado_em', 'id', 'mime', 'nome', 'tamanho', 'url']);
    expect(r.body).toMatchObject({ nome: 'ombro.png', mime: 'image/png', tamanho: foto.length });
    const chave = `anexos/${eq.clinicaA}/${paciente}/${r.body.id as string}.png`;
    const guardado = armazenamento(app).arquivos.get(chave);
    expect(guardado?.tipo).toBe('image/png');
    expect(Buffer.from(guardado?.conteudo ?? []).equals(foto)).toBe(true);
    expect(r.body.url).toContain(chave);
    expect(params(r.body.url as string)).toMatchObject({ expira: '300', disposicao: 'inline', tipo: 'image/png' });
    const linha = await banco.dono
      .selectFrom('anexos')
      .selectAll()
      .where('id', '=', r.body.id as string)
      .executeTakeFirstOrThrow();
    expect(linha).toMatchObject({
      chave,
      tipo: 'image/png',
      tratamento_id: tratamento,
      criado_por: eq.fisio.usuarioId,
    });
  });

  it('um "PDF" que é HTML dá 422 TIPO_DE_ARQUIVO_INVALIDO, e nada vai ao balde', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const antes = armazenamento(app).arquivos.size;
    const r = await http()
      .post('/api/anexos')
      .set(de(eq.gestor))
      .send({
        paciente_id: paciente,
        nome: 'exame.pdf',
        mime: 'application/pdf',
        dados: base64(Buffer.from('<html><script>alert(1)</script></html>')),
      })
      .expect(422);
    expect(r.body).toMatchObject({ codigo: 'TIPO_DE_ARQUIVO_INVALIDO' });
    expect(armazenamento(app).arquivos.size).toBe(antes);
  });

  it('8 MB passa; 8 MB + 1 byte dá 413 ARQUIVO_GRANDE_DEMAIS (o corpo de até 12 MB chega)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const oito = Buffer.concat([pdf('grande'), Buffer.alloc(8 * 1024 * 1024 - pdf('grande').length, 0x20)]);
    await http()
      .post('/api/anexos')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, nome: 'grande.pdf', dados: base64(oito) })
      .expect(200);
    const r = await http()
      .post('/api/anexos')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, nome: 'grande.pdf', dados: base64(Buffer.concat([oito, Buffer.from(' ')])) })
      .expect(413);
    expect(r.body).toMatchObject({ codigo: 'ARQUIVO_GRANDE_DEMAIS' });
  });

  it('o corpo acima de 12 MB é recusado antes da rota (413); as outras rotas seguem com 1 MB', async () => {
    const enorme = await http()
      .post('/api/anexos')
      .set(de(eq.gestor))
      .send({ paciente_id: eq.clinicaA, nome: 'x.pdf', dados: 'A'.repeat(12 * 1024 * 1024 + 10) })
      .expect(413);
    expect(enorme.body).toMatchObject({ codigo: 'CONTEUDO_GRANDE_DEMAIS' });
    await http()
      .post('/api/pacientes')
      .set(de(eq.gestor))
      .send({ nome: 'Grande', obs: 'x'.repeat(1024 * 1024 + 10) })
      .expect(413);
  });

  it('base64 quebrado dá 422 no campo dados; a ocorrência de outro paciente, 422 (R6); o paciente de outra clínica, 404', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const outro = await novoPaciente(banco.dono, eq.clinicaA);
    const tratamentoDoOutro = await novoTratamento(banco.dono, eq.clinicaA, outro);
    const quebrado = await http()
      .post('/api/anexos')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, nome: 'a.pdf', dados: 'data:application/pdf;base64,JVBERi0=' })
      .expect(422);
    expect(quebrado.body).toMatchObject({ campo: 'dados' });
    const t = await http()
      .post('/api/anexos')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, tratamento_id: tratamentoDoOutro, nome: 'a.pdf', dados: base64(pdf()) })
      .expect(422);
    expect(t.body).toMatchObject({ codigo: 'REFERENCIA_INVALIDA', campo: 'tratamento_id' });
    const daB = await novoPaciente(banco.dono, eq.clinicaB);
    await http()
      .post('/api/anexos')
      .set(de(eq.gestor))
      .send({ paciente_id: daB, nome: 'a.pdf', dados: base64(pdf()) })
      .expect(404);
  });
});

describe('a cota de anexos da clínica (COTA_ANEXOS_MB)', () => {
  it('passou da cota (contando os excluídos, que seguem no balde), 409 COTA_DE_ANEXOS e nada vai ao balde', async () => {
    const comCota = await criarAppDeTeste(configDeTeste(banco.urlApp, { COTA_ANEXOS_MB: 1 }));
    try {
      const clinica = await banco.dono
        .insertInto('clinicas')
        .values({ nome: 'Clínica Pequena' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const gestora = await membro(comCota, banco.dono, clinica.id, 'gestor');
      const paciente = await novoPaciente(banco.dono, clinica.id);
      const ocupado = await novoAnexo(banco.dono, clinica.id, paciente, gestora.usuarioId, {
        tamanho: 1024 * 1024 - 2048,
      });
      await banco.dono.updateTable('anexos').set({ excluido_em: new Date() }).where('id', '=', ocupado.id).execute();
      const cabe = pdf('cabe');
      await request(comCota.getHttpServer())
        .post('/api/anexos')
        .set(de(gestora))
        .send({ paciente_id: paciente, nome: 'cabe.pdf', dados: base64(cabe) })
        .expect(200);
      const antes = armazenamento(comCota).arquivos.size;
      const r = await request(comCota.getHttpServer())
        .post('/api/anexos')
        .set(de(gestora))
        .send({
          paciente_id: paciente,
          nome: 'passa.pdf',
          dados: base64(Buffer.concat([pdf(), Buffer.alloc(2048, 0x20)])),
        })
        .expect(409);
      expect(r.body).toMatchObject({ codigo: 'COTA_DE_ANEXOS' });
      expect(armazenamento(comCota).arquivos.size).toBe(antes);
    } finally {
      await comCota.close();
    }
  });
});

describe('GET /api/anexos e o arquivo', () => {
  it('a lista do paciente: o shape do antigo mais a url assinada de 5 minutos; a leitura fica na auditoria; sem paciente_id, 400', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA);
    const enviado = await http()
      .post('/api/anexos')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, nome: 'raio-x.pdf', dados: base64(pdf('raio-x')) })
      .expect(200);
    const r = await http().get('/api/anexos').query({ paciente_id: paciente }).set(de(eq.gestor)).expect(200);
    expect(r.body).toEqual([
      {
        id: enviado.body.id,
        paciente_id: paciente,
        tratamento_id: null,
        nome: 'raio-x.pdf',
        mime: 'application/pdf',
        tamanho: pdf('raio-x').length,
        criado_em: enviado.body.criado_em,
        url: expect.stringContaining(`anexos/${eq.clinicaA}/${paciente}/`),
      },
    ]);
    expect(params(r.body[0].url as string)).toMatchObject({ expira: '300', disposicao: 'inline', nome: 'raio-x.pdf' });
    const leitura = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'prontuario.ler')
      .where('recurso_id', '=', paciente)
      .executeTakeFirstOrThrow();
    expect(leitura.detalhes).toEqual({ itens: 'anexos' });
    const semPaciente = await http().get('/api/anexos').set(de(eq.gestor)).expect(400);
    expect(semPaciente.body).toMatchObject({ codigo: 'PACIENTE_OBRIGATORIO' });
  });

  it('GET /:id/arquivo: 302 para a URL assinada de 2 minutos, com a abertura na auditoria; o ?t= sem o header dá 401 (R10)', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const enviado = await http()
      .post('/api/anexos')
      .set(de(eq.gestor))
      .send({ paciente_id: paciente, nome: 'laudo.pdf', dados: base64(pdf('laudo')) })
      .expect(200);
    const id = enviado.body.id as string;
    const r = await http().get(`/api/anexos/${id}/arquivo`).set(de(eq.fisio)).expect(302);
    expect(r.headers.location).toContain(`anexos/${eq.clinicaA}/${paciente}/${id}.pdf`);
    expect(params(r.headers.location as string)).toMatchObject({ expira: '120' });
    const abertura = await banco.dono
      .selectFrom('auditoria')
      .select(['usuario_id', 'detalhes'])
      .where('acao', '=', 'anexo.abrir')
      .where('recurso_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(abertura).toEqual({ usuario_id: eq.fisio.usuarioId, detalhes: { paciente_id: paciente } });
    const comToken = await http()
      .get(`/api/anexos/${id}/arquivo`)
      .query({ t: eq.gestor.token, c: eq.clinicaA })
      .expect(401);
    expect(comToken.body.codigo).toBe('NAO_AUTENTICADO');
    // O anexo de outra clínica, pelo id: 404
    await http().get(`/api/anexos/${id}/arquivo`).set(de(eq.outro)).expect(404);
  });

  it('DELETE: exclusão lógica; o arquivo fica no balde (guarda do prontuário) e sai da lista', async () => {
    const paciente = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.fisio.fichaId });
    const enviado = await http()
      .post('/api/anexos')
      .set(de(eq.fisio))
      .send({ paciente_id: paciente, nome: 'foto.png', dados: base64(png(10, 10, 'apagar')) })
      .expect(200);
    const id = enviado.body.id as string;
    const chave = `anexos/${eq.clinicaA}/${paciente}/${id}.png`;
    await http().delete(`/api/anexos/${id}`).set(de(eq.fisio)).expect(200, { ok: true });
    expect(armazenamento(app).arquivos.has(chave)).toBe(true);
    await http().get('/api/anexos').query({ paciente_id: paciente }).set(de(eq.fisio)).expect(200, []);
    await http().get(`/api/anexos/${id}/arquivo`).set(de(eq.fisio)).expect(404);
    const linha = await banco.dono
      .selectFrom('anexos')
      .select(['excluido_em', 'excluido_por'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(linha.excluido_por).toBe(eq.fisio.usuarioId);
    const versoes = await banco.dono
      .selectFrom('prontuario_historico')
      .select('acao')
      .where('recurso_id', '=', id)
      .execute();
    expect(versoes).toEqual([{ acao: 'exclusao' }]);
  });

  it('a recepção e a impersonação não chegam aos anexos (403); o fisio, só aos dos pacientes dele (404)', async () => {
    const alheio = await novoPaciente(banco.dono, eq.clinicaA, { fisioId: eq.colega.fichaId });
    const anexo = await novoAnexo(banco.dono, eq.clinicaA, alheio, eq.gestor.usuarioId);
    for (const quem of [eq.recepcao, eq.impersonacao]) {
      await http().get('/api/anexos').query({ paciente_id: alheio }).set(de(quem)).expect(403);
      await http().get(`/api/anexos/${anexo.id}/arquivo`).set(de(quem)).expect(403);
    }
    await http().get('/api/anexos').query({ paciente_id: alheio }).set(de(eq.fisio)).expect(404);
    await http().get(`/api/anexos/${anexo.id}/arquivo`).set(de(eq.fisio)).expect(404);
    await http().delete(`/api/anexos/${anexo.id}`).set(de(eq.fisio)).expect(404);
  });
});
