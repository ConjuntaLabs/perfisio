import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { ArmazenamentoPublico } from '../../infra/arquivos/armazenamento-publico.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Calendario } from '../../infra/datas/calendario.js';
import { LINHAS_PARA_O_TETO } from '../../infra/listas/teto.js';
import { numeroComoAntes, reaisComoAntes } from '../../infra/numeros/numeros.js';
import type { AlterarFichaDto, CriarFichaDto } from '../equipe/dto.js';
import { FichasService } from '../equipe/fichas.service.js';
import { slugificar } from '../equipe/slugs.js';
import { clinicaDesconhecida, fichaNaoEncontrada, naClinica } from './comum.js';
import type { CriarFichaAdminDto } from './dto.js';

/** O caminho do perfil no site, pensado para o SEO local (caminhoPerfil, S:4578) */
export function caminhoDoPerfil(slug: string, cidade: string | null): string {
  const c = slugificar(cidade);
  return c ? `/fisioterapeuta-${c}/${slug}` : `/fisioterapeuta/${slug}`;
}

const sem = (url: string) => url.replace(/\/+$/, '');

/**
 * As fichas de todas as clínicas no painel do superadmin (docs/desenho.md, 4,
 * P5, rotas 19–24). Criar, alterar, excluir e trocar o username usam o
 * serviço da equipe (P2) com a clínica da ficha no contexto, sem sair da
 * plataforma: as mesmas regras (a cidade do IBGE, o `publico` só na ficha que
 * carrega o perfil, o username único na transação, a passagem do perfil na
 * exclusão) e a auditoria na trilha da clínica.
 */
@Injectable()
export class AdminFichasService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly fichas: FichasService,
    private readonly auditoria: AuditoriaService,
    private readonly calendario: Calendario,
    private readonly publico: ArmazenamentoPublico,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /**
   * GET /api/admin/fisios: as fichas com a clínica, as sessões agendadas de
   * hoje (São Paulo) em diante, e os endereços prontos do perfil no site e do
   * link curto (do SITE_URL e do CURTO_URL).
   */
  async listar(): Promise<Array<Record<string, unknown>>> {
    const hoje = this.calendario.hoje();
    const linhas = await this.banco
      .db()
      .selectFrom('fisios as f')
      .innerJoin('clinicas as c', 'c.id', 'f.clinica_id')
      .select((eb) => [
        'f.id',
        'f.clinica_id',
        'f.nome',
        'f.crefito',
        'f.esp',
        'f.cor',
        'f.comissao',
        'f.ativo',
        'f.publico',
        'f.especialidades',
        'f.domiciliar',
        'f.bairro',
        'f.cidade',
        'f.valor_consulta',
        'f.whatsapp',
        'f.bio',
        'f.tratamentos',
        'f.regioes',
        'f.instagram',
        'f.lat',
        'f.lng',
        'f.excluido_em',
        'f.slug',
        'f.foto_chave',
        sql<boolean>`c.excluida_em is not null`.as('clinica_excluida'),
        'c.ativa as clinica_ativa',
        'c.nome as clinica_nome',
        eb
          .selectFrom('agendamentos as a')
          .select((e) => e.fn.countAll<string>().as('n'))
          .whereRef('a.clinica_id', '=', 'f.clinica_id')
          .whereRef('a.fisio_id', '=', 'f.id')
          .where('a.status', '=', 'agendada')
          .where('a.excluido_em', 'is', null)
          .where('a.data', '>=', sql<string>`${hoje}::date`)
          .as('sessoes_futuras'),
      ])
      .orderBy('c.nome')
      .orderBy('f.nome')
      .orderBy('f.id')
      .limit(LINHAS_PARA_O_TETO)
      .execute();
    const site = sem(this.config.SITE_URL);
    const curto = sem(this.config.CURTO_URL);
    return linhas.map(({ foto_chave, comissao, valor_consulta, lat, lng, sessoes_futuras, ...f }) => ({
      ...f,
      comissao: numeroComoAntes(comissao),
      preco: valor_consulta === null ? '' : `${reaisComoAntes(valor_consulta)} por consulta`,
      valor_consulta: numeroComoAntes(valor_consulta),
      lat: numeroComoAntes(lat),
      lng: numeroComoAntes(lng),
      tem_foto: foto_chave !== null,
      foto_url: foto_chave ? this.publico.urlPublica(foto_chave) : null,
      sessoes_futuras: Number(sessoes_futuras ?? 0),
      url_publica: f.slug ? `${site}${caminhoDoPerfil(f.slug, f.cidade)}` : null,
      url_curta: f.slug ? `${curto}/${f.slug}` : null,
    }));
  }

  /** POST /api/admin/fisios: a ficha nova na clínica, com o username na mesma transação */
  async criar(dto: CriarFichaAdminDto): Promise<{ id: string; nome: string }> {
    const { clinica_id: clinicaId, ...campos } = dto;
    const clinica = await this.banco
      .db()
      .selectFrom('clinicas')
      .select('id')
      .where('id', '=', clinicaId)
      .executeTakeFirst();
    if (!clinica) throw clinicaDesconhecida();
    // Sem e-mail, o cadastro da equipe não cria acesso: só a ficha
    const ficha = await naClinica(this.banco, this.contexto, clinicaId, () =>
      this.fichas.criar({ ...campos, email: null, senha: null } as CriarFichaDto),
    );
    return { id: ficha.id, nome: ficha.nome };
  }

  /** PUT /api/admin/fisios/:id: só o que veio muda; `publico` só na ficha que carrega o perfil */
  async alterar(fichaId: string, dto: AlterarFichaDto): Promise<{ ok: true }> {
    const clinicaId = await this.clinicaDaFicha(fichaId);
    await naClinica(this.banco, this.contexto, clinicaId, () => this.fichas.alterar(fichaId, dto));
    return { ok: true };
  }

  /**
   * DELETE /api/admin/fisios/:id: a exclusão lógica da equipe (R17), com o
   * perfil passado à herdeira e o login de fisio desta ficha removido (as
   * sessões caem se a pessoa ficou sem vínculo nenhum).
   */
  async excluir(fichaId: string): Promise<{ ok: true; nome: string; logins_bloqueados: number }> {
    const clinicaId = await this.clinicaDaFicha(fichaId, 'Profissional não encontrado ou já excluído.');
    const r = await naClinica(this.banco, this.contexto, clinicaId, () => this.fichas.excluirPelaPlataforma(fichaId));
    return { ok: true, nome: r.nome, logins_bloqueados: r.vinculoRemovido ? 1 : 0 };
  }

  /**
   * POST /api/admin/fisios/:id/restaurar: volta à equipe, ativa; o perfil
   * público continua desligado e o login removido não volta sozinho.
   */
  async restaurar(fichaId: string): Promise<{ ok: true; nome: string }> {
    const ficha = await this.banco
      .db()
      .updateTable('fisios')
      .set({ excluido_em: null, ativo: true, publico: false })
      .where('id', '=', fichaId)
      .where('excluido_em', 'is not', null)
      .returning(['id', 'nome', 'clinica_id'])
      .executeTakeFirst();
    if (!ficha) throw fichaNaoEncontrada('Profissional não está nos excluídos.');
    await this.auditoria.registrar({
      acao: 'ficha.restaurar',
      recurso: 'ficha',
      recursoId: ficha.id,
      clinicaId: ficha.clinica_id,
    });
    return { ok: true, nome: ficha.nome };
  }

  /** PUT /api/admin/fisios/:id/slug: o username de qualquer ficha viva, com o anterior virando apelido */
  async trocarSlug(fichaId: string, slug: string): Promise<{ slug: string; mudou: boolean; anterior?: string | null }> {
    const clinicaId = await this.clinicaDaFicha(fichaId);
    return naClinica(this.banco, this.contexto, clinicaId, () => this.fichas.trocarSlug(fichaId, slug));
  }

  /** A clínica de uma ficha viva (404 senão) */
  private async clinicaDaFicha(fichaId: string, frase?: string): Promise<string> {
    const ficha = await this.banco
      .db()
      .selectFrom('fisios')
      .select('clinica_id')
      .where('id', '=', fichaId)
      .where('excluido_em', 'is', null)
      .executeTakeFirst();
    if (!ficha) throw fichaNaoEncontrada(frase);
    return ficha.clinica_id;
  }
}
