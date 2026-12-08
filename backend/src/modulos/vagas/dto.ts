import { CampoEmail, CampoNome, CampoTelefone, CampoToken } from '../../infra/campos/campos.js';
import { CampoBooleano, CampoData, CampoLista, CampoNumero, CampoTexto, CampoUrl } from '../../infra/campos/valores.js';

// As entradas das vagas (docs/desenho.md, 4, P6, rotas 25–34), com as regras
// de campo de 0.2. Os enums do antigo (S:3304) são listas fechadas aqui e no
// banco; o link externo só https e o perfil do candidato http ou https (L2-8).

const obrigatorio = { obrigatorio: true } as const;
const podeFaltar = { obrigatorioSePresente: true } as const;

export const TIPOS_DE_VAGA = ['clt', 'pj', 'freela', 'plantao', 'estagio', 'temporario', 'voluntario'] as const;
export const MODALIDADES_DE_VAGA = ['presencial', 'domiciliar', 'hibrido', 'online'] as const;
export const PERIODOS_DO_SALARIO = ['hora', 'plantao', 'dia', 'mes', 'atendimento'] as const;
export const STATUS_DA_CANDIDATURA = ['nova', 'triagem', 'entrevista', 'aprovada', 'recusada'] as const;

function CampoSalario(rotulo: string): PropertyDecorator {
  return CampoNumero(rotulo, { minimo: 0, maximo: 9_999_999.99, casas: 2 });
}

class CamposDaVaga {
  @CampoLista('o tipo', TIPOS_DE_VAGA, podeFaltar)
  tipo?: string;

  @CampoTexto('o resumo', { maximo: 300, variasLinhas: true })
  resumo?: string | null;

  @CampoTexto('a descrição', { maximo: 10000, variasLinhas: true })
  descricao?: string | null;

  @CampoTexto('os requisitos', { maximo: 5000, variasLinhas: true })
  requisitos?: string | null;

  @CampoTexto('os benefícios', { maximo: 5000, variasLinhas: true })
  beneficios?: string | null;

  @CampoTexto('a especialidade', { maximo: 120, semMarcacao: true })
  especialidade?: string | null;

  @CampoLista('a modalidade', MODALIDADES_DE_VAGA, podeFaltar)
  modalidade?: string;

  @CampoTexto('o local', { maximo: 120, semMarcacao: true })
  local?: string | null;

  /** "Cidade/UF" do IBGE quando a pessoa escolheu da lista; senão, o texto como veio */
  @CampoTexto('a cidade', { maximo: 120, semMarcacao: true })
  cidade?: string | null;

  @CampoTexto('o bairro', { maximo: 120, semMarcacao: true })
  bairro?: string | null;

  @CampoTexto('a jornada', { maximo: 120, semMarcacao: true })
  jornada?: string | null;

  @CampoSalario('o salário mínimo')
  salario_min?: number | null;

  @CampoSalario('o salário máximo')
  salario_max?: number | null;

  @CampoLista('o período do salário', PERIODOS_DO_SALARIO, podeFaltar)
  salario_periodo?: string;

  @CampoBooleano('o salário a combinar')
  salario_combinar?: boolean;

  @CampoNumero('as posições', { minimo: 1, maximo: 1000, casas: 0, ...podeFaltar })
  posicoes?: number;

  @CampoTexto('a empresa', { maximo: 120, semMarcacao: true })
  empresa?: string | null;

  @CampoEmail({ opcional: true })
  contato_email?: string | null;

  @CampoTelefone({ opcional: true })
  contato_whatsapp?: string | null;

  /** Candidatura no site de fora: só https (L2-8) */
  @CampoUrl('o link externo', { soHttps: true })
  link_externo?: string | null;

  @CampoData('a data de expiração')
  expira_em?: string | null;

  @CampoBooleano('o publicado')
  publicado?: boolean;

  @CampoBooleano('a aberta')
  aberta?: boolean;
}

export class NovaVagaDto extends CamposDaVaga {
  @CampoTexto('o título da vaga', { maximo: 140, minimo: 4, obrigatorio: true, semMarcacao: true })
  titulo!: string;
}

export class AlteracaoDaVagaDto extends CamposDaVaga {
  @CampoTexto('o título da vaga', { maximo: 140, minimo: 4, semMarcacao: true, ...podeFaltar })
  titulo?: string;
}

export class StatusDaCandidaturaDto {
  @CampoLista('a situação', STATUS_DA_CANDIDATURA, obrigatorio)
  status!: string;
}

/** GET /api/public/vagas: o tipo e a modalidade fora da lista são ignorados, como no antigo (S:3433) */
export class FiltroDasVagasDto {
  @CampoTexto('a cidade', { maximo: 120 })
  cidade?: string | null;

  @CampoTexto('o tipo', { maximo: 20 })
  tipo?: string | null;

  @CampoTexto('a modalidade', { maximo: 20 })
  modalidade?: string | null;

  @CampoTexto('a busca', { maximo: 80 })
  q?: string | null;
}

/** POST /api/public/vagas/:slug/candidatar */
export class CandidaturaDto {
  @CampoNome('o seu nome')
  nome!: string;

  @CampoEmail()
  email!: string;

  @CampoTelefone()
  telefone!: string;

  @CampoTexto('o CREFITO', { maximo: 30, semMarcacao: true })
  crefito?: string | null;

  @CampoTexto('a cidade', { maximo: 120, semMarcacao: true })
  cidade?: string | null;

  /** O link que o candidato diz ser o perfil dele: http ou https (L2-8) */
  @CampoUrl('o link do perfil')
  perfil_url?: string | null;

  @CampoTexto('a mensagem', { maximo: 2000, variasLinhas: true })
  mensagem?: string | null;

  @CampoToken({ opcional: true })
  captcha?: string;
}
