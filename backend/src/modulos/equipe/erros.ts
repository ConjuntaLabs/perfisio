import { HttpStatus } from '@nestjs/common';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';

// As recusas da equipe (docs/desenho.md, 4, P2). O front mostra o `erro` e
// decide pelo `codigo`.

/** A ficha, a foto ou o convite que não existe, é de outra clínica ou está fora do alcance do papel */
export function naoEncontrado(oQue = 'Profissional não encontrado.'): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', oQue, HttpStatus.NOT_FOUND);
}

/** O e-mail já tem conta no PerFisio: a clínica traz a pessoa pelo convite, não cria outra conta (R4) */
export function emailJaTemConta(): ErroDeNegocio {
  return new ErroDeNegocio(
    'EMAIL_EM_USO',
    'Já existe uma conta no PerFisio com este e-mail. Para trazer essa pessoa à equipe, use "Convidar profissional".',
    HttpStatus.CONFLICT,
    'email',
  );
}

export function fichaJaTemLogin(): ErroDeNegocio {
  return new ErroDeNegocio(
    'FICHA_JA_TEM_LOGIN',
    'Este profissional já tem um acesso vinculado.',
    HttpStatus.CONFLICT,
    'fisio_id',
  );
}

export function fichaInvalida(): ErroDeNegocio {
  return new ErroDeNegocio(
    'REFERENCIA_INVALIDA',
    'Profissional não encontrado nesta clínica.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    'fisio_id',
  );
}

/** A conta que já entrou, que outra clínica criou ou que é de um gestor: só o dono muda o e-mail e a senha (R4) */
export function contaProtegida(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CONTA_PROTEGIDA',
    'Esta conta já está em uso: só a própria pessoa troca o e-mail e a senha (em "Esqueci a senha", se precisar).',
    HttpStatus.FORBIDDEN,
  );
}

/** Quem atende em outra clínica tem um login só, cuidado por ele mesmo (S:1531, S:1559) */
export function atendeEmOutraClinica(acao: 'mudar' | 'remover'): ErroDeNegocio {
  return new ErroDeNegocio(
    'ATENDE_EM_OUTRA_CLINICA',
    acao === 'mudar'
      ? 'Este profissional já tem login próprio no PerFisio: ele usa o mesmo acesso em todas as clínicas.'
      : 'Este profissional também atende em outra clínica com este login. Para desligá-lo daqui, exclua-o da equipe: o acesso às outras clínicas continua.',
    HttpStatus.BAD_REQUEST,
  );
}

export function proprioAcesso(): ErroDeNegocio {
  return new ErroDeNegocio('PROPRIO_ACESSO', 'Você não pode remover o seu próprio acesso.', HttpStatus.BAD_REQUEST);
}

export function acessoDeGestor(): ErroDeNegocio {
  return new ErroDeNegocio(
    'ACESSO_DE_GESTOR',
    'Este acesso é de um gestor: ele não é removido por aqui.',
    HttpStatus.BAD_REQUEST,
  );
}

export function propriaFicha(): ErroDeNegocio {
  return new ErroDeNegocio('PROPRIA_FICHA', 'Você não pode excluir a sua própria ficha.', HttpStatus.CONFLICT);
}

export function slugInvalido(frase: string): ErroDeNegocio {
  return new ErroDeNegocio('SLUG_INVALIDO', frase, HttpStatus.BAD_REQUEST, 'slug');
}

export function slugEmUso(): ErroDeNegocio {
  return new ErroDeNegocio('SLUG_EM_USO', 'Este endereço já está em uso.', HttpStatus.CONFLICT, 'slug');
}

export function cidadeForaDaLista(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CIDADE_INVALIDA',
    'Escolha o estado e a cidade na lista.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    'cidade',
  );
}

export function jaNaEquipe(): ErroDeNegocio {
  return new ErroDeNegocio(
    'JA_NA_EQUIPE',
    'Este profissional já faz parte da sua equipe.',
    HttpStatus.CONFLICT,
    'email',
  );
}

export function convitePendente(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CONVITE_PENDENTE',
    'Já existe um convite esperando a resposta deste e-mail.',
    HttpStatus.CONFLICT,
    'email',
  );
}
