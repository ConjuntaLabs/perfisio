import { HttpStatus, Injectable } from '@nestjs/common';
import { isEmail, isUUID } from 'class-validator';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { Cifra } from '../../infra/cripto/cripto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { erroDeLimite, HORA, Limitador } from '../../infra/limites/limitador.js';
import type { DescadastroDto } from './dto.js';
import { descadastroConfere } from './texto-da-campanha.js';

/** As tentativas por IP: o HMAC de 256 bits não se adivinha, mas a rota é anônima (R12) */
export const DESCADASTROS_POR_IP = { limite: 30, janelaMs: HORA };

function linkInvalido(): ErroDeNegocio {
  return new ErroDeNegocio(
    'DESCADASTRO_INVALIDO',
    'Este link de descadastro não vale. Use o link do e-mail mais recente.',
    HttpStatus.BAD_REQUEST,
  );
}

/**
 * POST /api/public/descadastro (docs/desenho.md, 4, P4, rota 29; R18): a
 * página /descadastro do site manda o que veio no link do rodapé da
 * campanha. O HMAC confere a clínica e o e-mail (qualquer coisa errada dá a
 * mesma resposta); a clínica entra no contexto e o pedido é gravado sob a
 * fronteira dela, e de nenhuma outra (2.6). Os envios ainda na fila para
 * esse e-mail saem dela. Pedir de novo não muda nada e responde o mesmo.
 */
@Injectable()
export class DescadastroService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly cifra: Cifra,
    private readonly limitador: Limitador,
  ) {}

  async descadastrar(dto: DescadastroDto): Promise<{ ok: true }> {
    const { ip } = this.contexto.atual();
    const limite = await this.limitador.registrar(`descadastro:ip:${ip ?? 'desconhecido'}`, DESCADASTROS_POR_IP);
    if (!limite.permitido) throw erroDeLimite(limite);

    const clinicaId = dto.c?.trim().toLowerCase() ?? '';
    const email = dto.e?.trim().toLowerCase() ?? '';
    const assinatura = dto.h?.trim() ?? '';
    if (
      !isUUID(clinicaId, 'all') ||
      !isEmail(email) ||
      !/^[0-9a-f]{64}$/i.test(assinatura) ||
      !descadastroConfere(this.cifra, clinicaId, email, assinatura)
    ) {
      throw linkInvalido();
    }

    // A escrita pública numa clínica: a fronteira dela e de nenhuma outra
    await this.banco.atualizarContexto({ clinicaId, escopo: undefined });
    const db = this.banco.db();
    const novo = await db
      .insertInto('descadastros')
      .values({ clinica_id: clinicaId, email })
      .onConflict((oc) => oc.columns(['clinica_id', 'email']).doNothing())
      .returning('email')
      .executeTakeFirst();
    const fila = await db
      .updateTable('campanha_envios')
      .set({ status: 'descadastrado' })
      .where('clinica_id', '=', clinicaId)
      .where('email', '=', email)
      .where('status', '=', 'pendente')
      .executeTakeFirst();
    if (novo) {
      // Sem o e-mail nos detalhes: a linha de descadastros é o registro
      await this.auditoria.registrar({
        acao: 'descadastro.criar',
        recurso: 'descadastro',
        clinicaId,
        detalhes: { envios_retirados: Number(fila.numUpdatedRows) },
      });
    }
    return { ok: true };
  }
}
