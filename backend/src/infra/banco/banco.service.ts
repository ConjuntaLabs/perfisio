import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'kysely';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';
import { ContextoService, type ContextoRequisicao } from '../contexto/contexto.js';
import { BANCO, type Banco, type Trx } from './banco.js';
import { aplicarContexto } from './contexto-postgres.js';

const CHAVE_TRX = 'trx';
const CHAVE_POS_COMMIT = 'pos-commit';
// O contexto que está no banco agora, quando uma leitura noutro escopo o trocou (ver noEscopo)
const CHAVE_ESCOPO_NO_BANCO = 'escopo-no-banco';

type Tarefa = () => Promise<void> | void;

@Injectable()
export class BancoService implements OnApplicationShutdown {
  private readonly emSegundoPlanoAgora = new Set<Promise<void>>();
  private desligando = false;
  private savepoints = 0;

  constructor(
    @Inject(BANCO) private readonly banco: Banco,
    private readonly cls: ClsService,
    private readonly contexto: ContextoService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext('Banco');
  }

  /**
   * A transação da requisição atual. Repositório de módulo consulta por
   * aqui: fora de uma requisição (ou numa rota marcada @SemTransacao)
   * não há transação, e a consulta falha em vez de rodar sem contexto.
   */
  db(): Trx {
    const trx = this.trxAtual();
    if (!trx) {
      throw new Error('Consulta fora da transação da requisição');
    }
    return trx;
  }

  /**
   * Abre a transação, leva o contexto da requisição ao Postgres e roda
   * `fn` dentro dela. Erro dentro de `fn` desfaz tudo. As tarefas marcadas
   * com depoisDoCommit (e-mail, por exemplo) rodam só depois que a transação
   * confirmou: nada sai sobre o que foi desfeito.
   */
  async transacao<T>(fn: () => Promise<T>): Promise<T> {
    if (this.trxAtual()) {
      return fn();
    }
    const posCommit: Tarefa[] = [];
    const resultado = await this.banco.transaction().execute(async (trx) => {
      await aplicarContexto(trx, this.contexto.atual());
      this.cls.set(CHAVE_TRX, trx);
      this.cls.set(CHAVE_POS_COMMIT, posCommit);
      try {
        return await fn();
      } finally {
        this.cls.set(CHAVE_TRX, undefined);
        this.cls.set(CHAVE_POS_COMMIT, undefined);
      }
    });
    for (const tarefa of posCommit) {
      await this.executarSemDerrubar(tarefa);
    }
    return resultado;
  }

  /**
   * Agenda `tarefa` para depois do commit da transação atual. Fora de
   * transação, roda na hora. Falha da tarefa vai para o log e não desfaz
   * nada: a ação já foi confirmada.
   */
  async depoisDoCommit(tarefa: Tarefa): Promise<void> {
    const fila = this.cls.isActive() ? this.cls.get<Tarefa[] | undefined>(CHAVE_POS_COMMIT) : undefined;
    if (fila && this.trxAtual()) {
      fila.push(tarefa);
      return;
    }
    await this.executarSemDerrubar(tarefa);
  }

  /**
   * Muda o contexto no meio da transação e leva a mudança ao Postgres. Ex.:
   * o cadastro cria a clínica e entra nela para gravar o fisioterapeuta, que
   * a RLS de fronteira só aceita com a clínica ativa.
   */
  async atualizarContexto(parcial: Partial<ContextoRequisicao>): Promise<void> {
    this.contexto.definir(parcial);
    const trx = this.trxAtual();
    if (trx) {
      await aplicarContexto(trx, this.contexto.atual());
    }
  }

  /**
   * Para comando admin e rotina agendada: abre um contexto próprio com o
   * escopo da plataforma (que a RLS de fronteira reconhece) e uma transação.
   * Só fora de requisição: dentro de uma, o contexto novo herdaria a
   * transação dela; ali, use lerComoPlataforma.
   */
  async comoPlataforma<T>(rotulo: string, fn: () => Promise<T>): Promise<T> {
    return this.cls.run(async () => {
      this.cls.set<ContextoRequisicao>('contexto', { requestId: rotulo, escopo: 'plataforma' });
      return this.transacao(fn);
    });
  }

  /**
   * Leitura no escopo 'publico': de qualquer rota dá para ler o que é
   * público (o nome da clínica num e-mail, por exemplo) sem abrir mais que
   * isso. Na transação da requisição, se houver (ver noEscopo).
   */
  async lerComoPublico<T>(fn: (db: Trx) => Promise<T>): Promise<T> {
    return this.noEscopo({ requestId: this.contexto.atual().requestId, escopo: 'publico' }, fn);
  }

  /**
   * Leitura pontual no escopo da plataforma, de dentro de uma requisição
   * (comoPlataforma abre contexto novo e não serve aqui). Para uma consulta
   * estreita que cruza clínicas de propósito. Na transação da requisição,
   * se houver (ver noEscopo).
   */
  async lerComoPlataforma<T>(rotulo: string, fn: (db: Trx) => Promise<T>): Promise<T> {
    return this.noEscopo({ requestId: `${this.contexto.atual().requestId}:${rotulo}`, escopo: 'plataforma' }, fn);
  }

  /**
   * Uma transação de verdade, sempre aberta do pool, no escopo da plataforma,
   * passada a `fn` (nunca a do CLS, nem dentro de uma). Para quem roda em
   * paralelo e precisa que cada gravação seja só dela (vários trabalhadores,
   * cada resultado na sua). lerComoPlataforma não serve aí: dentro de uma
   * transação, ela usa a mesma, e os trabalhadores dividiriam a transação de
   * quem estivesse em volta (com savepoints e contextos trocados entre si).
   * Pede outra conexão do pool: de dentro da transação de uma requisição, só
   * para o que não pode ir junto com ela (e nunca sobre linha que ela travou:
   * esperaria por ela).
   */
  async emTransacaoPropria<T>(rotulo: string, fn: (db: Trx) => Promise<T>): Promise<T> {
    const contexto: ContextoRequisicao = {
      requestId: `${this.contexto.atual().requestId}:${rotulo}`,
      escopo: 'plataforma',
    };
    return this.banco.transaction().execute(async (trx) => {
      await aplicarContexto(trx, contexto);
      return fn(trx);
    });
  }

  /**
   * Acesso sem o contexto de um usuário: saúde, registro de acesso, a
   * conferência da sessão no guard. Nunca para dado de clínica: sem
   * contexto, a RLS de fronteira não devolve nada. Nunca de dentro da
   * transação da requisição: é outra conexão do pool (use conexaoAtual).
   */
  sistema(): Banco {
    return this.banco;
  }

  /** A transação da requisição, se houver; senão a conexão do sistema. */
  conexaoAtual(): Banco | Trx {
    return this.trxAtual() ?? this.banco;
  }

  /**
   * Escrita que não faz parte da resposta (o registro de acesso, gravado
   * depois dela), sem o contexto de um usuário. Fica rastreada para o
   * desligamento esperar por ela: sem isso, o pool fechava no meio, o Kysely
   * emprestava uma conexão nova, não a devolvia, e o desligamento travava
   * com o registro perdido.
   */
  emSegundoPlano(rotulo: string, escrita: (db: Banco) => Promise<unknown>): void {
    if (this.desligando) {
      this.logger.warn({ rotulo }, 'Escrita em segundo plano recusada: a API está desligando');
      return;
    }
    const tarefa: Promise<void> = escrita(this.banco)
      .then(() => undefined)
      .catch((erro: unknown) => this.logger.error({ err: erro, rotulo }, 'Escrita em segundo plano falhou'))
      .finally(() => this.emSegundoPlanoAgora.delete(tarefa));
    this.emSegundoPlanoAgora.add(tarefa);
  }

  /**
   * O pool fecha por último: depois que o servidor HTTP parou (as
   * requisições em andamento terminam com banco) e depois das escritas em
   * segundo plano. Em onModuleDestroy, ele fecharia antes do servidor parar.
   */
  async onApplicationShutdown(): Promise<void> {
    this.desligando = true;
    while (this.emSegundoPlanoAgora.size > 0) {
      await Promise.allSettled(this.emSegundoPlanoAgora);
    }
    await this.banco.destroy();
  }

  /**
   * Roda `fn` noutro escopo. Dentro da transação da requisição, nela mesma:
   * um savepoint, o contexto trocado e, no fim, o de antes de volta; com
   * erro, o rollback ao savepoint desfaz o que fn gravou e volta o contexto.
   * Abrir outra transação, com outra conexão do pool, de dentro da transação
   * da requisição pararia a API inteira com BANCO_POOL_MAX requisições assim
   * ao mesmo tempo (cada uma segurando a sua conexão e esperando a segunda).
   * Fora de transação (depois do commit, numa rota @SemTransacao), abre uma
   * transação própria.
   *
   * O que fn grava vai junto com a transação da requisição (e é desfeito
   * com ela). Não rode em paralelo com outra consulta da mesma transação
   * (Promise.all): ela veria o escopo trocado.
   */
  private async noEscopo<T>(contexto: ContextoRequisicao, fn: (db: Trx) => Promise<T>): Promise<T> {
    const trx = this.trxAtual();
    if (!trx) {
      return this.banco.transaction().execute(async (nova) => {
        await aplicarContexto(nova, contexto);
        return fn(nova);
      });
    }
    const anterior = this.cls.get<ContextoRequisicao | undefined>(CHAVE_ESCOPO_NO_BANCO);
    const ponto = sql.id(`escopo_${++this.savepoints}`);
    await sql`savepoint ${ponto}`.execute(trx);
    this.cls.set(CHAVE_ESCOPO_NO_BANCO, contexto);
    try {
      await aplicarContexto(trx, contexto);
      const resultado = await fn(trx);
      await aplicarContexto(trx, anterior ?? this.contexto.atual());
      await sql`release savepoint ${ponto}`.execute(trx);
      return resultado;
    } catch (erro) {
      // Volta também o contexto: o rollback ao savepoint desfaz os set_config locais
      await sql`rollback to savepoint ${ponto}`.execute(trx);
      throw erro;
    } finally {
      this.cls.set(CHAVE_ESCOPO_NO_BANCO, anterior);
    }
  }

  private trxAtual(): Trx | undefined {
    return this.cls.isActive() ? this.cls.get<Trx | undefined>(CHAVE_TRX) : undefined;
  }

  private async executarSemDerrubar(tarefa: Tarefa): Promise<void> {
    try {
      await tarefa();
    } catch (erro) {
      this.logger.error({ err: erro }, 'Tarefa depois do commit falhou');
    }
  }
}
