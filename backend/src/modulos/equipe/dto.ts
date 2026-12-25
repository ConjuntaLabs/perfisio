import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateIf } from 'class-validator';
import { CampoEmail, CampoNome, CampoSenha, CampoTelefone } from '../../infra/campos/campos.js';
import { CampoBooleano, CampoCor, CampoNumero, CampoTexto } from '../../infra/campos/valores.js';
import type { Papel } from '../../infra/contexto/contexto.js';
import { minusculo } from '../../infra/ids/ids.js';

// As entradas da P2 (docs/desenho.md, 4, P2). O campo que o DTO não declara
// sai do corpo sem erro (0.1): o `preco: null` da equipe (app/equipe.html)
// some aqui, e a saída o calcula do valor da consulta.

type Valor = { value: unknown };

/** Os papéis que a clínica dá: uma lista fechada; `superadmin` ou outro texto dá 422 (R4) */
export const PERFIS: readonly Papel[] = ['gestor', 'recepcao', 'fisio'];

/**
 * Só o usuário do Instagram: a tela deixa a pessoa colar "@perfil" ou o
 * endereço inteiro; aqui sobra o usuário (a CHECK do banco recusa o resto).
 */
function CampoInstagram(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: Valor) => {
      if (typeof value !== 'string') return value;
      const usuario = value
        .trim()
        .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
        .replace(/[/?#].*$/, '')
        .replace(/^@/, '');
      return usuario === '' ? null : usuario;
    }),
    IsOptional(),
    IsString({ message: 'Instagram inválido.' }),
    Matches(/^[A-Za-z0-9._]{1,30}$/, { message: 'Instagram inválido: use só o usuário, sem @ nem endereço.' }),
  );
}

/** As colunas da ficha que a clínica edita (TABLES.fisios, S:3704), sem o nome; o admin (P5) usa as mesmas */
export class CamposDaFicha {
  @CampoTexto('o CREFITO', { maximo: 30, semMarcacao: true })
  crefito?: string | null;

  @CampoTexto('a especialidade', { maximo: 120, semMarcacao: true })
  esp?: string | null;

  @CampoCor()
  cor?: string;

  @CampoNumero('a comissão', { minimo: 0, maximo: 100, casas: 2, obrigatorioSePresente: true })
  comissao?: number;

  @CampoBooleano('ativo')
  ativo?: boolean;

  @CampoBooleano('o perfil público')
  publico?: boolean;

  @CampoTexto('as especialidades', { maximo: 500, semMarcacao: true })
  especialidades?: string | null;

  @CampoBooleano('o atendimento domiciliar')
  domiciliar?: boolean;

  @CampoTexto('o bairro', { maximo: 120, semMarcacao: true })
  bairro?: string | null;

  /** "Cidade/UF" (ou "Cidade - UF"); o serviço confere na lista do IBGE */
  @CampoTexto('a cidade', { maximo: 120, semMarcacao: true })
  cidade?: string | null;

  @CampoNumero('a latitude', { minimo: -90, maximo: 90, casas: 6 })
  lat?: number | null;

  @CampoNumero('a longitude', { minimo: -180, maximo: 180, casas: 6 })
  lng?: number | null;

  @CampoTexto('a bio', { maximo: 2000, variasLinhas: true })
  bio?: string | null;

  @CampoTelefone({ opcional: true })
  whatsapp?: string | null;

  @CampoTexto('os tratamentos', { maximo: 1000, variasLinhas: true })
  tratamentos?: string | null;

  @CampoTexto('as regiões', { maximo: 300, variasLinhas: true })
  regioes?: string | null;

  @CampoInstagram()
  instagram?: string | null;

  @CampoNumero('o valor da consulta', { minimo: 0, maximo: 9_999_999.99, casas: 2 })
  valor_consulta?: number | null;
}

/** As colunas que a ficha grava, na ordem do DTO */
export const COLUNAS_EDITAVEIS = [
  'nome',
  'crefito',
  'esp',
  'cor',
  'comissao',
  'ativo',
  'publico',
  'especialidades',
  'domiciliar',
  'bairro',
  'cidade',
  'lat',
  'lng',
  'bio',
  'whatsapp',
  'tratamentos',
  'regioes',
  'instagram',
  'valor_consulta',
] as const;
export type ColunaEditavel = (typeof COLUNAS_EDITAVEIS)[number];

/** PUT /api/fisios/:id: só muda o que veio; null (ou "") limpa o campo opcional */
export class AlterarFichaDto extends CamposDaFicha {
  @ValidateIf((_objeto, valor) => valor !== undefined)
  @CampoNome('o nome do profissional')
  nome?: string;
}

/** POST /api/fisios: a ficha e, com o e-mail, o acesso dela */
export class CriarFichaDto extends CamposDaFicha {
  @CampoNome('o nome do profissional')
  nome!: string;

  @CampoEmail({ opcional: true })
  email?: string | null;

  @CampoSenha('a senha', { opcional: true })
  senha?: string | null;
}

/** POST /api/fisios/:id/acesso */
export class AcessoDto {
  @CampoEmail()
  email!: string;

  @CampoSenha('a senha', { opcional: true })
  senha?: string | null;
}

/** POST /api/usuarios */
export class CriarUsuarioDto {
  @CampoNome('o nome')
  nome!: string;

  @CampoEmail()
  email!: string;

  @CampoSenha('a senha', { opcional: true })
  senha?: string | null;

  @IsIn(PERFIS, { message: 'Perfil inválido: use gestor, recepcao ou fisio.' })
  perfil!: Papel;

  @Transform(minusculo)
  @IsOptional()
  @IsUUID('all', { message: 'Profissional inválido.' })
  fisio_id?: string | null;
}

/** PUT /api/fisios/:id/slug */
export class SlugDto {
  @IsString({ message: 'Informe o endereço.' })
  @MaxLength(100, { message: 'Use de 3 a 40 caracteres' })
  slug!: string;
}

/** GET /api/fisios/slug-disponivel */
export class SlugDisponivelDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  slug?: string;

  @Transform(minusculo)
  @IsOptional()
  @IsUUID('all', { message: 'Profissional inválido.' })
  id?: string;
}

/** A imagem em base64, como a tela manda (o `mime` declarado é ignorado: o tipo sai do conteúdo) */
export class ImagemDto {
  @IsString({ message: 'Escolha a imagem.' })
  @MaxLength(8_000_000, { message: 'A imagem passa de 4 MB.' })
  dados!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  mime?: string;

  /** Só na galeria: o nome do arquivo */
  @Transform(({ value }: Valor) =>
    typeof value === 'string'
      ? value
          .replace(/[\p{Cc}<>"]/gu, '')
          .trim()
          .slice(-120) || null
      : value,
  )
  @IsOptional()
  @IsString()
  nome?: string | null;
}

/** POST /api/fisios/convites */
export class ConviteDto {
  @CampoEmail()
  email!: string;
}

/**
 * GET /api/fisios: os filtros de igualdade do CRUD antigo (S:3741), um por
 * coluna da ficha. Chegam como texto; o serviço confere o tipo de cada um.
 */
export class FiltrosDasFichasDto {
  @IsOptional() @IsString() @MaxLength(200) nome?: string;
  @IsOptional() @IsString() @MaxLength(200) crefito?: string;
  @IsOptional() @IsString() @MaxLength(200) esp?: string;
  @IsOptional() @IsString() @MaxLength(200) cor?: string;
  @IsOptional() @IsString() @MaxLength(200) comissao?: string;
  @IsOptional() @IsString() @MaxLength(200) ativo?: string;
  @IsOptional() @IsString() @MaxLength(200) publico?: string;
  @IsOptional() @IsString() @MaxLength(600) especialidades?: string;
  @IsOptional() @IsString() @MaxLength(200) domiciliar?: string;
  @IsOptional() @IsString() @MaxLength(200) bairro?: string;
  @IsOptional() @IsString() @MaxLength(200) cidade?: string;
  @IsOptional() @IsString() @MaxLength(200) lat?: string;
  @IsOptional() @IsString() @MaxLength(200) lng?: string;
  @IsOptional() @IsString() @MaxLength(2000) bio?: string;
  @IsOptional() @IsString() @MaxLength(200) whatsapp?: string;
  @IsOptional() @IsString() @MaxLength(1000) tratamentos?: string;
  @IsOptional() @IsString() @MaxLength(300) regioes?: string;
  @IsOptional() @IsString() @MaxLength(200) instagram?: string;
  @IsOptional() @IsString() @MaxLength(200) valor_consulta?: string;
}
