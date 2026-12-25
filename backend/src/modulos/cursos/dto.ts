import { applyDecorators } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDefined, IsOptional, ValidateIf, ValidateNested } from 'class-validator';
import { CampoEmail, CampoNome, CampoTelefone, CampoToken } from '../../infra/campos/campos.js';
import {
  CampoBooleano,
  CampoCor,
  CampoData,
  CampoHora,
  CampoIcone,
  CampoId,
  CampoLista,
  CampoNumero,
  CampoTexto,
  CampoUrl,
} from '../../infra/campos/valores.js';

// As entradas dos cursos (docs/desenho.md, 4, P6, rotas 13–24), com as regras
// de campo de 0.2. O campo que o DTO não declara sai do corpo sem erro (0.1):
// a tela manda o `id` vazio do encontro novo e campos a mais.

const obrigatorio = { obrigatorio: true } as const;
const podeFaltar = { obrigatorioSePresente: true } as const;

export const MODALIDADES_DO_CURSO = ['online', 'presencial'] as const;
export const STATUS_DA_INSCRICAO = ['pendente', 'confirmada', 'cancelada'] as const;
/** O teto de encontros por curso (docs/desenho.md, 2.3) */
export const ENCONTROS_POR_CURSO = 60;

/** Um encontro, como a tela manda (S:3029): o `id` do que continua, a data, o horário */
export class EncontroDto {
  @CampoId('o encontro')
  id?: string | null;

  @CampoTexto('o título do encontro', { maximo: 120, semMarcacao: true })
  titulo?: string | null;

  @CampoData('a data do encontro', obrigatorio)
  data!: string;

  @CampoHora('o início')
  inicio?: string | null;

  @CampoHora('o fim')
  fim?: string | null;
}

class CamposDoCurso {
  @CampoTexto('o resumo', { maximo: 300, variasLinhas: true })
  resumo?: string | null;

  @CampoTexto('a descrição', { maximo: 10000, variasLinhas: true })
  descricao?: string | null;

  @CampoTexto('o público', { maximo: 300, variasLinhas: true })
  publico?: string | null;

  @CampoTexto('a carga horária', { maximo: 60, semMarcacao: true })
  carga_horaria?: string | null;

  @CampoLista('a modalidade', MODALIDADES_DO_CURSO, podeFaltar)
  modalidade?: string;

  @CampoTexto('o local', { maximo: 200, semMarcacao: true })
  local?: string | null;

  /** "Cidade/UF" do IBGE quando a pessoa escolheu da lista; senão, o texto como veio (S:3065) */
  @CampoTexto('a cidade', { maximo: 120, semMarcacao: true })
  cidade?: string | null;

  /** O link da aula online: só https (L2-8); vai para curso_links, longe do público (L2-3) */
  @CampoUrl('o link da aula online', { soHttps: true })
  link_online?: string | null;

  @CampoNumero('o preço', { minimo: 0, maximo: 9_999_999.99, casas: 2, ...podeFaltar })
  preco?: number;

  /** 0 = sem limite */
  @CampoNumero('as vagas', { minimo: 0, maximo: 100_000, casas: 0, ...podeFaltar })
  vagas?: number;

  @CampoCor()
  cor?: string;

  @CampoIcone()
  icone?: string;

  @CampoBooleano('o publicado')
  publicado?: boolean;

  @CampoBooleano('as inscrições abertas')
  inscricoes_abertas?: boolean;

  /** O instrutor: uma ficha desta clínica (FK composta, L2-12) */
  @CampoId('o professor')
  fisio_id?: string | null;

  /** A lista inteira: substitui a anterior, mantendo as presenças dos que continuam */
  @IsOptional()
  @IsArray({ message: 'Os encontros precisam ser uma lista.' })
  @ArrayMaxSize(ENCONTROS_POR_CURSO, { message: `O curso pode ter até ${ENCONTROS_POR_CURSO} encontros.` })
  @ValidateNested({ each: true })
  @Type(() => EncontroDto)
  encontros?: EncontroDto[] | null;
}

export class NovoCursoDto extends CamposDoCurso {
  @CampoTexto('o título do curso', { maximo: 140, minimo: 4, obrigatorio: true, semMarcacao: true })
  titulo!: string;
}

export class AlteracaoDoCursoDto extends CamposDoCurso {
  @CampoTexto('o título do curso', { maximo: 140, minimo: 4, semMarcacao: true, ...podeFaltar })
  titulo?: string;
}

export class StatusDaInscricaoDto {
  @CampoLista('o status', STATUS_DA_INSCRICAO, obrigatorio)
  status!: string;
}

/** `presente`: true, false ou null (a chamada desfeita) */
function SimNaoOuNulo(rotulo: string): PropertyDecorator {
  return applyDecorators(
    IsDefined({ message: `Informe ${rotulo} (true, false ou null).` }),
    ValidateIf((_objeto, valor) => valor !== null),
    IsBoolean({ message: `${rotulo} deve ser true, false ou null.` }),
  );
}

export class MarcacaoDaChamadaDto {
  @CampoId('a inscrição', obrigatorio)
  inscricao_id!: string;

  @SimNaoOuNulo('a presença')
  presente!: boolean | null;
}

export class ChamadaDto {
  @IsArray({ message: 'As presenças precisam ser uma lista.' })
  @ArrayMaxSize(5000, { message: 'A chamada pode ter até 5.000 alunos.' })
  @ValidateNested({ each: true })
  @Type(() => MarcacaoDaChamadaDto)
  presencas!: MarcacaoDaChamadaDto[];
}

/** GET /api/public/cursos: `q` até 80 caracteres (o `%` e o `_` são escapados, L2-19) */
export class FiltroDosCursosDto {
  @CampoTexto('a cidade', { maximo: 120 })
  cidade?: string | null;

  @CampoLista('a modalidade', MODALIDADES_DO_CURSO)
  modalidade?: string | null;

  @CampoTexto('a busca', { maximo: 80 })
  q?: string | null;
}

/** POST /api/public/cursos/:slug/inscrever */
export class InscricaoDto {
  @CampoNome('o seu nome')
  nome!: string;

  @CampoEmail()
  email!: string;

  @CampoTelefone()
  telefone!: string;

  @CampoTexto('o CREFITO', { maximo: 30, semMarcacao: true })
  crefito?: string | null;

  @CampoTexto('a observação', { maximo: 500, variasLinhas: true })
  obs?: string | null;

  @CampoToken({ opcional: true })
  captcha?: string;
}

/** POST /api/public/inscricao/:codigo/presenca: `vai` true, false ou null (desfaz a resposta) */
export class PresencaDoAlunoDto {
  @CampoId('o encontro', obrigatorio)
  encontro_id!: string;

  @SimNaoOuNulo('o vai')
  vai!: boolean | null;

  @CampoToken({ opcional: true })
  captcha?: string;
}
