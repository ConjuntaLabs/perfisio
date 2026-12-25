import { createHmac } from 'node:crypto';
import {
  assinarComoAStripe,
  conferirAssinaturaDoWebhook,
  lerCabecalho,
  TOLERANCIA_DO_WEBHOOK_S,
} from './assinatura-do-webhook.js';

const SEGREDO = 'whsec_exemplo_de_teste';
const AGORA = new Date('2026-12-08T12:00:00Z');
const T = Math.floor(AGORA.getTime() / 1000);
const CORPO = Buffer.from('{"id":"evt_1","type":"invoice.paid"}', 'utf8');

/** O HMAC como a documentação da Stripe descreve, montado à parte (não pela função testada) */
function hmacDaStripe(corpo: Buffer, t: number, segredo = SEGREDO): string {
  return createHmac('sha256', segredo)
    .update(`${t}.${corpo.toString('utf8')}`)
    .digest('hex');
}

describe('a assinatura do webhook da Stripe', () => {
  it('confere o cabeçalho que a Stripe monta (t e v1 sobre "<t>.<corpo cru>")', () => {
    const cabecalho = `t=${T},v1=${hmacDaStripe(CORPO, T)}`;
    expect(conferirAssinaturaDoWebhook(CORPO, cabecalho, SEGREDO, AGORA)).toBe(true);
    expect(assinarComoAStripe(CORPO, SEGREDO, AGORA)).toBe(cabecalho);
  });

  it('com vários v1 (o segredo em rotação na Stripe), basta um que confira; o v0 não conta', () => {
    const certo = hmacDaStripe(CORPO, T);
    const errado = hmacDaStripe(CORPO, T, 'whsec_outro');
    expect(conferirAssinaturaDoWebhook(CORPO, `t=${T},v1=${errado},v1=${certo}`, SEGREDO, AGORA)).toBe(true);
    expect(conferirAssinaturaDoWebhook(CORPO, `t=${T},v0=${certo}`, SEGREDO, AGORA)).toBe(false);
  });

  it('o corpo reescrito (o mesmo JSON com outro espaçamento) já não confere: o HMAC é dos bytes', () => {
    const cabecalho = assinarComoAStripe(CORPO, SEGREDO, AGORA);
    const reescrito = Buffer.from(JSON.stringify(JSON.parse(CORPO.toString('utf8')), null, 1), 'utf8');
    expect(conferirAssinaturaDoWebhook(reescrito, cabecalho, SEGREDO, AGORA)).toBe(false);
  });

  it('sem cabeçalho, sem segredo, com o segredo errado ou torto: não confere', () => {
    const cabecalho = assinarComoAStripe(CORPO, SEGREDO, AGORA);
    expect(conferirAssinaturaDoWebhook(CORPO, undefined, SEGREDO, AGORA)).toBe(false);
    expect(conferirAssinaturaDoWebhook(CORPO, cabecalho, '', AGORA)).toBe(false);
    expect(conferirAssinaturaDoWebhook(CORPO, cabecalho, 'whsec_outro', AGORA)).toBe(false);
    for (const torto of ['', 't=,v1=', `t=${T}`, `v1=${hmacDaStripe(CORPO, T)}`, `t=1.5,v1=${'a'.repeat(64)}`]) {
      expect(conferirAssinaturaDoWebhook(CORPO, torto, SEGREDO, AGORA), torto).toBe(false);
    }
  });

  it('a janela de repetição: assinado há mais de 5 minutos, não; dentro dela, sim (o relógio da Stripe adiantado passa)', () => {
    const velho = assinarComoAStripe(CORPO, SEGREDO, new Date(AGORA.getTime() - (TOLERANCIA_DO_WEBHOOK_S + 1) * 1000));
    const noLimite = assinarComoAStripe(CORPO, SEGREDO, new Date(AGORA.getTime() - TOLERANCIA_DO_WEBHOOK_S * 1000));
    const adiantado = assinarComoAStripe(CORPO, SEGREDO, new Date(AGORA.getTime() + 60_000));
    expect(conferirAssinaturaDoWebhook(CORPO, velho, SEGREDO, AGORA)).toBe(false);
    expect(conferirAssinaturaDoWebhook(CORPO, noLimite, SEGREDO, AGORA)).toBe(true);
    expect(conferirAssinaturaDoWebhook(CORPO, adiantado, SEGREDO, AGORA)).toBe(true);
  });

  it('lê o cabeçalho com espaços e partes desconhecidas; recusa o gigante', () => {
    const v1 = 'b'.repeat(64);
    expect(lerCabecalho(` t=${T} , v1=${v1} ,scheme=x`)).toEqual({ t: T, v1: [v1] });
    expect(lerCabecalho(`t=${T},v1=${'z'.repeat(64)}`)).toBeNull();
    expect(lerCabecalho(`t=${T},v1=${v1},${'x'.repeat(5000)}`)).toBeNull();
  });
});
