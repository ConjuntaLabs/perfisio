import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, ValidateBy, ValidateIf, ValidateNested } from 'class-validator';
import { CampoEmail, CampoNome, CampoTelefone, CampoToken } from '../../infra/campos/campos.js';
import {
  CampoBooleano,
  CampoCor,
  CampoIcone,
  CampoId,
  CampoLista,
  CampoNumero,
  CampoTexto,
  semControle,
} from '../../infra/campos/valores.js';

// As entradas da loja (docs/desenho.md, 4, P6, rotas 1–12), com as regras de
// campo de 0.2. O campo que o DTO não declara sai do corpo sem erro (0.1).

const obrigatorio = { obrigatorio: true } as const;
const podeFaltar = { obrigatorioSePresente: true } as const;

/** O preço da loja: numeric(10,2), de 0 a 9.999.999,99 */
function CampoPreco(rotulo: string, opcoes: { obrigatorio?: boolean; obrigatorioSePresente?: boolean } = {}) {
  return CampoNumero(rotulo, { minimo: 0, maximo: 9_999_999.99, casas: 2, ...opcoes });
}

// ---------- O pedido (rota 4) ----------

export class ItemDoPedidoDto {
  @CampoId('o produto', obrigatorio)
  id!: string;

  @CampoNumero('a quantidade', { minimo: 1, maximo: 99, casas: 0, obrigatorio: true })
  qtd!: number;
}

export class NovoPedidoDto {
  @IsArray({ message: 'Os itens do carrinho precisam ser uma lista.' })
  @ArrayMaxSize(100, { message: 'O carrinho pode ter até 100 itens.' })
  @ValidateNested({ each: true })
  @Type(() => ItemDoPedidoDto)
  itens!: ItemDoPedidoDto[];

  /** Sem ele, o nome de quem está logado */
  @CampoNome('o nome de quem vai receber', { opcional: true })
  nome?: string | null;

  /** Sem ele, o e-mail de quem está logado */
  @CampoEmail({ opcional: true })
  email?: string | null;

  @CampoTelefone()
  telefone!: string;

  /** 8 dígitos, com ou sem o hífen */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? (value.replace(/[\s.-]/g, '') === '' ? null : value.replace(/[\s.-]/g, '')) : value,
  )
  @ValidateIf((_o, valor) => valor !== undefined && valor !== null)
  @ValidateBy({
    name: 'cep',
    validator: {
      validate: (valor: unknown) => typeof valor === 'string' && /^[0-9]{8}$/.test(valor),
      defaultMessage: () => 'CEP inválido: use os 8 dígitos.',
    },
  })
  cep?: string | null;

  @CampoTexto('o endereço de entrega', { maximo: 300, minimo: 8, obrigatorio: true, semMarcacao: true })
  endereco!: string;

  @CampoTexto('a cidade de entrega', { maximo: 120, minimo: 2, obrigatorio: true, semMarcacao: true })
  cidade!: string;

  @CampoTexto('a observação', { maximo: 500, variasLinhas: true })
  obs?: string | null;

  @CampoToken({ opcional: true })
  captcha?: string;
}

// ---------- O catálogo (rotas 1 e 8–10) ----------

/** GET /api/public/loja/produtos: `q` até 80 caracteres (o `%` e o `_` são escapados no serviço, L2-19) */
export class FiltroDaVitrineDto {
  @CampoTexto('a categoria', { maximo: 60 })
  categoria?: string | null;

  @CampoTexto('a busca', { maximo: 80 })
  q?: string | null;
}

/** As linhas da ficha técnica: até 30, cada uma com até 200 caracteres numa linha só */
function CampoEspecificacoes(): PropertyDecorator {
  return ValidateBy({
    name: 'especificacoes',
    validator: {
      validate: (valor: unknown) =>
        valor === undefined ||
        valor === null ||
        (Array.isArray(valor) &&
          valor.length <= 30 &&
          valor.every((linha) => typeof linha === 'string' && linha.length <= 200 && semControle(linha, false))),
      defaultMessage: () => 'As especificações precisam ser uma lista de até 30 linhas de até 200 caracteres.',
    },
  });
}

class CamposDoProduto {
  @CampoTexto('a categoria', { maximo: 60, semMarcacao: true, ...podeFaltar })
  categoria?: string;

  @CampoTexto('a marca', { maximo: 80, semMarcacao: true })
  marca?: string | null;

  @CampoTexto('o resumo', { maximo: 300, variasLinhas: true })
  resumo?: string | null;

  @CampoTexto('a descrição', { maximo: 5000, variasLinhas: true })
  descricao?: string | null;

  @CampoEspecificacoes()
  especificacoes?: string[] | null;

  /** O "de" riscado da vitrine; vazio limpa */
  @CampoPreco('o preço "de"')
  preco_de?: number | null;

  @CampoNumero('o estoque', { minimo: 0, maximo: 1_000_000, casas: 0, ...podeFaltar })
  estoque?: number;

  @CampoIcone()
  icone?: string;

  @CampoCor()
  cor?: string;

  @CampoBooleano('o destaque')
  destaque?: boolean;

  @CampoBooleano('o ativo')
  ativo?: boolean;
}

export class NovoProdutoDto extends CamposDoProduto {
  @CampoTexto('o nome do produto', { maximo: 160, minimo: 2, obrigatorio: true, semMarcacao: true })
  nome!: string;

  @CampoPreco('o preço', obrigatorio)
  preco!: number;
}

export class AlteracaoDoProdutoDto extends CamposDoProduto {
  @CampoTexto('o nome do produto', { maximo: 160, minimo: 2, semMarcacao: true, ...podeFaltar })
  nome?: string;

  @CampoPreco('o preço', podeFaltar)
  preco?: number;
}

// ---------- Os pedidos no admin (rota 12) ----------

export const STATUS_DO_PEDIDO = ['novo', 'pago', 'enviado', 'entregue', 'cancelado'] as const;

export class StatusDoPedidoDto {
  @CampoLista('o status', STATUS_DO_PEDIDO, obrigatorio)
  status!: string;
}
