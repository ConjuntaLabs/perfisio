import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { CampoEmail, CampoNome, CampoSenha, CampoTelefone, CampoToken } from '../../infra/campos/campos.js';
import { CampoTexto } from '../../infra/campos/valores.js';

// As entradas da P1 (docs/desenho.md, 4, P1). O campo que o DTO não declara
// sai do corpo sem erro (0.1): o front pode mandar a mais.

/** O e-mail do login, como digitado: aparado e em minúsculas, sem exigir o formato (o 401 é o mesmo) */
function EmailDoLogin(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)),
    IsString({ message: 'Informe o e-mail.' }),
    MaxLength(254, { message: 'E-mail longo demais.' }),
  );
}

/** O token do Turnstile (confere o serviço: 422 CAPTCHA_INVALIDO) */
function Captcha(): PropertyDecorator {
  return CampoToken({ opcional: true });
}

export class CadastroDto {
  @CampoNome('o nome da clínica')
  clinica!: string;

  @CampoNome('o seu nome')
  nome!: string;

  @CampoEmail()
  email!: string;

  @CampoSenha()
  senha!: string;

  @Captcha()
  captcha?: string;

  /** De quem veio (P6): o ?ref guardado no navegador, o slug de quem apresentou (assets/js/indicacao.js do `main`) */
  @CampoTexto('a indicação', { maximo: 60 })
  ref?: string | null;

  /** A ficha do diretório que esta clínica assume (P7): o código do claim (?claim=CLI-…, do `main`) */
  @CampoTexto('o código do claim', { maximo: 80 })
  claim?: string | null;
}

export class EntrarDto {
  @EmailDoLogin()
  email!: string;

  @CampoSenha()
  senha!: string;
}

export class GoogleDto {
  @CampoToken()
  credential!: string;

  /** O nome da clínica nova (o cadastro pelo Google); vazio = "Clínica de {nome}" */
  @CampoNome('o nome da clínica', { opcional: true })
  clinica?: string | null;

  /** De quem veio a clínica nova (P6): o ?ref guardado no navegador */
  @CampoTexto('a indicação', { maximo: 60 })
  ref?: string | null;

  /** A ficha do diretório que a clínica nova assume (P7): o código do claim */
  @CampoTexto('o código do claim', { maximo: 80 })
  claim?: string | null;
}

export class GoogleDaContaDto {
  @CampoToken()
  credential!: string;
}

export class VerificarEmailDto {
  @CampoToken({ maximo: 500 })
  token!: string;
}

export class EsqueciSenhaDto {
  @CampoEmail()
  email!: string;

  @Captcha()
  captcha?: string;
}

export class RedefinirSenhaDto {
  @CampoToken({ maximo: 500 })
  token!: string;

  @CampoSenha()
  senha!: string;
}

export class TrocarSenhaDto {
  /** Obrigatória quando a conta tem senha (a só-Google cria a primeira sem ela) */
  @CampoSenha('a senha atual', { opcional: true })
  senha_atual?: string;

  @CampoSenha('a nova senha')
  nova_senha!: string;
}

export class SairDto {
  /** true = encerra todas as sessões da conta, não só esta */
  @IsOptional()
  @IsBoolean({ message: 'Use true ou false.' })
  todas?: boolean;
}

export class RegistroDaContaDto {
  @CampoNome('o seu nome')
  nome!: string;

  @CampoEmail()
  email!: string;

  @CampoTelefone({ opcional: true })
  telefone?: string | null;

  @CampoSenha()
  senha!: string;

  @Captcha()
  captcha?: string;
}
