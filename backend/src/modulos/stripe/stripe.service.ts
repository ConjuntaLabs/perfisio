import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  ClienteStripe,
  ErroDaStripe,
  type AssinaturaStripe,
  type MudancaDeItem,
  type NovoCheckoutAvulso,
  type NovoCheckoutDeAssinatura,
  type NovoCliente,
  type SessaoDeCheckout,
} from './cliente-stripe.js';
import { integracaoDesligada, stripeFalhou } from './erros.js';
import type { TratadorDeEvento } from './eventos.js';
import { PLANOS, type ChaveDoPlano } from './planos.js';

/**
 * A Stripe para o resto da API (docs/desenho.md, 4, P5):
 *
 * - o registro dos tratadores do webhook (`aoEvento`): a P5 registra a
 *   assinatura; a P6, a loja, os cursos e a comissão da indicação. Vários tratadores por tipo rodam em
 *   ordem, na transação do evento;
 * - os preços pelo `lookup_key` (precoStripe, S:639), criados na primeira
 *   vez e guardados em memória;
 * - as chamadas à API, com a falha da Stripe traduzida (502 STRIPE_FALHOU, a
 *   mensagem dela só no log) e o 503 quando não há chave.
 */
@Injectable()
export class StripeService {
  private readonly tratadores = new Map<string, TratadorDeEvento[]>();
  private readonly precos = new Map<ChaveDoPlano, string>();

  constructor(
    private readonly cliente: ClienteStripe,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext('Stripe');
  }

  /** Há chave da Stripe (o `pagamento` de /api/billing e /api/public/planos) */
  ligada(): boolean {
    return this.cliente.ligado;
  }

  /** 503 INTEGRACAO_DESLIGADA sem a chave (só fora de produção: a configuração de produção a exige) */
  exigirLigada(): void {
    if (!this.cliente.ligado) throw integracaoDesligada();
  }

  /** Registra o tratador de um tipo de evento (no onModuleInit de quem trata) */
  aoEvento(tipo: string, tratador: TratadorDeEvento): void {
    const lista = this.tratadores.get(tipo) ?? [];
    lista.push(tratador);
    this.tratadores.set(tipo, lista);
  }

  tratadoresDe(tipo: string): readonly TratadorDeEvento[] {
    return this.tratadores.get(tipo) ?? [];
  }

  /** Os tipos com tratador (o que cadastrar no endpoint do webhook) */
  tiposTratados(): string[] {
    return [...this.tratadores.keys()].sort();
  }

  /** O id do Price do plano, achado pelo lookup_key ou criado (com Idempotency-Key) na primeira vez */
  async preco(chave: ChaveDoPlano): Promise<string> {
    const guardado = this.precos.get(chave);
    if (guardado) return guardado;
    const plano = PLANOS[chave];
    const preco = await this.naStripe('preco', async () => {
      const achado = await this.cliente.buscarPreco(plano.lookup);
      return (
        achado ??
        (await this.cliente.criarPreco({
          lookup: plano.lookup,
          nome: plano.nome,
          descricao: plano.descricao,
          centavos: plano.centavos,
        }))
      );
    });
    this.precos.set(chave, preco.id);
    return preco.id;
  }

  criarCliente(novo: NovoCliente): Promise<{ id: string }> {
    return this.naStripe('criar-cliente', () => this.cliente.criarCliente(novo));
  }

  criarCheckoutDeAssinatura(novo: NovoCheckoutDeAssinatura): Promise<{ id: string; url: string | null }> {
    return this.naStripe('checkout', () => this.cliente.criarCheckoutDeAssinatura(novo));
  }

  criarPortal(cliente: string, retorno: string): Promise<{ url: string }> {
    return this.naStripe(
      'portal',
      () => this.cliente.criarPortal(cliente, retorno),
      (erro) =>
        // O portal que nunca foi ativado no painel da Stripe (S:2384)
        /configuration/i.test(erro.message)
          ? 'Ative o Customer Portal no painel da Stripe (Settings → Billing → Customer portal).'
          : undefined,
    );
  }

  lerAssinatura(id: string): Promise<AssinaturaStripe | null> {
    return this.naStripe('ler-assinatura', () => this.cliente.lerAssinatura(id));
  }

  listarAssinaturas(cliente: string): Promise<AssinaturaStripe[]> {
    return this.naStripe('listar-assinaturas', () => this.cliente.listarAssinaturas(cliente));
  }

  alterarAssinatura(id: string, itens: MudancaDeItem[]): Promise<AssinaturaStripe> {
    return this.naStripe('alterar-assinatura', () => this.cliente.alterarAssinatura(id, itens));
  }

  cancelarAssinatura(id: string): Promise<AssinaturaStripe | null> {
    return this.naStripe('cancelar-assinatura', () => this.cliente.cancelarAssinatura(id));
  }

  /** O Checkout avulso da loja e dos cursos (P6) */
  criarCheckoutAvulso(novo: NovoCheckoutAvulso): Promise<{ id: string; url: string | null }> {
    return this.naStripe('checkout-avulso', () => this.cliente.criarCheckoutAvulso(novo));
  }

  /** A sessão do Checkout avulso (a rotina das inscrições pendentes confere se foi paga) */
  lerSessaoDeCheckout(id: string): Promise<SessaoDeCheckout | null> {
    return this.naStripe('ler-sessao', () => this.cliente.lerSessaoDeCheckout(id));
  }

  /**
   * A chamada à Stripe com a falha traduzida: sem chave, 503; erro da Stripe,
   * 502 STRIPE_FALHOU (a mensagem dela, que pode ter dado da conta, fica só
   * no log, com o tipo e o código). Outro erro passa como está.
   */
  private async naStripe<T>(
    operacao: string,
    chamada: () => Promise<T>,
    frase?: (erro: ErroDaStripe) => string | undefined,
  ): Promise<T> {
    this.exigirLigada();
    try {
      return await chamada();
    } catch (erro) {
      if (!(erro instanceof ErroDaStripe)) throw erro;
      this.logger.warn(
        { operacao, status: erro.status, tipo: erro.tipo, codigo: erro.codigo, mensagem: erro.message },
        'A Stripe recusou ou não respondeu',
      );
      throw stripeFalhou(frase?.(erro));
    }
  }
}
