import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CampoNome, digitosDoTelefone } from '../../infra/campos/campos.js';
import { semControle } from '../../infra/campos/valores.js';

// As entradas da clínica (docs/desenho.md, 4, P2, rotas 2 e 29). No PUT da
// clínica, o campo ausente ou null não muda nada e o "" limpa (R20: o
// COALESCE antigo não deixava limpar).

type Valor = { value: unknown };

const aparar = ({ value }: Valor) => (typeof value === 'string' ? value.trim() : value);

/** Texto do cadastro: "" limpa (passa sem regra); o resto, com o teto e sem caractere de controle. */
function TextoQueLimpa(
  rotulo: string,
  maximo: number,
  opcoes: { semMarcacao?: boolean; variasLinhas?: boolean } = {},
): PropertyDecorator {
  return applyDecorators(
    Transform(aparar),
    IsOptional(),
    ValidateIf((_objeto, valor) => valor !== ''),
    IsString({ message: `${rotulo} deve ser um texto.` }),
    MaxLength(maximo, { message: `${rotulo} pode ter até ${maximo} caracteres.` }),
    ValidateBy({
      name: 'semControle',
      validator: {
        validate: (valor: unknown) => typeof valor !== 'string' || semControle(valor, opcoes.variasLinhas ?? false),
        defaultMessage: () => `${rotulo} tem um caractere que não vale.`,
      },
    }),
    ...(opcoes.semMarcacao ? [Matches(/^[^<>]*$/, { message: `${rotulo} não pode ter os caracteres < e >.` })] : []),
  );
}

/** O perfil público da clínica: só as 6 chaves (o resto sai do corpo); "" ou null tira a chave */
export class PerfilDaClinicaDto {
  @Transform(aparar)
  @IsOptional()
  @IsString({ message: 'O título deve ser um texto.' })
  @MaxLength(120, { message: 'O título pode ter até 120 caracteres.' })
  titulo?: string | null;

  @Transform(aparar)
  @IsOptional()
  @IsString({ message: 'A apresentação deve ser um texto.' })
  @MaxLength(2000, { message: 'A apresentação pode ter até 2.000 caracteres.' })
  bio?: string | null;

  @Transform(aparar)
  @IsOptional()
  @IsString({ message: 'As especialidades devem ser um texto.' })
  @MaxLength(500, { message: 'As especialidades podem ter até 500 caracteres.' })
  especialidades?: string | null;

  @Transform(aparar)
  @IsOptional()
  @IsString({ message: 'A faixa de preço deve ser um texto.' })
  @MaxLength(60, { message: 'A faixa de preço pode ter até 60 caracteres.' })
  faixa_preco?: string | null;

  @IsOptional()
  @IsBoolean({ message: 'Visível deve ser sim ou não (true ou false).' })
  visivel?: boolean | null;

  @IsOptional()
  @IsBoolean({ message: 'Agenda online deve ser sim ou não (true ou false).' })
  agenda_online?: boolean | null;
}

export const CHAVES_DO_PERFIL = ['titulo', 'bio', 'especialidades', 'faixa_preco', 'visivel', 'agenda_online'] as const;

/** PUT /api/clinica */
export class AlterarClinicaDto {
  @ValidateIf((_objeto, valor) => valor !== undefined && valor !== null)
  @CampoNome('o nome da clínica')
  nome?: string | null;

  /** Com ou sem máscara: guarda os 14 dígitos */
  @Transform(({ value }: Valor) => {
    if (typeof value !== 'string') return value;
    const aparado = value.trim();
    return /^[\d.\-/\s]+$/.test(aparado) ? aparado.replace(/\D/g, '') : aparado;
  })
  @IsOptional()
  @ValidateIf((_objeto, valor) => valor !== '')
  @IsString({ message: 'CNPJ inválido: use os 14 dígitos.' })
  @Matches(/^\d{14}$/, { message: 'CNPJ inválido: use os 14 dígitos.' })
  cnpj?: string | null;

  @Transform(aparar)
  @IsOptional()
  @ValidateIf((_objeto, valor) => valor !== '')
  @IsString({ message: 'Telefone inválido.' })
  @MaxLength(30, { message: 'Telefone inválido.' })
  @ValidateBy({
    name: 'telefone',
    validator: {
      validate: (valor: unknown) =>
        typeof valor === 'string' &&
        /^[0-9 ()+.-]+$/.test(valor) &&
        digitosDoTelefone(valor).length >= 10 &&
        digitosDoTelefone(valor).length <= 13,
      defaultMessage: () => 'Telefone inválido: use DDD e número (10 a 13 dígitos).',
    },
  })
  telefone?: string | null;

  @Transform(({ value }: Valor) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsOptional()
  @ValidateIf((_objeto, valor) => valor !== '')
  @IsString({ message: 'E-mail inválido.' })
  @MaxLength(254, { message: 'E-mail longo demais.' })
  @IsEmail({}, { message: 'E-mail inválido.' })
  email?: string | null;

  @TextoQueLimpa('O endereço', 300)
  endereco?: string | null;

  @TextoQueLimpa('O horário', 300, { variasLinhas: true })
  horario?: string | null;

  @TextoQueLimpa('O responsável técnico', 120, { semMarcacao: true })
  resp_tecnico?: string | null;

  @IsOptional()
  @IsObject({ message: 'O perfil deve ser um objeto.' })
  @ValidateNested()
  @Type(() => PerfilDaClinicaDto)
  perfil?: PerfilDaClinicaDto | null;
}

/** PUT /api/dominio */
export class DominioDto {
  @IsString({ message: 'Escreva o domínio.' })
  @MaxLength(300, { message: 'Domínio inválido. Use algo como clinicamovimente.com.br' })
  dominio!: string;
}

/** POST /api/clinica/logo: a imagem em base64 (o `mime` é ignorado: o tipo sai do conteúdo) */
export class LogoDto {
  @IsString({ message: 'Escolha a imagem.' })
  @MaxLength(8_000_000, { message: 'A imagem passa de 4 MB.' })
  dados!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  mime?: string;
}
