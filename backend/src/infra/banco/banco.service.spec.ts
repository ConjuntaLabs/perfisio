import type { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';
import type { ContextoService } from '../contexto/contexto.js';
import type { Banco } from './banco.js';
import { BancoService } from './banco.service.js';

function promessaControlada() {
  let resolver!: () => void;
  let rejeitar!: (erro: Error) => void;
  const promessa = new Promise<void>((ok, falha) => {
    resolver = ok;
    rejeitar = falha;
  });
  return { promessa, resolver, rejeitar };
}

const umInstante = () => new Promise((ok) => setTimeout(ok, 5));

describe('BancoService: desligamento', () => {
  let destroy: ReturnType<typeof vi.fn>;
  let logger: { setContext: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let servico: BancoService;

  beforeEach(() => {
    destroy = vi.fn().mockResolvedValue(undefined);
    logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() };
    servico = new BancoService(
      { destroy } as unknown as Banco,
      {} as ClsService,
      {} as ContextoService,
      logger as unknown as PinoLogger,
    );
  });

  // Fechar o pool com uma escrita pegando conexão nova fazia o Kysely
  // perder a conexão emprestada: o desligamento travava e o registro de
  // acesso da última requisição se perdia.
  it('o pool só fecha depois das escritas em segundo plano em andamento', async () => {
    const escrita = promessaControlada();
    servico.emSegundoPlano('registro-de-acesso', () => escrita.promessa);

    const desligar = servico.onApplicationShutdown();
    await umInstante();
    expect(destroy).not.toHaveBeenCalled();

    escrita.resolver();
    await desligar;
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('escrita que falha não segura o desligamento e vai para o log', async () => {
    const escrita = promessaControlada();
    servico.emSegundoPlano('registro-de-acesso', () => escrita.promessa);
    const desligar = servico.onApplicationShutdown();
    escrita.rejeitar(new Error('caiu'));
    await desligar;
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ rotulo: 'registro-de-acesso' }),
      expect.any(String),
    );
  });

  it('depois que o desligamento começou, nenhuma escrita nova pega conexão', async () => {
    const desligar = servico.onApplicationShutdown();
    const escrita = vi.fn().mockResolvedValue(undefined);
    servico.emSegundoPlano('registro-de-acesso', escrita);
    await desligar;
    expect(escrita).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });
});
