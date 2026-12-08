import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsOptional, ValidateBy } from 'class-validator';
import { CampoEmail, CampoNome, CampoTelefone, CampoToken } from '../../infra/campos/campos.js';
import {
  CampoBooleano,
  CampoData,
  CampoHora,
  CampoId,
  CampoLista,
  CampoNumero,
  CampoTexto,
} from '../../infra/campos/valores.js';

// As entradas da apresentação ao vivo (a Mari e os apresentadores: o `main`
// 4c6e479), com as regras de campo de 0.2. O /admin manda os números e as
// listas de dias e horas como texto ("1,2,3", "09:00 09:30"): o DTO aceita os
// dois jeitos e confere cada item (o antigo descartava o que não servia).

const obrigatorio = { obrigatorio: true } as const;
const podeFaltar = { obrigatorioSePresente: true } as const;

export const STATUS_DA_CONVERSA = ['marcada', 'confirmada', 'feita', 'faltou', 'cancelada'] as const;
export const STATUS_DA_COMISSAO = ['a_pagar', 'paga', 'cancelada'] as const;

/** GET .../agenda: o intervalo da agenda (padrão: de hoje até o fim da janela de quem apresenta) */
export class IntervaloDaAgendaDto {
  @CampoData('o início (from)')
  from?: string | null;

  @CampoData('o fim (to)')
  to?: string | null;
}

/** POST .../agendar */
export class ConversaDto {
  @CampoNome('o seu nome')
  nome!: string;

  @CampoEmail()
  email!: string;

  @CampoTelefone()
  whatsapp!: string;

  @CampoData('a data', obrigatorio)
  data!: string;

  @CampoHora('a hora', obrigatorio)
  hora!: string;

  @CampoTexto('o CREFITO', { maximo: 30, semMarcacao: true })
  crefito?: string | null;

  @CampoTexto('a cidade', { maximo: 120, semMarcacao: true })
  cidade?: string | null;

  @CampoTexto('o interesse', { maximo: 200, semMarcacao: true })
  interesse?: string | null;

  @CampoTexto('a observação', { maximo: 500, variasLinhas: true })
  obs?: string | null;

  /** A página de onde veio (a tela manda o location.pathname): cortada em 60 caracteres */
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().slice(0, 60) || null : value))
  @CampoTexto('a origem', { maximo: 60, semMarcacao: true })
  origem?: string | null;

  /** A ficha do diretório de onde a clínica marcou (e35e05a): o slug de /clinicas/<slug>; a que não existe é ignorada */
  @CampoTexto('a ficha do diretório', { maximo: 80 })
  clinica_mapa?: string | null;

  @CampoToken({ opcional: true })
  captcha?: string;
}

/** Os dias da semana (0 = domingo): lista ou texto "1,2,3"; sem repetir, em ordem */
function CampoDias(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => {
      if (value === undefined || value === null) return value;
      const itens = Array.isArray(value) ? value : String(value).split(/[\s,;]+/);
      const dias = itens.map((d) => (typeof d === 'number' ? d : String(d).trim())).filter((d) => d !== '');
      return dias.every((d) => /^[0-6]$/.test(String(d))) ? [...new Set(dias.map(Number))].sort((a, b) => a - b) : dias;
    }),
    IsOptional(),
    ValidateBy({
      name: 'dias',
      validator: {
        validate: (valor: unknown) =>
          Array.isArray(valor) && valor.every((d) => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6),
        defaultMessage: () => 'Os dias precisam ser números de 0 (domingo) a 6 (sábado), separados por vírgula.',
      },
    }),
  );
}

/** Os horários de início: lista ou texto "09:00 09:30"; sem repetir, em ordem */
function CampoHoras(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => {
      if (value === undefined || value === null) return value;
      const itens = (Array.isArray(value) ? value : String(value).split(/[\s,;]+/))
        .map((h) => String(h).trim())
        .filter(Boolean);
      return itens.every((h) => /^([01]\d|2[0-3]):[0-5]\d$/.test(h)) ? [...new Set(itens)].sort() : itens;
    }),
    IsOptional(),
    ValidateBy({
      name: 'horas',
      validator: {
        validate: (valor: unknown) =>
          Array.isArray(valor) &&
          valor.length <= 48 &&
          valor.every((h) => typeof h === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(h)),
        defaultMessage: () => 'Os horários precisam ser HH:MM (até 48), separados por espaço ou vírgula.',
      },
    }),
  );
}

/** O vídeo do YouTube: o id, ou o endereço do vídeo (o id sai dele) */
function CampoVideo(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      const texto = value.trim();
      if (!texto) return null;
      const doLink = /(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{6,20})/.exec(texto);
      return doLink?.[1] ?? texto;
    }),
    IsOptional(),
    ValidateBy({
      name: 'video',
      validator: {
        validate: (valor: unknown) => typeof valor === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(valor),
        defaultMessage: () => 'Vídeo inválido: use o endereço do vídeo no YouTube ou o id dele.',
      },
    }),
  );
}

/** A foto: https, ou um caminho do próprio site (/assets/img/…) */
function CampoFoto(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value)),
    IsOptional(),
    ValidateBy({
      name: 'foto',
      validator: {
        validate: (valor: unknown) =>
          typeof valor === 'string' &&
          valor.length <= 500 &&
          /^(https:\/\/[^\s<>"'`]+|\/[^/\s<>"'`][^\s<>"'`]*)$/.test(valor),
        defaultMessage: () => 'Foto inválida: use um endereço https:// ou um caminho do site (/assets/img/…).',
      },
    }),
  );
}

/** O WhatsApp de quem apresenta: guardado só com os dígitos */
function CampoWhatsapp(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.replace(/\D/g, '') || null : value,
    ),
    IsOptional(),
    ValidateBy({
      name: 'whatsapp',
      validator: {
        validate: (valor: unknown) => typeof valor === 'string' && /^\d{10,13}$/.test(valor),
        defaultMessage: () => 'WhatsApp inválido: use DDD e número (10 a 13 dígitos).',
      },
    }),
  );
}

class CamposDoApresentador {
  @CampoLista('o artigo', ['a', 'o'], podeFaltar)
  artigo?: string;

  @CampoTexto('o papel', { maximo: 60, semMarcacao: true })
  papel?: string | null;

  @CampoBooleano('o fisioterapeuta')
  fisioterapeuta?: boolean;

  @CampoTexto('a chamada', { maximo: 200 })
  chamada?: string | null;

  @CampoTexto('o texto de abertura', { maximo: 600, variasLinhas: true })
  lead?: string | null;

  @CampoTexto('a frase', { maximo: 600, variasLinhas: true })
  frase?: string | null;

  @CampoWhatsapp()
  whatsapp?: string | null;

  @CampoFoto()
  foto_url?: string | null;

  @CampoVideo()
  video_youtube?: string | null;

  @CampoNumero('a duração', { minimo: 10, maximo: 180, casas: 0, ...podeFaltar })
  duracao?: number;

  @CampoDias()
  dias?: number[];

  @CampoHoras()
  horas?: string[];

  @CampoNumero('a antecedência', { minimo: 0, maximo: 720, casas: 0, ...podeFaltar })
  antecedencia?: number;

  @CampoNumero('a janela', { minimo: 1, maximo: 365, casas: 0, ...podeFaltar })
  janela?: number;

  @CampoNumero('a comissão', { minimo: 0, maximo: 100, casas: 2, ...podeFaltar })
  comissao?: number;

  /** 0 = enquanto a clínica pagar */
  @CampoNumero('os meses da comissão', { minimo: 0, maximo: 600, casas: 0, ...podeFaltar })
  comissao_meses?: number;

  @CampoBooleano('o ativo')
  ativo?: boolean;
}

export class NovoApresentadorDto extends CamposDoApresentador {
  @CampoNome('o nome de quem vai apresentar')
  nome!: string;

  /** O endereço da página (/fale-com/<slug>); sem ele, o do nome */
  @CampoTexto('o endereço da página', { maximo: 60 })
  slug?: string | null;

  @CampoEmail()
  email!: string;
}

/** O PUT não muda o slug (o link divulgado e as indicações ficam) */
export class AlteracaoDoApresentadorDto extends CamposDoApresentador {
  @CampoNome('o nome de quem vai apresentar', { opcional: true })
  nome?: string;

  @CampoEmail({ opcional: true })
  email?: string;
}

export class StatusDaConversaDto {
  @CampoLista('o status', STATUS_DA_CONVERSA, obrigatorio)
  status!: string;
}

export class StatusDaComissaoDto {
  @CampoLista('a situação', STATUS_DA_COMISSAO, obrigatorio)
  status!: string;
}

/** GET /api/admin/comissoes: o filtro fora da lista é ignorado (= antigo) */
export class FiltroDasComissoesDto {
  @CampoTexto('a situação', { maximo: 20 })
  status?: string | null;

  @CampoId('o apresentador')
  apresentador?: string | null;
}
