import { HttpStatus } from '@nestjs/common';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';

// As recusas do acesso (docs/desenho.md, 0.4 e 3.1). O front decide pelo
// código: o `sem_vinculo` fica em minúsculas porque assets/js/api.js o
// compara literalmente (volta à clínica de origem).

/** Sem o Bearer */
export function naoAutenticado(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_AUTENTICADO', 'Entre na sua conta para continuar.', HttpStatus.UNAUTHORIZED);
}

/** O Bearer não vale: desconhecido, de outro tipo, vencido, revogado, ou a conta saiu do ar */
export function sessaoEncerrada(): ErroDeNegocio {
  return new ErroDeNegocio('SESSAO_ENCERRADA', 'Sua sessão terminou. Entre de novo.', HttpStatus.UNAUTHORIZED);
}

export function semPermissao(): ErroDeNegocio {
  return new ErroDeNegocio('SEM_PERMISSAO', 'Você não tem permissão para isso.', HttpStatus.FORBIDDEN);
}

/** O X-Clinica aponta uma clínica onde a conta não tem vínculo (ou o superadmin numa rota de clínica) */
export function semVinculo(): ErroDeNegocio {
  return new ErroDeNegocio('sem_vinculo', 'Você não faz parte da equipe desta clínica.', HttpStatus.FORBIDDEN);
}

export function clinicaDesativada(): ErroDeNegocio {
  return new ErroDeNegocio(
    'CLINICA_DESATIVADA',
    'Clínica desativada. Fale com o suporte do PerFisio.',
    HttpStatus.FORBIDDEN,
  );
}

export function naImpersonacao(): ErroDeNegocio {
  return new ErroDeNegocio(
    'NAO_NA_IMPERSONACAO',
    'Vendo o sistema como a clínica, isso não pode ser feito. Volte ao painel do PerFisio.',
    HttpStatus.FORBIDDEN,
  );
}

export function emailNaoVerificado(): ErroDeNegocio {
  return new ErroDeNegocio(
    'EMAIL_NAO_VERIFICADO',
    'Confirme o seu e-mail para continuar. Enviamos um link para a sua caixa de entrada.',
    HttpStatus.FORBIDDEN,
  );
}

/** A rota de um add-on que a clínica não contratou (`sem_plano_cursos` fica em minúsculas: o front compara) */
export function semPlano(plano: 'social' | 'cursos'): ErroDeNegocio {
  return plano === 'cursos'
    ? new ErroDeNegocio(
        'sem_plano_cursos',
        'O módulo de cursos não está contratado. Contrate em Assinatura.',
        HttpStatus.FORBIDDEN,
      )
    : new ErroDeNegocio(
        'SEM_PLANO_SOCIAL',
        'O plano de redes sociais não está contratado. Contrate em Assinatura.',
        HttpStatus.FORBIDDEN,
      );
}
