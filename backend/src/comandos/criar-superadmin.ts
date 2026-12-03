import type { INestApplicationContext } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../config/config.js';
import type { Banco } from '../infra/banco/banco.js';
import { aplicarContexto } from '../infra/banco/contexto-postgres.js';
import { hashDeToken, tokenAleatorio } from '../infra/cripto/cripto.js';
import { EmailService } from '../infra/email/email.service.js';
import { EnvioDeEmail } from '../infra/email/envio.js';
import { links } from '../modulos/identidade/links.js';
import { VALIDADE } from '../modulos/identidade/tokens-de-email.service.js';

export type ResultadoDoBootstrap = { erro: string } | { usuarioId: string; email: string; enviado: boolean };

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const NOME_VALIDO = /^[^<>\p{Cc}]{2,120}$/u;

/**
 * Um superadmin da plataforma (docs/desenho.md, 3.3): a conta nasce sem
 * senha e sem clínica, com a flag ligada, e recebe por e-mail o link de
 * criar a senha (7 dias). A flag só se liga aqui: o papel da API (pf_app)
 * não grava a coluna `superadmin`, e este comando grava como o dono do banco
 * (`dono`, a conexão do DATABASE_URL_MIGRACOES). O link não aparece na saída
 * do comando: vai só para a caixa do e-mail.
 *
 * O e-mail que já é de uma conta de clínica não vira superadmin (a flag
 * daria a uma conta com vínculos o escopo da plataforma); o superadmin que
 * ainda não criou a senha recebe um link novo.
 */
export async function criarSuperadmin(
  app: INestApplicationContext,
  dono: Banco,
  emailDigitado: string,
  nomeDigitado: string,
): Promise<ResultadoDoBootstrap> {
  const config = app.get<Config>(CONFIG);
  const email = emailDigitado.trim().toLowerCase();
  const nome = nomeDigitado.trim();
  if (!EMAIL.test(email) || email.length > 254) return { erro: `E-mail inválido: ${emailDigitado}` };
  if (!NOME_VALIDO.test(nome)) return { erro: 'O nome precisa ter de 2 a 120 caracteres, sem < e >.' };

  const criado = await dono
    .transaction()
    .execute(async (trx): Promise<{ erro: string } | { usuarioId: string; token: string }> => {
      await aplicarContexto(trx, { requestId: 'comando:bootstrap-superadmin', escopo: 'plataforma' });
      const existente = await trx
        .selectFrom('usuarios')
        .select(['id', 'superadmin', 'senha_hash'])
        .where('email', '=', email)
        .executeTakeFirst();
      if (existente && !existente.superadmin) {
        return { erro: `${email} já é a conta de uma clínica: use outro e-mail para o superadmin.` };
      }
      if (existente?.senha_hash) {
        return { erro: `${email} já é superadmin e já criou a senha: para trocá-la, use "Esqueci a senha".` };
      }
      const usuarioId =
        existente?.id ??
        (
          await trx
            .insertInto('usuarios')
            .values({ nome, email, superadmin: true })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id;
      await trx
        .updateTable('tokens_uso_unico')
        .set({ usado_em: sql<Date>`now()` })
        .where('usuario_id', '=', usuarioId)
        .where('finalidade', '=', 'criar_senha')
        .where('usado_em', 'is', null)
        .execute();
      const token = tokenAleatorio(32);
      await trx
        .insertInto('tokens_uso_unico')
        .values({
          finalidade: 'criar_senha',
          usuario_id: usuarioId,
          hash: hashDeToken(token),
          expira_em: new Date(Date.now() + VALIDADE.criar_senha),
        })
        .execute();
      await trx
        .insertInto('auditoria')
        .values({
          acao: existente ? 'usuario.link_reenviado' : 'usuario.criar',
          recurso: 'usuario',
          recurso_id: usuarioId,
          detalhes: JSON.stringify({ superadmin: true, comando: 'bootstrap:superadmin' }),
        })
        .execute();
      return { usuarioId, token };
    });
  if ('erro' in criado) return criado;

  // Manda direto (não depois de um commit de requisição) para saber se o SMTP aceitou
  const montado = await app.get(EmailService).montarModelo('criar_senha', email, {
    Nome: nome,
    ConfirmationURL: links.novaSenhaDaEquipe(config, criado.token),
  });
  if ('retido' in montado) return { usuarioId: criado.usuarioId, email, enviado: false };
  try {
    await app.get(EnvioDeEmail, { strict: false }).enviar(montado.mensagem);
  } catch {
    // A conta ficou; rodar de novo manda outro link (e o anterior morre)
    return { usuarioId: criado.usuarioId, email, enviado: false };
  }
  return { usuarioId: criado.usuarioId, email, enviado: true };
}
