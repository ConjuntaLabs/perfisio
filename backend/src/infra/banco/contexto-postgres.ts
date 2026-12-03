import { sql, type QueryExecutorProvider } from 'kysely';
import type { ContextoRequisicao } from '../contexto/contexto.js';

/**
 * Leva o contexto da requisição ao Postgres, numa ida só.
 *
 * Sempre com o terceiro argumento `true` (local à transação): fora da
 * transação, o valor ficaria grudado na conexão e a próxima requisição que
 * pegasse essa conexão do pool herdaria o usuário da anterior. No banco, a
 * leitura é sempre `nullif(current_setting('app.x', true), '')` (as funções
 * app.*_atual() da 0001), porque um parâmetro já usado volta como '' e não
 * como NULL.
 */
export async function aplicarContexto(trx: QueryExecutorProvider, contexto: ContextoRequisicao): Promise<void> {
  await sql`
    select
      set_config('app.request_id', ${contexto.requestId}, true),
      set_config('app.usuario_id', ${contexto.usuarioId ?? ''}, true),
      set_config('app.clinica_id', ${contexto.clinicaId ?? ''}, true),
      set_config('app.papel', ${contexto.papel ?? ''}, true),
      set_config('app.ip', ${contexto.ip ?? ''}, true),
      set_config('app.escopo', ${contexto.escopo ?? ''}, true),
      set_config('app.tipo_conta', ${contexto.usuarioId ? (contexto.tipoConta ?? '') : ''}, true),
      set_config('app.sessao_id', ${contexto.sessaoId ?? ''}, true),
      set_config('app.fisio_id', ${contexto.fisioId ?? ''}, true),
      set_config('app.impersonacao', ${contexto.impersonacao ? '1' : ''}, true)
  `.execute(trx);
}
