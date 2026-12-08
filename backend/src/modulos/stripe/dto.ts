import { IsBoolean, IsOptional } from 'class-validator';

// As entradas da assinatura (docs/desenho.md, 4, P5, rotas 3, 6 e 7), como
// app/assinatura.html manda.

/** POST /api/billing/checkout */
export class CheckoutDto {
  @IsOptional()
  @IsBoolean({ message: 'Social deve ser sim ou não (true ou false).' })
  social?: boolean;
}

/** POST /api/billing/social e /api/billing/cursos: sem `ativo`, liga (S:2414) */
export class AddOnDto {
  @IsOptional()
  @IsBoolean({ message: 'Ativo deve ser sim ou não (true ou false).' })
  ativo?: boolean;
}
