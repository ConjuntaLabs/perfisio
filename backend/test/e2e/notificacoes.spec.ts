import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { BancoService } from '../../src/infra/banco/banco.service.js';
import { RotinasService } from '../../src/infra/rotinas/rotinas.service.js';
import {
  ITENS_NO_SINO,
  NotificacoesService,
  type NovaNotificacao,
} from '../../src/modulos/notificacoes/notificacoes.service.js';
import { configDeTeste, criarAppDeTeste, relogio, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, type Equipe } from '../apoio/clinico.js';
import { cadastrar } from '../apoio/identidade.js';

// O sino (docs/desenho.md, 4, P4, rotas 38 e 39) e o `notificar()` que a P6 e
// a P7 chamam: grava na transação de quem dispara (a falha desfaz a ação),
// com os textos cortados como no antigo e o link só do próprio site.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;

const http = () => request(app.getHttpServer());

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => {
  zerarLimites(app);
  relogio(app).soltar();
});

// O relógio fixado num teste não vaza para o beforeAll do grupo seguinte: a
// sessão criada ali nasceria na data fixada e, um mês depois, já vencida
afterEach(() => {
  relogio(app).soltar();
});

/** notificar() como uma rotina ou um serviço o chama: numa transação, no escopo da plataforma */
function notificar(nova: NovaNotificacao) {
  return app.get(BancoService).comoPlataforma('teste', () => app.get(NotificacoesService).notificar(nova));
}

async function linha(id: string) {
  return banco.dono
    .selectFrom('notificacoes')
    .select(['titulo', 'texto', 'link', 'tipo', 'fisio_id', 'lida'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

describe('notificar()', () => {
  it('corta o título em 140, o texto em 400 (em caracteres, sem partir um emoji) e guarda o link do site', async () => {
    const { id } = await notificar({
      clinicaId: eq.clinicaA,
      tipo: 'lead',
      titulo: `${'😀'.repeat(150)}`,
      texto: `  ${'x'.repeat(500)}  `,
      link: '/app/crm.html',
    });
    const gravada = await linha(id);
    expect(Array.from(gravada.titulo)).toHaveLength(140);
    expect(gravada.titulo).toBe('😀'.repeat(140));
    expect(gravada.texto).toHaveLength(400);
    expect(gravada).toMatchObject({ link: '/app/crm.html', tipo: 'lead', fisio_id: null, lida: false });
  });

  it('o link de fora (http, //, \\\\, sem barra, longo demais) vira nenhum: o sino só abre o próprio site', async () => {
    for (const link of [
      'https://mal.example/x',
      '//mal.example',
      '/\\mal.example',
      'app/crm.html',
      `/${'a'.repeat(200)}`,
    ]) {
      const { id } = await notificar({ clinicaId: eq.clinicaA, tipo: 'info', titulo: 'Aviso', link });
      expect((await linha(id)).link).toBeNull();
    }
  });

  it('grava na transação de quem chama: fora da clínica do contexto, a ação inteira é desfeita (42501)', async () => {
    const banco_ = app.get(BancoService);
    const servico = app.get(NotificacoesService);
    // O contexto na clínica B (uma rota pública que escreve na B); o aviso para a A é recusado pela fronteira
    await expect(
      app.get(BancoService).comoPlataforma('teste', async () => {
        await banco_.atualizarContexto({ clinicaId: eq.clinicaB, escopo: undefined });
        await servico.notificar({ clinicaId: eq.clinicaA, tipo: 'agenda', titulo: 'Não pode' });
      }),
    ).rejects.toMatchObject({ code: '42501' });
    const nada = await banco.dono.selectFrom('notificacoes').select('id').where('titulo', '=', 'Não pode').execute();
    expect(nada).toEqual([]);
  });

  it('o profissional de outra clínica não recebe aviso desta (FK composta, R6)', async () => {
    await expect(
      notificar({ clinicaId: eq.clinicaA, fisioId: eq.outro.fichaId, tipo: 'agenda', titulo: 'Cruzado' }),
    ).rejects.toMatchObject({ code: '23503' });
  });
});

describe('GET /api/notificacoes e POST /api/notificacoes/lidas', () => {
  it('a gestão e a recepção veem todas da clínica; o fisio só as dele; o shape e a contagem do antigo', async () => {
    const c = await cadastrar(app, { clinica: 'Clínica do Sino' });
    const fisio = await banco.dono
      .insertInto('fisios')
      .values({ clinica_id: c.clinicaId, nome: 'Fisio do Sino' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const daClinica = await notificar({ clinicaId: c.clinicaId, tipo: 'lead', titulo: 'Contato pelo site da clínica' });
    const doGestor = await notificar({
      clinicaId: c.clinicaId,
      fisioId: c.fichaId,
      tipo: 'agenda',
      titulo: 'Para a gestora',
    });
    await notificar({ clinicaId: c.clinicaId, fisioId: fisio.id, tipo: 'avaliacao', titulo: 'Para o fisio' });

    const r = await http().get('/api/notificacoes').set(de(c)).expect(200);
    expect(r.body.naoLidas).toBe(3);
    expect(Object.keys(r.body.itens[0] as object).sort()).toEqual([
      'criado_em',
      'id',
      'lida',
      'link',
      'texto',
      'tipo',
      'titulo',
    ]);
    expect((r.body.itens as Array<{ titulo: string }>).map((n) => n.titulo)).toEqual([
      'Para o fisio',
      'Para a gestora',
      'Contato pelo site da clínica',
    ]);
    expect(r.body.itens.map((n: { id: string }) => n.id)).toEqual(expect.arrayContaining([daClinica.id, doGestor.id]));
  });

  it('o fisio vê e marca só as dele; a gestão marca as da clínica toda', async () => {
    const paraFisio = await notificar({
      clinicaId: eq.clinicaA,
      fisioId: eq.fisio.fichaId,
      tipo: 'agenda',
      titulo: 'Só do Fábio',
    });
    const paraColega = await notificar({
      clinicaId: eq.clinicaA,
      fisioId: eq.colega.fichaId,
      tipo: 'agenda',
      titulo: 'Só da Carla',
    });
    const geral = await notificar({ clinicaId: eq.clinicaA, tipo: 'info', titulo: 'Da clínica' });

    const doFisio = await http().get('/api/notificacoes').set(de(eq.fisio)).expect(200);
    const ids = (doFisio.body.itens as Array<{ id: string }>).map((n) => n.id);
    expect(ids).toContain(paraFisio.id);
    expect(ids).not.toContain(paraColega.id);
    expect(ids).not.toContain(geral.id);

    await http().post('/api/notificacoes/lidas').set(de(eq.fisio)).expect(200, { ok: true });
    expect((await linha(paraFisio.id)).lida).toBe(true);
    expect((await linha(paraColega.id)).lida).toBe(false);
    expect((await linha(geral.id)).lida).toBe(false);

    await http().post('/api/notificacoes/lidas').set(de(eq.recepcao)).expect(200, { ok: true });
    expect((await linha(paraColega.id)).lida).toBe(true);
    expect((await linha(geral.id)).lida).toBe(true);
    const gestor = await http().get('/api/notificacoes').set(de(eq.gestor)).expect(200);
    expect(gestor.body.naoLidas).toBe(0);
  });

  it(`o sino mostra as ${ITENS_NO_SINO} últimas`, async () => {
    const c = await cadastrar(app, { clinica: 'Clínica Cheia de Avisos' });
    await banco.dono
      .insertInto('notificacoes')
      .values(
        Array.from({ length: ITENS_NO_SINO + 5 }, (_x, i) => ({
          clinica_id: c.clinicaId,
          titulo: `Aviso ${i}`,
          criado_em: new Date(Date.UTC(2026, 9, 1, 0, i)),
        })),
      )
      .execute();
    const r = await http().get('/api/notificacoes').set(de(c)).expect(200);
    expect(r.body.itens).toHaveLength(ITENS_NO_SINO);
    expect(r.body.itens[0].titulo).toBe(`Aviso ${ITENS_NO_SINO + 4}`);
    expect(r.body.naoLidas).toBe(ITENS_NO_SINO);
  });
});

describe('a rotina notificacoes-antigas', () => {
  it('apaga as lidas com mais de 180 dias e as não lidas com mais de 365; o resto fica', async () => {
    const c = await cadastrar(app, { clinica: 'Clínica dos Avisos Velhos' });
    relogio(app).fixar('2026-12-01T12:00:00Z');
    const dias = (n: number) => new Date(Date.parse('2026-12-01T12:00:00Z') - n * 86_400_000);
    const linhas = await banco.dono
      .insertInto('notificacoes')
      .values([
        { clinica_id: c.clinicaId, titulo: 'lida velha', lida: true, criado_em: dias(181) },
        { clinica_id: c.clinicaId, titulo: 'lida recente', lida: true, criado_em: dias(179) },
        { clinica_id: c.clinicaId, titulo: 'não lida de 200 dias', lida: false, criado_em: dias(200) },
        { clinica_id: c.clinicaId, titulo: 'não lida velha', lida: false, criado_em: dias(366) },
      ])
      .returning('titulo')
      .execute();
    expect(linhas).toHaveLength(4);
    const r = await app.get(RotinasService).executarAgora('notificacoes-antigas');
    expect(r.executou).toBe(true);
    const ficaram = await banco.dono
      .selectFrom('notificacoes')
      .select('titulo')
      .where('clinica_id', '=', c.clinicaId)
      .orderBy('titulo')
      .execute();
    expect(ficaram.map((n) => n.titulo)).toEqual(['lida recente', 'não lida de 200 dias']);
  });
});
