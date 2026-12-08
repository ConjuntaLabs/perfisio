import { HttpStatus } from '@nestjs/common';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';

// As recusas da assinatura e do webhook (docs/desenho.md, 4, P5). O front
// mostra o `erro` (app/assinatura.html) e decide pelo `codigo`.

/** A Stripe sem chave (fora de produção): as rotas de pagamento respondem 503, como o antigo */
export function integracaoDesligada(): ErroDeNegocio {
  return new ErroDeNegocio(
    'INTEGRACAO_DESLIGADA',
    'Pagamento ainda não está configurado no servidor.',
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/** O webhook sem o segredo (fora de produção): não há caminho sem assinatura (R3) */
export function webhookDesligado(): ErroDeNegocio {
  return new ErroDeNegocio(
    'INTEGRACAO_DESLIGADA',
    'O webhook da Stripe não está configurado no servidor.',
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/** Sem Stripe-Signature, com HMAC que não confere ou com o carimbo fora da janela (R3) */
export function assinaturaInvalida(): ErroDeNegocio {
  return new ErroDeNegocio('ASSINATURA_INVALIDA', 'Assinatura do webhook inválida.', HttpStatus.BAD_REQUEST);
}

/** O corpo assinado não é um evento da Stripe */
export function eventoInvalido(): ErroDeNegocio {
  return new ErroDeNegocio('EVENTO_INVALIDO', 'O corpo não é um evento da Stripe.', HttpStatus.BAD_REQUEST);
}

export function jaAssina(): ErroDeNegocio {
  return new ErroDeNegocio(
    'JA_ASSINA',
    'Esta clínica já tem assinatura: use "Gerenciar assinatura".',
    HttpStatus.BAD_REQUEST,
  );
}

export function semAssinatura(addOn = false): ErroDeNegocio {
  return new ErroDeNegocio(
    'SEM_ASSINATURA',
    addOn ? 'Assine o PerFisio antes de contratar o add-on.' : 'Esta clínica ainda não tem assinatura.',
    HttpStatus.BAD_REQUEST,
  );
}

export function semItemDeLicencas(): ErroDeNegocio {
  return new ErroDeNegocio('SEM_ITEM_DE_LICENCAS', 'Assinatura sem item de licenças.', HttpStatus.BAD_REQUEST);
}

/** A assinatura gravada na clínica não é do cliente dela (uma divergência que o suporte confere) */
export function assinaturaDivergente(): ErroDeNegocio {
  return new ErroDeNegocio(
    'ASSINATURA_DIVERGENTE',
    'A assinatura na Stripe não confere com a desta clínica. Fale com o suporte do PerFisio.',
    HttpStatus.CONFLICT,
  );
}

/** A Stripe recusou ou não respondeu: a mensagem interna dela fica no log */
export function stripeFalhou(
  frase = 'A Stripe não respondeu como esperado. Tente de novo em instantes.',
): ErroDeNegocio {
  return new ErroDeNegocio('STRIPE_FALHOU', frase, HttpStatus.BAD_GATEWAY);
}
