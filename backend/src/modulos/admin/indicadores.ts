import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { BancoService } from '../../infra/banco/banco.service.js';

/** As contagens comerciais de uma clínica no painel do superadmin (GET /api/admin/clinicas) */
export interface IndicadoresDaClinica {
  leads: number;
  /** A soma dos pagamentos `pago`, em texto, como o `numeric` do antigo ("1234.5", "0") */
  receita: string;
}

/** Os totais comerciais da plataforma (GET /api/admin/metricas) */
export interface IndicadoresDaPlataforma {
  /** Os leads que vieram do site (origem 'Site PerFisio', S:3901) */
  leads_site: number;
  receita_total: string;
}

/** A origem que os formulários do site gravam no lead (S:4471, S:4495) */
export const ORIGEM_DO_SITE = 'Site PerFisio';

/**
 * O que o painel do superadmin conta das tabelas da P4 (`leads` e
 * `pagamentos`; docs/desenho.md, 9): os leads e a receita paga de cada
 * clínica, e os leads do site e a receita de toda a plataforma. Roda no
 * escopo da plataforma (as rotas do admin), com cada contagem agrupada pela
 * clínica da linha: o lead e o pagamento de uma clínica nunca contam para
 * outra. O dinheiro é somado em `numeric` no banco e sai em texto.
 */
@Injectable()
export class IndicadoresComerciais {
  constructor(private readonly banco: BancoService) {}

  async porClinica(clinicas: readonly string[]): Promise<Map<string, IndicadoresDaClinica>> {
    const resultado = new Map<string, IndicadoresDaClinica>();
    if (clinicas.length === 0) return resultado;
    const ids = sql<string[]>`${[...clinicas]}::uuid[]`;
    const db = this.banco.db();
    const leads = await db
      .selectFrom('leads')
      .select(['clinica_id', (eb) => eb.fn.countAll<string>().as('n')])
      .where(sql<boolean>`clinica_id = any(${ids})`)
      .groupBy('clinica_id')
      .execute();
    const receitas = await db
      .selectFrom('pagamentos')
      .select(['clinica_id', sql<string>`sum(valor)::text`.as('total')])
      .where(sql<boolean>`clinica_id = any(${ids})`)
      .where('status', '=', 'pago')
      .groupBy('clinica_id')
      .execute();
    for (const id of clinicas) resultado.set(id, { leads: 0, receita: '0' });
    for (const l of leads) resultado.set(l.clinica_id, { ...resultado.get(l.clinica_id)!, leads: Number(l.n) });
    for (const r of receitas) resultado.set(r.clinica_id, { ...resultado.get(r.clinica_id)!, receita: r.total });
    return resultado;
  }

  async daPlataforma(): Promise<IndicadoresDaPlataforma> {
    const { rows } = await sql<{ leads_site: string; receita_total: string }>`
      select
        (select count(*) from leads where origem = ${ORIGEM_DO_SITE}) as leads_site,
        (select coalesce(sum(valor), 0)::text from pagamentos where status = 'pago') as receita_total
    `.execute(this.banco.db());
    return { leads_site: Number(rows[0]?.leads_site ?? 0), receita_total: rows[0]?.receita_total ?? '0' };
  }
}
