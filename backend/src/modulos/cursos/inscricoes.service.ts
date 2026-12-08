import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { CodigosPublicos } from '../../infra/codigos/codigos.js';
import { ReenvioDeCodigo } from '../../infra/codigos/reenvio.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Calendario } from '../../infra/datas/calendario.js';
import { EmailService } from '../../infra/email/email.service.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { padraoDeBusca } from '../../infra/listas/busca.js';
import { reaisComoAntes } from '../../infra/numeros/numeros.js';
import { RotinasService } from '../../infra/rotinas/rotinas.service.js';
import { slugificar } from '../equipe/slugs.js';
import { captchaInvalido } from '../identidade/erros.js';
import { AvisoNaClinica } from '../notificacoes/aviso-na-clinica.js';
import {
  CheckoutAvulso,
  divergenciaDoPagamento,
  donoValido,
  EVENTOS_DO_CHECKOUT_AVULSO,
  SEGURA_COM_BOLETO_MS,
  sessaoDoDono,
  situacaoDoCheckout,
  VALIDADE_DO_CHECKOUT_MS,
} from '../stripe/checkout-avulso.js';
import type { SessaoDeCheckout } from '../stripe/cliente-stripe.js';
import type { DesfechoDoEvento, EventoDaStripe } from '../stripe/eventos.js';
import { StripeService } from '../stripe/stripe.service.js';
import {
  cursoLotado,
  cursoNaoEncontrado,
  encontrosDos,
  jaInscrito,
  travarCurso,
  travarEmail,
  vagasOcupadas,
} from './comum.js';
import type { FiltroDosCursosDto, InscricaoDto, PresencaDoAlunoDto } from './dto.js';

/** Inscrever: 5 por IP por hora; a presença: 30 por código por hora (docs/desenho.md, 4, P6, "Limites da P6") */
export const INSCRICOES_POR_IP = { limite: 5, janelaMs: HORA };
export const PRESENCAS_POR_CODIGO = { limite: 30, janelaMs: HORA };

const QUINZE_MINUTOS = 15 * 60_000;
/** Quantas pendentes vencidas a rotina olha por rodada */
const PENDENTES_POR_RODADA = 200;

/** As colunas públicas do curso (CURSO_COLS, S:2926), sem o link da aula (L2-3) */
const COLUNAS_PUBLICAS = [
  'c.id',
  'c.clinica_id',
  'c.fisio_id',
  'c.slug',
  'c.titulo',
  'c.resumo',
  'c.descricao',
  'c.publico',
  'c.carga_horaria',
  'c.modalidade',
  'c.local',
  'c.cidade',
  'c.preco',
  'c.vagas',
  'c.cor',
  'c.icone',
  'c.publicado',
  'c.inscricoes_abertas',
  'c.criado_em',
] as const;

interface Instrutor {
  fisio_id: string;
  nome: string;
  esp: string | null;
  slug: string | null;
  tem_foto: boolean;
}

interface InscricaoDoCodigo {
  id: string;
  clinica_id: string;
  curso_id: string;
  nome: string;
  email: string;
  status: string;
  valor: string;
  criado_em: Date;
  titulo: string;
  slug: string;
  resumo: string | null;
  modalidade: string;
  local: string | null;
  cidade: string | null;
  link_online: string | null;
  cor: string;
  icone: string;
  carga_horaria: string | null;
  clinica_nome: string;
  fisio_nome: string | null;
  encontros: Array<{ id: string; data: string }>;
  presencas: unknown[];
}

/**
 * As inscrições nos cursos (docs/desenho.md, 4, P6, rotas 20–24 e os
 * tratadores da Stripe): o diretório público dos cursos, a inscrição (com a
 * lotação travada no curso, L2-10), a página do código, a presença do aluno,
 * o pagamento pelo webhook e a rotina `inscricoes-pendentes`.
 */
@Injectable()
export class InscricoesService implements OnModuleInit {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly codigos: CodigosPublicos,
    private readonly reenvio: ReenvioDeCodigo,
    private readonly captcha: Captcha,
    private readonly limitador: Limitador,
    private readonly email: EmailService,
    private readonly aviso: AvisoNaClinica,
    private readonly checkout: CheckoutAvulso,
    private readonly stripe: StripeService,
    private readonly calendario: Calendario,
    private readonly rotinas: RotinasService,
    private readonly logger: PinoLogger,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.logger.setContext('Inscricoes');
  }

  onModuleInit(): void {
    for (const tipo of EVENTOS_DO_CHECKOUT_AVULSO) this.stripe.aoEvento(tipo, (e) => this.aoEventoDoCheckout(e));
    this.rotinas.registrar({
      nome: 'inscricoes-pendentes',
      intervaloMs: QUINZE_MINUTOS,
      executar: () => this.rotinaDasPendentes(),
    });
  }

  // ---------------------------------------------------------------- o diretório (rotas 20 e 21)

  /** GET /api/public/cursos (= antigo, S:3122, sem o link online: L2-3) */
  async publicos(filtro: FiltroDosCursosDto) {
    const db = this.banco.db();
    let consulta = db
      .selectFrom('cursos as c')
      .innerJoin('clinicas as cl', 'cl.id', 'c.clinica_id')
      .select([...COLUNAS_PUBLICAS, 'cl.nome as clinica_nome', 'cl.slug as clinica_slug'])
      .where('c.publicado', '=', true);
    if (filtro.cidade) {
      // O filtro chega como slug (sao-paulo-sp): a cidade real antes de comparar
      const cidades = await this.cidadesPublicas(db);
      const alvo = cidades.find((c) => slugificar(c.cidade) === slugificar(filtro.cidade));
      consulta = consulta.where('c.cidade', '=', alvo?.cidade ?? '\u0000');
    }
    if (filtro.modalidade) consulta = consulta.where('c.modalidade', '=', filtro.modalidade);
    if (filtro.q) {
      const padrao = padraoDeBusca(filtro.q);
      consulta = consulta.where((eb) =>
        eb.or([eb('c.titulo', 'ilike', padrao), eb('c.resumo', 'ilike', padrao), eb('c.publico', 'ilike', padrao)]),
      );
    }
    const cursos = await consulta
      .orderBy(sql`(select min(e.data) from curso_encontros e where e.curso_id = c.id)`, sql`asc nulls last`)
      .orderBy('c.criado_em', 'desc')
      .limit(100)
      .execute();
    const encontros = await encontrosDos(
      db,
      cursos.map((c) => c.id),
    );
    const agora = this.calendario.agora();
    const saida = [];
    for (const c of cursos) {
      const instrutor = await this.instrutor(db, c.id);
      saida.push({
        ...c,
        preco: Number(c.preco),
        fisio_nome: instrutor?.nome ?? null,
        encontros: encontros.get(c.id) ?? [],
        inscritos: await this.ocupadasNoPublico(db, c.id, agora),
      });
    }
    return { cursos: saida, cidades: await this.cidadesPublicas(db) };
  }

  /** GET /api/public/cursos/:slug (= antigo, S:3149), com `inscritos` e `vagas_restantes`, sem o link online */
  async publico(slug: string) {
    const db = this.banco.db();
    const c = await db
      .selectFrom('cursos as c')
      .innerJoin('clinicas as cl', 'cl.id', 'c.clinica_id')
      .select([
        ...COLUNAS_PUBLICAS,
        'cl.nome as clinica_nome',
        'cl.slug as clinica_slug',
        'cl.telefone as clinica_telefone',
      ])
      .where('c.slug', '=', slug.trim().toLowerCase())
      .where('c.publicado', '=', true)
      .executeTakeFirst();
    if (!c) throw cursoNaoEncontrado();
    const instrutor = await this.instrutor(db, c.id);
    const inscritos = await this.ocupadasNoPublico(db, c.id, this.calendario.agora());
    return {
      ...c,
      preco: Number(c.preco),
      fisio_nome: instrutor?.nome ?? null,
      fisio_slug: instrutor?.slug ?? null,
      fisio_esp: instrutor?.esp ?? null,
      fisio_tem_foto: instrutor?.tem_foto ?? false,
      encontros: (await encontrosDos(db, [c.id])).get(c.id) ?? [],
      inscritos,
      vagas_restantes: c.vagas ? Math.max(c.vagas - inscritos, 0) : null,
    };
  }

  // ---------------------------------------------------------------- a inscrição (rota 22)

  /**
   * POST /api/public/cursos/:slug/inscrever (201). O curso é lido no escopo
   * público; a inscrição grava sob a fronteira da clínica dele (2.6), com o
   * curso travado: a lotação conta as confirmadas e as pendentes com a vaga
   * segura, e cinco inscrições ao mesmo tempo num curso de três vagas
   * terminam com três (L2-10). O e-mail repetido dá 409 sem o código, que vai
   * para a caixa (L2-6). Grátis: confirmada. Pago: pendente, com a vaga segura
   * por 1 hora e o Checkout; sem a Stripe, pendente sem segurar vaga, à
   * espera da clínica (= antigo).
   */
  async inscrever(slug: string, dto: InscricaoDto) {
    const { ip, usuarioId, tipoConta } = this.contexto.atual();
    const limite = await this.limitador.registrar(`inscrever:ip:${ip ?? '-'}`, INSCRICOES_POR_IP);
    if (!limite.permitido) throw erroDeLimite(limite);
    if (!(await this.captcha.verificar(dto.captcha, ip))) throw captchaInvalido();

    const doPublico = await this.banco.lerComoPublico((db) =>
      db
        .selectFrom('cursos as c')
        .innerJoin('clinicas as cl', 'cl.id', 'c.clinica_id')
        .select(['c.id', 'c.clinica_id', 'cl.nome as clinica_nome'])
        .where('c.slug', '=', slug.trim().toLowerCase())
        .where('c.publicado', '=', true)
        .executeTakeFirst(),
    );
    if (!doPublico) throw cursoNaoEncontrado();
    // A escrita pública numa clínica: a fronteira dela e de nenhuma outra
    await this.banco.atualizarContexto({ clinicaId: doPublico.clinica_id, escopo: undefined });
    const db = this.banco.db();
    const curso = await travarCurso(db, doPublico.id);
    if (!curso) throw cursoNaoEncontrado();
    if (!curso.inscricoes_abertas) {
      throw new ErroDeNegocio('INSCRICOES_FECHADAS', 'As inscrições deste curso estão fechadas.', HttpStatus.CONFLICT);
    }

    await travarEmail(db, `inscricao:${curso.id}`, dto.email);
    const existente = await db
      .selectFrom('inscricoes')
      .select(['nome', 'codigo_cifrado'])
      .where('curso_id', '=', curso.id)
      .where('email', '=', dto.email)
      .where('status', '<>', 'cancelada')
      .executeTakeFirst();
    if (existente) {
      const codigo = this.codigos.decifrar(existente.codigo_cifrado);
      await this.reenvio.reenviar(dto.email, {
        Nome: primeiroNome(existente.nome),
        OQue: `se inscrever em ${curso.titulo}`,
        Codigo: codigo,
        Link: this.linkDaInscricao(codigo),
      });
      throw jaInscrito();
    }

    const agora = this.calendario.agora();
    if (curso.vagas > 0 && (await vagasOcupadas(db, curso.id, agora)) >= curso.vagas) throw cursoLotado();

    const centavos = Math.round(Number(curso.preco) * 100);
    const gratis = centavos === 0;
    const inscricaoId = randomUUID();
    const { codigo, hash, cifrado } = this.codigos.novo('CUR');
    const pagamento = gratis
      ? null
      : await this.checkout.abrir({
          dono: { tipo: 'inscricao_id', id: inscricaoId },
          email: dto.email,
          linhas: [{ nome: curso.titulo, descricao: `Inscrição · ${doPublico.clinica_nome}`, centavos, quantidade: 1 }],
          sucesso: `${this.linkDaInscricao(codigo)}?pago=1`,
          cancelado: `${this.site()}/curso/${curso.slug}`,
        });
    const status = gratis ? 'confirmada' : 'pendente';
    await db
      .insertInto('inscricoes')
      .values({
        id: inscricaoId,
        clinica_id: curso.clinica_id,
        curso_id: curso.id,
        conta_id: tipoConta === 'conta' && usuarioId ? usuarioId : null,
        codigo_hash: hash,
        codigo_cifrado: cifrado,
        nome: dto.nome,
        email: dto.email,
        telefone: dto.telefone,
        crefito: dto.crefito ?? null,
        obs: dto.obs ?? null,
        valor: curso.preco,
        status,
        confirmada_em: gratis ? agora : null,
        pagamento: pagamento ? `stripe:${pagamento.id}` : null,
        stripe_sessao_id: pagamento?.id ?? null,
        valor_centavos: gratis ? null : centavos,
        segura_vaga_ate: pagamento ? new Date(agora.getTime() + VALIDADE_DO_CHECKOUT_MS) : null,
      })
      .execute();
    await this.auditoria.registrar({
      acao: 'inscricao.criar',
      recurso: 'inscricao',
      recursoId: inscricaoId,
      detalhes: { curso_id: curso.id, status, stripe: pagamento !== null },
    });
    await this.aviso.avisar({
      clinicaId: curso.clinica_id,
      tipo: 'inscricao',
      titulo: `Inscrição no curso ${curso.titulo}`,
      texto: `${dto.nome}${gratis ? '' : ` · ${reaisComoAntes(curso.preco)} a confirmar`}`,
      link: `/app/cursos.html?curso=${curso.slug}`,
    });
    await this.email.enviarModelo('inscricao_recebida', dto.email, {
      Nome: primeiroNome(dto.nome),
      Curso: curso.titulo,
      Clinica: doPublico.clinica_nome,
      Situacao: gratis ? 'confirmada' : 'aguardando o pagamento',
      Codigo: codigo,
      InscricaoURL: this.linkDaInscricao(codigo),
    });
    return { codigo, status, valor: Number(curso.preco), checkout: pagamento?.url ?? null };
  }

  // ---------------------------------------------------------------- a página do código (rotas 23 e 24)

  /** GET /api/public/inscricao/:codigo (= antigo, sem o `id`; o link online só da confirmada de curso online) */
  async doCodigo(bruto: string) {
    const { codigo, inscricao } = await this.pelaChave(bruto);
    return {
      codigo,
      nome: inscricao.nome,
      email: inscricao.email,
      status: inscricao.status,
      valor: Number(inscricao.valor),
      criado_em: inscricao.criado_em,
      titulo: inscricao.titulo,
      slug: inscricao.slug,
      resumo: inscricao.resumo,
      modalidade: inscricao.modalidade,
      local: inscricao.local,
      cidade: inscricao.cidade,
      link_online: inscricao.link_online,
      cor: inscricao.cor,
      icone: inscricao.icone,
      carga_horaria: inscricao.carga_horaria,
      clinica_nome: inscricao.clinica_nome,
      fisio_nome: inscricao.fisio_nome,
      encontros: inscricao.encontros,
      presencas: inscricao.presencas,
    };
  }

  /**
   * POST /api/public/inscricao/:codigo/presenca: o aluno diz se vai. Grava
   * sob a fronteira da clínica do curso; 409 com a inscrição cancelada ou o
   * encontro que já passou (pelo dia de São Paulo, R25).
   */
  async presenca(bruto: string, dto: PresencaDoAlunoDto) {
    const { ip } = this.contexto.atual();
    if (!(await this.captcha.verificar(dto.captcha, ip))) throw captchaInvalido();
    const { codigo, inscricao } = await this.pelaChave(bruto);
    const limite = await this.limitador.registrar(`presenca:codigo:${codigo}`, PRESENCAS_POR_CODIGO);
    if (!limite.permitido) throw erroDeLimite(limite);
    if (inscricao.status === 'cancelada') {
      throw new ErroDeNegocio('INSCRICAO_CANCELADA', 'Esta inscrição foi cancelada.', HttpStatus.CONFLICT);
    }
    const encontro = inscricao.encontros.find((e) => e.id === dto.encontro_id);
    if (!encontro) {
      throw new ErroDeNegocio('ENCONTRO_INVALIDO', 'Encontro inválido.', HttpStatus.BAD_REQUEST, 'encontro_id');
    }
    if (encontro.data < this.calendario.hoje()) {
      throw new ErroDeNegocio(
        'ENCONTRO_PASSOU',
        'Este encontro já aconteceu: a presença agora é com a clínica.',
        HttpStatus.CONFLICT,
        'encontro_id',
      );
    }
    await this.banco.atualizarContexto({ clinicaId: inscricao.clinica_id, escopo: undefined });
    await this.banco
      .db()
      .insertInto('presencas')
      .values({
        clinica_id: inscricao.clinica_id,
        curso_id: inscricao.curso_id,
        encontro_id: encontro.id,
        inscricao_id: inscricao.id,
        confirmada: dto.vai,
      })
      .onConflict((oc) => oc.columns(['encontro_id', 'inscricao_id']).doUpdateSet({ confirmada: dto.vai }))
      .execute();
    return { ok: true, encontro_id: encontro.id, confirmada: dto.vai };
  }

  // ---------------------------------------------------------------- a conta (GET /api/conta/cursos)

  /**
   * As inscrições da conta de aluno (= antigo, S:3288): as ligadas à conta e,
   * só com o e-mail dela verificado, as feitas com aquele e-mail (L2-6).
   */
  async daConta() {
    const { rows } = await sql<{
      codigo_cifrado: string;
      status: string;
      valor: string;
      criado_em: Date;
      titulo: string;
      slug: string;
      modalidade: string;
      cidade: string | null;
      cor: string;
      icone: string;
      clinica_nome: string;
      comeca: string | null;
    }>`select * from app.cursos_da_conta()`.execute(this.banco.db());
    return rows.map(({ codigo_cifrado, ...i }) => ({
      codigo: this.codigos.decifrar(codigo_cifrado),
      ...i,
      valor: Number(i.valor),
    }));
  }

  // ---------------------------------------------------------------- a confirmação (o painel, o webhook, a rotina)

  /**
   * Confirma a inscrição (já travada, com o curso travado antes) e manda o
   * e-mail `inscricao_confirmada` depois do commit. Na clínica do contexto
   * ou no escopo da plataforma.
   */
  async confirmar(db: Trx, inscricaoId: string, pagamento: string): Promise<void> {
    const i = await db
      .updateTable('inscricoes')
      .set({
        status: 'confirmada',
        confirmada_em: this.calendario.agora(),
        pagamento,
        segura_vaga_ate: null,
        cancelada_em: null,
        cancelada_motivo: null,
      })
      .where('id', '=', inscricaoId)
      .returning(['nome', 'email', 'codigo_cifrado', 'curso_id', 'clinica_id'])
      .executeTakeFirstOrThrow();
    const curso = await db
      .selectFrom('cursos as c')
      .innerJoin('clinicas as cl', 'cl.id', 'c.clinica_id')
      .select(['c.titulo', 'cl.nome as clinica_nome'])
      .where('c.id', '=', i.curso_id)
      .executeTakeFirstOrThrow();
    const codigo = this.codigos.decifrar(i.codigo_cifrado);
    await this.email.enviarModelo('inscricao_confirmada', i.email, {
      Nome: primeiroNome(i.nome),
      Curso: curso.titulo,
      Clinica: curso.clinica_nome,
      Codigo: codigo,
      InscricaoURL: this.linkDaInscricao(codigo),
    });
  }

  // ---------------------------------------------------------------- o webhook

  /**
   * Os eventos do Checkout avulso com `metadata.inscricao_id`, no escopo da
   * plataforma, com o curso e a inscrição travados (nesta ordem, a mesma da
   * inscrição e do painel):
   *
   * - pago: só com a sessão gravada, em BRL e o valor da inscrição (L2-4).
   *   A pendente confirma; a confirmada fica (`ignorado`); a cancelada (a
   *   vaga venceu antes do Pix ou do boleto compensar) volta só se ainda
   *   houver vaga e o e-mail não tiver outra inscrição viva; senão,
   *   `divergente`, com o reembolso apontado e avisado à clínica;
   * - aguardando (o Pix ou o boleto emitido): a vaga fica segura até o
   *   vencimento do boleto + 1 dia;
   * - falhou ou expirou: a pendente é cancelada e libera a vaga (L2-11).
   */
  private async aoEventoDoCheckout(evento: EventoDaStripe): Promise<DesfechoDoEvento | undefined> {
    const doEvento = sessaoDoDono(evento, 'inscricao_id');
    if (!doEvento) return undefined;
    const { sessao, donoId } = doEvento;
    const base = { inscricao_id: donoId, sessao: sessao.id };
    if (!donoValido(donoId)) return this.divergencia({ ...base, motivo: 'inscricao_inexistente' });
    const db = this.banco.db();
    const achada = await db.selectFrom('inscricoes').select(['curso_id']).where('id', '=', donoId).executeTakeFirst();
    if (!achada) return this.divergencia({ ...base, motivo: 'inscricao_inexistente' });
    return this.aplicarPagamento(db, evento.type, sessao, donoId, achada.curso_id, base, evento.id);
  }

  private async aplicarPagamento(
    db: Trx,
    tipo: string,
    sessao: SessaoDeCheckout,
    inscricaoId: string,
    cursoId: string,
    base: Record<string, string>,
    origem: string,
  ): Promise<DesfechoDoEvento> {
    const curso = await travarCurso(db, cursoId);
    const i = await db
      .selectFrom('inscricoes')
      .select(['id', 'status', 'email', 'nome', 'stripe_sessao_id', 'valor_centavos', 'codigo_cifrado', 'clinica_id'])
      .where('id', '=', inscricaoId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (!curso) return this.divergencia({ ...base, motivo: 'curso_inexistente' });
    if (i.stripe_sessao_id !== sessao.id) return this.divergencia({ ...base, motivo: 'sessao_nao_confere' });
    const agora = this.calendario.agora();

    const situacao = situacaoDoCheckout(tipo, sessao);
    if (situacao === 'outro') return { resultado: 'ignorado', detalhes: { ...base, motivo: 'situacao_desconhecida' } };
    if (situacao === 'aguardando') {
      if (i.status !== 'pendente') return { resultado: 'ignorado', detalhes: { ...base, status: i.status } };
      await db
        .updateTable('inscricoes')
        .set({ pagamento: 'aguardando boleto/pix', segura_vaga_ate: new Date(agora.getTime() + SEGURA_COM_BOLETO_MS) })
        .where('id', '=', i.id)
        .execute();
      return { resultado: 'processado', detalhes: { ...base, pagamento: 'aguardando' } };
    }
    if (situacao === 'falhou' || situacao === 'expirou') {
      if (i.status !== 'pendente') return { resultado: 'ignorado', detalhes: { ...base, status: i.status } };
      const motivo = situacao === 'falhou' ? 'pagamento_nao_concluido' : 'pagamento_expirado';
      await this.cancelarPendente(db, i.id, motivo);
      return { resultado: 'processado', detalhes: { ...base, status: 'cancelada', motivo } };
    }

    const motivo = divergenciaDoPagamento(sessao, { sessaoId: i.stripe_sessao_id, centavos: i.valor_centavos });
    if (motivo) return this.divergencia({ ...base, motivo });
    if (i.status === 'confirmada') return { resultado: 'ignorado', detalhes: { ...base, motivo: 'ja_confirmada' } };
    if (i.status === 'cancelada') {
      const semVaga = curso.vagas > 0 && (await vagasOcupadas(db, curso.id, agora, i.id)) >= curso.vagas;
      const outra = await db
        .selectFrom('inscricoes')
        .select('id')
        .where('curso_id', '=', curso.id)
        .where('email', '=', i.email)
        .where('status', '<>', 'cancelada')
        .where('id', '<>', i.id)
        .executeTakeFirst();
      if (semVaga || outra) {
        const codigo = this.codigos.decifrar(i.codigo_cifrado);
        await db
          .updateTable('inscricoes')
          .set({ pagamento: `stripe:${sessao.id} pago depois do cancelamento: reembolsar` })
          .where('id', '=', i.id)
          .execute();
        await this.aviso.avisar({
          clinicaId: i.clinica_id,
          tipo: 'inscricao',
          titulo: `Pagamento sem vaga — ${curso.titulo}`,
          texto: `${i.nome} pagou depois que a inscrição venceu e não há como reativá-la. Devolva o valor (${codigo}).`,
          link: `/app/cursos.html?curso=${curso.slug}`,
        });
        return this.divergencia({ ...base, motivo: semVaga ? 'curso_lotado' : 'reinscrito' });
      }
    }
    await this.confirmar(db, i.id, `stripe:${sessao.id}`);
    await this.auditoria.registrar({
      acao: 'inscricao.paga',
      recurso: 'inscricao',
      recursoId: i.id,
      clinicaId: i.clinica_id,
      detalhes: { sessao: sessao.id, origem, reativada: i.status === 'cancelada' },
    });
    await this.aviso.avisar({
      clinicaId: i.clinica_id,
      tipo: 'inscricao',
      titulo: `Pagamento confirmado — ${curso.titulo}`,
      texto: i.nome,
      link: `/app/cursos.html?curso=${curso.slug}`,
    });
    return { resultado: 'processado', detalhes: { ...base, status: 'confirmada' } };
  }

  // ---------------------------------------------------------------- a rotina

  /**
   * A rotina `inscricoes-pendentes` (a cada 15 minutos, docs/desenho.md, 6):
   * as pendentes com a vaga vencida. A rodada só lê; depois do commit, cada
   * uma confere a sessão na Stripe e grava numa transação própria: paga e
   * conferida, confirma; o Pix ou o boleto emitido (o webhook perdido), a
   * vaga fica segura até o vencimento; a sessão ainda aberta espera a
   * próxima rodada; o resto (vencida, sem sessão, a Stripe desligada) é
   * cancelado (`pagamento_expirado`) e libera a vaga.
   */
  private async rotinaDasPendentes(): Promise<Record<string, number>> {
    const vencidas = await this.banco
      .db()
      .selectFrom('inscricoes')
      .select(['id', 'curso_id', 'stripe_sessao_id'])
      .where('status', '=', 'pendente')
      .where('segura_vaga_ate', '<', this.calendario.agora())
      .orderBy('segura_vaga_ate')
      .limit(PENDENTES_POR_RODADA)
      .execute();
    await this.banco.depoisDoCommit(async () => {
      for (const vencida of vencidas) {
        await this.resolverVencida(vencida).catch((erro: unknown) =>
          this.logger.warn({ err: erro, inscricaoId: vencida.id }, 'A inscrição vencida ficou para a próxima rodada'),
        );
      }
    });
    return { vencidas: vencidas.length };
  }

  private async resolverVencida(vencida: { id: string; curso_id: string; stripe_sessao_id: string | null }) {
    const sessao =
      vencida.stripe_sessao_id && this.stripe.ligada()
        ? await this.stripe.lerSessaoDeCheckout(vencida.stripe_sessao_id)
        : null;
    if (sessao?.status === 'open') return;
    await this.banco.comoPlataforma(`inscricao-vencida:${vencida.id}`, async () => {
      const db = this.banco.db();
      await travarCurso(db, vencida.curso_id);
      const atual = await db
        .selectFrom('inscricoes')
        .select(['status', 'segura_vaga_ate'])
        .where('id', '=', vencida.id)
        .forUpdate()
        .executeTakeFirst();
      // O webhook chegou no meio: nada a fazer
      if (atual?.status !== 'pendente' || !atual.segura_vaga_ate || atual.segura_vaga_ate > this.calendario.agora())
        return;
      const base = { inscricao_id: vencida.id, sessao: sessao?.id ?? '' };
      if (sessao?.status === 'complete') {
        const tipo =
          sessao.payment_status === 'paid' ? 'checkout.session.async_payment_succeeded' : 'checkout.session.completed';
        await this.aplicarPagamento(db, tipo, sessao, vencida.id, vencida.curso_id, base, 'rotina');
        return;
      }
      await this.cancelarPendente(db, vencida.id, 'pagamento_expirado');
    });
  }

  // ---------------------------------------------------------------- apoio

  private async cancelarPendente(db: Trx, inscricaoId: string, motivo: string): Promise<void> {
    await db
      .updateTable('inscricoes')
      .set({
        status: 'cancelada',
        cancelada_em: this.calendario.agora(),
        cancelada_motivo: motivo,
        segura_vaga_ate: null,
        pagamento: motivo === 'pagamento_expirado' ? 'pagamento expirado' : 'pagamento não concluído',
      })
      .where('id', '=', inscricaoId)
      .execute();
    await this.auditoria.registrar({
      acao: 'inscricao.cancelar',
      recurso: 'inscricao',
      recursoId: inscricaoId,
      detalhes: { motivo },
    });
  }

  /** A inscrição pelo código, com os limites da busca: 404 (e conta o erro) quando não acha */
  private async pelaChave(bruto: string): Promise<{ codigo: string; inscricao: InscricaoDoCodigo }> {
    const { hash, codigo } = await this.codigos.hashParaBuscar(bruto, 'CUR', 'Inscrição não encontrada.');
    const { rows } = await sql<InscricaoDoCodigo>`select * from app.inscricao_do_codigo(${hash})`.execute(
      this.banco.db(),
    );
    const inscricao = rows[0];
    if (!inscricao) throw await this.codigos.errou('Inscrição não encontrada.');
    return { codigo, inscricao };
  }

  private async instrutor(db: Trx, cursoId: string): Promise<Instrutor | undefined> {
    const { rows } = await sql<Instrutor>`select * from app.instrutor_do_curso(${cursoId}::uuid)`.execute(db);
    return rows[0];
  }

  /** As vagas ocupadas, pela função que conta sem dizer quem (o público não lê inscrição nenhuma) */
  private async ocupadasNoPublico(db: Trx, cursoId: string, agora: Date): Promise<number> {
    const { rows } = await sql<{
      n: number | null;
    }>`select app.vagas_ocupadas(${cursoId}::uuid, ${agora}) as n`.execute(db);
    return rows[0]?.n ?? 0;
  }

  private async cidadesPublicas(db: Trx): Promise<Array<{ cidade: string; n: number }>> {
    const linhas = await db
      .selectFrom('cursos')
      .select((eb) => ['cidade', eb.fn.countAll<string>().as('n')])
      .where('publicado', '=', true)
      .where('cidade', 'is not', null)
      .where('cidade', '<>', '')
      .groupBy('cidade')
      .orderBy('n', 'desc')
      .orderBy('cidade')
      .execute();
    return linhas.map((l) => ({ cidade: l.cidade as string, n: Number(l.n) }));
  }

  private site(): string {
    return this.config.SITE_URL.replace(/\/+$/, '');
  }

  private linkDaInscricao(codigo: string): string {
    return `${this.site()}/inscricao/${codigo}`;
  }

  private divergencia(detalhes: Record<string, string>): DesfechoDoEvento {
    this.logger.warn(detalhes, 'Pagamento de inscrição divergente: nada mudou');
    return { resultado: 'divergente', detalhes };
  }
}

export function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] ?? nome;
}
