import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'kysely';
import request from 'supertest';
import type { Banco } from '../../src/infra/banco/banco.js';
import type { CaixaDeSaidaEmMemoria } from '../../src/infra/email/envio.js';
import { hashDeToken, tokenAleatorio } from '../../src/infra/cripto/cripto.js';
import { hashSenha } from '../../src/modulos/identidade/senhas.js';
import { CAPTCHA_VALIDO } from './app.js';

// Os cenários da identidade: contas pelo cadastro de verdade (HTTP), e o que
// a P1 ainda não tem rota para criar (outra clínica, um vínculo de recepção
// ou de fisio, o superadmin) direto no banco, como o dono.

export const SENHA = 'senha-boa-123';

let sequencia = 0;
/** Um e-mail que nenhum outro caso usou */
export function emailNovo(prefixo = 'pessoa'): string {
  sequencia += 1;
  return `${prefixo}-${sequencia}-${Date.now().toString(36)}@exemplo.com.br`;
}

export interface Cadastrado {
  token: string;
  usuarioId: string;
  clinicaId: string;
  fichaId: string;
  email: string;
}

/** POST /api/auth/register, com o captcha de teste */
export async function cadastrar(
  app: NestExpressApplication,
  dados: { email?: string; nome?: string; clinica?: string; senha?: string } = {},
): Promise<Cadastrado> {
  const email = dados.email ?? emailNovo('gestora');
  const r = await request(app.getHttpServer())
    .post('/api/auth/register')
    .send({
      clinica: dados.clinica ?? 'Clínica Movimento',
      nome: dados.nome ?? 'Ana Souza',
      email,
      senha: dados.senha ?? SENHA,
      captcha: CAPTCHA_VALIDO,
    });
  if (r.status !== 200) throw new Error(`cadastro falhou: ${r.status} ${JSON.stringify(r.body)}`);
  const body = r.body as { token: string; usuario: { id: string; clinica_id: string; fisio_id: string } };
  return {
    token: body.token,
    usuarioId: body.usuario.id,
    clinicaId: body.usuario.clinica_id,
    fichaId: body.usuario.fisio_id,
    email,
  };
}

/** POST /api/auth/login; devolve o token */
export async function entrar(app: NestExpressApplication, email: string, senha = SENHA): Promise<string> {
  const r = await request(app.getHttpServer()).post('/api/auth/login').send({ email, senha });
  if (r.status !== 200) throw new Error(`login falhou: ${r.status} ${JSON.stringify(r.body)}`);
  return (r.body as { token: string }).token;
}

/** O token `t` do último link mandado a `email` */
export function tokenDoUltimoEmail(caixa: CaixaDeSaidaEmMemoria, email: string): string {
  const mensagem = caixa.ultimoPara(email);
  if (!mensagem) throw new Error(`nenhum e-mail para ${email}`);
  const achado = /[?&]t=([A-Za-z0-9_-]+)/.exec(mensagem.html);
  if (!achado?.[1]) throw new Error(`o e-mail para ${email} não tem link`);
  return achado[1];
}

/** Uma clínica a mais, como o dono (a P2 e a P5 é que criam pelas rotas) */
export async function criarClinica(dono: Banco, nome = 'Clínica Outra'): Promise<string> {
  const r = await dono.insertInto('clinicas').values({ nome }).returning('id').executeTakeFirstOrThrow();
  return r.id;
}

/** Uma conta da equipe sem vínculo, como o dono; com senha, entra pelo login */
export async function criarUsuario(
  dono: Banco,
  dados: { email?: string; nome?: string; senha?: string | null; superadmin?: boolean; padrao?: string } = {},
): Promise<{ usuarioId: string; email: string }> {
  const email = dados.email ?? emailNovo('equipe');
  const r = await dono
    .insertInto('usuarios')
    .values({
      nome: dados.nome ?? 'Bruno Lima',
      email,
      senha_hash: dados.senha === null ? null : await hashSenha(dados.senha ?? SENHA),
      superadmin: dados.superadmin ?? false,
      email_verificado_em: sql<Date>`now()`,
      clinica_padrao_id: dados.padrao ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { usuarioId: r.id, email };
}

/**
 * O vínculo de uma conta com uma clínica, como o dono. O fisio ganha uma
 * ficha nesta clínica (o vínculo aponta a ficha da própria pessoa).
 */
export async function vincular(
  dono: Banco,
  dados: { clinicaId: string; usuarioId: string; papel: 'gestor' | 'recepcao' | 'fisio' },
): Promise<{ fichaId: string | null }> {
  let fichaId: string | null = null;
  if (dados.papel === 'fisio') {
    const ficha = await dono
      .insertInto('fisios')
      .values({
        clinica_id: dados.clinicaId,
        usuario_id: dados.usuarioId,
        nome: 'Ficha da Pessoa',
        carrega_perfil: false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    fichaId = ficha.id;
  }
  await dono
    .insertInto('membros_clinica')
    .values({
      clinica_id: dados.clinicaId,
      usuario_id: dados.usuarioId,
      papel: dados.papel,
      fisio_id: fichaId,
      origem: 'plataforma',
    })
    .execute();
  return { fichaId };
}

/** Os cabeçalhos do Bearer (e da clínica, quando dada) */
export function comToken(token: string, clinicaId?: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...(clinicaId ? { 'X-Clinica': clinicaId } : {}) };
}

/**
 * Uma sessão gravada direto no banco, como a do Google ou a da impersonação
 * (para os cenários em que a P1 não tem rota que a crie). Devolve o token.
 */
export async function sessaoDoBanco(
  dono: Banco,
  usuarioId: string,
  dados: { expiraEm?: Date; impersonacaoClinicaId?: string } = {},
): Promise<string> {
  const token = `pfs_${tokenAleatorio(32)}`;
  await dono
    .insertInto('sessoes')
    .values({
      token_hash: hashDeToken(token),
      tipo: 'staff',
      usuario_id: usuarioId,
      expira_em: dados.expiraEm ?? new Date(Date.now() + 86_400_000),
      impersonacao_clinica_id: dados.impersonacaoClinicaId ?? null,
    })
    .execute();
  return token;
}
