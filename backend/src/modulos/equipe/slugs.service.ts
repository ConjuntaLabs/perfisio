import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { BancoService } from '../../infra/banco/banco.service.js';
import { baseDoSlugDaClinica, baseDoUsername, candidatas, validarUsername } from './slugs.js';

/** Quantas candidatas tentar antes de desistir (base, base-2, ... base-N) */
const TENTATIVAS = 5_000;

/**
 * Os endereços únicos: o username da ficha (perfis.io/<slug>, que também
 * conta os usernames antigos de outra pessoa) e o slug da clínica. A
 * conferência cruza clínicas de propósito (o endereço é global) e é
 * estreita: uma linha pelo endereço exato, no escopo da plataforma, sem
 * varrer a tabela (R27). Quem grava trava o endereço até o fim da transação
 * (pg_advisory_xact_lock): dois cadastros com o mesmo nome se enfileiram, e
 * o segundo vê o primeiro já gravado e passa ao "-2" (R15). A UNIQUE do
 * banco segura o resto.
 */
@Injectable()
export class SlugsService {
  constructor(private readonly banco: BancoService) {}

  /** O username é de outra ficha: o atual dela, ou um antigo (que redireciona para ela). */
  async usernameDeOutraFicha(slug: string, fichaId: string | null): Promise<boolean> {
    return this.banco.lerComoPlataforma('username-livre', async (db) => {
      let atual = db.selectFrom('fisios').select('id').where('slug', '=', slug);
      if (fichaId) atual = atual.where('id', '<>', fichaId);
      if (await atual.executeTakeFirst()) return true;
      const antigo = await db
        .selectFrom('fisio_slugs_antigos')
        .select('fisio_id')
        .where('slug', '=', slug)
        .executeTakeFirst();
      return antigo !== undefined && antigo.fisio_id !== fichaId;
    });
  }

  /** Por que este username não pode ser desta ficha (null = pode): o formato, os reservados, o de outra pessoa. */
  async motivoDeIndisponivel(bruto: unknown, fichaId: string | null): Promise<string | null> {
    const validado = validarUsername(bruto);
    if ('erro' in validado) return validado.erro;
    return (await this.usernameDeOutraFicha(validado.slug, fichaId)) ? 'Este endereço já está em uso' : null;
  }

  /**
   * Trava o username até o fim da transação e diz se ele está livre para a
   * ficha: para quem vai gravá-lo em seguida, na mesma transação.
   */
  async reservarUsername(slug: string, fichaId: string): Promise<boolean> {
    await this.travar(`username:${slug}`);
    return !(await this.usernameDeOutraFicha(slug, fichaId));
  }

  /** O primeiro username livre a partir do nome (base, base-2…), gravado na ficha. */
  async gerarUsername(fichaId: string, nome: string): Promise<string> {
    let tentativa = 0;
    for (const candidata of candidatas(baseDoUsername(nome))) {
      if (++tentativa > TENTATIVAS) break;
      if ('erro' in validarUsername(candidata)) continue;
      if (await this.reservarUsername(candidata, fichaId)) {
        await this.banco.db().updateTable('fisios').set({ slug: candidata }).where('id', '=', fichaId).execute();
        return candidata;
      }
    }
    throw new Error(`Nenhum username livre para a ficha ${fichaId}`);
  }

  /** O primeiro slug livre para a clínica a partir do nome, gravado nela. */
  async gerarSlugDaClinica(clinicaId: string, nome: string): Promise<string> {
    let tentativa = 0;
    for (const candidata of candidatas(baseDoSlugDaClinica(nome))) {
      if (++tentativa > TENTATIVAS) break;
      await this.travar(`clinica:${candidata}`);
      const ocupada = await this.banco.lerComoPlataforma('slug-da-clinica', (db) =>
        db
          .selectFrom('clinicas')
          .select('id')
          .where('slug', '=', candidata)
          .where('id', '<>', clinicaId)
          .executeTakeFirst(),
      );
      if (!ocupada) {
        await this.banco.db().updateTable('clinicas').set({ slug: candidata }).where('id', '=', clinicaId).execute();
        return candidata;
      }
    }
    throw new Error(`Nenhum slug livre para a clínica ${clinicaId}`);
  }

  private async travar(chave: string): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`slug:${chave}`}, 0))`.execute(this.banco.db());
  }
}
