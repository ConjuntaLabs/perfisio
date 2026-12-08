import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { lerAcessoAClinica } from '../../infra/acesso/sessoes.service.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { CodigosPublicos } from '../../infra/codigos/codigos.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Relogio } from '../../infra/datas/relogio.js';
import { EmailService } from '../../infra/email/email.service.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { reaisComoAntes } from '../../infra/numeros/numeros.js';
import { captchaInvalido } from '../identidade/erros.js';
import { AvisoNaClinica } from '../notificacoes/aviso-na-clinica.js';
import {
  CheckoutAvulso,
  divergenciaDoPagamento,
  donoValido,
  EVENTOS_DO_CHECKOUT_AVULSO,
  sessaoDoDono,
  situacaoDoCheckout,
} from '../stripe/checkout-avulso.js';
import type { DesfechoDoEvento, EventoDaStripe } from '../stripe/eventos.js';
import { StripeService } from '../stripe/stripe.service.js';
import { centavosDe, contaDoPedido, emReais } from './conta-do-pedido.js';
import type { NovoPedidoDto } from './dto.js';

/** 10 pedidos por IP por hora (docs/desenho.md, 4, P6, "Limites da P6") */
export const PEDIDOS_POR_IP = { limite: 10, janelaMs: HORA };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Quem pede: o visitante, ou a conta da equipe (com a clínica no ar, o "profissional" com desconto) */
interface QuemPede {
  usuarioId: string;
  nome: string;
  email: string;
  /** A clínica no ar do vínculo (o X-Clinica, ou a padrão); sem ela, a conta compra como visitante */
  clinicaId: string | null;
  clinicaNome: string | null;
}

interface ItemDaSaida {
  nome: string;
  qtd: number;
  preco: number;
}

const AVISO_DO_STATUS: Record<string, string> = {
  pago: 'Pagamento confirmado',
  enviado: 'Pedido enviado',
  entregue: 'Pedido entregue',
  cancelado: 'Pedido cancelado',
};

function pedidoNaoEncontrado(): ErroDeNegocio {
  return new ErroDeNegocio('NAO_ENCONTRADO', 'Pedido não encontrado.', HttpStatus.NOT_FOUND);
}

/**
 * Os pedidos da loja (docs/desenho.md, 4, P6, rotas 3–6, 11 e 12) e os
 * tratadores do pagamento deles no webhook da Stripe.
 *
 * - O preço vem do banco, nunca do navegador; o desconto (LOJA_DESCONTO_FISIO)
 *   é de quem compra logado na equipe, com a clínica no ar (S:2682).
 * - O pedido do visitante grava no escopo público (a política
 *   `insercao_publica`, sem RETURNING); o de quem está logado, na clínica
 *   dele (a fronteira), que é avisada no sino.
 * - O pagamento só confirma com o valor, a moeda e a sessão gravados (L2-4);
 *   o pedido cancelado não volta a pago; o Pix e o boleto confirmam pelo
 *   `async_payment_succeeded` (L2-11).
 * - O estoque é informativo: nada o confere nem o baixa (10, item 19).
 */
@Injectable()
export class PedidosService implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly codigos: CodigosPublicos,
    private readonly captcha: Captcha,
    private readonly limitador: Limitador,
    private readonly email: EmailService,
    private readonly aviso: AvisoNaClinica,
    private readonly checkout: CheckoutAvulso,
    private readonly stripe: StripeService,
    private readonly relogio: Relogio,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('Pedidos');
  }

  onModuleInit(): void {
    for (const tipo of EVENTOS_DO_CHECKOUT_AVULSO) this.stripe.aoEvento(tipo, (e) => this.aoEventoDoCheckout(e));
  }

  // ---------------------------------------------------------------- rotas

  /** GET /api/loja/resumo (= antigo, S:2709): o token inválido vale como visitante */
  async resumo(clinicaPedida: string | undefined) {
    const quem = await this.quemPede(clinicaPedida);
    const profissional = quem?.clinicaId != null;
    return {
      loja: { desconto: this.config.LOJA_DESCONTO_FISIO, frete: 29.9, freteGratis: 399 },
      profissional,
      desconto_pct: profissional ? this.config.LOJA_DESCONTO_FISIO : 0,
      nome: quem?.nome ?? null,
      email: quem?.email ?? null,
      clinica_nome: quem?.clinicaNome ?? null,
    };
  }

  /** POST /api/loja/pedidos (201) */
  async criar(dto: NovoPedidoDto, clinicaPedida: string | undefined) {
    const { ip } = this.contexto.atual();
    const limite = await this.limitador.registrar(`loja-pedido:ip:${ip ?? '-'}`, PEDIDOS_POR_IP);
    if (!limite.permitido) throw erroDeLimite(limite);
    if (!(await this.captcha.verificar(dto.captcha, ip))) throw captchaInvalido();

    const quem = await this.quemPede(clinicaPedida);
    const nome = dto.nome ?? quem?.nome;
    const email = dto.email ?? quem?.email;
    if (!nome) {
      throw new ErroDeNegocio(
        'CAMPO_OBRIGATORIO',
        'Informe o nome de quem vai receber.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        'nome',
      );
    }
    if (!email) {
      throw new ErroDeNegocio(
        'CAMPO_OBRIGATORIO',
        'Informe um e-mail válido.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        'email',
      );
    }

    // O mesmo produto duas vezes vira uma linha só (até 99)
    const quantidades = new Map<string, number>();
    for (const item of dto.itens) quantidades.set(item.id, Math.min(99, (quantidades.get(item.id) ?? 0) + item.qtd));
    if (quantidades.size === 0) {
      throw new ErroDeNegocio('CARRINHO_VAZIO', 'Seu carrinho está vazio.', HttpStatus.UNPROCESSABLE_ENTITY, 'itens');
    }
    const produtos = await this.banco
      .db()
      .selectFrom('produtos')
      .select(['id', 'nome', 'preco'])
      .where('ativo', '=', true)
      .where('id', 'in', [...quantidades.keys()])
      .execute();
    const linhas = [...quantidades.entries()].flatMap(([id, qtd]) => {
      const produto = produtos.find((p) => p.id === id);
      return produto ? [{ produtoId: id, nome: produto.nome, qtd, precoCentavos: centavosDe(produto.preco) }] : [];
    });
    if (linhas.length === 0) {
      throw new ErroDeNegocio(
        'PRODUTOS_INDISPONIVEIS',
        'Os produtos do carrinho não estão mais disponíveis.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        'itens',
      );
    }

    const clinicaId = quem?.clinicaId ?? null;
    const pct = clinicaId ? this.config.LOJA_DESCONTO_FISIO : 0;
    const conta = contaDoPedido(linhas, pct);
    const { codigo, hash, cifrado } = this.codigos.novo('PED');
    const pedidoId = randomUUID();
    const site = this.config.SITE_URL.replace(/\/+$/, '');
    const pagamento = await this.checkout.abrir({
      dono: { tipo: 'pedido_id', id: pedidoId },
      email,
      linhas: [
        ...conta.itens.map((l) => ({
          nome: l.nome + (pct ? ` (-${pct}%)` : ''),
          centavos: l.unitarioCentavos,
          quantidade: l.qtd,
        })),
        ...(conta.frete ? [{ nome: 'Frete', centavos: conta.frete, quantidade: 1 }] : []),
      ],
      sucesso: `${site}/loja?pedido=${codigo}&pago=1`,
      cancelado: `${site}/loja?pedido=${codigo}`,
    });

    // O visitante grava no escopo público; quem está logado, na clínica dele
    await this.banco.atualizarContexto(clinicaId ? { clinicaId, escopo: undefined } : { escopo: 'publico' });
    const db = this.banco.db();
    await db
      .insertInto('pedidos')
      .values({
        id: pedidoId,
        codigo_hash: hash,
        codigo_cifrado: cifrado,
        clinica_id: clinicaId,
        usuario_id: clinicaId ? (quem?.usuarioId ?? null) : null,
        nome,
        email,
        telefone: dto.telefone,
        cep: dto.cep ?? null,
        endereco: dto.endereco,
        cidade: dto.cidade,
        obs: dto.obs ?? null,
        profissional: pct > 0,
        desconto_pct: pct,
        subtotal: emReais(conta.subtotal),
        desconto: emReais(conta.desconto),
        frete: emReais(conta.frete),
        total: emReais(conta.total),
        pagamento: pagamento ? `stripe:${pagamento.id}` : null,
        stripe_sessao_id: pagamento?.id ?? null,
        valor_centavos: conta.total,
      })
      .execute();
    await db
      .insertInto('pedido_itens')
      .values(
        conta.itens.map((l) => ({
          pedido_id: pedidoId,
          clinica_id: clinicaId,
          produto_id: l.produtoId,
          nome: l.nome,
          qtd: l.qtd,
          preco: emReais(l.unitarioCentavos),
        })),
      )
      .execute();
    await this.auditoria.registrar({
      acao: 'pedido.criar',
      recurso: 'pedido',
      recursoId: pedidoId,
      detalhes: { itens: linhas.length, total_centavos: conta.total, desconto_pct: pct, stripe: pagamento !== null },
    });
    const quantos = conta.itens.reduce((s, l) => s + l.qtd, 0);
    if (clinicaId) {
      await this.aviso.avisar({
        clinicaId,
        tipo: 'pedido',
        titulo: `Pedido ${codigo} registrado`,
        texto: `${quantos} item(ns) · ${reaisComoAntes(emReais(conta.total))}${pct ? ` (já com ${pct}% de desconto)` : ''}`,
        link: `/app/loja.html?pedido=${codigo}`,
      });
    }
    await this.email.enviarModelo('pedido_recebido', email, {
      Nome: nome.split(' ')[0] ?? nome,
      Codigo: codigo,
      Itens: conta.itens.map((l) => `${l.qtd}× ${l.nome}`).join(', '),
      Total: reaisComoAntes(emReais(conta.total)),
      PedidoURL: `${site}/loja?pedido=${codigo}`,
    });
    return {
      codigo,
      subtotal: emReais(conta.subtotal),
      desconto: emReais(conta.desconto),
      frete: emReais(conta.frete),
      total: emReais(conta.total),
      desconto_pct: pct,
      profissional: pct > 0,
      checkout: pagamento?.url ?? null,
    };
  }

  /** GET /api/public/loja/pedido/:codigo (= antigo, S:2813), com os limites da busca por código */
  async doCodigo(bruto: string) {
    const { hash, codigo } = await this.codigos.hashParaBuscar(bruto, 'PED', 'Pedido não encontrado.');
    const { rows } = await sql<{
      nome: string;
      cidade: string;
      status: string;
      profissional: boolean;
      desconto_pct: string;
      subtotal: string;
      desconto: string;
      frete: string;
      total: string;
      criado_em: Date;
      itens: ItemDaSaida[];
    }>`select * from app.pedido_do_codigo(${hash})`.execute(this.banco.db());
    const p = rows[0];
    if (!p) throw await this.codigos.errou('Pedido não encontrado.');
    return {
      codigo,
      nome: p.nome,
      cidade: p.cidade,
      status: p.status,
      profissional: p.profissional,
      desconto_pct: Number(p.desconto_pct),
      subtotal: Number(p.subtotal),
      desconto: Number(p.desconto),
      frete: Number(p.frete),
      total: Number(p.total),
      criado_em: p.criado_em,
      itens: p.itens,
    };
  }

  /** GET /api/loja/pedidos: os 60 últimos da clínica ativa (= antigo, S:2827), com o código decifrado */
  async daClinica() {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const pedidos = await this.banco
      .db()
      .selectFrom('pedidos')
      .select([
        'id',
        'codigo_cifrado',
        'status',
        'profissional',
        'desconto_pct',
        'subtotal',
        'desconto',
        'frete',
        'total',
        'criado_em',
        'cidade',
      ])
      .where('clinica_id', '=', clinicaId)
      .orderBy('criado_em', 'desc')
      .limit(60)
      .execute();
    const itens = await this.itensDe(pedidos.map((p) => p.id));
    return pedidos.map(({ codigo_cifrado, ...p }) => ({
      id: p.id,
      codigo: this.codigos.decifrar(codigo_cifrado),
      status: p.status,
      profissional: p.profissional,
      desconto_pct: Number(p.desconto_pct),
      subtotal: Number(p.subtotal),
      desconto: Number(p.desconto),
      frete: Number(p.frete),
      total: Number(p.total),
      criado_em: p.criado_em,
      cidade: p.cidade,
      itens: itens.get(p.id) ?? [],
    }));
  }

  /** GET /api/admin/pedidos: os 200 últimos de todos (= antigo, S:2888), com o código decifrado */
  async todos() {
    const pedidos = await this.banco
      .db()
      .selectFrom('pedidos as p')
      .leftJoin('clinicas as c', 'c.id', 'p.clinica_id')
      .select([
        'p.id',
        'p.codigo_cifrado',
        'p.status',
        'p.nome',
        'p.email',
        'p.telefone',
        'p.cep',
        'p.endereco',
        'p.cidade',
        'p.obs',
        'p.profissional',
        'p.desconto_pct',
        'p.subtotal',
        'p.desconto',
        'p.frete',
        'p.total',
        'p.pagamento',
        'p.criado_em',
        'c.nome as clinica_nome',
      ])
      .orderBy('p.criado_em', 'desc')
      .limit(200)
      .execute();
    const itens = await this.itensDe(pedidos.map((p) => p.id));
    return pedidos.map(({ codigo_cifrado, ...p }) => ({
      id: p.id,
      codigo: this.codigos.decifrar(codigo_cifrado),
      status: p.status,
      nome: p.nome,
      email: p.email,
      telefone: p.telefone,
      cep: p.cep,
      endereco: p.endereco,
      cidade: p.cidade,
      obs: p.obs,
      profissional: p.profissional,
      desconto_pct: Number(p.desconto_pct),
      subtotal: Number(p.subtotal),
      desconto: Number(p.desconto),
      frete: Number(p.frete),
      total: Number(p.total),
      pagamento: p.pagamento,
      criado_em: p.criado_em,
      clinica_nome: p.clinica_nome,
      itens: itens.get(p.id) ?? [],
    }));
  }

  /** PUT /api/admin/pedidos/:id: qualquer transição (= antigo); a clínica é avisada fora do `novo` */
  async mudarStatus(id: string, status: string) {
    const db = this.banco.db();
    const atual = await db
      .selectFrom('pedidos')
      .select(['id', 'status', 'pago_em', 'clinica_id', 'codigo_cifrado', 'total'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!atual) throw pedidoNaoEncontrado();
    await db
      .updateTable('pedidos')
      .set({ status, ...(status === 'pago' && !atual.pago_em ? { pago_em: this.relogio.agora() } : {}) })
      .where('id', '=', id)
      .execute();
    await this.auditoria.registrar({
      acao: 'pedido.status',
      recurso: 'pedido',
      recursoId: id,
      ...(atual.clinica_id ? { clinicaId: atual.clinica_id } : {}),
      detalhes: { de: atual.status, para: status },
    });
    const codigo = this.codigos.decifrar(atual.codigo_cifrado);
    const titulo = AVISO_DO_STATUS[status];
    if (atual.clinica_id && titulo) {
      await this.aviso.avisar({
        clinicaId: atual.clinica_id,
        tipo: 'pedido',
        titulo: `${titulo} — ${codigo}`,
        texto: `Seu pedido na loja do PerFisio está como "${status}".`,
        link: `/app/loja.html?pedido=${codigo}`,
      });
    }
    return { codigo, clinica_id: atual.clinica_id, status, total: Number(atual.total) };
  }

  // ---------------------------------------------------------------- o webhook

  /**
   * Os eventos do Checkout avulso com `metadata.pedido_id`, no escopo da
   * plataforma, com o pedido travado (a entrega simultânea de dois eventos da
   * mesma sessão não se cruza):
   *
   * - pago (o `completed` pago, ou o `async_payment_succeeded` do Pix e do
   *   boleto): só com a sessão gravada, em BRL e o valor do pedido; senão,
   *   `divergente`, e nada muda (L2-4). O `novo` vira `pago`; o que já está
   *   pago (ou além) fica (`ignorado`); o `cancelado` não volta a pago: fica
   *   `divergente`, com o reembolso apontado no `pagamento` e no sino;
   * - aguardando (o Pix ou o boleto emitido): o `novo` fica com o aviso;
   * - falhou ou expirou: o `novo` fica com "não concluído".
   */
  private async aoEventoDoCheckout(evento: EventoDaStripe): Promise<DesfechoDoEvento | undefined> {
    const doEvento = sessaoDoDono(evento, 'pedido_id');
    if (!doEvento) return undefined;
    const { sessao, donoId } = doEvento;
    const base = { pedido_id: donoId, sessao: sessao.id };
    if (!donoValido(donoId)) return this.divergencia({ ...base, motivo: 'pedido_inexistente' });
    const db = this.banco.db();
    const pedido = await db
      .selectFrom('pedidos')
      .select(['id', 'status', 'clinica_id', 'stripe_sessao_id', 'valor_centavos', 'codigo_cifrado'])
      .where('id', '=', donoId)
      .forUpdate()
      .executeTakeFirst();
    if (!pedido) return this.divergencia({ ...base, motivo: 'pedido_inexistente' });
    if (pedido.stripe_sessao_id !== sessao.id) return this.divergencia({ ...base, motivo: 'sessao_nao_confere' });

    const situacao = situacaoDoCheckout(evento.type, sessao);
    if (situacao === 'outro') return { resultado: 'ignorado', detalhes: { ...base, motivo: 'situacao_desconhecida' } };
    if (situacao !== 'pago') {
      if (pedido.status !== 'novo') return { resultado: 'ignorado', detalhes: { ...base, status: pedido.status } };
      const texto = situacao === 'aguardando' ? 'aguardando boleto/pix' : 'não concluído';
      await db.updateTable('pedidos').set({ pagamento: texto }).where('id', '=', pedido.id).execute();
      return { resultado: 'processado', detalhes: { ...base, pagamento: texto } };
    }

    const motivo = divergenciaDoPagamento(sessao, {
      sessaoId: pedido.stripe_sessao_id,
      centavos: pedido.valor_centavos,
    });
    if (motivo) return this.divergencia({ ...base, motivo });
    if (pedido.status !== 'novo' && pedido.status !== 'cancelado') {
      return { resultado: 'ignorado', detalhes: { ...base, motivo: 'ja_pago', status: pedido.status } };
    }
    const codigo = this.codigos.decifrar(pedido.codigo_cifrado);
    if (pedido.status === 'cancelado') {
      await db
        .updateTable('pedidos')
        .set({ pagamento: `stripe:${sessao.id} pago com o pedido cancelado: reembolsar` })
        .where('id', '=', pedido.id)
        .execute();
      if (pedido.clinica_id) {
        await this.aviso.avisar({
          clinicaId: pedido.clinica_id,
          tipo: 'pedido',
          titulo: `Pagamento de pedido cancelado — ${codigo}`,
          texto: 'O pagamento chegou depois do cancelamento. A equipe do PerFisio vai devolver o valor.',
          link: `/app/loja.html?pedido=${codigo}`,
        });
      }
      return this.divergencia({ ...base, motivo: 'pedido_cancelado' });
    }
    await db
      .updateTable('pedidos')
      .set({ status: 'pago', pagamento: `stripe:${sessao.id}`, pago_em: this.relogio.agora() })
      .where('id', '=', pedido.id)
      .execute();
    await this.auditoria.registrar({
      acao: 'pedido.pago',
      recurso: 'pedido',
      recursoId: pedido.id,
      ...(pedido.clinica_id ? { clinicaId: pedido.clinica_id } : {}),
      detalhes: { sessao: sessao.id, evento: evento.id },
    });
    if (pedido.clinica_id) {
      await this.aviso.avisar({
        clinicaId: pedido.clinica_id,
        tipo: 'pedido',
        titulo: `Pagamento confirmado — ${codigo}`,
        texto: 'Seu pedido na loja do PerFisio está como "pago".',
        link: `/app/loja.html?pedido=${codigo}`,
      });
    }
    return { resultado: 'processado', detalhes: { ...base, status: 'pago' } };
  }

  // ---------------------------------------------------------------- apoio

  /**
   * Quem pede: a sessão da equipe que o @SessaoOpcional pôs no contexto, com
   * a clínica do X-Clinica (ou a padrão) no ar; sem sessão, ninguém. A conta
   * sem clínica no ar (o superadmin, o vínculo de clínica desativada) compra
   * como visitante, com o nome e o e-mail já preenchidos.
   */
  private async quemPede(clinicaPedida: string | undefined): Promise<QuemPede | null> {
    const { usuarioId, tipoConta } = this.contexto.atual();
    if (!usuarioId || tipoConta !== 'staff') return null;
    const db = this.banco.db();
    const usuario = await db
      .selectFrom('usuarios')
      .select(['nome', 'email'])
      .where('id', '=', usuarioId)
      .executeTakeFirst();
    if (!usuario) return null;
    const pedida = clinicaPedida && UUID.test(clinicaPedida.trim()) ? clinicaPedida.trim().toLowerCase() : null;
    let acesso = pedida ? await lerAcessoAClinica(db, usuarioId, pedida) : undefined;
    const valeu = (a: typeof acesso) => a && a.ativa && !a.excluida && !(a.papel === 'fisio' && a.fichaExcluida);
    if (!valeu(acesso)) acesso = await lerAcessoAClinica(db, usuarioId, null);
    const noAr = acesso && valeu(acesso) ? acesso : undefined;
    return {
      usuarioId,
      nome: usuario.nome,
      email: usuario.email,
      clinicaId: noAr?.clinicaId ?? null,
      clinicaNome: noAr?.clinicaNome ?? null,
    };
  }

  /** Os itens de cada pedido (nome, qtd e o preço já com o desconto, em número) */
  private async itensDe(pedidos: string[]): Promise<Map<string, ItemDaSaida[]>> {
    const mapa = new Map<string, ItemDaSaida[]>();
    if (pedidos.length === 0) return mapa;
    const itens = await this.banco
      .db()
      .selectFrom('pedido_itens')
      .select(['pedido_id', 'nome', 'qtd', 'preco'])
      .where('pedido_id', 'in', pedidos)
      .orderBy('nome')
      .orderBy('id')
      .execute();
    for (const item of itens) {
      const lista = mapa.get(item.pedido_id) ?? [];
      lista.push({ nome: item.nome, qtd: item.qtd, preco: Number(item.preco) });
      mapa.set(item.pedido_id, lista);
    }
    return mapa;
  }

  private divergencia(detalhes: Record<string, string>): DesfechoDoEvento {
    this.logger.warn(detalhes, 'Pagamento da loja divergente: nada mudou');
    return { resultado: 'divergente', detalhes };
  }
}
