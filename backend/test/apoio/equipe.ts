import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { cadastrar, comToken, emailNovo, entrar, SENHA, type Cadastrado } from './identidade.js';

// Os cenários da P2 pelas rotas de verdade: a clínica pelo cadastro, e a
// recepção e o fisio pelo POST /api/usuarios do gestor (com senha, para
// entrarem pelo login).

export interface Membro {
  token: string;
  usuarioId: string;
  email: string;
  /** A ficha do vínculo (o fisio sempre tem) */
  fichaId: string | null;
}

export interface Equipe {
  clinicaId: string;
  gestora: Cadastrado;
  recepcao: Membro;
  fisio: Membro;
}

/** POST /api/usuarios como o gestor, e o login da conta nova */
export async function criarMembro(
  app: NestExpressApplication,
  gestora: Cadastrado,
  perfil: 'gestor' | 'recepcao' | 'fisio',
  dados: { nome?: string; email?: string; fisio_id?: string } = {},
): Promise<Membro> {
  const email = dados.email ?? emailNovo(perfil);
  const r = await request(app.getHttpServer())
    .post('/api/usuarios')
    .set(comToken(gestora.token))
    .send({ nome: dados.nome ?? `Pessoa ${perfil}`, email, senha: SENHA, perfil, fisio_id: dados.fisio_id });
  if (r.status !== 200) throw new Error(`POST /api/usuarios falhou: ${r.status} ${JSON.stringify(r.body)}`);
  const body = r.body as { id: string; fisio_id: string | null };
  return { token: await entrar(app, email), usuarioId: body.id, email, fichaId: body.fisio_id };
}

/** A clínica com a gestora (o cadastro), uma recepcionista e um fisioterapeuta */
export async function montarEquipe(app: NestExpressApplication, clinica = 'Clínica Movimento'): Promise<Equipe> {
  const gestora = await cadastrar(app, { clinica });
  const recepcao = await criarMembro(app, gestora, 'recepcao', { nome: 'Rita Recepção' });
  const fisio = await criarMembro(app, gestora, 'fisio', { nome: 'Fábio Fisio' });
  return { clinicaId: gestora.clinicaId, gestora, recepcao, fisio };
}

/** POST /api/fisios como o gestor; devolve o corpo */
export async function criarFicha(
  app: NestExpressApplication,
  token: string,
  dados: Record<string, unknown> = {},
): Promise<Record<string, unknown> & { id: string }> {
  const r = await request(app.getHttpServer())
    .post('/api/fisios')
    .set(comToken(token))
    .send({ nome: 'Paula Pilates', ...dados });
  if (r.status !== 200) throw new Error(`POST /api/fisios falhou: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as Record<string, unknown> & { id: string };
}

/** A imagem em base64, como a tela manda */
export function emBase64(dados: Buffer, mime = 'image/jpeg'): { dados: string; mime: string } {
  return { dados: dados.toString('base64'), mime };
}
