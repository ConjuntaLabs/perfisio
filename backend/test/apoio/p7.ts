import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import type { Banco } from '../../src/infra/banco/banco.js';
import { CAPTCHA_VALIDO } from './app.js';
import { emailNovo, SENHA } from './identidade.js';
import { unico } from './p6.js';

// Os cenários da P7: a conta de paciente (verificada ou não), o perfil
// público de uma ficha e as opções da clínica (visível, agenda online),
// gravados como o dono quando a rota não é o assunto do teste.

export interface ContaDePaciente {
  token: string;
  id: string;
  email: string;
  nome: string;
}

/** POST /api/conta/registrar (com o captcha de teste); por padrão, o e-mail já verificado */
export async function contaDePaciente(
  app: NestExpressApplication,
  dono: Banco,
  dados: { nome?: string; email?: string; telefone?: string; verificada?: boolean } = {},
): Promise<ContaDePaciente> {
  const email = dados.email ?? emailNovo('paciente');
  const nome = dados.nome ?? 'Paulo Paciente da Silva';
  const r = await request(app.getHttpServer())
    .post('/api/conta/registrar')
    .send({ nome, email, senha: SENHA, telefone: dados.telefone, captcha: CAPTCHA_VALIDO });
  if (r.status !== 200) throw new Error(`conta: ${r.status} ${JSON.stringify(r.body)}`);
  const body = r.body as { token: string; conta: { id: string } };
  if (dados.verificada ?? true) {
    await dono
      .updateTable('contas')
      .set({ email_verificado_em: sql<Date>`now()` })
      .where('id', '=', body.conta.id)
      .execute();
  }
  return { token: body.token, id: body.conta.id, email, nome };
}

/**
 * O perfil público de uma ficha (a que existe, ou uma nova na clínica):
 * publicado, carregando o perfil, com o username, a cidade e o valor.
 */
export async function perfilPublico(
  dono: Banco,
  clinicaId: string,
  dados: {
    fichaId?: string;
    usuarioId?: string | null;
    nome?: string;
    slug?: string;
    cidade?: string | null;
    valor?: number | null;
    lat?: number;
    lng?: number;
  } = {},
): Promise<{ id: string; slug: string }> {
  const slug = dados.slug ?? unico('perfil');
  const campos = {
    slug,
    publico: true,
    carrega_perfil: true,
    cidade: dados.cidade === undefined ? 'São Paulo/SP' : dados.cidade,
    valor_consulta: dados.valor === undefined ? 180 : dados.valor,
    especialidades: 'Ortopedia, Pilates',
    bio: 'Atendo dor lombar e reabilitação esportiva.',
    ...(dados.lat !== undefined ? { lat: dados.lat, lng: dados.lng ?? 0 } : {}),
    ...(dados.nome ? { nome: dados.nome } : {}),
  };
  if (dados.fichaId) {
    await dono.updateTable('fisios').set(campos).where('id', '=', dados.fichaId).execute();
    return { id: dados.fichaId, slug };
  }
  const r = await dono
    .insertInto('fisios')
    .values({
      clinica_id: clinicaId,
      usuario_id: dados.usuarioId ?? null,
      nome: dados.nome ?? 'Paula Perfil',
      ...campos,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: r.id, slug };
}

/** As opções do perfil da clínica, somadas às que ela já tem */
export async function opcoesDaClinica(dono: Banco, clinicaId: string, opcoes: Record<string, unknown>): Promise<void> {
  await sql`update clinicas set perfil = perfil || ${JSON.stringify(opcoes)}::jsonb where id = ${clinicaId}::uuid`.execute(
    dono,
  );
}

/** A data de daqui a `dias` dias, no calendário de São Paulo */
export function daquiA(dias: number, agora = new Date()): string {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora);
  const d = new Date(`${hoje}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
