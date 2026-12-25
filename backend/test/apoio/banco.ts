import { randomBytes } from 'node:crypto';
import { inject } from 'vitest';
import { criarBanco, type Banco } from '../../src/infra/banco/banco.js';
import { apagarBanco, clonarModelo, urlDe } from './postgres.js';

export interface BancoDeTeste {
  nome: string;
  /** URL com o papel da aplicação (pf_app), como a API conecta */
  urlApp: string;
  /** URL com o dono do schema, para preparar cenário que a API não pode criar */
  urlDono: string;
  /** Kysely como pf_app */
  app: Banco;
  /** Kysely como pf_dono */
  dono: Banco;
  destruir(): Promise<void>;
}

/**
 * Banco só deste arquivo de teste, clonado do modelo já migrado. Isola os
 * arquivos entre si sem rodar as migrations de novo a cada um.
 */
export async function criarBancoDeTeste(): Promise<BancoDeTeste> {
  const info = inject('postgres');
  const nome = `pf_teste_${randomBytes(6).toString('hex')}`;
  await clonarModelo(info, nome);
  const urlApp = urlDe(info, 'pf_app', nome);
  const urlDono = urlDe(info, 'pf_dono', nome);
  const app = criarBanco(urlApp, 4);
  const dono = criarBanco(urlDono, 2);
  return {
    nome,
    urlApp,
    urlDono,
    app,
    dono,
    async destruir() {
      await app.destroy();
      await dono.destroy();
      await apagarBanco(info, nome);
    },
  };
}
