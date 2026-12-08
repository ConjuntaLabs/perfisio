import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { CONFIG, type Config } from '../../config/config.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { acharPerfil, UUID } from './perfis.js';
import { qrEmSvg, SVG_VAZIO } from './qrcode.js';

/** O SVG fica um dia em cache (= antigo): o endereço do QR é o username atual */
const CACHE_DO_QR = 'public, max-age=86400';

/** O que a rota responde: o SVG do QR, ou o SVG vazio com 404 */
export interface SvgDoQr {
  status: number;
  svg: string;
}

/** "ana.svg" → "ana"; sem o .svg, nada */
function semSvg(arquivo: string): string | null {
  const achado = /^(.{1,70})\.svg$/i.exec(arquivo);
  return achado?.[1] ?? null;
}

/**
 * Os QR codes do cartaz (docs/desenho.md, 4.7.1, rotas 18 e 19): o do perfil
 * leva ao link curto com o username atual ({CURTO_URL}/{slug}, mesmo pedido
 * pelo antigo); o da clínica, ao domínio próprio ativo ou à página dela no
 * site. Só o perfil público e a clínica no ar (o escopo público).
 */
@Injectable()
export class QrCodesService {
  constructor(
    private readonly banco: BancoService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** GET /api/public/qrcode/:slug.svg */
  async doPerfil(arquivo: string): Promise<SvgDoQr> {
    const valor = semSvg(arquivo);
    const perfil = valor ? await acharPerfil(this.banco.db(), valor, { seguirAntigo: true }) : null;
    if (!perfil?.slug) return { status: HttpStatus.NOT_FOUND, svg: SVG_VAZIO };
    return { status: HttpStatus.OK, svg: qrEmSvg(`${this.config.CURTO_URL.replace(/\/+$/, '')}/${perfil.slug}`) };
  }

  /** GET /api/public/qrcode-clinica/:slug.svg */
  async daClinica(arquivo: string): Promise<SvgDoQr> {
    const valor = semSvg(arquivo)?.toLowerCase();
    if (!valor) return { status: HttpStatus.NOT_FOUND, svg: SVG_VAZIO };
    const consulta = this.banco.db().selectFrom('clinicas').select(['slug', 'dominio', 'dominio_status']);
    const c = await (
      UUID.test(valor)
        ? consulta.where((eb) => eb.or([eb('slug', '=', valor), eb('id', '=', valor)]))
        : consulta.where('slug', '=', valor)
    ).executeTakeFirst();
    if (!c?.slug) return { status: HttpStatus.NOT_FOUND, svg: SVG_VAZIO };
    const alvo =
      c.dominio && c.dominio_status === 'ativo'
        ? `https://${c.dominio}`
        : `${this.config.SITE_URL.replace(/\/+$/, '')}/clinica/${c.slug}`;
    return { status: HttpStatus.OK, svg: qrEmSvg(alvo) };
  }

  responder(resposta: Response, { status, svg }: SvgDoQr): void {
    resposta.status(status).type('image/svg+xml');
    if (status === HttpStatus.OK) resposta.setHeader('Cache-Control', CACHE_DO_QR);
    resposta.send(svg);
  }
}
