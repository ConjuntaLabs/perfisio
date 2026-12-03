import { CaptchaDesligado, CaptchaTurnstile, type ConferenciaDoTurnstile } from './captcha.js';

describe('captcha (Turnstile)', () => {
  it('confere o token na Cloudflare com o segredo da configuração e o IP de quem chamou', async () => {
    const conferir = vi.fn<ConferenciaDoTurnstile>().mockResolvedValue(true);
    const captcha = new CaptchaTurnstile('segredo-do-widget', conferir);
    expect(await captcha.verificar('token-do-widget', '203.0.113.7')).toBe(true);
    expect(conferir).toHaveBeenCalledWith('segredo-do-widget', 'token-do-widget', '203.0.113.7');
  });

  it('o que a Cloudflare recusa não passa', async () => {
    const captcha = new CaptchaTurnstile('segredo', async () => false);
    expect(await captcha.verificar('token-ruim', undefined)).toBe(false);
  });

  it('sem token, ou com um token maior que o do widget, falha sem nem perguntar à Cloudflare', async () => {
    const conferir = vi.fn<ConferenciaDoTurnstile>().mockResolvedValue(true);
    const captcha = new CaptchaTurnstile('segredo', conferir);
    expect(await captcha.verificar(undefined, undefined)).toBe(false);
    expect(await captcha.verificar('', undefined)).toBe(false);
    expect(await captcha.verificar('x'.repeat(2049), undefined)).toBe(false);
    expect(conferir).not.toHaveBeenCalled();
  });

  it('desligado (sem segredo, fora de produção): passa tudo', async () => {
    expect(await new CaptchaDesligado().verificar()).toBe(true);
  });
});
