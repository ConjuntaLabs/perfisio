import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsObject, IsOptional, IsString, MaxLength, ValidateBy, ValidateIf } from 'class-validator';
import { CampoEmail, CampoNome, CampoTelefone } from '../../infra/campos/campos.js';
import {
  CampoData,
  CampoDuracao,
  CampoHora,
  CampoId,
  CampoLista,
  CampoNumero,
  CampoTexto,
} from '../../infra/campos/valores.js';

// As entradas da P3 (docs/desenho.md, 4, P3), com as regras de campo de 0.2.
// O campo que o DTO não declara sai do corpo sem erro (0.1): o front manda a
// mais (o `_c` da agenda somada, o `avaliacao` antigo do paciente). No PUT,
// tudo é opcional: o ausente não muda nada; o null limpa o que pode ficar
// vazio e é recusado no que não pode.

export const SEXOS = ['Feminino', 'Masculino', 'Outro'] as const;
export const STATUS_DO_PACIENTE = ['avaliacao', 'tratamento', 'alta', 'inativo'] as const;
export const TIPOS_DE_SESSAO = [
  'Sessão de tratamento',
  'Avaliação inicial',
  'Reavaliação',
  'Pilates (turma)',
  'Domiciliar',
] as const;
export const STATUS_DA_SESSAO = ['agendada', 'realizada', 'falta', 'cancelada'] as const;
export type StatusDaSessao = (typeof STATUS_DA_SESSAO)[number];
export const REGIOES = [
  'cervical',
  'ombro',
  'cotovelo',
  'punho',
  'coluna',
  'lombar',
  'quadril',
  'joelho',
  'tornozelo',
  'neuro',
  'respiratorio',
  'outro',
] as const;
export const STATUS_DO_TRATAMENTO = ['ativo', 'concluido'] as const;

/** O POST: tem de vir */
const obrigatorio = { obrigatorio: true } as const;
/** O PUT de uma coluna NOT NULL: ausente não muda; null não vale */
const podeFaltar = { obrigatorioSePresente: true } as const;

/**
 * CPF com ou sem máscara (dígitos, ponto, hífen e espaço); guarda só os 11
 * dígitos. Sem conferir os dígitos verificadores (o antigo não conferia, e o
 * cadastro de hoje tem CPFs de teste).
 */
function CampoCpf(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      if (value.trim() === '') return null;
      return /^[0-9.\-\s]+$/.test(value) ? value.replace(/\D/g, '') : value;
    }),
    IsOptional(),
    ValidateBy({
      name: 'cpf',
      validator: {
        validate: (valor: unknown) => typeof valor === 'string' && /^[0-9]{11}$/.test(valor),
        defaultMessage: () => 'CPF inválido: use os 11 dígitos.',
      },
    }),
  );
}

/** O nome que pode faltar (PUT), mas não vir vazio nem nulo */
function NomeQuePodeFaltar(rotulo: string): PropertyDecorator {
  return applyDecorators(
    ValidateIf((objeto: { nome?: unknown }) => objeto.nome !== undefined),
    CampoNome(rotulo),
  );
}

// ---------- Pacientes ----------

class CamposDoPaciente {
  @CampoData('a data de nascimento')
  nascimento?: string | null;

  @CampoCpf()
  cpf?: string | null;

  @CampoTelefone({ opcional: true })
  telefone?: string | null;

  @CampoEmail({ opcional: true })
  email?: string | null;

  @CampoTexto('o endereço', { maximo: 300 })
  endereco?: string | null;

  @CampoLista('o sexo', SEXOS)
  sexo?: string | null;

  /** Vazio ou nulo vale "Particular" */
  @CampoTexto('o convênio', { maximo: 120, semMarcacao: true })
  convenio?: string | null;

  @CampoTexto('a queixa', { maximo: 2000, variasLinhas: true })
  queixa?: string | null;

  @CampoTexto('a observação', { maximo: 2000, variasLinhas: true })
  obs?: string | null;

  @CampoId('o profissional')
  fisio_id?: string | null;

  @CampoLista('o status', STATUS_DO_PACIENTE, podeFaltar)
  status?: string;

  /** O nome do pacote da clínica: vira o id do pacote; vazio = sem pacote */
  @CampoTexto('o pacote', { maximo: 120 })
  pacote_nome?: string | null;

  @CampoNumero('o total de sessões', { minimo: 0, maximo: 100000, casas: 0, obrigatorioSePresente: true })
  sessoes_total?: number;

  @CampoNumero('as sessões feitas', { minimo: 0, maximo: 100000, casas: 0, obrigatorioSePresente: true })
  sessoes_feitas?: number;
}

export class NovoPacienteDto extends CamposDoPaciente {
  @CampoNome('o nome do paciente')
  nome!: string;
}

export class AlteracaoDoPacienteDto extends CamposDoPaciente {
  @NomeQuePodeFaltar('o nome do paciente')
  nome?: string;
}

/** GET /api/pacientes: igualdade nas colunas do CRUD antigo (S:3704), com o tipo conferido */
export class FiltroDePacientesDto {
  @CampoTexto('o nome', { maximo: 120 }) nome?: string | null;
  @CampoData('a data de nascimento') nascimento?: string | null;
  @CampoCpf() cpf?: string | null;
  @CampoTexto('o telefone', { maximo: 30 }) telefone?: string | null;
  @CampoTexto('o e-mail', { maximo: 254 }) email?: string | null;
  @CampoTexto('o endereço', { maximo: 300 }) endereco?: string | null;
  @CampoLista('o sexo', SEXOS) sexo?: string | null;
  @CampoTexto('o convênio', { maximo: 120 }) convenio?: string | null;
  @CampoTexto('a queixa', { maximo: 2000 }) queixa?: string | null;
  @CampoTexto('a observação', { maximo: 2000 }) obs?: string | null;
  @CampoId('o profissional') fisio_id?: string | null;
  @CampoLista('o status', STATUS_DO_PACIENTE) status?: string | null;
  @CampoTexto('o pacote', { maximo: 120 }) pacote_nome?: string | null;
  @CampoNumero('o total de sessões', { minimo: 0, maximo: 100000, casas: 0 }) sessoes_total?: number | null;
  @CampoNumero('as sessões feitas', { minimo: 0, maximo: 100000, casas: 0 }) sessoes_feitas?: number | null;
}

// ---------- Agenda (/api/sessoes) ----------

export class NovaSessaoDto {
  /** Nulo = bloqueio de horário ou turma */
  @CampoId('o paciente')
  paciente_id?: string | null;

  @CampoId('a ocorrência')
  tratamento_id?: string | null;

  /** Obrigatório para a gestão e a recepção; o do fisio é sempre a ficha dele */
  @CampoId('o profissional')
  fisio_id?: string | null;

  @CampoTexto('o título', { maximo: 120 })
  titulo?: string | null;

  @CampoLista('o tipo', TIPOS_DE_SESSAO, podeFaltar)
  tipo?: string;

  @CampoData('a data', obrigatorio)
  data!: string;

  @CampoHora('o horário', obrigatorio)
  hora!: string;

  @CampoDuracao(podeFaltar)
  duracao?: string;

  @CampoTexto('a observação', { maximo: 500, variasLinhas: true })
  obs?: string | null;

  @CampoLista('o status', STATUS_DA_SESSAO, podeFaltar)
  status?: StatusDaSessao;
}

export class AlteracaoDaSessaoDto {
  @CampoId('o paciente')
  paciente_id?: string | null;

  @CampoId('a ocorrência')
  tratamento_id?: string | null;

  @CampoId('o profissional', podeFaltar)
  fisio_id?: string;

  @CampoTexto('o título', { maximo: 120 })
  titulo?: string | null;

  @CampoLista('o tipo', TIPOS_DE_SESSAO, podeFaltar)
  tipo?: string;

  @CampoData('a data', podeFaltar)
  data?: string;

  @CampoHora('o horário', podeFaltar)
  hora?: string;

  @CampoDuracao(podeFaltar)
  duracao?: string;

  @CampoTexto('a observação', { maximo: 500, variasLinhas: true })
  obs?: string | null;

  @CampoLista('o status', STATUS_DA_SESSAO, podeFaltar)
  status?: StatusDaSessao;
}

export class StatusDaSessaoDto {
  @CampoLista('o status', STATUS_DA_SESSAO, obrigatorio)
  status!: StatusDaSessao;
}

/** GET /api/sessoes: o período (`from`, `to`) e a igualdade nas colunas do CRUD antigo */
export class FiltroDeSessoesDto {
  @CampoData('o início do período') from?: string | null;
  @CampoData('o fim do período') to?: string | null;
  @CampoId('o paciente') paciente_id?: string | null;
  @CampoId('a ocorrência') tratamento_id?: string | null;
  @CampoId('o profissional') fisio_id?: string | null;
  @CampoTexto('o título', { maximo: 120 }) titulo?: string | null;
  @CampoLista('o tipo', TIPOS_DE_SESSAO) tipo?: string | null;
  @CampoData('a data') data?: string | null;
  @CampoHora('o horário') hora?: string | null;
  @CampoDuracao() duracao?: string | null;
  @CampoTexto('a observação', { maximo: 500 }) obs?: string | null;
  @CampoLista('o status', STATUS_DA_SESSAO) status?: string | null;
}

export class FiltroDasOcupadasDto {
  @CampoData('o início do período') from?: string | null;
  @CampoData('o fim do período') to?: string | null;
  @CampoId('o profissional') fisio_id?: string | null;
}

// ---------- Tratamentos (as ocorrências) ----------

class CamposDoTratamento {
  @CampoLista('a região', REGIOES)
  regiao?: string | null;

  @CampoTexto('a descrição', { maximo: 2000, variasLinhas: true })
  descricao?: string | null;

  @CampoId('o profissional')
  fisio_id?: string | null;

  @CampoLista('o status', STATUS_DO_TRATAMENTO, podeFaltar)
  status?: string;

  @CampoData('a data da alta')
  alta?: string | null;

  /** A anamnese e a conduta: só as chaves da tela, texto de até 10.000 caracteres cada */
  @IsOptional()
  @IsObject({ message: 'A avaliação precisa ser um objeto.' })
  avaliacao?: Record<string, unknown> | null;
}

export class NovoTratamentoDto extends CamposDoTratamento {
  @CampoId('o paciente', obrigatorio)
  paciente_id!: string;

  @CampoTexto('o título', { maximo: 120, minimo: 2, obrigatorio: true })
  titulo!: string;

  /** Vazio = hoje (em São Paulo) */
  @CampoData('o início')
  inicio?: string | null;
}

export class AlteracaoDoTratamentoDto extends CamposDoTratamento {
  /** O paciente não muda: enviado e diferente, 422 PACIENTE_IMUTAVEL */
  @CampoId('o paciente')
  paciente_id?: string | null;

  @CampoTexto('o título', { maximo: 120, obrigatorioSePresente: true, minimo: 2 })
  titulo?: string;

  @CampoData('o início', podeFaltar)
  inicio?: string;
}

export class FiltroDeTratamentosDto {
  @CampoId('o paciente') paciente_id?: string | null;
  @CampoTexto('o título', { maximo: 120 }) titulo?: string | null;
  @CampoLista('a região', REGIOES) regiao?: string | null;
  @CampoTexto('a descrição', { maximo: 2000 }) descricao?: string | null;
  @CampoId('o profissional') fisio_id?: string | null;
  @CampoLista('o status', STATUS_DO_TRATAMENTO) status?: string | null;
  @CampoData('o início') inicio?: string | null;
  @CampoData('a data da alta') alta?: string | null;
}

// ---------- Evoluções (SOAP) ----------

class CamposDaEvolucao {
  @CampoId('a ocorrência')
  tratamento_id?: string | null;

  /** A sessão da agenda (na tabela, agendamento_id) */
  @CampoId('a sessão')
  sessao_id?: string | null;

  @CampoId('o profissional')
  fisio_id?: string | null;

  @CampoTexto('o subjetivo (S)', { maximo: 10000, variasLinhas: true })
  s?: string | null;

  @CampoTexto('o objetivo (O)', { maximo: 10000, variasLinhas: true })
  o?: string | null;

  @CampoTexto('a avaliação (A)', { maximo: 10000, variasLinhas: true })
  a?: string | null;

  @CampoTexto('o plano (P)', { maximo: 10000, variasLinhas: true })
  p?: string | null;

  @CampoNumero('a EVA', { minimo: 0, maximo: 10, casas: 0 })
  eva?: number | null;
}

export class NovaEvolucaoDto extends CamposDaEvolucao {
  @CampoId('o paciente', obrigatorio)
  paciente_id!: string;

  /** Vazio = hoje (em São Paulo) */
  @CampoData('a data')
  data?: string | null;
}

export class AlteracaoDaEvolucaoDto extends CamposDaEvolucao {
  /** O paciente não muda: enviado e diferente, 422 PACIENTE_IMUTAVEL */
  @CampoId('o paciente')
  paciente_id?: string | null;

  @CampoData('a data', podeFaltar)
  data?: string;
}

export class ExclusaoDaEvolucaoDto {
  @CampoTexto('o motivo', { maximo: 300 })
  motivo?: string | null;
}

export class FiltroDeEvolucoesDto {
  @CampoId('o paciente') paciente_id?: string | null;
  @CampoId('a ocorrência') tratamento_id?: string | null;
  @CampoId('a sessão') sessao_id?: string | null;
  @CampoId('o profissional') fisio_id?: string | null;
  @CampoData('a data') data?: string | null;
  @CampoNumero('a EVA', { minimo: 0, maximo: 10, casas: 0 }) eva?: number | null;
  @CampoTexto('o subjetivo (S)', { maximo: 10000 }) s?: string | null;
  @CampoTexto('o objetivo (O)', { maximo: 10000 }) o?: string | null;
  @CampoTexto('a avaliação (A)', { maximo: 10000 }) a?: string | null;
  @CampoTexto('o plano (P)', { maximo: 10000 }) p?: string | null;
}

// ---------- Anexos ----------

export class NovoAnexoDto {
  @CampoId('o paciente', obrigatorio)
  paciente_id!: string;

  @CampoId('a ocorrência')
  tratamento_id?: string | null;

  @CampoTexto('o nome do arquivo', { maximo: 200, obrigatorio: true })
  nome!: string;

  /** O tipo que o navegador declarou: ignorado (o tipo sai do conteúdo) */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  mime?: string | null;

  /** O arquivo em base64 (o corpo da rota vai até 12 MB) */
  @IsString({ message: 'Envie o arquivo.' })
  dados!: string;
}

export class FiltroDeAnexosDto {
  @CampoId('o paciente') paciente_id?: string | null;
}
