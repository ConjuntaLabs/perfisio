import { randomUUID } from 'node:crypto';
import type { Banco } from '../../src/infra/banco/banco.js';

// Os registros da P4 gravados direto no banco, como o dono, para cada caso
// começar do estado que precisa sem depender das outras rotas.

let sequencia = 0;
/** Um sufixo que nenhum outro registro do arquivo usou (o nome do pacote e do convênio é único) */
export function unico(prefixo: string): string {
  sequencia += 1;
  return `${prefixo} ${sequencia}${Date.now().toString(36).slice(-4)}`;
}

export async function novoPacote(
  dono: Banco,
  clinicaId: string,
  dados: { nome?: string; valor?: number | string; sessoes?: number; tipo?: string; criadoEm?: Date } = {},
): Promise<string> {
  const r = await dono
    .insertInto('pacotes')
    .values({
      clinica_id: clinicaId,
      nome: dados.nome ?? unico('Pacote'),
      valor: dados.valor ?? 1000,
      sessoes: dados.sessoes ?? 10,
      tipo: dados.tipo ?? 'pacote',
      ...(dados.criadoEm ? { criado_em: dados.criadoEm } : {}),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

/** O id de um pacote da clínica pelo nome (os de exemplo, que o cadastro cria) */
export async function pacotePeloNome(dono: Banco, clinicaId: string, nome: string): Promise<string> {
  const r = await dono
    .selectFrom('pacotes')
    .select('id')
    .where('clinica_id', '=', clinicaId)
    .where('nome', '=', nome)
    .executeTakeFirstOrThrow();
  return r.id;
}

export async function novoLead(
  dono: Banco,
  clinicaId: string,
  dados: { nome?: string; telefone?: string | null; interesse?: string | null; fisioId?: string | null } = {},
): Promise<string> {
  const r = await dono
    .insertInto('leads')
    .values({
      clinica_id: clinicaId,
      nome: dados.nome ?? 'Lead de Teste',
      telefone: dados.telefone === undefined ? '(11) 98888-7777' : dados.telefone,
      interesse: dados.interesse === undefined ? 'Pilates clínico' : dados.interesse,
      fisio_id: dados.fisioId ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

export async function novoPagamento(
  dono: Banco,
  clinicaId: string,
  dados: { pacienteId?: string | null; valor?: number; status?: string; vencimento?: string | null } = {},
): Promise<string> {
  const r = await dono
    .insertInto('pagamentos')
    .values({
      clinica_id: clinicaId,
      paciente_id: dados.pacienteId ?? null,
      valor: dados.valor ?? 150,
      status: dados.status ?? 'aberto',
      vencimento: dados.vencimento === undefined ? '2026-10-10' : dados.vencimento,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

export async function novoConvenio(dono: Banco, clinicaId: string, nome = unico('Convênio')): Promise<string> {
  const r = await dono
    .insertInto('convenios')
    .values({ clinica_id: clinicaId, nome, valor_sessao: 90 })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

export async function novaDespesa(
  dono: Banco,
  clinicaId: string,
  dados: {
    fisioId?: string | null;
    valor?: number;
    categoria?: string;
    competencia?: string | null;
    origem?: string;
  } = {},
): Promise<string> {
  const r = await dono
    .insertInto('despesas')
    .values({
      clinica_id: clinicaId,
      descricao: 'Aluguel da sala',
      categoria: dados.categoria ?? 'aluguel',
      fisio_id: dados.fisioId ?? null,
      competencia: dados.competencia ?? null,
      valor: dados.valor ?? 2500,
      origem: dados.origem ?? 'manual',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

/** O post de rede social; com imagem, a linha aponta para social/<clínica>/<id>.jpg (o objeto fica com quem chama) */
export async function novoPost(
  dono: Banco,
  clinicaId: string,
  dados: { comImagem?: boolean; status?: string; legenda?: string } = {},
): Promise<{ id: string; chave: string | null }> {
  const id = randomUUID();
  const chave = dados.comImagem ? `social/${clinicaId}/${id}.jpg` : null;
  await dono
    .insertInto('posts_sociais')
    .values({
      id,
      clinica_id: clinicaId,
      titulo: 'Dica da semana',
      legenda: dados.legenda ?? 'Alongue-se antes de correr. #fisioterapia',
      status: dados.status ?? 'pendente',
      imagem_chave: chave,
      imagem_tipo: chave ? 'image/jpeg' : null,
    })
    .execute();
  return { id, chave };
}

/** O paciente com e-mail (o destinatário de campanha) */
export async function pacienteComEmail(
  dono: Banco,
  clinicaId: string,
  dados: { nome?: string; email?: string; status?: string; fisioId?: string | null } = {},
): Promise<string> {
  const r = await dono
    .insertInto('pacientes')
    .values({
      clinica_id: clinicaId,
      nome: dados.nome ?? 'Paciente com E-mail',
      email: dados.email ?? `${randomUUID()}@exemplo.com.br`,
      status: dados.status ?? 'tratamento',
      fisio_id: dados.fisioId ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

/** Liga o plano de redes sociais (a P5 e o superadmin é que ligam) */
export async function ligarPlanoSocial(dono: Banco, clinicaId: string, ligado = true): Promise<void> {
  await dono.updateTable('clinicas').set({ plano_social: ligado }).where('id', '=', clinicaId).execute();
}
