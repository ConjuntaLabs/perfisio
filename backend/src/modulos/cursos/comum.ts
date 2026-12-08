import { HttpStatus } from '@nestjs/common';
import { sql } from 'kysely';
import type { Trx } from '../../infra/banco/banco.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { normalizarCidade } from '../equipe/municipios.js';

// O que os serviços dos cursos dividem: as recusas, a lotação, os encontros
// no formato do antigo e a cidade.

export function cursoNaoEncontrado(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Curso não encontrado.', HttpStatus.NOT_FOUND);
}

export function inscricaoNaoEncontrada(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Inscrição não encontrada.', HttpStatus.NOT_FOUND);
}

export function cursoLotado(): ErroDeNegocio {
  return new ErroDeNegocio('CURSO_LOTADO', 'As vagas deste curso acabaram.', HttpStatus.CONFLICT);
}

export function jaInscrito(): ErroDeNegocio {
  return new ErroDeNegocio(
    'JA_INSCRITO',
    'Este e-mail já está inscrito. Enviamos o código de acesso para ele.',
    HttpStatus.CONFLICT,
    'email',
  );
}

/** O encontro como as telas leem (ENCONTRO_JSON, S:2929): a data em texto e as horas HH:MM */
export interface EncontroNaSaida {
  id: string;
  titulo: string | null;
  data: string;
  inicio: string | null;
  fim: string | null;
  ordem: number;
}

/** 'HH:MM:SS' do Postgres em 'HH:MM' */
export function horaCurta(hora: string | null): string | null {
  return hora === null ? null : hora.slice(0, 5);
}

/** Os encontros de cada curso, pela data e pela ordem (na RLS de quem chama: a fronteira ou o público) */
export async function encontrosDos(db: Trx, cursos: string[]): Promise<Map<string, EncontroNaSaida[]>> {
  const mapa = new Map<string, EncontroNaSaida[]>();
  if (cursos.length === 0) return mapa;
  const linhas = await db
    .selectFrom('curso_encontros')
    .select(['id', 'curso_id', 'titulo', 'data', 'inicio', 'fim', 'ordem'])
    .where('curso_id', 'in', cursos)
    .orderBy('data')
    .orderBy('ordem')
    .execute();
  for (const e of linhas) {
    const lista = mapa.get(e.curso_id) ?? [];
    lista.push({
      id: e.id,
      titulo: e.titulo,
      data: e.data,
      inicio: horaCurta(e.inicio),
      fim: horaCurta(e.fim),
      ordem: e.ordem,
    });
    mapa.set(e.curso_id, lista);
  }
  return mapa;
}

/**
 * As vagas ocupadas do curso (L2-10): as confirmadas e as pendentes com a
 * vaga ainda segura em `agora` (o relógio da API). A pendente sem a vaga
 * segura (sem Checkout, à espera da clínica) não ocupa. `exceto`: a
 * inscrição que está mudando.
 */
export async function vagasOcupadas(db: Trx, cursoId: string, agora: Date, exceto?: string): Promise<number> {
  let consulta = db
    .selectFrom('inscricoes')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('curso_id', '=', cursoId)
    .where((eb) =>
      eb.or([
        eb('status', '=', 'confirmada'),
        eb.and([eb('status', '=', 'pendente'), eb('segura_vaga_ate', '>', agora)]),
      ]),
    );
  if (exceto) consulta = consulta.where('id', '<>', exceto);
  const r = await consulta.executeTakeFirstOrThrow();
  return Number(r.n);
}

/** O curso travado até o fim da transação (a lotação conferida e a inscrição gravada sem corrida) */
export async function travarCurso(db: Trx, cursoId: string) {
  return db
    .selectFrom('cursos')
    .select(['id', 'clinica_id', 'titulo', 'slug', 'preco', 'vagas', 'inscricoes_abertas', 'modalidade'])
    .where('id', '=', cursoId)
    .forUpdate()
    .executeTakeFirst();
}

/** A cidade é opcional no curso e na vaga (online não tem): o município do IBGE, ou o texto como veio (S:3065) */
export async function cidadeOpcional(db: Trx, bruto: string | null | undefined): Promise<string | null> {
  if (!bruto) return null;
  try {
    return await normalizarCidade(db, bruto);
  } catch (erro) {
    if (erro instanceof ErroDeNegocio) return bruto;
    throw erro;
  }
}

/** A trava de um e-mail num curso (ou numa vaga): duas inscrições simultâneas com ele se enfileiram */
export async function travarEmail(db: Trx, onde: string, email: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtext(${`${onde}:${email.toLowerCase()}`}))`.execute(db);
}
