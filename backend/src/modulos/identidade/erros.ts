import { HttpStatus } from '@nestjs/common';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';

// As recusas da identidade (docs/desenho.md, 4, P1). O front mostra o `erro`
// e decide pelo `codigo`.

export function emailEmUso(): ErroDeNegocio {
  return new ErroDeNegocio(
    'EMAIL_EM_USO',
    'Já existe uma conta com este e-mail. Entre com ela, ou use "Esqueci a senha".',
    HttpStatus.CONFLICT,
    'email',
  );
}

/** A mesma resposta para o e-mail que não existe e para a senha errada */
export function credenciaisInvalidas(): ErroDeNegocio {
  return new ErroDeNegocio('CREDENCIAIS_INVALIDAS', 'E-mail ou senha inválidos.', HttpStatus.UNAUTHORIZED);
}

export function contaBloqueada(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CONTA_BLOQUEADA',
    'Esta conta está bloqueada. Fale com o suporte do PerFisio.',
    HttpStatus.FORBIDDEN,
  );
}

export function semClinica(): ErroDeNegocio {
  return new ErroDeNegocio(
    'SEM_CLINICA',
    'Sua conta não está em nenhuma clínica ativa. Fale com a clínica em que você atende.',
    HttpStatus.FORBIDDEN,
  );
}

export function fichaExcluida(): ErroDeNegocio {
  return new ErroDeNegocio('FICHA_EXCLUIDA', 'Seu acesso foi desativado. Fale com a clínica.', HttpStatus.FORBIDDEN);
}

/** O superadmin entra só pela senha (R14) */
export function useASenha(): ErroDeNegocio {
  return new ErroDeNegocio(
    'USE_A_SENHA',
    'Esta conta entra só com e-mail e senha, não com o Google.',
    HttpStatus.FORBIDDEN,
  );
}

export function captchaInvalido(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CAPTCHA_INVALIDO',
    'Não conseguimos confirmar que você não é um robô. Tente de novo.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    'captcha',
  );
}

export function linkExpirado(): ErroDeNegocio {
  return new ErroDeNegocio(
    'LINK_EXPIRADO',
    'Este link não vale mais: ele expirou ou já foi usado. Peça um novo.',
    HttpStatus.GONE,
  );
}

export function senhaAtualIncorreta(): ErroDeNegocio {
  return new ErroDeNegocio(
    'SENHA_ATUAL_INCORRETA',
    'A senha atual não confere.',
    HttpStatus.UNAUTHORIZED,
    'senha_atual',
  );
}

export function senhaAtualObrigatoria(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CAMPO_OBRIGATORIO',
    'Informe a senha atual.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    'senha_atual',
  );
}

export function contaSoGoogle(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CONTA_SO_GOOGLE',
    'Esta conta entra com o Google: use o botão "Entrar com Google".',
    HttpStatus.BAD_REQUEST,
  );
}

export function clinicaInativa(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CLINICA_INATIVA',
    'A clínica está desativada ou excluída: não dá para entrar nela.',
    HttpStatus.CONFLICT,
  );
}

export function naoEncontrado(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Não encontrado.', HttpStatus.NOT_FOUND);
}
