import { Global, Logger, Module } from '@nestjs/common';
import { CONFIG, type Config } from '../../config/config.js';

/**
 * Captcha das rotas públicas que criam coisa (cadastro, pedido de
 * avaliação, candidatura): o Turnstile, da Cloudflare. A página manda o
 * token do widget; a API confere com o segredo (TURNSTILE_SECRET).
 */
export abstract class Captcha {
  abstract verificar(token: string | undefined, ip: string | undefined): Promise<boolean>;
}

/** A conferência na Cloudflare de um token com um segredo (trocável nos testes). */
export type ConferenciaDoTurnstile = (segredo: string, token: string, ip: string | undefined) => Promise<boolean>;

export const conferirNaCloudflare: ConferenciaDoTurnstile = async (segredo, token, ip) => {
  const corpo = new URLSearchParams({ secret: segredo, response: token });
  if (ip) corpo.set('remoteip', ip);
  try {
    const resposta = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: corpo,
      signal: AbortSignal.timeout(5000),
    });
    const resultado = (await resposta.json()) as { success?: boolean };
    return resultado.success === true;
  } catch {
    // Cloudflare fora do ar: falha fechada. Quem é humano tenta de novo.
    return false;
  }
};

export class CaptchaTurnstile extends Captcha {
  constructor(
    private readonly segredo: string,
    private readonly conferir: ConferenciaDoTurnstile = conferirNaCloudflare,
  ) {
    super();
  }

  async verificar(token: string | undefined, ip: string | undefined): Promise<boolean> {
    // Sem token, nem pergunta à Cloudflare; token absurdo também não (o do widget tem até 2048 caracteres)
    if (!token || token.length > 2048) return false;
    return this.conferir(this.segredo, token, ip);
  }
}

/** Sem TURNSTILE_SECRET, fora de produção (a configuração recusa em produção). */
export class CaptchaDesligado extends Captcha {
  async verificar(): Promise<boolean> {
    return true;
  }
}

@Global()
@Module({
  providers: [
    {
      provide: Captcha,
      inject: [CONFIG],
      useFactory: (config: Config) => {
        if (config.TURNSTILE_SECRET) return new CaptchaTurnstile(config.TURNSTILE_SECRET);
        new Logger('Captcha').warn('Captcha desligado (TURNSTILE_SECRET vazio)');
        return new CaptchaDesligado();
      },
    },
  ],
  exports: [Captcha],
})
export class CaptchaModule {}
