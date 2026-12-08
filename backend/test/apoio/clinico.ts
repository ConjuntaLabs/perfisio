import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { Banco } from '../../src/infra/banco/banco.js';
import { CAPTCHA_VALIDO } from './app.js';
import { cadastrar, comToken, criarUsuario, emailNovo, entrar, SENHA, sessaoDoBanco, vincular } from './identidade.js';

// Os cenários da P3: a equipe de uma clínica (gestora, recepção, fisio), outra
// clínica, a conta de paciente, a impersonação do superadmin; e os registros
// clínicos gravados direto no banco, como o dono, para cada caso começar do
// estado que precisa sem depender das outras rotas.

export interface Pessoa {
  token: string;
  usuarioId: string;
  /** A ficha na clínica (o gestor do cadastro e o fisio têm; a recepção, não) */
  fichaId: string | null;
  clinicaId: string;
}

export interface Equipe {
  clinicaA: string;
  clinicaB: string;
  gestor: Pessoa;
  recepcao: Pessoa;
  fisio: Pessoa;
  /** Outro fisio da clínica A (os pacientes dele não são do `fisio`) */
  colega: Pessoa;
  /** O gestor da clínica B */
  outro: Pessoa;
  /** A conta de paciente (site) */
  conta: { token: string };
  /** O superadmin vendo o sistema como gestor da clínica A */
  impersonacao: { token: string; usuarioId: string };
}

/** Uma conta da equipe com vínculo na clínica, logada */
export async function membro(
  app: NestExpressApplication,
  dono: Banco,
  clinicaId: string,
  papel: 'gestor' | 'recepcao' | 'fisio',
  nome = 'Pessoa da Equipe',
): Promise<Pessoa> {
  const { usuarioId, email } = await criarUsuario(dono, { nome, padrao: clinicaId });
  const { fichaId } = await vincular(dono, { clinicaId, usuarioId, papel });
  return { token: await entrar(app, email, SENHA), usuarioId, fichaId, clinicaId };
}

export async function montarEquipe(app: NestExpressApplication, dono: Banco): Promise<Equipe> {
  const a = await cadastrar(app, { clinica: 'Clínica Movimento', nome: 'Ana Gestora' });
  const b = await cadastrar(app, { clinica: 'Clínica Outra', nome: 'Beto Gestor' });
  const recepcao = await membro(app, dono, a.clinicaId, 'recepcao', 'Rita Recepção');
  const fisio = await membro(app, dono, a.clinicaId, 'fisio', 'Fábio Fisio');
  const colega = await membro(app, dono, a.clinicaId, 'fisio', 'Carla Colega');
  const conta = await request(app.getHttpServer())
    .post('/api/conta/registrar')
    .send({ nome: 'Paulo Paciente', email: emailNovo('paciente'), senha: SENHA, captcha: CAPTCHA_VALIDO });
  if (conta.status !== 200) throw new Error(`conta: ${conta.status} ${JSON.stringify(conta.body)}`);
  const superadmin = await criarUsuario(dono, { nome: 'Sara Suporte', superadmin: true });
  const impersonacao = await sessaoDoBanco(dono, superadmin.usuarioId, { impersonacaoClinicaId: a.clinicaId });
  return {
    clinicaA: a.clinicaId,
    clinicaB: b.clinicaId,
    gestor: { token: a.token, usuarioId: a.usuarioId, fichaId: a.fichaId, clinicaId: a.clinicaId },
    recepcao,
    fisio,
    colega,
    outro: { token: b.token, usuarioId: b.usuarioId, fichaId: b.fichaId, clinicaId: b.clinicaId },
    conta: { token: (conta.body as { token: string }).token },
    impersonacao: { token: impersonacao, usuarioId: superadmin.usuarioId },
  };
}

/** Os cabeçalhos de quem chama (sem token = anônimo) */
export function de(pessoa: { token: string } | null, clinicaId?: string): Record<string, string> {
  return pessoa ? comToken(pessoa.token, clinicaId) : {};
}

// ---------- Registros clínicos gravados como o dono ----------

export async function novoPaciente(
  dono: Banco,
  clinicaId: string,
  dados: { fisioId?: string | null; nome?: string; sessoesTotal?: number; sessoesFeitas?: number; cpf?: string } = {},
): Promise<string> {
  const r = await dono
    .insertInto('pacientes')
    .values({
      clinica_id: clinicaId,
      nome: dados.nome ?? 'Paciente de Teste',
      fisio_id: dados.fisioId ?? null,
      sessoes_total: dados.sessoesTotal ?? 0,
      sessoes_feitas: dados.sessoesFeitas ?? 0,
      cpf: dados.cpf ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

export async function novaSessao(
  dono: Banco,
  clinicaId: string,
  dados: {
    fisioId: string;
    pacienteId?: string | null;
    tratamentoId?: string | null;
    data?: string;
    hora?: string;
    duracaoMin?: number;
    status?: string;
  },
): Promise<string> {
  const r = await dono
    .insertInto('agendamentos')
    .values({
      clinica_id: clinicaId,
      fisio_id: dados.fisioId,
      paciente_id: dados.pacienteId ?? null,
      tratamento_id: dados.tratamentoId ?? null,
      data: dados.data ?? '2026-10-05',
      hora: dados.hora ?? '09:00',
      duracao_min: dados.duracaoMin ?? 50,
      status: dados.status ?? 'agendada',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

export async function novoTratamento(
  dono: Banco,
  clinicaId: string,
  pacienteId: string,
  dados: { titulo?: string; fisioId?: string | null; avaliacao?: Record<string, string> } = {},
): Promise<string> {
  const r = await dono
    .insertInto('tratamentos')
    .values({
      clinica_id: clinicaId,
      paciente_id: pacienteId,
      titulo: dados.titulo ?? 'Lombalgia',
      fisio_id: dados.fisioId ?? null,
      inicio: '2026-09-01',
      avaliacao: JSON.stringify(dados.avaliacao ?? {}),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

export async function novaEvolucao(
  dono: Banco,
  clinicaId: string,
  pacienteId: string,
  criadoPor: string,
  dados: { tratamentoId?: string | null; agendamentoId?: string | null; s?: string } = {},
): Promise<string> {
  const r = await dono
    .insertInto('evolucoes')
    .values({
      clinica_id: clinicaId,
      paciente_id: pacienteId,
      tratamento_id: dados.tratamentoId ?? null,
      agendamento_id: dados.agendamentoId ?? null,
      data: '2026-10-01',
      s: dados.s ?? 'Dor lombar ao acordar',
      criado_por: criadoPor,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

/** A linha do anexo (a chave no formato da CHECK); o arquivo no balde fica por conta de quem chama */
export async function novoAnexo(
  dono: Banco,
  clinicaId: string,
  pacienteId: string,
  criadoPor: string,
  dados: { tamanho?: number; id?: string } = {},
): Promise<{ id: string; chave: string }> {
  const id = dados.id ?? randomUUID();
  const chave = `anexos/${clinicaId}/${pacienteId}/${id}.pdf`;
  await dono
    .insertInto('anexos')
    .values({
      id,
      clinica_id: clinicaId,
      paciente_id: pacienteId,
      nome: 'exame.pdf',
      tipo: 'application/pdf',
      tamanho: dados.tamanho ?? 1024,
      chave,
      criado_por: criadoPor,
    })
    .execute();
  return { id, chave };
}

/** Um PDF mínimo (o cabeçalho que o servidor lê) */
export function pdf(marca = 'a'): Buffer {
  return Buffer.from(`%PDF-1.7\n% exame ${marca}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`, 'latin1');
}
