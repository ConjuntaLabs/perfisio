import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsUUID, ValidateIf } from 'class-validator';
import { CampoNome, CampoTelefone } from '../../infra/campos/campos.js';
import {
  CampoBooleano,
  CampoData,
  CampoId,
  CampoLista,
  CampoMes,
  CampoNumero,
  CampoTexto,
} from '../../infra/campos/valores.js';
import { CampoDinheiro } from './comum.js';

// As entradas da P4, comercial e financeiro (docs/desenho.md, 4, P4), com as
// regras de campo de 0.2. O campo que o DTO não declara sai do corpo sem
// erro (0.1). No PUT, tudo é opcional: o ausente não muda nada; o null limpa
// o que pode ficar vazio e é recusado no que não pode.

/** O POST: tem de vir */
const obrigatorio = { obrigatorio: true } as const;
/** O PUT de uma coluna NOT NULL: ausente não muda; null não vale */
const podeFaltar = { obrigatorioSePresente: true } as const;

/** O nome que pode faltar (PUT), mas não vir vazio nem nulo */
function NomeQuePodeFaltar(rotulo: string): PropertyDecorator {
  return applyDecorators(
    ValidateIf((objeto: { nome?: unknown }) => objeto.nome !== undefined),
    CampoNome(rotulo),
  );
}

// ---------- Leads (CRM) ----------

export const COLUNAS_DO_FUNIL = ['novo', 'contato', 'avaliacao', 'proposta', 'convertido'] as const;

class CamposDoLead {
  @CampoTelefone({ opcional: true })
  telefone?: string | null;

  /** Rótulo curto da tela (Instagram, Google, Indicação…); o lead do site vem com 'Site PerFisio' */
  @CampoTexto('a origem', { maximo: 60, semMarcacao: true })
  origem?: string | null;

  @CampoTexto('o interesse', { maximo: 200, semMarcacao: true })
  interesse?: string | null;

  @CampoTexto('a observação', { maximo: 1000, variasLinhas: true })
  obs?: string | null;

  /** Vazio ou nulo vale 0, como o antigo (a coluna é NOT NULL DEFAULT 0) */
  @CampoDinheiro('o valor')
  valor?: number | null;

  @CampoId('o profissional')
  fisio_id?: string | null;

  @CampoLista('a etapa', COLUNAS_DO_FUNIL, podeFaltar)
  col?: string;
}

export class NovoLeadDto extends CamposDoLead {
  @CampoNome('o nome do contato')
  nome!: string;
}

export class AlteracaoDoLeadDto extends CamposDoLead {
  @NomeQuePodeFaltar('o nome do contato')
  nome?: string;
}

/** GET /api/leads: igualdade nas colunas do CRUD antigo (S:3707) */
export class FiltroDeLeadsDto {
  @CampoTexto('o nome', { maximo: 120 }) nome?: string | null;
  @CampoTexto('o telefone', { maximo: 30 }) telefone?: string | null;
  @CampoTexto('a origem', { maximo: 60 }) origem?: string | null;
  @CampoTexto('o interesse', { maximo: 200 }) interesse?: string | null;
  @CampoTexto('a observação', { maximo: 1000 }) obs?: string | null;
  @CampoDinheiro('o valor') valor?: number | null;
  @CampoId('o profissional') fisio_id?: string | null;
  @CampoLista('a etapa', COLUNAS_DO_FUNIL) col?: string | null;
}

// ---------- Pacotes ----------

export const TIPOS_DE_PACOTE = ['pacote', 'avulsa', 'mensal'] as const;

class CamposDoPacote {
  /** Aparece no perfil público (P7): sem < e > */
  @CampoTexto('a descrição', { maximo: 300, semMarcacao: true })
  descricao?: string | null;

  @CampoLista('o tipo', TIPOS_DE_PACOTE, podeFaltar)
  tipo?: string;
}

export class NovoPacoteDto extends CamposDoPacote {
  @CampoNome('o nome do pacote')
  nome!: string;

  @CampoDinheiro('o valor', obrigatorio)
  valor!: number;

  @CampoNumero('as sessões', { minimo: 1, maximo: 1000, casas: 0, obrigatorio: true })
  sessoes!: number;
}

export class AlteracaoDoPacoteDto extends CamposDoPacote {
  @NomeQuePodeFaltar('o nome do pacote')
  nome?: string;

  @CampoDinheiro('o valor', podeFaltar)
  valor?: number;

  @CampoNumero('as sessões', { minimo: 1, maximo: 1000, casas: 0, obrigatorioSePresente: true })
  sessoes?: number;
}

/** PUT /api/fisios/:id/pacotes: os pacotes da clínica que o profissional mostra (os outros, desligados) */
export class PacotesDaFichaDto {
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value) ? value.map((v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v)) : value,
  )
  @IsArray({ message: 'Envie a lista dos pacotes ligados (ativos).' })
  @ArrayMaxSize(1000, { message: 'Pacotes demais.' })
  @IsUUID('all', { each: true, message: 'Pacote: identificador inválido.' })
  ativos!: string[];
}

// ---------- Pagamentos (contas a receber) ----------

export const FORMAS_DE_PAGAMENTO = [
  'Pix',
  'Cartão de crédito',
  'Cartão de débito',
  'Dinheiro',
  'Boleto',
  'Repasse convênio',
] as const;
export const STATUS_DO_PAGAMENTO = ['aberto', 'pago', 'agendado'] as const;

class CamposDoPagamento {
  @CampoId('o paciente')
  paciente_id?: string | null;

  @CampoTexto('a descrição', { maximo: 200 })
  descricao?: string | null;

  @CampoLista('a forma de pagamento', FORMAS_DE_PAGAMENTO)
  forma?: string | null;

  @CampoData('o vencimento')
  vencimento?: string | null;

  @CampoLista('o status', STATUS_DO_PAGAMENTO, podeFaltar)
  status?: string;

  /** O pacote vendido (opcional) */
  @CampoId('o pacote')
  pacote_id?: string | null;
}

export class NovoPagamentoDto extends CamposDoPagamento {
  @CampoDinheiro('o valor', obrigatorio)
  valor!: number;

  /**
   * Novo: com `pacote_id` e um paciente, soma as sessões do pacote ao saldo
   * do paciente e põe o pacote nele, na mesma transação (a venda atômica, R15)
   */
  @CampoBooleano('creditar')
  creditar?: boolean;
}

export class AlteracaoDoPagamentoDto extends CamposDoPagamento {
  @CampoDinheiro('o valor', podeFaltar)
  valor?: number;
}

export class FiltroDePagamentosDto {
  @CampoId('o paciente') paciente_id?: string | null;
  @CampoTexto('a descrição', { maximo: 200 }) descricao?: string | null;
  @CampoLista('a forma de pagamento', FORMAS_DE_PAGAMENTO) forma?: string | null;
  @CampoData('o vencimento') vencimento?: string | null;
  @CampoDinheiro('o valor') valor?: number | null;
  @CampoLista('o status', STATUS_DO_PAGAMENTO) status?: string | null;
}

// ---------- Convênios ----------

export class NovoConvenioDto {
  @CampoNome('o nome do convênio')
  nome!: string;

  /** Vazio ou nulo vale 0 */
  @CampoDinheiro('o valor da sessão')
  valor_sessao?: number | null;

  @CampoBooleano('ativo')
  ativo?: boolean;
}

export class AlteracaoDoConvenioDto {
  @NomeQuePodeFaltar('o nome do convênio')
  nome?: string;

  @CampoDinheiro('o valor da sessão', podeFaltar)
  valor_sessao?: number;

  @CampoBooleano('ativo')
  ativo?: boolean;
}

// ---------- Despesas (contas a pagar) ----------

export const CATEGORIAS_DE_DESPESA = [
  'comissao',
  'aluguel',
  'material',
  'equipamento',
  'salario',
  'imposto',
  'marketing',
  'operacional',
  'outro',
] as const;
export const STATUS_DA_DESPESA = ['aberto', 'pago'] as const;

class CamposDaDespesa {
  @CampoLista('a categoria', CATEGORIAS_DE_DESPESA, podeFaltar)
  categoria?: string;

  /** O repasse a um profissional */
  @CampoId('o profissional')
  fisio_id?: string | null;

  @CampoMes('a competência')
  competencia?: string | null;

  @CampoData('o vencimento')
  vencimento?: string | null;

  @CampoLista('o status', STATUS_DA_DESPESA, podeFaltar)
  status?: string;

  @CampoTexto('a observação', { maximo: 1000, variasLinhas: true })
  obs?: string | null;
}

export class NovaDespesaDto extends CamposDaDespesa {
  @CampoTexto('a descrição', { maximo: 200, minimo: 2, obrigatorio: true })
  descricao!: string;

  @CampoDinheiro('o valor', obrigatorio)
  valor!: number;
}

export class AlteracaoDaDespesaDto extends CamposDaDespesa {
  @CampoTexto('a descrição', { maximo: 200, minimo: 2, obrigatorioSePresente: true })
  descricao?: string;

  @CampoDinheiro('o valor', podeFaltar)
  valor?: number;
}

export class FiltroDeDespesasDto {
  @CampoTexto('a descrição', { maximo: 200 }) descricao?: string | null;
  @CampoLista('a categoria', CATEGORIAS_DE_DESPESA) categoria?: string | null;
  @CampoId('o profissional') fisio_id?: string | null;
  @CampoMes('a competência') competencia?: string | null;
  @CampoDinheiro('o valor') valor?: number | null;
  @CampoData('o vencimento') vencimento?: string | null;
  @CampoLista('o status', STATUS_DA_DESPESA) status?: string | null;
  @CampoTexto('a observação', { maximo: 1000 }) obs?: string | null;
}

// ---------- Comissões ----------

export class MesDasComissoesDto {
  /** Vazio = o mês de hoje em São Paulo */
  @CampoMes('o mês')
  mes?: string | null;
}

export class GerarComissoesDto {
  @CampoMes('a competência', obrigatorio)
  mes!: string;

  @CampoData('o vencimento')
  vencimento?: string | null;
}
