import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { comContexto, comoPlataforma } from '../apoio/contexto.js';

// A RLS da P2 como pf_app (o papel da API), sem passar pelo Nest: a segunda
// barreira, que vale mesmo que um serviço esqueça o filtro. Uma clínica não
// lê nem grava a galeria, os usernames antigos e os convites da outra; o
// escopo público só vê o perfil publicado de uma clínica no ar; as funções
// que cruzam clínicas só devolvem o que é de quem chama; e a clínica não
// muda os planos nem a credencial de quem já entrou (R4).

let banco: BancoDeTeste;

const A = randomUUID();
const B = randomUUID();
const DESLIGADA = randomUUID();
// Ana: gestora na A. Beto: gestor na B. Vera: gestora na B e fisio na A (por convite).
const ANA = randomUUID();
const BETO = randomUUID();
const VERA = randomUUID();
const FICHA_ANA = randomUUID();
const FICHA_BETO = randomUUID();
const FICHA_VERA_B = randomUUID();
const FICHA_VERA_A = randomUUID();
const FICHA_PUBLICA_A = randomUUID();
const FICHA_DESLIGADA = randomUUID();
const FOTO_A = randomUUID();
const FOTO_B = randomUUID();
const CONVITE_A = randomUUID();
const CONVITE_B = randomUUID();

const naA = (papel: 'gestor' | 'recepcao' | 'fisio' = 'gestor', usuarioId = ANA): Partial<ContextoRequisicao> => ({
  usuarioId,
  tipoConta: 'staff',
  clinicaId: A,
  papel,
});
const publico: Partial<ContextoRequisicao> = { escopo: 'publico' };

const chaveDaFoto = (ficha: string, foto: string) => `perfil/${ficha}/${foto}.jpg`;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  const d = banco.dono;
  await d
    .insertInto('clinicas')
    .values([
      { id: A, nome: 'Clínica A', endereco: 'Rua A' },
      { id: B, nome: 'Clínica B' },
      { id: DESLIGADA, nome: 'Clínica Desligada', ativa: false },
    ])
    .execute();
  await d
    .insertInto('usuarios')
    .values([
      { id: ANA, nome: 'Ana', email: 'ana@a.com', ultimo_acesso_em: new Date(), email_verificado_em: new Date() },
      { id: BETO, nome: 'Beto', email: 'beto@b.com', ultimo_acesso_em: new Date(), email_verificado_em: new Date() },
      { id: VERA, nome: 'Vera', email: 'vera@b.com', ultimo_acesso_em: new Date(), email_verificado_em: new Date() },
    ])
    .execute();
  await d
    .insertInto('fisios')
    .values([
      { id: FICHA_ANA, clinica_id: A, usuario_id: ANA, nome: 'Ana', comissao: 30 },
      { id: FICHA_BETO, clinica_id: B, usuario_id: BETO, nome: 'Beto', slug: 'beto-b' },
      { id: FICHA_VERA_B, clinica_id: B, usuario_id: VERA, nome: 'Vera', publico: true, slug: 'vera' },
      { id: FICHA_VERA_A, clinica_id: A, usuario_id: VERA, nome: 'Vera', carrega_perfil: false, cor: '#123456' },
      { id: FICHA_PUBLICA_A, clinica_id: A, nome: 'Pública A', publico: true, slug: 'publica-a' },
      { id: FICHA_DESLIGADA, clinica_id: DESLIGADA, nome: 'Desligada', publico: true, slug: 'desligada' },
    ])
    .execute();
  await d
    .insertInto('membros_clinica')
    .values([
      { clinica_id: A, usuario_id: ANA, papel: 'gestor', fisio_id: FICHA_ANA, origem: 'cadastro' },
      { clinica_id: B, usuario_id: BETO, papel: 'gestor', fisio_id: FICHA_BETO, origem: 'cadastro' },
      // a ordem em que a Vera entrou: primeiro a B
      {
        clinica_id: B,
        usuario_id: VERA,
        papel: 'gestor',
        fisio_id: FICHA_VERA_B,
        origem: 'cadastro',
        criado_em: new Date(Date.now() - 86_400_000),
      },
      { clinica_id: A, usuario_id: VERA, papel: 'fisio', fisio_id: FICHA_VERA_A, origem: 'convite' },
    ])
    .execute();
  await d
    .insertInto('fisio_fotos')
    .values([
      {
        id: FOTO_A,
        clinica_id: A,
        fisio_id: FICHA_PUBLICA_A,
        chave: chaveDaFoto(FICHA_PUBLICA_A, FOTO_A),
        tipo: 'image/jpeg',
        tamanho: 10,
      },
      {
        id: FOTO_B,
        clinica_id: B,
        fisio_id: FICHA_BETO,
        chave: chaveDaFoto(FICHA_BETO, FOTO_B),
        tipo: 'image/jpeg',
        tamanho: 10,
      },
    ])
    .execute();
  await d
    .insertInto('fisio_slugs_antigos')
    .values([
      { slug: 'antigo-a', clinica_id: A, fisio_id: FICHA_PUBLICA_A },
      { slug: 'antigo-b', clinica_id: B, fisio_id: FICHA_BETO },
    ])
    .execute();
  const expira = new Date(Date.now() + 86_400_000);
  await d
    .insertInto('convites_clinica')
    .values([
      { id: CONVITE_A, clinica_id: A, email: 'beto@b.com', usuario_id: BETO, convidado_por: ANA, expira_em: expira },
      { id: CONVITE_B, clinica_id: B, email: 'x@y.com', convidado_por: BETO, expira_em: expira },
    ])
    .execute();
});

afterAll(async () => {
  await banco.destruir();
});

describe('as políticas da P2', () => {
  it('cada tabela nova tem as políticas do desenho, com os nomes fixos', async () => {
    const { rows } = await sql<{ tabela: string; politica: string; comando: string }>`
      select tablename as tabela, policyname as politica, cmd as comando
        from pg_policies
       where schemaname = 'public'
         and tablename in ('fisio_slugs_antigos', 'fisio_fotos', 'convites_clinica', 'arquivos_a_remover', 'municipios')
       order by tablename, policyname`.execute(banco.dono);
    expect(rows.map((r) => `${r.tabela}.${r.politica}:${r.comando}`)).toEqual([
      'arquivos_a_remover.enfileirar:INSERT',
      'arquivos_a_remover.so_plataforma:ALL',
      'convites_clinica.fronteira:ALL',
      'convites_clinica.para_mim:SELECT',
      'fisio_fotos.fronteira:ALL',
      'fisio_fotos.publico:SELECT',
      'fisio_slugs_antigos.fronteira:ALL',
      'fisio_slugs_antigos.publico:SELECT',
      'municipios.leitura:SELECT',
    ]);
  });
});

describe('a fronteira entre clínicas', () => {
  it('a galeria, os usernames antigos e os convites: a A só lê os dela', async () => {
    const visto = await comContexto(banco.app, naA(), async (trx) => ({
      fotos: (await trx.selectFrom('fisio_fotos').select('id').execute()).map((r) => r.id),
      slugs: (await trx.selectFrom('fisio_slugs_antigos').select('slug').execute()).map((r) => r.slug),
      convites: (await trx.selectFrom('convites_clinica').select('id').execute()).map((r) => r.id),
    }));
    expect(visto).toEqual({ fotos: [FOTO_A], slugs: ['antigo-a'], convites: [CONVITE_A] });
  });

  it('gravar na B a partir da A é recusado; mudar ou apagar a da B não alcança nada', async () => {
    const foto = randomUUID();
    await expect(
      comContexto(banco.app, naA(), (trx) =>
        trx
          .insertInto('fisio_fotos')
          .values({
            id: foto,
            clinica_id: B,
            fisio_id: FICHA_BETO,
            chave: chaveDaFoto(FICHA_BETO, foto),
            tipo: 'image/jpeg',
            tamanho: 1,
          })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, naA(), (trx) =>
        trx
          .insertInto('fisio_slugs_antigos')
          .values({ slug: 'sequestro', clinica_id: B, fisio_id: FICHA_BETO })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, naA(), (trx) =>
        trx
          .insertInto('convites_clinica')
          .values({ clinica_id: B, email: 'forjado@x.com', expira_em: new Date(Date.now() + 1000) })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const efeitos = await comContexto(banco.app, naA(), async (trx) => ({
      foto: (await trx.deleteFrom('fisio_fotos').where('id', '=', FOTO_B).executeTakeFirst()).numDeletedRows,
      slug: (await trx.deleteFrom('fisio_slugs_antigos').where('slug', '=', 'antigo-b').executeTakeFirst())
        .numDeletedRows,
      convite: (
        await trx
          .updateTable('convites_clinica')
          .set({ status: 'cancelado' })
          .where('id', '=', CONVITE_B)
          .executeTakeFirst()
      ).numUpdatedRows,
    }));
    expect(efeitos).toEqual({ foto: 0n, slug: 0n, convite: 0n });
  });

  it('a FK composta: a foto da A não aponta a ficha da B, nem pela plataforma', async () => {
    const foto = randomUUID();
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx
          .insertInto('fisio_fotos')
          .values({
            id: foto,
            clinica_id: A,
            fisio_id: FICHA_BETO,
            chave: chaveDaFoto(FICHA_BETO, foto),
            tipo: 'image/jpeg',
            tamanho: 1,
          })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('a 13ª foto da galeria é recusada pelo banco (galeria_cheia), seja qual for o caminho', async () => {
    const ficha = randomUUID();
    await banco.dono.insertInto('fisios').values({ id: ficha, clinica_id: A, nome: 'Galeria' }).execute();
    const inserir = (trx: Parameters<Parameters<typeof comContexto>[2]>[0]) => {
      const id = randomUUID();
      return trx
        .insertInto('fisio_fotos')
        .values({ id, clinica_id: A, fisio_id: ficha, chave: chaveDaFoto(ficha, id), tipo: 'image/jpeg', tamanho: 1 })
        .execute();
    };
    await comContexto(banco.app, naA(), async (trx) => {
      for (let i = 0; i < 12; i++) await inserir(trx);
    });
    await expect(comContexto(banco.app, naA(), (trx) => inserir(trx))).rejects.toMatchObject({
      code: 'P0001',
      constraint: 'galeria_cheia',
    });
  });
});

describe('o escopo público', () => {
  it('só o perfil publicado de uma clínica no ar, com a galeria e os usernames antigos dele; nada de vínculo, conta ou convite', async () => {
    const visto = await comContexto(banco.app, publico, async (trx) => ({
      clinicas: (await trx.selectFrom('clinicas').select('nome').orderBy('nome').execute()).map((r) => r.nome),
      fichas: (await trx.selectFrom('fisios').select('id').execute()).map((r) => r.id).sort(),
      fotos: (await trx.selectFrom('fisio_fotos').select('id').execute()).map((r) => r.id),
      slugs: (await trx.selectFrom('fisio_slugs_antigos').select('slug').execute()).map((r) => r.slug),
      convites: await trx.selectFrom('convites_clinica').select('id').execute(),
      membros: await trx.selectFrom('membros_clinica').select('id').execute(),
      usuarios: await trx.selectFrom('usuarios').select('id').execute(),
      municipios: (await trx.selectFrom('municipios').select('nome').where('slug', '=', 'pelotas-rs').execute()).map(
        (r) => r.nome,
      ),
    }));
    expect(visto).toEqual({
      clinicas: ['Clínica A', 'Clínica B'],
      fichas: [FICHA_PUBLICA_A, FICHA_VERA_B].sort(),
      fotos: [FOTO_A],
      slugs: ['antigo-a'],
      convites: [],
      membros: [],
      usuarios: [],
      municipios: ['Pelotas'],
    });
  });

  it('o público não grava nada; ninguém grava nos municípios', async () => {
    await expect(
      comContexto(banco.app, publico, (trx) =>
        trx.updateTable('fisios').set({ nome: 'Pichado' }).where('id', '=', FICHA_PUBLICA_A).execute(),
      ),
    ).resolves.toEqual([expect.objectContaining({ numUpdatedRows: 0n })]);
    await expect(
      comoPlataforma(banco.app, (trx) =>
        trx.updateTable('municipios').set({ nome: 'X' }).where('uf', '=', 'RS').execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('a fila de remoção', () => {
  it('qualquer clínica põe na fila; só a plataforma lê, muda e apaga; anexo de paciente nunca entra', async () => {
    await comContexto(banco.app, naA(), (trx) =>
      trx
        .insertInto('arquivos_a_remover')
        .values({ balde: 'publico', chave: 'perfil/x/y.jpg', motivo: 'teste' })
        .execute(),
    );
    const daClinica = await comContexto(banco.app, naA(), async (trx) => ({
      lidas: await trx.selectFrom('arquivos_a_remover').select('id').execute(),
      apagadas: (await trx.deleteFrom('arquivos_a_remover').executeTakeFirst()).numDeletedRows,
    }));
    expect(daClinica).toEqual({ lidas: [], apagadas: 0n });
    const plataforma = await comoPlataforma(banco.app, (trx) =>
      trx.selectFrom('arquivos_a_remover').select('chave').execute(),
    );
    expect(plataforma).toEqual([{ chave: 'perfil/x/y.jpg' }]);
    await expect(
      comContexto(banco.app, naA(), (trx) =>
        trx
          .insertInto('arquivos_a_remover')
          .values({ balde: 'privado', chave: 'anexos/a/b/c.pdf', motivo: 'x' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('as funções que cruzam clínicas', () => {
  it('app.meus_vinculos: só os vínculos de quem chama, nas clínicas no ar; sem conta no contexto, nada', async () => {
    const daVera = await comContexto(banco.app, { usuarioId: VERA, tipoConta: 'staff' }, (trx) =>
      sql<{
        clinica_nome: string;
        papel: string;
        cor: string;
      }>`select clinica_nome, papel, cor from app.meus_vinculos()`.execute(trx),
    );
    expect(daVera.rows).toEqual([
      { clinica_nome: 'Clínica B', papel: 'gestor', cor: '#0DA189' },
      { clinica_nome: 'Clínica A', papel: 'fisio', cor: '#123456' },
    ]);
    const daAna = await comContexto(banco.app, { usuarioId: ANA, tipoConta: 'staff' }, (trx) =>
      sql<{ clinica_nome: string }>`select clinica_nome from app.meus_vinculos()`.execute(trx),
    );
    expect(daAna.rows).toEqual([{ clinica_nome: 'Clínica A' }]);
    // Uma conta de paciente com o mesmo id não é a da equipe
    const comoConta = await comContexto(banco.app, { usuarioId: ANA, tipoConta: 'conta' }, (trx) =>
      sql`select * from app.meus_vinculos()`.execute(trx),
    );
    expect(comoConta.rows).toEqual([]);
  });

  it('app.vinculos_das_fichas: as fichas da clínica ativa; o login de fora só para G e R; nada da clínica sem ficha da pessoa', async () => {
    const ler = (contexto: Partial<ContextoRequisicao>) =>
      comContexto(banco.app, contexto, (trx) =>
        sql<{
          fisio_id: string;
          outras_clinicas: number;
          ficha_do_perfil: boolean;
          clinica_do_perfil: string | null;
          login_de_fora: string | null;
        }>`select * from app.vinculos_das_fichas()`.execute(trx),
      ).then((r) => Object.fromEntries(r.rows.map((l) => [l.fisio_id, l])));
    const doGestor = await ler(naA());
    expect(Object.keys(doGestor)).toEqual(expect.arrayContaining([FICHA_ANA, FICHA_VERA_A, FICHA_PUBLICA_A]));
    for (const daB of [FICHA_BETO, FICHA_VERA_B, FICHA_DESLIGADA]) expect(doGestor).not.toHaveProperty(daB);
    expect(doGestor[FICHA_VERA_A]).toEqual({
      fisio_id: FICHA_VERA_A,
      outras_clinicas: 1,
      ficha_do_perfil: false,
      clinica_do_perfil: 'Clínica B',
      login_de_fora: 'vera@b.com',
    });
    expect(doGestor[FICHA_ANA]).toMatchObject({
      outras_clinicas: 0,
      clinica_do_perfil: 'Clínica A',
      login_de_fora: null,
    });
    const doFisio = await ler(naA('fisio', VERA));
    expect(doFisio[FICHA_VERA_A]?.login_de_fora).toBeNull();
    expect(await ler({ usuarioId: ANA, tipoConta: 'staff' })).toEqual({});
  });

  it('app.transferir_perfil: só o gestor da clínica da ficha, e só entre fichas da mesma pessoa', async () => {
    const transferir = (contexto: Partial<ContextoRequisicao>, de: string, para: string) =>
      comContexto(banco.app, contexto, (trx) =>
        sql`select app.transferir_perfil(${de}::uuid, ${para}::uuid)`.execute(trx),
      );
    // O fisio da A, a gestora da A com a ficha da B, e a impersonação: 42501
    await expect(transferir(naA('fisio', VERA), FICHA_VERA_B, FICHA_VERA_A)).rejects.toMatchObject({ code: '42501' });
    await expect(transferir(naA(), FICHA_VERA_B, FICHA_VERA_A)).rejects.toMatchObject({ code: '42501' });
    await expect(transferir({ ...naA(), impersonacao: true }, FICHA_ANA, FICHA_VERA_A)).rejects.toMatchObject({
      code: '42501',
    });
    // Fichas de pessoas diferentes: recusado
    await expect(transferir(naA(), FICHA_ANA, FICHA_VERA_A)).rejects.toMatchObject({ code: '22023' });
    const intacta = await banco.dono
      .selectFrom('fisios')
      .select(['slug', 'carrega_perfil'])
      .where('id', '=', FICHA_VERA_B)
      .executeTakeFirstOrThrow();
    expect(intacta).toEqual({ slug: 'vera', carrega_perfil: true });
  });

  it('os convites: só o convidado vê e aceita o dele; a impersonação não aceita', async () => {
    const agora = new Date();
    const doBeto = await comContexto(
      banco.app,
      { usuarioId: BETO, tipoConta: 'staff', clinicaId: B, papel: 'gestor' },
      (trx) =>
        sql<{ id: string; clinica_nome: string; convidado_por: string }>`
        select id, clinica_nome, convidado_por from app.convites_para_mim(${agora}::timestamptz)`.execute(trx),
    );
    expect(doBeto.rows).toEqual([{ id: CONVITE_A, clinica_nome: 'Clínica A', convidado_por: 'Ana' }]);
    const daVera = await comContexto(banco.app, { usuarioId: VERA, tipoConta: 'staff' }, (trx) =>
      sql`select * from app.convites_para_mim(${agora}::timestamptz)`.execute(trx),
    );
    expect(daVera.rows).toEqual([]);
    const outraAceita = await comContexto(banco.app, { usuarioId: VERA, tipoConta: 'staff' }, (trx) =>
      sql`select * from app.aceitar_convite(${CONVITE_A}::uuid, ${agora}::timestamptz)`.execute(trx),
    );
    expect(outraAceita.rows).toEqual([]);
    await expect(
      comContexto(banco.app, { usuarioId: BETO, tipoConta: 'staff', impersonacao: true }, (trx) =>
        sql`select * from app.aceitar_convite(${CONVITE_A}::uuid, ${agora}::timestamptz)`.execute(trx),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const status = await banco.dono
      .selectFrom('convites_clinica')
      .select('status')
      .where('id', '=', CONVITE_A)
      .executeTakeFirstOrThrow();
    expect(status.status).toBe('pendente');
  });
});

describe('app.acesso_a_clinica com os planos', () => {
  it('devolve os add-ons da clínica (a P1 devolvia false), também na impersonação', async () => {
    await banco.dono.updateTable('clinicas').set({ plano_social: true }).where('id', '=', A).execute();
    const { rows } = await comContexto(banco.app, { usuarioId: ANA, tipoConta: 'staff' }, (trx) =>
      sql<{ plano_social: boolean; plano_cursos: boolean }>`
        select plano_social, plano_cursos from app.acesso_a_clinica(${ANA}::uuid, ${A}::uuid)`.execute(trx),
    );
    expect(rows).toEqual([{ plano_social: true, plano_cursos: false }]);
    await banco.dono.updateTable('clinicas').set({ plano_social: false }).where('id', '=', A).execute();
  });
});

describe('o que a clínica não muda (R4)', () => {
  it('os planos só a plataforma muda: o gestor não tem o privilégio', async () => {
    await expect(
      comContexto(banco.app, naA(), (trx) =>
        trx.updateTable('clinicas').set({ plano_social: true }).where('id', '=', A).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      comContexto(banco.app, naA(), (trx) =>
        trx.updateTable('clinicas').set({ ativa: false }).where('id', '=', A).execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('a senha de quem já entrou (a da Vera, fisio na A) não muda pela gestora da A: a política devolve zero linhas', async () => {
    const r = await comContexto(banco.app, naA(), (trx) =>
      trx
        .updateTable('usuarios')
        .set({ senha_hash: '$argon2id$v=19$tomada', email: 'tomada@a.com' })
        .where('id', '=', VERA)
        .executeTakeFirst(),
    );
    expect(r.numUpdatedRows).toBe(0n);
  });

  it('o domínio de outra clínica não se grava por cima (UNIQUE), nem pelo slug', async () => {
    await banco.dono
      .updateTable('clinicas')
      .set({ dominio: 'b.com.br', dominio_status: 'ativo' })
      .where('id', '=', B)
      .execute();
    await expect(
      comContexto(banco.app, naA(), (trx) =>
        trx
          .updateTable('clinicas')
          .set({ dominio: 'b.com.br', dominio_status: 'pendente' })
          .where('id', '=', A)
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'clinicas_dominio_key' });
    await expect(
      comContexto(banco.app, naA(), (trx) =>
        trx.updateTable('fisios').set({ slug: 'vera' }).where('id', '=', FICHA_ANA).execute(),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'fisios_slug_key' });
  });
});
