import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { CONFIG, type Config } from '../../config/config.js';
import { ContextoService, type ContextoRequisicao, type TipoConta } from '../contexto/contexto.js';
import { ErroDeNegocio } from '../erros/erro-de-negocio.js';
import { ACESSO, PLANO, SEM_IMPERSONACAO, type PlanoDaClinica, type RegraDeAcesso } from './decoradores.js';
import {
  clinicaDesativada,
  emailNaoVerificado,
  naImpersonacao,
  naoAutenticado,
  semPermissao,
  semPlano,
  semVinculo,
  sessaoEncerrada,
} from './erros.js';
import { SessoesService, type AcessoAClinica } from './sessoes.service.js';

export { naoAutenticado, semPermissao } from './erros.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * O Bearer, só do header. Nunca da URL (`?t=`, R10): a query vai para log
 * de proxy, histórico e Referer.
 */
export function bearerDe(requisicao: Request): string | undefined {
  const cabecalho = requisicao.headers.authorization;
  if (typeof cabecalho !== 'string') return undefined;
  const [esquema, token, ...resto] = cabecalho.trim().split(/\s+/);
  if (resto.length > 0 || !token || esquema?.toLowerCase() !== 'bearer') return undefined;
  return token;
}

/** O que impede de usar a clínica do vínculo (docs/desenho.md, 3.1, passo 5); nada = pode */
function problemaDoAcesso(acesso: AcessoAClinica): ErroDeNegocio | undefined {
  // Clínica excluída e ficha excluída: 401, como o antigo (S:912, S:915)
  if (acesso.excluida) return sessaoEncerrada();
  if (!acesso.ativa) return clinicaDesativada();
  if (acesso.papel === 'fisio' && acesso.fichaExcluida) return sessaoEncerrada();
  return undefined;
}

function clinicaDoAcesso(acesso: AcessoAClinica): Partial<ContextoRequisicao> {
  return { clinicaId: acesso.clinicaId, papel: acesso.papel, fisioId: acesso.fisioId ?? undefined };
}

/**
 * O guard único de acesso, registrado como APP_GUARD depois do limite de
 * requisições (a enxurrada para antes de custar consulta ao banco). Fechado
 * por padrão: a rota sem decorador de acesso responde 401. Na ordem de
 * docs/desenho.md, 3.1:
 *
 * 1. o decorador da rota (@Publico, @DoPublico, @SessaoOpcional, @DaConta,
 *    @DoUsuario, @DaClinica, @DaPlataforma);
 * 2. o Bearer do header;
 * 3. a sessão no banco, a cada requisição (app.sessao_do_token): do tipo da
 *    rota, viva, de conta no ar; o prazo estica;
 * 4. a impersonação só vale nas rotas de clínica e da própria conta, sempre
 *    na clínica dela, e nunca nas @DaPlataforma e @SemImpersonacao;
 * 5. a clínica: o X-Clinica ou a padrão, pelo vínculo (app.acesso_a_clinica);
 * 6. o papel, numa lista de permitidos, e o add-on da rota (@ComPlano);
 * 7. o contexto, que a transação leva ao Postgres.
 *
 * Os guards rodam antes dos interceptors: o contexto já está no lugar
 * quando o TransacaoInterceptor abre a transação. A rota é a mesma em
 * qualquer caixa (/API/me), e a regra é a do handler: o caminho não decide
 * nada aqui (R0).
 */
@Injectable()
export class AcessoGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly contexto: ContextoService,
    private readonly sessoes: SessoesService,
    @Inject(CONFIG) private readonly config: Pick<Config, 'CONTA_EXIGE_EMAIL_VERIFICADO'>,
  ) {}

  async canActivate(execucao: ExecutionContext): Promise<boolean> {
    if (execucao.getType() !== 'http') return true;
    const alvos = [execucao.getHandler(), execucao.getClass()];
    const regra = this.reflector.getAllAndOverride<RegraDeAcesso | undefined>(ACESSO, alvos);
    if (!regra) throw naoAutenticado();
    const requisicao = execucao.switchToHttp().getRequest<Request>();

    switch (regra.tipo) {
      case 'publico':
        if (regra.escopoPublico) this.contexto.definir({ escopo: 'publico' });
        return true;
      case 'sessao-opcional':
        await this.sessaoOpcional(requisicao, regra.conta);
        return true;
      case 'conta':
        await this.daConta(requisicao, regra.verificada);
        return true;
      default: {
        const semImpersonacao = this.reflector.getAllAndOverride<boolean | undefined>(SEM_IMPERSONACAO, alvos);
        const plano = this.reflector.getAllAndOverride<PlanoDaClinica | undefined>(PLANO, alvos);
        await this.daEquipe(requisicao, regra, semImpersonacao === true, plano);
        return true;
      }
    }
  }

  /** Um Bearer válido do tipo entra no contexto; qualquer problema na sessão vale como visitante. */
  private async sessaoOpcional(requisicao: Request, tipo: TipoConta): Promise<void> {
    const token = bearerDe(requisicao);
    if (!token) return;
    try {
      const { sessao } = await this.sessoes.conferir(token, tipo);
      // A impersonação não serve de sessão fora das rotas de clínica
      if (sessao.impersonacaoClinicaId) return;
      this.contexto.definir({ usuarioId: sessao.donoId, tipoConta: tipo, sessaoId: sessao.sessaoId });
    } catch (erro) {
      if (erro instanceof ErroDeNegocio && erro.getStatus() === 401) return;
      throw erro;
    }
  }

  private async daConta(requisicao: Request, verificada: boolean): Promise<void> {
    const token = bearerDe(requisicao);
    if (!token) throw naoAutenticado();
    const { sessao } = await this.sessoes.conferir(token, 'conta');
    // CONTA_EXIGE_EMAIL_VERIFICADO=0 desliga a exigência (docs/desenho.md, 10, item 5, à espera do produto)
    if (verificada && this.config.CONTA_EXIGE_EMAIL_VERIFICADO && !sessao.emailVerificado) throw emailNaoVerificado();
    this.contexto.definir({ usuarioId: sessao.donoId, tipoConta: 'conta', sessaoId: sessao.sessaoId });
  }

  private async daEquipe(
    requisicao: Request,
    regra: Extract<RegraDeAcesso, { tipo: 'usuario' | 'clinica' | 'plataforma' }>,
    semImpersonacao: boolean,
    plano?: PlanoDaClinica,
  ): Promise<void> {
    const token = bearerDe(requisicao);
    if (!token) throw naoAutenticado();
    const pedida = this.clinicaPedida(requisicao);
    const { sessao, acesso } = await this.sessoes.conferir(
      token,
      'staff',
      regra.tipo === 'plataforma' ? undefined : { pedida: pedida && UUID.test(pedida) ? pedida : null },
    );
    const impersonando = sessao.impersonacaoClinicaId !== null;
    if (impersonando && (regra.tipo === 'plataforma' || semImpersonacao)) throw naImpersonacao();
    const base: Partial<ContextoRequisicao> = {
      usuarioId: sessao.donoId,
      tipoConta: 'staff',
      sessaoId: sessao.sessaoId,
      impersonacao: impersonando || undefined,
    };

    if (regra.tipo === 'plataforma') {
      // A flag vem do banco a cada requisição: o superadmin rebaixado para na hora (R14)
      if (!sessao.superadmin) throw semPermissao();
      this.contexto.definir({ ...base, escopo: 'plataforma', superadmin: true });
      return;
    }
    // Um X-Clinica que não é uuid não aponta clínica nenhuma
    if (pedida && !UUID.test(pedida)) throw semVinculo();

    // O superadmin não tem vínculo com clínica: só a impersonação abre uma
    if (sessao.superadmin && !impersonando) {
      if (regra.tipo === 'clinica' || pedida) throw semVinculo();
      this.contexto.definir(base);
      return;
    }

    const problema = acesso ? problemaDoAcesso(acesso) : undefined;
    if (regra.tipo === 'usuario') {
      // A clínica pedida que não serve (sem vínculo, fora do ar) dá sem_vinculo, e o front
      // volta à de origem; sem o header, a clínica padrão entra no contexto se estiver no ar
      if (pedida && (!acesso || problema)) throw semVinculo();
      this.contexto.definir({ ...base, ...(acesso && !problema ? clinicaDoAcesso(acesso) : {}) });
      return;
    }

    if (!acesso) throw semVinculo();
    if (problema) throw problema;
    if (regra.papeis.length > 0 && !regra.papeis.includes(acesso.papel)) throw semPermissao();
    if (plano && !(plano === 'cursos' ? acesso.planoCursos : acesso.planoSocial)) throw semPlano(plano);
    this.contexto.definir({ ...base, ...clinicaDoAcesso(acesso) });
  }

  private clinicaPedida(requisicao: Request): string | null {
    const cabecalho = requisicao.headers['x-clinica'];
    const valor = Array.isArray(cabecalho) ? cabecalho[0] : cabecalho;
    const pedida = valor?.trim().toLowerCase();
    return pedida ? pedida : null;
  }
}
