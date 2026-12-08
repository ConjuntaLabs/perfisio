import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import type { Trx } from '../../infra/banco/banco.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { CodigosPublicos } from '../../infra/codigos/codigos.js';
import { ReenvioDeCodigo } from '../../infra/codigos/reenvio.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { EmailService } from '../../infra/email/email.service.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { padraoDeBusca } from '../../infra/listas/busca.js';
import { cidadeOpcional, travarEmail } from '../cursos/comum.js';
import { primeiroNome } from '../cursos/inscricoes.service.js';
import { slugificar } from '../equipe/slugs.js';
import { captchaInvalido } from '../identidade/erros.js';
import { AvisoNaClinica } from '../notificacoes/aviso-na-clinica.js';
import { MODALIDADES_DE_VAGA, TIPOS_DE_VAGA, type CandidaturaDto, type FiltroDasVagasDto } from './dto.js';
import { hostsDosPerfis, usernameDoLink } from './perfil-do-candidato.js';
import { vagaNaoEncontrada, vagaNaSaida } from './vagas.service.js';

/** Candidatar: 5 por IP por hora (docs/desenho.md, 4, P6, "Limites da P6") */
export const CANDIDATURAS_POR_IP = { limite: 5, janelaMs: HORA };

/**
 * O quadro público das vagas e a candidatura (docs/desenho.md, 4, P6, rotas
 * 31–34): o quadro lê no escopo público (a vaga publicada, de clínica no ar,
 * dentro do prazo pelo dia de São Paulo); a candidatura grava sob a
 * fronteira da clínica da vaga (2.6). O e-mail repetido dá 409 sem o código,
 * que vai para a caixa (L2-6).
 */
@Injectable()
export class CandidaturasService {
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
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** GET /api/public/vagas (= antigo, S:3421, sem `candidatos`: L2-17) */
  async publicas(filtro: FiltroDasVagasDto) {
    const db = this.banco.db();
    let consulta = db
      .selectFrom('vagas as v')
      .innerJoin('clinicas as cl', 'cl.id', 'v.clinica_id')
      .selectAll('v')
      .select(['cl.nome as clinica_nome', 'cl.slug as clinica_slug']);
    const cidades = await this.cidadesPublicas(db);
    if (filtro.cidade) {
      const alvo = cidades.find((c) => slugificar(c.cidade) === slugificar(filtro.cidade));
      consulta = consulta.where('v.cidade', '=', alvo?.cidade ?? '\u0000');
    }
    if (filtro.tipo && (TIPOS_DE_VAGA as readonly string[]).includes(filtro.tipo)) {
      consulta = consulta.where('v.tipo', '=', filtro.tipo);
    }
    if (filtro.modalidade && (MODALIDADES_DE_VAGA as readonly string[]).includes(filtro.modalidade)) {
      consulta = consulta.where('v.modalidade', '=', filtro.modalidade);
    }
    if (filtro.q) {
      const padrao = padraoDeBusca(filtro.q);
      consulta = consulta.where((eb) =>
        eb.or([
          eb('v.titulo', 'ilike', padrao),
          eb('v.resumo', 'ilike', padrao),
          eb('v.especialidade', 'ilike', padrao),
          eb('v.empresa', 'ilike', padrao),
        ]),
      );
    }
    const vagas = await consulta.orderBy('v.criado_em', 'desc').limit(200).execute();
    const tipos = await db
      .selectFrom('vagas')
      .select((eb) => ['tipo', eb.fn.countAll<string>().as('n')])
      .groupBy('tipo')
      .orderBy('tipo')
      .execute();
    return {
      vagas: vagas.map((v) => ({ ...vagaNaSaida(v), clinica_nome: v.clinica_nome, clinica_slug: v.clinica_slug })),
      cidades,
      tipos: tipos.map((t) => ({ tipo: t.tipo, n: Number(t.n) })),
    };
  }

  /** GET /api/public/vagas/:slug (= antigo, S:3453, com o `clinica_slug`) */
  async publica(slug: string) {
    const v = await this.banco
      .db()
      .selectFrom('vagas as v')
      .innerJoin('clinicas as cl', 'cl.id', 'v.clinica_id')
      .selectAll('v')
      .select(['cl.nome as clinica_nome', 'cl.slug as clinica_slug', 'cl.telefone as clinica_telefone'])
      .where('v.slug', '=', slug.trim().toLowerCase())
      .executeTakeFirst();
    if (!v) throw vagaNaoEncontrada();
    return {
      ...vagaNaSaida(v),
      clinica_nome: v.clinica_nome,
      clinica_slug: v.clinica_slug,
      clinica_telefone: v.clinica_telefone,
    };
  }

  /** POST /api/public/vagas/:slug/candidatar (201) */
  async candidatar(slug: string, dto: CandidaturaDto) {
    const { ip, usuarioId, tipoConta } = this.contexto.atual();
    const limite = await this.limitador.registrar(`candidatar:ip:${ip ?? '-'}`, CANDIDATURAS_POR_IP);
    if (!limite.permitido) throw erroDeLimite(limite);
    if (!(await this.captcha.verificar(dto.captcha, ip))) throw captchaInvalido();

    const vaga = await this.banco.lerComoPublico((db) =>
      db
        .selectFrom('vagas as v')
        .innerJoin('clinicas as cl', 'cl.id', 'v.clinica_id')
        .select(['v.id', 'v.clinica_id', 'v.titulo', 'v.slug', 'v.aberta', 'v.empresa', 'cl.nome as clinica_nome'])
        .where('v.slug', '=', slug.trim().toLowerCase())
        .executeTakeFirst(),
    );
    if (!vaga) throw vagaNaoEncontrada();
    if (!vaga.aberta) {
      throw new ErroDeNegocio('VAGA_FECHADA', 'Esta vaga não está mais recebendo candidaturas.', HttpStatus.CONFLICT);
    }
    const perfilSlug = dto.perfil_url ? await this.perfilPublico(dto.perfil_url) : null;

    // A escrita pública numa clínica: a fronteira dela e de nenhuma outra
    await this.banco.atualizarContexto({ clinicaId: vaga.clinica_id, escopo: undefined });
    const db = this.banco.db();
    await travarEmail(db, `candidatura:${vaga.id}`, dto.email);
    const existente = await db
      .selectFrom('candidaturas')
      .select(['nome', 'codigo_cifrado'])
      .where('vaga_id', '=', vaga.id)
      .where('email', '=', dto.email)
      .executeTakeFirst();
    if (existente) {
      const codigo = this.codigos.decifrar(existente.codigo_cifrado);
      await this.reenvio.reenviar(dto.email, {
        Nome: primeiroNome(existente.nome),
        OQue: `se candidatar a ${vaga.titulo}`,
        Codigo: codigo,
        Link: this.linkDaCandidatura(codigo),
      });
      throw new ErroDeNegocio(
        'JA_CANDIDATO',
        'Você já se candidatou a esta vaga. Enviamos o código de acesso para o seu e-mail.',
        HttpStatus.CONFLICT,
        'email',
      );
    }

    const id = randomUUID();
    const { codigo, hash, cifrado } = this.codigos.novo('VAG');
    await db
      .insertInto('candidaturas')
      .values({
        id,
        clinica_id: vaga.clinica_id,
        vaga_id: vaga.id,
        conta_id: tipoConta === 'conta' && usuarioId ? usuarioId : null,
        codigo_hash: hash,
        codigo_cifrado: cifrado,
        nome: dto.nome,
        email: dto.email,
        telefone: dto.telefone,
        crefito: dto.crefito ?? null,
        cidade: await cidadeOpcional(db, dto.cidade),
        perfil_url: dto.perfil_url ?? null,
        perfil_slug: perfilSlug,
        mensagem: dto.mensagem ?? null,
      })
      .execute();
    await this.auditoria.registrar({
      acao: 'candidatura.criar',
      recurso: 'candidatura',
      recursoId: id,
      detalhes: { vaga_id: vaga.id, perfil: perfilSlug !== null },
    });
    await this.aviso.avisar({
      clinicaId: vaga.clinica_id,
      tipo: 'candidatura',
      titulo: `Candidatura para ${vaga.titulo}`,
      texto: `${dto.nome}${dto.crefito ? ` · ${dto.crefito}` : ''}`,
      link: `/app/vagas.html?vaga=${vaga.slug}`,
    });
    await this.email.enviarModelo('candidatura_recebida', dto.email, {
      Nome: primeiroNome(dto.nome),
      Vaga: vaga.titulo,
      Empresa: vaga.empresa ?? vaga.clinica_nome,
      Codigo: codigo,
      CandidaturaURL: this.linkDaCandidatura(codigo),
    });
    return { codigo, status: 'nova' };
  }

  /** GET /api/public/candidatura/:codigo (= antigo, L2 §2.3), com os limites da busca por código */
  async doCodigo(bruto: string) {
    const { hash, codigo } = await this.codigos.hashParaBuscar(bruto, 'VAG', 'Candidatura não encontrada.');
    const { rows } = await sql<Record<string, unknown>>`select * from app.candidatura_do_codigo(${hash})`.execute(
      this.banco.db(),
    );
    const k = rows[0];
    if (!k) throw await this.codigos.errou('Candidatura não encontrada.');
    return { codigo, ...k };
  }

  /**
   * As candidaturas da conta (= antigo, S:3532): as ligadas à conta e, só com
   * o e-mail dela verificado, as feitas com aquele e-mail (L2-6).
   */
  async daConta() {
    const { rows } = await sql<{ codigo_cifrado: string } & Record<string, unknown>>`
      select * from app.candidaturas_da_conta()`.execute(this.banco.db());
    return rows.map(({ codigo_cifrado, ...k }) => ({ codigo: this.codigos.decifrar(codigo_cifrado), ...k }));
  }

  /**
   * O username do perfil público do link que o candidato disse: só de um
   * host nosso (L2-12), de um perfil publicado (pelo username atual, ou por
   * um antigo, que leva ao atual).
   */
  private async perfilPublico(link: string): Promise<string | null> {
    const username = usernameDoLink(link, hostsDosPerfis(this.config.SITE_URL, this.config.CURTO_URL));
    if (!username) return null;
    return this.banco.lerComoPublico(async (db) => {
      const atual = await db.selectFrom('fisios').select('slug').where('slug', '=', username).executeTakeFirst();
      if (atual?.slug) return atual.slug;
      const antigo = await db
        .selectFrom('fisio_slugs_antigos as a')
        .innerJoin('fisios as f', (j) => j.onRef('f.clinica_id', '=', 'a.clinica_id').onRef('f.id', '=', 'a.fisio_id'))
        .select('f.slug')
        .where('a.slug', '=', username)
        .executeTakeFirst();
      return antigo?.slug ?? null;
    });
  }

  private async cidadesPublicas(db: Trx): Promise<Array<{ cidade: string; n: number }>> {
    const linhas = await db
      .selectFrom('vagas')
      .select((eb) => ['cidade', eb.fn.countAll<string>().as('n')])
      .where('cidade', 'is not', null)
      .where('cidade', '<>', '')
      .groupBy('cidade')
      .orderBy('n', 'desc')
      .orderBy('cidade')
      .execute();
    return linhas.map((l) => ({ cidade: l.cidade as string, n: Number(l.n) }));
  }

  private linkDaCandidatura(codigo: string): string {
    return `${this.config.SITE_URL.replace(/\/+$/, '')}/candidatura/${codigo}`;
  }
}
