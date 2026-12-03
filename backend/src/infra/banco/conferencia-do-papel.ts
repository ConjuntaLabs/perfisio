import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { BancoService } from './banco.service.js';
import { respondeuComErro } from './migrador.js';

// A fronteira entre clínicas não depende só do iniciar.sh: a API em produção
// confere com que papel conecta e se o processo dela tem a credencial do
// dono. O dono do banco, de uma tabela, o superusuário e o BYPASSRLS passam
// por cima da RLS (as migrations não usam `force row level security`), e
// nada acusaria.

/** O que o papel do DATABASE_URL pode além do pf_app */
export interface PoderesDoPapel {
  papel: string;
  superusuario: boolean;
  bypassrls: boolean;
  criaPapel: boolean;
  criaBanco: boolean;
  /** Dono do banco (ou membro do dono): o pf_dono */
  donoDoBanco: boolean;
  /** Dono (ou membro do dono) de alguma tabela, view ou sequência do public */
  donoDeTabela: boolean;
}

export async function poderesDoPapel<T>(db: Kysely<T>): Promise<PoderesDoPapel> {
  const { rows } = await sql<PoderesDoPapel>`
    select r.rolname::text as papel, r.rolsuper as superusuario, r.rolbypassrls as bypassrls,
           r.rolcreaterole as "criaPapel", r.rolcreatedb as "criaBanco",
           pg_has_role(r.oid, d.datdba, 'MEMBER') as "donoDoBanco",
           exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                    where n.nspname = 'public' and pg_has_role(r.oid, c.relowner, 'MEMBER')) as "donoDeTabela"
      from pg_roles r, pg_database d
     where r.rolname = current_user and d.datname = current_database()`.execute(db);
  const poderes = rows[0];
  if (!poderes) throw new Error('Não deu para ler o papel da conexão (pg_roles)');
  return poderes;
}

export function problemasDoPapel(poderes: PoderesDoPapel): string[] {
  const problemas: string[] = [];
  if (poderes.superusuario) problemas.push('é superusuário');
  if (poderes.bypassrls) problemas.push('tem BYPASSRLS');
  if (poderes.criaPapel) problemas.push('tem CREATEROLE');
  if (poderes.criaBanco) problemas.push('tem CREATEDB');
  if (poderes.donoDoBanco) problemas.push('é dono do banco');
  if (poderes.donoDeTabela) problemas.push('é dono de tabela do public');
  return problemas;
}

/**
 * A credencial do dono no processo da API (o campo Command do Dokploy, a API
 * subida à mão pelo Terminal): em produção, a API não sobe. O iniciar.sh tira
 * a variável com `exec env -u`; os comandos de operação (a migration à mão)
 * são outros processos e continuam com ela pelo `docker exec`.
 */
export function problemaNoAmbienteDaApi(env: NodeJS.ProcessEnv): string | null {
  if (env.NODE_ENV !== 'production' || !env.DATABASE_URL_MIGRACOES) return null;
  return (
    'A API não sobe com DATABASE_URL_MIGRACOES no ambiente do processo (a senha do dono passaria por cima da RLS): ' +
    'suba pelo sh scripts/iniciar.sh, ou com env -u DATABASE_URL_MIGRACOES.'
  );
}

/** Na subida, em produção: o papel do DATABASE_URL tem de ser o pf_app (README.md, Deploy) */
@Injectable()
export class ConferenciaDoPapel implements OnApplicationBootstrap {
  private readonly logger = new Logger('Banco');

  constructor(
    private readonly banco: BancoService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.NODE_ENV !== 'production') return;
    let poderes: PoderesDoPapel;
    try {
      poderes = await poderesDoPapel(this.banco.sistema());
    } catch (erro) {
      // O banco fora do ar não derruba a subida, como na conferência das migrations
      if (!respondeuComErro(erro)) {
        this.logger.error(`Não deu para conferir o papel do banco: ele não respondeu (${(erro as Error).message})`);
        return;
      }
      throw erro;
    }
    const problemas = problemasDoPapel(poderes);
    if (problemas.length > 0) {
      throw new Error(
        `A API não sobe com o papel ${poderes.papel} no DATABASE_URL: ${problemas.join(', ')}. ` +
          'Use o pf_app (README.md, Deploy); o pf_dono é só do DATABASE_URL_MIGRACOES.',
      );
    }
  }
}
