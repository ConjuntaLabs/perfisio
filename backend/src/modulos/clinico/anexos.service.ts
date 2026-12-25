import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CONFIG, type Config } from '../../config/config.js';
import { Armazenamento } from '../../infra/arquivos/armazenamento.js';
import { conferirArquivo, guardarComLinha } from '../../infra/arquivos/envio.js';
import { opcoesParaAbrir, type TipoDeDocumento } from '../../infra/arquivos/tipo-de-documento.js';
import { AuditoriaService } from '../../infra/auditoria/auditoria.service.js';
import { BancoService } from '../../infra/banco/banco.service.js';
import { ContextoService } from '../../infra/contexto/contexto.js';
import { ErroDeNegocio } from '../../infra/erros/erro-de-negocio.js';
import { exigirPaciente, exigirTratamentoDoPaciente, naoEncontrado } from './comum.js';
import type { FiltroDeAnexosDto, NovoAnexoDto } from './dto.js';
import { LeituraDoProntuario } from './prontuario.js';

/** O anexo na lista (= antigo S:1874, com `mime`), mais a `url` assinada */
export interface AnexoNaSaida {
  id: string;
  paciente_id: string;
  tratamento_id: string | null;
  nome: string;
  mime: string;
  tamanho: number;
  criado_em: Date;
  url: string;
}

/** O anexo recém-enviado (= antigo S:1891), mais a `url` */
export type AnexoEnviado = Pick<AnexoNaSaida, 'id' | 'nome' | 'mime' | 'tamanho' | 'criado_em' | 'url'>;

/** A URL da lista vale 5 minutos: abre a foto na tela; a do redirecionamento, 2 (R10) */
export const VALIDADE_DA_URL_DA_LISTA_S = 300;
export const VALIDADE_DA_URL_DO_ARQUIVO_S = 120;
/** 8 MB, como hoje (S:1868): exatamente 8 MB passa */
export const TAMANHO_MAXIMO_DO_ANEXO = 8 * 1024 * 1024;
/**
 * O limite do corpo de POST /api/anexos (docs/desenho.md, 4, P3, rota 20): os
 * 8 MB viram cerca de 10,7 MB em base64, mais o resto do JSON. Aplicado antes
 * do parser geral de 1 MB (src/configurar-app.ts).
 */
export const LIMITE_DO_CORPO_DO_ANEXO = '12mb';
const TIPOS: readonly TipoDeDocumento[] = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'];
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function pacienteObrigatorio(): ErroDeNegocio {
  return new ErroDeNegocio('PACIENTE_OBRIGATORIO', 'Informe paciente_id.', HttpStatus.BAD_REQUEST, 'paciente_id');
}

/** O base64 do navegador (FileReader, sem o prefixo data:): só o alfabeto, com o preenchimento certo. */
function decodificar(dados: string): Buffer {
  if (dados.length % 4 !== 0 || !BASE64.test(dados)) {
    throw new ErroDeNegocio(
      'DADOS_INVALIDOS',
      'O arquivo não chegou inteiro. Escolha o arquivo de novo.',
      HttpStatus.UNPROCESSABLE_ENTITY,
      'dados',
    );
  }
  return Buffer.from(dados, 'base64');
}

/**
 * Os anexos do paciente (docs/desenho.md, 4, P3, rotas 19–22), no balde
 * privado: o navegador nunca lê do balde direto, só por URL assinada e curta,
 * emitida depois da autorização (o `?t=` com o token na URL não existe mais,
 * R10). O tipo sai do conteúdo, nunca do `mime` declarado nem do nome (R19).
 * A exclusão é lógica e o arquivo fica no balde: é guarda do prontuário.
 */
@Injectable()
export class AnexosService {
  constructor(
    private readonly banco: BancoService,
    private readonly contexto: ContextoService,
    private readonly auditoria: AuditoriaService,
    private readonly armazenamento: Armazenamento,
    private readonly leitura: LeituraDoProntuario,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async listar(filtro: FiltroDeAnexosDto): Promise<AnexoNaSaida[]> {
    if (!filtro.paciente_id) throw pacienteObrigatorio();
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    await exigirPaciente(db, clinicaId, filtro.paciente_id);
    const linhas = await db
      .selectFrom('anexos')
      .select(['id', 'paciente_id', 'tratamento_id', 'nome', 'tipo', 'tamanho', 'criado_em', 'chave'])
      .where('clinica_id', '=', clinicaId)
      .where('paciente_id', '=', filtro.paciente_id)
      .where('excluido_em', 'is', null)
      .orderBy('criado_em', 'desc')
      .orderBy('id')
      .execute();
    await this.leitura.registrar('anexos', filtro.paciente_id);
    return Promise.all(
      linhas.map(async (a) => ({
        id: a.id,
        paciente_id: a.paciente_id,
        tratamento_id: a.tratamento_id,
        nome: a.nome,
        mime: a.tipo,
        tamanho: a.tamanho,
        criado_em: a.criado_em,
        url: await this.urlAssinada(a, VALIDADE_DA_URL_DA_LISTA_S),
      })),
    );
  }

  async criar(dto: NovoAnexoDto): Promise<AnexoEnviado> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const db = this.banco.db();
    await exigirPaciente(db, clinicaId, dto.paciente_id);
    if (dto.tratamento_id) await exigirTratamentoDoPaciente(db, clinicaId, dto.paciente_id, dto.tratamento_id);
    const dados = decodificar(dto.dados);
    const conferido = conferirArquivo(
      { buffer: dados, originalname: dto.nome, size: dados.length },
      {
        maxBytes: TAMANHO_MAXIMO_DO_ANEXO,
        permitidos: TIPOS,
        mensagemDeTipo: 'Formato não suportado: envie uma foto (JPG, PNG, WebP ou HEIC) ou um PDF.',
      },
    );
    await this.conferirCota(clinicaId, dados.length);

    const id = randomUUID();
    const chave = `anexos/${clinicaId}/${dto.paciente_id}/${id}.${conferido.extensao}`;
    const gravado = await guardarComLinha(this.armazenamento, chave, dados, conferido.tipo, async () => {
      const linha = await db
        .insertInto('anexos')
        .values({
          id,
          clinica_id: clinicaId,
          paciente_id: dto.paciente_id,
          tratamento_id: dto.tratamento_id ?? null,
          nome: conferido.nome,
          tipo: conferido.tipo,
          tamanho: dados.length,
          chave,
        })
        .returning(['id', 'nome', 'tipo', 'tamanho', 'criado_em', 'chave'])
        .executeTakeFirstOrThrow();
      await this.auditoria.registrar({
        acao: 'anexo.criar',
        recurso: 'anexo',
        recursoId: id,
        detalhes: {
          paciente_id: dto.paciente_id,
          tratamento_id: dto.tratamento_id ?? null,
          tipo: conferido.tipo,
          tamanho: dados.length,
        },
      });
      return linha;
    });
    return {
      id: gravado.id,
      nome: gravado.nome,
      mime: gravado.tipo,
      tamanho: gravado.tamanho,
      criado_em: gravado.criado_em,
      url: await this.urlAssinada(gravado, VALIDADE_DA_URL_DA_LISTA_S),
    };
  }

  /** A URL assinada de 2 minutos do arquivo, para o redirecionamento; a abertura fica na auditoria. */
  async abrir(id: string): Promise<string> {
    const anexo = await this.vivo(id);
    await this.auditoria.registrar({
      acao: 'anexo.abrir',
      recurso: 'anexo',
      recursoId: id,
      detalhes: { paciente_id: anexo.paciente_id },
    });
    return this.urlAssinada(anexo, VALIDADE_DA_URL_DO_ARQUIVO_S);
  }

  /** Exclusão lógica: o arquivo fica no balde (guarda do prontuário). */
  async excluir(id: string): Promise<{ ok: true }> {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const anexo = await this.vivo(id);
    await this.banco
      .db()
      .updateTable('anexos')
      .set({ excluido_em: sql<Date>`now()`, excluido_por: this.contexto.atual().usuarioId ?? null })
      .where('clinica_id', '=', clinicaId)
      .where('id', '=', id)
      .execute();
    await this.auditoria.registrar({
      acao: 'anexo.excluir',
      recurso: 'anexo',
      recursoId: id,
      detalhes: { paciente_id: anexo.paciente_id },
    });
    return { ok: true };
  }

  /** O anexo vivo, de paciente vivo e ao alcance de quem chama; senão 404. */
  private async vivo(id: string) {
    const clinicaId = this.contexto.clinicaObrigatoria();
    const anexo = await this.banco
      .db()
      .selectFrom('anexos as a')
      .innerJoin('pacientes as p', (j) =>
        j.onRef('p.clinica_id', '=', 'a.clinica_id').onRef('p.id', '=', 'a.paciente_id'),
      )
      .select(['a.id', 'a.paciente_id', 'a.nome', 'a.tipo', 'a.chave'])
      .where('a.clinica_id', '=', clinicaId)
      .where('a.id', '=', id)
      .where('a.excluido_em', 'is', null)
      .where('p.excluido_em', 'is', null)
      .executeTakeFirst();
    if (!anexo) throw naoEncontrado('Anexo');
    return anexo;
  }

  /**
   * A cota da clínica (COTA_ANEXOS_MB), com os excluídos (o arquivo continua
   * no balde). A trava da clínica enfileira dois envios ao mesmo tempo: o
   * segundo soma depois que o primeiro gravou. A soma é da clínica inteira,
   * inclusive o que quem envia não lê (o fisio só alcança os pacientes dele).
   */
  private async conferirCota(clinicaId: string, tamanho: number): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`anexos:${clinicaId}`}, 0))`.execute(this.banco.db());
    const { total } = await this.banco.lerComoPlataforma('cota-de-anexos', (db) =>
      db
        .selectFrom('anexos')
        .select(sql<string>`coalesce(sum(tamanho), 0)::text`.as('total'))
        .where('clinica_id', '=', clinicaId)
        .executeTakeFirstOrThrow(),
    );
    if (Number(total) + tamanho > this.config.COTA_ANEXOS_MB * 1024 * 1024) {
      throw new ErroDeNegocio(
        'COTA_DE_ANEXOS',
        'A clínica chegou ao limite de espaço para anexos. Fale com o suporte do PerFisio.',
        HttpStatus.CONFLICT,
      );
    }
  }

  private urlAssinada(anexo: { chave: string; nome: string; tipo: string }, segundos: number): Promise<string> {
    return this.armazenamento.urlAssinada(anexo.chave, segundos, anexo.nome, opcoesParaAbrir(anexo.tipo));
  }
}
