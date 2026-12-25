import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Calendario } from '../../infra/datas/calendario.js';
import { numeroComoAntes } from '../../infra/numeros/numeros.js';

/** Uma linha das comissões (= antigo S:2040: os números em número, como o antigo convertia) */
export interface LinhaDaComissao {
  id: string;
  nome: string;
  cor: string;
  /** O percentual da ficha */
  comissao: number;
  /** As sessões realizadas no mês */
  sessoes: number;
  /** A soma do valor das sessões, em reais (arredondada a centavos) */
  base: number;
  /** A despesa de comissão já lançada no mês (gerada ou à mão), se houver */
  despesa_id: string | null;
  /** base × comissão / 100, em reais, arredondado a centavos */
  valor: number;
}

export interface Comissoes {
  mes: string;
  linhas: LinhaDaComissao[];
  /** A soma das linhas, em reais (a soma dos centavos de cada uma) */
  total: number;
}

interface LinhaNoBanco {
  id: string;
  nome: string;
  cor: string;
  comissao: string;
  sessoes: number;
  base: string;
  valor: string;
  despesa_id: string | null;
}

/** "140.50" → 14050: o dinheiro em centavos inteiros, sem passar por ponto flutuante */
export function centavos(texto: string): number {
  const [inteiro = '0', fracao = ''] = texto.split('.');
  const negativo = inteiro.startsWith('-');
  const c = Math.abs(Number(inteiro)) * 100 + Number(fracao.padEnd(2, '0').slice(0, 2));
  return negativo ? -c : c;
}

/** O primeiro dia do mês seguinte a 'AAAA-MM' */
export function inicioDoMesSeguinte(mes: string): string {
  const [ano, m] = mes.split('-').map(Number) as [number, number];
  return m === 12 ? `${ano + 1}-01-01` : `${ano}-${String(m + 1).padStart(2, '0')}-01`;
}

/**
 * As comissões dos profissionais (docs/desenho.md, 4, P4, rotas 24 e 25; a
 * regra de S:2020–2047). Para cada ficha ativa, a base soma, por sessão
 * `realizada` no mês:
 *
 * 1. o valor do pacote do paciente dividido pelas sessões dele (o pacote
 *    pelo id: renomear não muda nada, e o nome único não duplica a linha, R16);
 * 2. senão, o valor da consulta do profissional;
 * 3. senão, o valor da avulsa mais antiga da clínica;
 * 4. senão, 0.
 *
 * O valor é base × comissão / 100. Tudo em `numeric` no banco, arredondado a
 * centavos só no fim (base e valor de cada linha); o total é a soma dos
 * centavos das linhas. O mês padrão é o de hoje em São Paulo (R25).
 *
 * Só a gestão vê e gera (a recepção não: docs/desenho.md, 10, item 3).
 */
@Injectable()
export class ComissoesService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly calendario: Calendario,
  ) {}

  async doMes(mes?: string | null): Promise<Comissoes> {
    const competencia = mes ?? this.calendario.hoje().slice(0, 7);
    const linhas = await this.calcular(this.banco.db(), this.contexto.clinicaObrigatoria(), competencia);
    const total = linhas.reduce((soma, l) => soma + centavos(l.valor), 0);
    return {
      mes: competencia,
      linhas: linhas.map((l) => ({
        id: l.id,
        nome: l.nome,
        cor: l.cor,
        comissao: Number(numeroComoAntes(l.comissao)),
        sessoes: l.sessoes,
        base: centavos(l.base) / 100,
        despesa_id: l.despesa_id,
        valor: centavos(l.valor) / 100,
      })),
      total: total / 100,
    };
  }

  /**
   * Lança a despesa de comissão (contas a pagar, categoria `comissao`, em
   * aberto) de cada profissional com valor no mês e sem comissão lançada.
   * Duas gerações ao mesmo tempo criam uma vez só: o índice único da
   * comissão gerada segura a segunda, que não grava nada (R15).
   */
  async gerar(mes: string, vencimento?: string | null): Promise<{ ok: true; criadas: number }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    const linhas = await this.calcular(db, clinicaId, mes);
    const criadas: string[] = [];
    for (const l of linhas) {
      if (centavos(l.valor) <= 0 || l.despesa_id) continue;
      const descricao = `Comissão ${l.nome} · ${mes} (${l.sessoes} sessões · ${numeroComoAntes(l.comissao)}%)`;
      const nova = await sql<{ id: string }>`
        insert into despesas (clinica_id, descricao, categoria, fisio_id, competencia, valor, vencimento, status, origem)
        values (${clinicaId}, ${descricao}, 'comissao', ${l.id}, ${mes}, ${l.valor}::numeric,
                ${vencimento ?? null}::date, 'aberto', 'comissao_gerada')
        on conflict (clinica_id, fisio_id, competencia) where origem = 'comissao_gerada' do nothing
        returning id`.execute(db);
      const id = nova.rows[0]?.id;
      if (id) criadas.push(id);
    }
    await this.auditoria.registrar({
      acao: 'comissao.gerar',
      recurso: 'despesa',
      detalhes: { mes, criadas: criadas.length, despesas: criadas },
    });
    return { ok: true, criadas: criadas.length };
  }

  private async calcular(db: Trx, clinicaId: string, mes: string): Promise<LinhaNoBanco[]> {
    const inicio = `${mes}-01`;
    const fim = inicioDoMesSeguinte(mes);
    const r = await sql<LinhaNoBanco>`
      with avulsa as (
        select valor from pacotes
         where clinica_id = ${clinicaId} and tipo = 'avulsa'
         order by criado_em, id
         limit 1
      ),
      sessoes as (
        select a.fisio_id,
               case when pac.id is not null and pac.sessoes > 0 then pac.valor / pac.sessoes
                    else coalesce(f.valor_consulta, (select valor from avulsa), 0)
               end as valor
          from agendamentos a
          join fisios f on f.clinica_id = a.clinica_id and f.id = a.fisio_id
          left join pacientes p on p.clinica_id = a.clinica_id and p.id = a.paciente_id
          left join pacotes pac on pac.clinica_id = p.clinica_id and pac.id = p.pacote_id
         where a.clinica_id = ${clinicaId}
           and a.excluido_em is null
           and a.status = 'realizada'
           and a.data >= ${inicio}::date and a.data < ${fim}::date
      )
      select f.id, f.nome, f.cor, f.comissao::text as comissao,
             count(s.fisio_id)::int as sessoes,
             round(coalesce(sum(s.valor), 0), 2)::text as base,
             round(coalesce(sum(s.valor), 0) * f.comissao / 100, 2)::text as valor,
             (select d.id from despesas d
               where d.clinica_id = f.clinica_id and d.categoria = 'comissao'
                 and d.fisio_id = f.id and d.competencia = ${mes}
               order by d.criado_em, d.id
               limit 1) as despesa_id
        from fisios f
        left join sessoes s on s.fisio_id = f.id
       where f.clinica_id = ${clinicaId} and f.ativo and f.excluido_em is null
       group by f.id
       order by f.nome, f.id`.execute(db);
    return r.rows;
  }
}
