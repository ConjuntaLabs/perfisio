import type { PinoLogger } from 'nestjs-pino';
import type { Config } from '../../config/config.js';
import type { BancoService } from '../banco/banco.service.js';
import { RotinasService } from './rotinas.service.js';

const MINUTO = 60_000;
const HORA = 60 * MINUTO;
const DIA = 24 * HORA;
// setImmediate fica fora do relógio falso: deixa as promessas da rodada andarem
const umInstante = () => new Promise((ok) => setImmediate(ok));

// O banco concede a trava da rodada (pg_try_advisory_xact_lock): o que roda, ou falha, é a própria rotina
const comATrava = {
  getExecutor: () => ({
    transformQuery: (no: unknown) => no,
    compileQuery: () => ({}),
    executeQuery: async () => ({ rows: [{ ok: true }] }),
  }),
};

function servicoDeRotinas() {
  const logger = { setContext: vi.fn(), info: vi.fn(), error: vi.fn() };
  const banco = { comoPlataforma: (_rotulo: string, fn: () => Promise<unknown>) => fn(), db: () => comATrava };
  const rotinas = new RotinasService(
    banco as unknown as BancoService,
    logger as unknown as PinoLogger,
    { ROTINAS_LIGADAS: true } as Config,
  );
  return { rotinas, logger };
}

describe('RotinasService: o relógio das rotinas', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // O relógio chamava executarAgora com `void` e a falha, que executarAgora
  // registra e relança, virava rejeição sem tratamento: em 14/10 o banco caiu
  // às 09:55, a mapa-rdap falhou e o Node derrubou a API inteira, em vez de
  // a rotina tentar de novo na volta seguinte.
  it('a rotina que lança fica no log, não derruba o processo, e roda de novo na volta seguinte', async () => {
    const rejeicoes: unknown[] = [];
    const guardar = (motivo: unknown) => void rejeicoes.push(motivo);
    process.on('unhandledRejection', guardar);
    const { rotinas, logger } = servicoDeRotinas();
    const queda = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    const executar = vi.fn().mockRejectedValue(queda);
    try {
      rotinas.registrar({ nome: 'teste', intervaloMs: 1000, executar });
      rotinas.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(1000);
      await umInstante();
      await vi.advanceTimersByTimeAsync(1000);
      await umInstante();
    } finally {
      rotinas.onApplicationShutdown();
      process.off('unhandledRejection', guardar);
    }
    expect(rejeicoes).toEqual([]);
    expect(executar).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith({ err: queda, rotina: 'teste' }, 'Rotina falhou');
  });

  // O relógio de cada rotina recomeçava a cada subida da API e a primeira
  // rodada só vinha depois do intervalo inteiro: com deploy, reinício ou
  // troca de instância mais de uma vez por dia, a rotina diária (limpeza da
  // identidade, acessos do link, anonimização do CRM...) nunca rodava.
  it('a rotina diária roda logo depois de cada subida, mesmo com a API reiniciando a cada 12 horas', async () => {
    const executar = vi.fn().mockResolvedValue({ apagados: 0 });
    // A instância que desliga antes da primeira rodada não roda depois (o pool já fechou)
    const curta = servicoDeRotinas().rotinas;
    curta.registrar({ nome: 'diaria', intervaloMs: DIA, executar });
    curta.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(10_000);
    curta.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(HORA);
    expect(executar).not.toHaveBeenCalled();
    for (let subida = 0; subida < 3; subida++) {
      const { rotinas } = servicoDeRotinas();
      rotinas.registrar({ nome: 'diaria', intervaloMs: DIA, executar });
      rotinas.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(5 * MINUTO);
      expect(executar).toHaveBeenCalledTimes(subida + 1);
      // A instância vive 12 horas e cai: o relógio dela não dispara depois de desligada
      await vi.advanceTimersByTimeAsync(12 * HORA - 5 * MINUTO);
      rotinas.onApplicationShutdown();
    }
    await vi.advanceTimersByTimeAsync(2 * DIA);
    expect(executar).toHaveBeenCalledTimes(3);
  });

  // A folga espalha a primeira rodada (as rotinas e as instâncias não batem
  // no banco no mesmo instante da subida), sem atrasar a rotina curta além
  // do próprio intervalo (a fila do registro.br roda a cada 30 segundos).
  it('a primeira rodada vem entre 30 segundos e 5 minutos depois de subir; a rotina curta, no próprio intervalo', async () => {
    vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.999).mockReturnValueOnce(0.999);
    const { rotinas } = servicoDeRotinas();
    const cedo = vi.fn().mockResolvedValue(null);
    const tarde = vi.fn().mockResolvedValue(null);
    const curta = vi.fn().mockResolvedValue(null);
    rotinas.registrar({ nome: 'cedo', intervaloMs: HORA, executar: cedo });
    rotinas.registrar({ nome: 'tarde', intervaloMs: HORA, executar: tarde });
    rotinas.registrar({ nome: 'curta', intervaloMs: 20_000, executar: curta });
    try {
      rotinas.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(20_000);
      expect([cedo.mock.calls.length, tarde.mock.calls.length, curta.mock.calls.length]).toEqual([0, 0, 1]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect([cedo.mock.calls.length, tarde.mock.calls.length]).toEqual([1, 0]);
      await vi.advanceTimersByTimeAsync(4.5 * MINUTO);
      expect(tarde).toHaveBeenCalledTimes(1);
      // Depois da primeira, cada uma no próprio intervalo
      await vi.advanceTimersByTimeAsync(HORA);
      expect([cedo.mock.calls.length, tarde.mock.calls.length]).toEqual([2, 2]);
    } finally {
      rotinas.onApplicationShutdown();
    }
  });
});
