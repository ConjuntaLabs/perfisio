import { CampoNome, CampoTelefone, CampoToken } from '../../infra/campos/campos.js';
import { CampoData, CampoHora, CampoId, CampoNumero, CampoTexto } from '../../infra/campos/valores.js';

// As entradas das rotas públicas da P7 (docs/desenho.md, 4.7.1), com as
// regras de campo de 0.2. O username ou o uuid do perfil chega como texto
// (as páginas mandam um ou outro).

const obrigatorio = { obrigatorio: true } as const;

/** O token do Turnstile (o serviço confere: 422 CAPTCHA_INVALIDO) */
function Captcha(): PropertyDecorator {
  return CampoToken({ opcional: true });
}

/** O username, o uuid ou um username antigo do perfil */
function Perfil(rotulo = 'o profissional'): PropertyDecorator {
  return CampoTexto(rotulo, { ...obrigatorio, maximo: 70 });
}

/** GET /api/public/profissionais (rota 3) */
export class FiltroDosProfissionaisDto {
  @CampoNumero('a latitude', { minimo: -90, maximo: 90, casas: 12 })
  lat?: number | null;

  @CampoNumero('a longitude', { minimo: -180, maximo: 180, casas: 12 })
  lng?: number | null;

  /** O slug da cidade (sao-paulo-sp) */
  @CampoTexto('a cidade', { maximo: 120 })
  cidade?: string | null;
}

/** GET /api/public/agenda/:fisio (rota 7): até 62 dias (a janela de app.ocupacao_da_pessoa) */
export class IntervaloDaAgendaDto {
  @CampoData('o início (from)', obrigatorio)
  from!: string;

  @CampoData('o fim (to)', obrigatorio)
  to!: string;
}

/** POST /api/public/agendar (rota 8) */
export class AgendarDto {
  @Perfil()
  fisio_id!: string;

  @CampoData('a data', obrigatorio)
  data!: string;

  @CampoHora('a hora', obrigatorio)
  hora!: string;

  /** Quantas semanas seguidas, no mesmo dia e hora (1 a 12; o padrão é 1) */
  @CampoNumero('o número de semanas', { minimo: 1, maximo: 12, casas: 0 })
  semanas?: number | null;

  @CampoTexto('a observação', { maximo: 200, variasLinhas: true })
  obs?: string | null;

  /** Só preenche o paciente novo (o existente não muda) */
  @CampoTelefone({ opcional: true })
  telefone?: string | null;

  /** A ficha da clínica escolhida, entre os `locais` do perfil; sem ela, a do perfil */
  @CampoId('o local')
  local?: string | null;
}

/** POST /api/public/reserva/:codigo/remarcar (rota 10) */
export class RemarcarDto {
  @CampoId('a sessão', obrigatorio)
  sessao_id!: string;

  @CampoData('a data', obrigatorio)
  data!: string;

  @CampoHora('a hora', obrigatorio)
  hora!: string;

  @Captcha()
  captcha?: string;
}

/** POST /api/public/reserva/:codigo/cancelar (rota 11) */
export class CancelarDto {
  @CampoId('a sessão', obrigatorio)
  sessao_id!: string;

  @Captcha()
  captcha?: string;
}

/** POST /api/public/leads-profissional (rota 12) */
export class LeadDoProfissionalDto {
  @Perfil()
  fisio_id!: string;

  @CampoNome('o seu nome')
  nome!: string;

  @CampoTelefone({ opcional: true })
  telefone?: string | null;

  @CampoTexto('a observação', { maximo: 200, variasLinhas: true })
  obs?: string | null;

  @Captcha()
  captcha?: string;
}

/** POST /api/public/leads (rota 13) */
export class LeadDaClinicaDto {
  @CampoId('a clínica', obrigatorio)
  clinica_id!: string;

  @CampoNome('o seu nome')
  nome!: string;

  @CampoTelefone({ opcional: true })
  telefone?: string | null;

  @CampoTexto('o interesse', { maximo: 200, semMarcacao: true })
  interesse?: string | null;

  @CampoTexto('a observação', { maximo: 1000, variasLinhas: true })
  obs?: string | null;

  @Captcha()
  captcha?: string;
}

/** POST /api/avaliacoes (rota 16) */
export class AvaliacaoDto {
  @Perfil()
  fisio!: string;

  @CampoNumero('a nota', { minimo: 1, maximo: 5, casas: 0, obrigatorio: true })
  nota!: number;

  @CampoTexto('o comentário', { maximo: 600, variasLinhas: true })
  comentario?: string | null;
}

/** GET /api/public/clinica-do-host e /api/public/seo/host (rotas 6 e 29) */
export class HostDto {
  @CampoTexto('o host', { maximo: 260 })
  host?: string | null;
}

/** GET /api/public/seo/perfil/:slug: o caminho pedido (a cidade da URL) para saber se é o canônico */
export class CaminhoDoPerfilDto {
  /** O {cidade} de /fisioterapeuta-{cidade}/{slug}; ausente = /fisioterapeuta/{slug} */
  @CampoTexto('a cidade do caminho', { maximo: 120 })
  cidade?: string | null;
}
