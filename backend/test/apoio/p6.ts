import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { Banco } from '../../src/infra/banco/banco.js';
import { Cifra } from '../../src/infra/cripto/cripto.js';
import { gerarCodigo, hashDoCodigo, type PrefixoDoCodigo } from '../../src/infra/codigos/codigos.js';
import { CONFIG, type Config } from '../../src/config/config.js';

// Os cenários da P6 gravados direto no banco, como o dono: produtos, cursos
// (com encontros e inscrições), vagas (com candidaturas) e apresentadores,
// para cada caso começar do estado que precisa sem depender das outras rotas.

let sequencia = 0;
/** Um sufixo que nenhum outro registro do arquivo usou (os slugs são únicos no sistema) */
export function unico(prefixo: string): string {
  sequencia += 1;
  return `${prefixo}-${sequencia}-${Date.now().toString(36)}`;
}

/** O código público com o hash e o cifrado, como o serviço grava */
export function codigoDeTeste(app: NestExpressApplication, prefixo: PrefixoDoCodigo) {
  const config = app.get<Config>(CONFIG, { strict: false });
  const codigo = gerarCodigo(prefixo);
  return { codigo, hash: hashDoCodigo(codigo), cifrado: new Cifra(config.CHAVE_CIFRAGEM).cifrar(codigo) };
}

export async function novoProduto(
  dono: Banco,
  dados: {
    nome?: string;
    preco?: number;
    categoria?: string;
    ativo?: boolean;
    destaque?: boolean;
    marca?: string;
  } = {},
): Promise<{ id: string; slug: string }> {
  const nome = dados.nome ?? 'Faixa elástica';
  const slug = unico('produto');
  const r = await dono
    .insertInto('produtos')
    .values({
      slug,
      nome,
      categoria: dados.categoria ?? 'Fortalecimento',
      marca: dados.marca ?? 'Fisiomax',
      preco: dados.preco ?? 100,
      ativo: dados.ativo ?? true,
      destaque: dados.destaque ?? false,
      especificacoes: JSON.stringify(['Látex natural']),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: r.id, slug };
}

/** Liga o add-on de cursos (a P5 e o superadmin é que ligam) */
export async function ligarPlanoCursos(dono: Banco, clinicaId: string, ligado = true): Promise<void> {
  await dono.updateTable('clinicas').set({ plano_cursos: ligado }).where('id', '=', clinicaId).execute();
}

export async function novoCurso(
  dono: Banco,
  clinicaId: string,
  dados: {
    titulo?: string;
    preco?: number;
    vagas?: number;
    publicado?: boolean;
    abertas?: boolean;
    modalidade?: 'online' | 'presencial';
    link?: string | null;
    fisioId?: string | null;
    cidade?: string | null;
    encontros?: Array<{ data: string; inicio?: string; fim?: string }>;
  } = {},
): Promise<{ id: string; slug: string; encontros: string[] }> {
  const slug = unico('curso');
  const r = await dono
    .insertInto('cursos')
    .values({
      clinica_id: clinicaId,
      slug,
      titulo: dados.titulo ?? 'Pilates clínico na prática',
      preco: dados.preco ?? 0,
      vagas: dados.vagas ?? 0,
      publicado: dados.publicado ?? true,
      inscricoes_abertas: dados.abertas ?? true,
      modalidade: dados.modalidade ?? 'presencial',
      fisio_id: dados.fisioId ?? null,
      cidade: dados.cidade ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (dados.link) {
    await dono
      .insertInto('curso_links')
      .values({ clinica_id: clinicaId, curso_id: r.id, link_online: dados.link })
      .execute();
  }
  const encontros: string[] = [];
  for (const [i, e] of (dados.encontros ?? [{ data: '2027-03-10', inicio: '19:00', fim: '21:00' }]).entries()) {
    const encontro = await dono
      .insertInto('curso_encontros')
      .values({
        clinica_id: clinicaId,
        curso_id: r.id,
        data: e.data,
        inicio: e.inicio ?? null,
        fim: e.fim ?? null,
        ordem: i + 1,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    encontros.push(encontro.id);
  }
  return { id: r.id, slug, encontros };
}

export async function novaInscricao(
  app: NestExpressApplication,
  dono: Banco,
  clinicaId: string,
  cursoId: string,
  dados: {
    email?: string;
    status?: string;
    seguraAte?: Date | null;
    sessao?: string | null;
    centavos?: number | null;
  } = {},
): Promise<{ id: string; codigo: string }> {
  const { codigo, hash, cifrado } = codigoDeTeste(app, 'CUR');
  const id = randomUUID();
  await dono
    .insertInto('inscricoes')
    .values({
      id,
      clinica_id: clinicaId,
      curso_id: cursoId,
      codigo_hash: hash,
      codigo_cifrado: cifrado,
      nome: 'Aluna de Teste',
      email: dados.email ?? `${randomUUID()}@exemplo.com.br`,
      telefone: '(11) 98888-7777',
      status: dados.status ?? 'confirmada',
      segura_vaga_ate: dados.seguraAte ?? null,
      stripe_sessao_id: dados.sessao ?? null,
      valor_centavos: dados.centavos ?? null,
      ...(dados.status === 'cancelada' ? { cancelada_motivo: 'clinica' } : {}),
    })
    .execute();
  return { id, codigo };
}

export async function novaVaga(
  dono: Banco,
  clinicaId: string,
  dados: {
    titulo?: string;
    publicado?: boolean;
    aberta?: boolean;
    expiraEm?: string | null;
    cidade?: string | null;
  } = {},
): Promise<{ id: string; slug: string }> {
  const slug = unico('vaga');
  const r = await dono
    .insertInto('vagas')
    .values({
      clinica_id: clinicaId,
      slug,
      titulo: dados.titulo ?? 'Fisioterapeuta ortopédico',
      publicado: dados.publicado ?? true,
      aberta: dados.aberta ?? true,
      expira_em: dados.expiraEm ?? null,
      cidade: dados.cidade ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: r.id, slug };
}

export async function novaCandidatura(
  app: NestExpressApplication,
  dono: Banco,
  clinicaId: string,
  vagaId: string,
  dados: { email?: string } = {},
): Promise<{ id: string; codigo: string }> {
  const { codigo, hash, cifrado } = codigoDeTeste(app, 'VAG');
  const id = randomUUID();
  await dono
    .insertInto('candidaturas')
    .values({
      id,
      clinica_id: clinicaId,
      vaga_id: vagaId,
      codigo_hash: hash,
      codigo_cifrado: cifrado,
      nome: 'Candidata de Teste',
      email: dados.email ?? `${randomUUID()}@exemplo.com.br`,
      telefone: '(11) 97777-6666',
    })
    .execute();
  return { id, codigo };
}

/** Um apresentador direto no banco (o superadmin cria pela rota); devolve a chave do painel em claro */
export async function novoApresentador(
  app: NestExpressApplication,
  dono: Banco,
  dados: {
    slug?: string;
    nome?: string;
    artigo?: 'a' | 'o';
    ativo?: boolean;
    comissao?: number;
    meses?: number;
    dias?: number[];
    horas?: string[];
    antecedencia?: number;
    janela?: number;
    email?: string;
  } = {},
): Promise<{ id: string; slug: string; chave: string }> {
  const config = app.get<Config>(CONFIG, { strict: false });
  const chave = randomUUID().replace(/-/g, '').padEnd(43, 'x');
  const slug = dados.slug ?? unico('apresentador');
  const r = await dono
    .insertInto('apresentadores')
    .values({
      slug,
      nome: dados.nome ?? 'Mari Souza',
      artigo: dados.artigo ?? 'a',
      email: dados.email ?? `${slug}@perfisio.com.br`,
      ativo: dados.ativo ?? true,
      comissao: dados.comissao ?? 20,
      comissao_meses: dados.meses ?? 12,
      ...(dados.dias ? { dias: dados.dias } : {}),
      ...(dados.horas ? { horas: dados.horas } : {}),
      ...(dados.antecedencia !== undefined ? { antecedencia: dados.antecedencia } : {}),
      ...(dados.janela !== undefined ? { janela: dados.janela } : {}),
      chave_hash: hashDoCodigo(chave),
      chave_cifrada: new Cifra(config.CHAVE_CIFRAGEM).cifrar(chave),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: r.id, slug, chave };
}

/** Os avisos do sino de uma clínica (a tabela da P4), como o dono */
export async function sinoDa(
  dono: Banco,
  clinicaId: string,
): Promise<Array<{ tipo: string; titulo: string; link: string | null }>> {
  return dono
    .selectFrom('notificacoes')
    .select(['tipo', 'titulo', 'link'])
    .where('clinica_id', '=', clinicaId)
    .orderBy('criado_em', 'desc')
    .orderBy('id', 'desc')
    .execute();
}

/** O token de uma conta de paciente nova (o cadastro de verdade) */
export async function novaConta(app: NestExpressApplication, email: string): Promise<string> {
  const r = await request(app.getHttpServer())
    .post('/api/conta/registrar')
    .send({ nome: 'Aluna Conta', email, senha: 'senha-boa-123', captcha: 'captcha-de-teste-ok' });
  if (r.status !== 200) throw new Error(`conta: ${r.status} ${JSON.stringify(r.body)}`);
  return (r.body as { token: string }).token;
}
