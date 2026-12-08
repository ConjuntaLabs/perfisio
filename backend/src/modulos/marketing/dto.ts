import { IsOptional, IsString, MaxLength } from 'class-validator';
import { CampoCor, CampoData, CampoId, CampoLista, CampoTexto } from '../../infra/campos/valores.js';

// As entradas do marketing e das redes sociais (docs/desenho.md, 4, P4,
// rotas 26–37), com as regras de campo de 0.2.

const obrigatorio = { obrigatorio: true } as const;
const podeFaltar = { obrigatorioSePresente: true } as const;

// ---------- Campanhas ----------

export const FILTROS_DA_CAMPANHA = ['todos', 'avaliacao', 'tratamento', 'alta', 'inativo'] as const;

export class NovaCampanhaDto {
  /** Uma linha só (vai no cabeçalho do e-mail) */
  @CampoTexto('o assunto', { maximo: 200, minimo: 2, obrigatorio: true })
  assunto!: string;

  /** Texto puro, com {{nome}} e {{clinica}}; as quebras de linha viram <br> */
  @CampoTexto('a mensagem', { maximo: 20000, obrigatorio: true, variasLinhas: true })
  corpo!: string;

  /** Vazio = todos */
  @CampoLista('o filtro', FILTROS_DA_CAMPANHA)
  filtro?: string | null;
}

/**
 * POST /api/public/descadastro: os três parâmetros do link do rodapé. Só o
 * tipo e o teto aqui; o resto (uuid, e-mail, HMAC) o serviço confere e
 * responde a mesma coisa para tudo o que não vale.
 */
export class DescadastroDto {
  @IsOptional() @IsString() @MaxLength(64) c?: string;
  @IsOptional() @IsString() @MaxLength(254) e?: string;
  @IsOptional() @IsString() @MaxLength(128) h?: string;
}

// ---------- Redes sociais ----------

export const PLATAFORMAS_SOCIAIS = ['instagram', 'facebook', 'linkedin', 'tiktok'] as const;
export const STATUS_DO_POST = ['pendente', 'aprovado', 'ajustes'] as const;

export class AjustesDoPostDto {
  @CampoTexto('o ajuste desejado', { maximo: 1000, obrigatorio: true, variasLinhas: true })
  comentario!: string;
}

export class NovoPostSocialDto {
  @CampoId('a clínica', obrigatorio)
  clinica_id!: string;

  @CampoTexto('a legenda', { maximo: 2200, obrigatorio: true, variasLinhas: true })
  legenda!: string;

  @CampoTexto('o título', { maximo: 120 })
  titulo?: string | null;

  /** Vazio = instagram */
  @CampoLista('a plataforma', PLATAFORMAS_SOCIAIS)
  plataforma?: string | null;

  @CampoData('a data prevista')
  data_prevista?: string | null;

  @CampoCor()
  cor?: string;

  /** A imagem em base64 (o corpo vai até 6 MB; a imagem, até 4 MB): o tipo sai do conteúdo */
  @IsOptional()
  @IsString({ message: 'A imagem precisa vir em base64.' })
  imagem?: string | null;

  /** O tipo que a tela declarou: ignorado */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  imagem_mime?: string | null;
}

export class AlteracaoDoPostSocialDto {
  @CampoTexto('o título', { maximo: 120 })
  titulo?: string | null;

  @CampoTexto('a legenda', { maximo: 2200, variasLinhas: true, ...podeFaltar })
  legenda?: string;

  @CampoLista('a plataforma', PLATAFORMAS_SOCIAIS, podeFaltar)
  plataforma?: string;

  @CampoData('a data prevista')
  data_prevista?: string | null;

  @CampoCor()
  cor?: string;

  @CampoLista('o status', STATUS_DO_POST, podeFaltar)
  status?: string;

  @CampoTexto('o comentário', { maximo: 1000, variasLinhas: true })
  comentario?: string | null;
}
