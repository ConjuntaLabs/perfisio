import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { Captcha } from '../../infra/captcha/captcha.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import { captchaInvalido } from '../identidade/erros.js';
import { NotificacoesService } from '../notificacoes/notificacoes.service.js';
import type { LeadDaClinicaDto, LeadDoProfissionalDto } from './dto.js';
import { acharPerfil, clinicaNaoEncontrada, profissionalNaoEncontrado } from './perfis.js';

/** O lead do site: 5 por IP por hora; 50 por clínica por dia (docs/desenho.md, 4.7.1, rota 12) */
export const LEADS_POR_IP = { limite: 5, janelaMs: HORA };
export const LEADS_POR_CLINICA = { limite: 50, janelaMs: 24 * HORA };

/** O lead que o site grava (L1 §4.5, item 18): a métrica do superadmin conta esta origem */
export const ORIGEM_DO_SITE = 'Site PerFisio';

/**
 * Os contatos do site (docs/desenho.md, 4.7.1, rotas 12 e 13): o pedido de
 * avaliação no perfil do profissional e o formulário da página da clínica.
 * Captcha e limite (R12); o nome sem < e > (R5). A clínica de destino é
 * achada pela leitura pública, e o lead grava pela fronteira dela, de
 * nenhuma outra (2.6), com o aviso no sino na mesma transação.
 */
@Injectable()
export class LeadsPublicosService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly captcha: Captcha,
    private readonly limitador: Limitador,
    private readonly notificacoes: NotificacoesService,
  ) {}

  /** POST /api/public/leads-profissional: o lead da clínica do perfil, no nome do profissional */
  async doProfissional(dto: LeadDoProfissionalDto): Promise<{ ok: true }> {
    await this.antes(dto.captcha);
    const perfil = await this.banco.lerComoPublico((db) => acharPerfil(db, dto.fisio_id, { seguirAntigo: true }));
    if (!perfil) throw profissionalNaoEncontrado();
    await this.gravar(perfil.clinica_id, {
      nome: dto.nome,
      telefone: dto.telefone ?? null,
      interesse: 'Avaliação fisioterapêutica',
      obs: dto.obs ?? null,
      fisio_id: perfil.id,
    });
    await this.notificacoes.notificar({
      clinicaId: perfil.clinica_id,
      fisioId: perfil.id,
      tipo: 'lead',
      titulo: 'Novo contato pelo seu perfil',
      texto: `${dto.nome} pediu uma avaliação${dto.telefone ? ` · ${dto.telefone}` : ''}.`,
      link: '/app/crm.html',
    });
    return { ok: true };
  }

  /** POST /api/public/leads: o lead da clínica no ar, pela página dela */
  async daClinica(dto: LeadDaClinicaDto): Promise<{ ok: true }> {
    await this.antes(dto.captcha);
    const clinica = await this.banco.lerComoPublico((db) =>
      db.selectFrom('clinicas').select('id').where('id', '=', dto.clinica_id).executeTakeFirst(),
    );
    if (!clinica) throw clinicaNaoEncontrada();
    await this.gravar(clinica.id, {
      nome: dto.nome,
      telefone: dto.telefone ?? null,
      interesse: dto.interesse ?? null,
      obs: dto.obs ?? null,
      fisio_id: null,
    });
    await this.notificacoes.notificar({
      clinicaId: clinica.id,
      tipo: 'lead',
      titulo: 'Novo contato pelo site da clínica',
      texto: `${dto.nome}${dto.interesse ? ` · ${dto.interesse}` : ''}${dto.telefone ? ` · ${dto.telefone}` : ''}`,
      link: '/app/crm.html',
    });
    return { ok: true };
  }

  private async antes(token: string | undefined): Promise<void> {
    const { ip } = this.contexto.atual();
    const limite = await this.limitador.registrar(`lead-do-site:ip:${ip ?? '-'}`, LEADS_POR_IP);
    if (!limite.permitido) throw erroDeLimite(limite);
    if (!(await this.captcha.verificar(token, ip))) throw captchaInvalido();
  }

  /** O lead sob a fronteira da clínica de destino (2.6), com o limite por clínica e a auditoria */
  private async gravar(
    clinicaId: string,
    lead: {
      nome: string;
      telefone: string | null;
      interesse: string | null;
      obs: string | null;
      fisio_id: string | null;
    },
  ): Promise<void> {
    const limite = await this.limitador.registrar(`lead-do-site:clinica:${clinicaId}`, LEADS_POR_CLINICA);
    if (!limite.permitido) {
      throw new ErroDeNegocio(
        'LIMITE_DE_TENTATIVAS',
        'Esta clínica recebeu muitos contatos hoje. Tente de novo amanhã ou fale pelo telefone.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    await this.banco.atualizarContexto({ clinicaId, escopo: undefined });
    const criado = await this.banco
      .db()
      .insertInto('leads')
      .values({ clinica_id: clinicaId, origem: ORIGEM_DO_SITE, ...lead })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.auditoria.registrar({
      acao: 'lead.criar',
      recurso: 'lead',
      recursoId: criado.id,
      detalhes: { origem: 'site', fisio_id: lead.fisio_id },
    });
  }
}
