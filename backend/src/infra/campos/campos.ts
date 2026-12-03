import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateBy } from 'class-validator';

// As regras de campo do contrato (docs/desenho.md, 0.2), para os DTOs de
// todas as partes usarem os mesmos nomes e as mesmas frases.

type Valor = { value: unknown };

/** Texto com trim; num campo opcional, "" vira null (como o CRUD antigo, S:3759). */
function aparar(opcional: boolean) {
  return ({ value }: Valor) => {
    if (typeof value !== 'string') return value;
    const aparado = value.trim();
    return opcional && aparado === '' ? null : aparado;
  };
}

// Sem < e > (a primeira barreira contra o XSS que chega por formulário, R5)
// e sem caractere de controle
const SEM_MARCACAO = /^[^<>\p{Cc}]*$/u;

function maiuscula(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/**
 * Regra `nome`: texto com trim, de 2 a 120 caracteres, sem `<`, `>` e sem
 * caractere de controle. `rotulo` completa as frases ("o seu nome", "o nome
 * da clínica").
 */
export function CampoNome(rotulo: string, opcoes: { opcional?: boolean } = {}): PropertyDecorator {
  const opcional = opcoes.opcional ?? false;
  return applyDecorators(
    Transform(aparar(opcional)),
    ...(opcional ? [IsOptional()] : []),
    IsString({ message: `Informe ${rotulo}.` }),
    MinLength(2, { message: `${maiuscula(rotulo)} precisa de pelo menos 2 caracteres.` }),
    MaxLength(120, { message: `${maiuscula(rotulo)} pode ter até 120 caracteres.` }),
    Matches(SEM_MARCACAO, { message: `${maiuscula(rotulo)} não pode ter os caracteres < e >.` }),
  );
}

/** Regra `email`: trim e minúsculas, formato de e-mail, até 254 caracteres. */
export function CampoEmail(opcoes: { opcional?: boolean } = {}): PropertyDecorator {
  const opcional = opcoes.opcional ?? false;
  return applyDecorators(
    Transform(({ value }: Valor) => {
      const aparado = aparar(opcional)({ value });
      return typeof aparado === 'string' ? aparado.toLowerCase() : aparado;
    }),
    ...(opcional ? [IsOptional()] : []),
    IsString({ message: 'Informe o e-mail.' }),
    MaxLength(254, { message: 'E-mail longo demais.' }),
    IsEmail({}, { message: 'E-mail inválido.' }),
  );
}

/** Só os dígitos de um telefone */
export function digitosDoTelefone(telefone: string): string {
  return telefone.replace(/\D/g, '');
}

/**
 * Regra `telefone`: dígitos, espaço e `()+-.`, com 10 a 13 dígitos. Guarda
 * como veio (o banco tem a coluna gerada `telefone_digitos`).
 */
export function CampoTelefone(opcoes: { opcional?: boolean } = {}): PropertyDecorator {
  const opcional = opcoes.opcional ?? false;
  return applyDecorators(
    Transform(aparar(opcional)),
    ...(opcional ? [IsOptional()] : []),
    IsString({ message: 'Informe o telefone.' }),
    MaxLength(30, { message: 'Telefone inválido.' }),
    ValidateBy({
      name: 'telefone',
      validator: {
        validate: (valor: unknown) =>
          typeof valor === 'string' &&
          /^[0-9 ()+.-]+$/.test(valor) &&
          digitosDoTelefone(valor).length >= 10 &&
          digitosDoTelefone(valor).length <= 13,
        defaultMessage: () => 'Telefone inválido: use DDD e número (10 a 13 dígitos).',
      },
    }),
  );
}

/**
 * Uma senha que chega para conferir ou gravar. A política (tamanho, só
 * números) é do serviço (SENHA_FRACA), que dá a mesma resposta em toda rota;
 * aqui, só o tipo e um teto, para o argon2 não receber um texto gigante.
 */
export function CampoSenha(rotulo = 'a senha', opcoes: { opcional?: boolean } = {}): PropertyDecorator {
  return applyDecorators(
    ...(opcoes.opcional ? [IsOptional()] : []),
    IsString({ message: `Informe ${rotulo}.` }),
    MaxLength(1024, { message: 'A senha pode ter no máximo 128 caracteres.' }),
  );
}

/** Um token opaco que chega no corpo (link de e-mail, captcha, ID token do Google). */
export function CampoToken(opcoes: { opcional?: boolean; maximo?: number } = {}): PropertyDecorator {
  return applyDecorators(
    ...(opcoes.opcional ? [IsOptional()] : []),
    IsString({ message: 'Token ausente.' }),
    MaxLength(opcoes.maximo ?? 4096, { message: 'Token inválido.' }),
  );
}
