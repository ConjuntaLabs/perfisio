import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { DaClinica, DaPlataforma, DoPublico, Publico, SessaoOpcional } from '../../infra/acesso/decoradores.js';
import { SemIdempotencia } from '../../infra/idempotencia/idempotencia.interceptor.js';
import { ID_DA_ROTA } from '../../infra/ids/ids.js';
import { AlteracaoDoProdutoDto, FiltroDaVitrineDto, NovoPedidoDto, NovoProdutoDto, StatusDoPedidoDto } from './dto.js';
import { PedidosService } from './pedidos.service.js';
import { ProdutosService } from './produtos.service.js';

// A loja (docs/desenho.md, 4, P6, rotas 1–12): a vitrine e o pedido pelo
// código são públicos; o pedido reconhece quem está logado na equipe (o
// desconto); a clínica vê os pedidos dela; o catálogo e todos os pedidos são
// da plataforma.

/** A vitrine e o acompanhamento do pedido (rotas 1, 2 e 5) */
@Controller('public/loja')
export class LojaPublicaController {
  constructor(
    private readonly produtos: ProdutosService,
    private readonly pedidos: PedidosService,
  ) {}

  @Get('produtos')
  @DoPublico()
  vitrine(@Query() filtro: FiltroDaVitrineDto) {
    return this.produtos.vitrine(filtro);
  }

  @Get('produtos/:slug')
  @DoPublico()
  produto(@Param('slug') slug: string) {
    return this.produtos.doCatalogo(slug);
  }

  @Get('pedido/:codigo')
  @Publico()
  pedido(@Param('codigo') codigo: string) {
    return this.pedidos.doCodigo(codigo);
  }
}

/** O resumo, o pedido e os pedidos da clínica (rotas 3, 4 e 6) */
@Controller('loja')
export class LojaController {
  constructor(private readonly pedidos: PedidosService) {}

  @Get('resumo')
  @SessaoOpcional('staff')
  resumo(@Headers('x-clinica') clinica: string | undefined) {
    return this.pedidos.resumo(clinica);
  }

  /** O código e o link do Checkout não ficam guardados na tabela de idempotência */
  @Post('pedidos')
  @SessaoOpcional('staff')
  @SemIdempotencia()
  @HttpCode(HttpStatus.CREATED)
  criar(@Body() dto: NovoPedidoDto, @Headers('x-clinica') clinica: string | undefined) {
    return this.pedidos.criar(dto, clinica);
  }

  @Get('pedidos')
  @DaClinica()
  daClinica() {
    return this.pedidos.daClinica();
  }
}

/** O catálogo no admin (rotas 7–10) */
@Controller('admin/produtos')
export class AdminProdutosController {
  constructor(private readonly produtos: ProdutosService) {}

  @Get()
  @DaPlataforma()
  listar() {
    return this.produtos.todos();
  }

  @Post()
  @DaPlataforma()
  @HttpCode(HttpStatus.CREATED)
  criar(@Body() dto: NovoProdutoDto) {
    return this.produtos.criar(dto);
  }

  @Put(':id')
  @DaPlataforma()
  alterar(@Param('id', ID_DA_ROTA) id: string, @Body() dto: AlteracaoDoProdutoDto) {
    return this.produtos.alterar(id, dto);
  }

  @Delete(':id')
  @DaPlataforma()
  remover(@Param('id', ID_DA_ROTA) id: string) {
    return this.produtos.remover(id);
  }
}

/** Os pedidos no admin (rotas 11 e 12) */
@Controller('admin/pedidos')
export class AdminPedidosController {
  constructor(private readonly pedidos: PedidosService) {}

  @Get()
  @DaPlataforma()
  listar() {
    return this.pedidos.todos();
  }

  @Put(':id')
  @DaPlataforma()
  mudarStatus(@Param('id', ID_DA_ROTA) id: string, @Body() dto: StatusDoPedidoDto) {
    return this.pedidos.mudarStatus(id, dto.status);
  }
}
