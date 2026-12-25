import { PickType } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import { CampoEmail, CampoNome, CampoSenha, CampoTelefone } from '../../infra/campos/campos.js';
import { CampoBooleano, CampoId, CampoTexto } from '../../infra/campos/valores.js';
import type { Papel } from '../../infra/contexto/contexto.js';
import { AlterarClinicaDto } from '../clinica/dto.js';
import { CamposDaFicha, PERFIS } from '../equipe/dto.js';

// As entradas do painel do superadmin (docs/desenho.md, 4, P5, rotas
// 12–26), como admin/index.html manda. As regras de campo são as mesmas das
// rotas da clínica e da equipe (P2).

/** POST /api/admin/clinicas: o mesmo cadastro da P1, pela plataforma */
export class CriarClinicaDto {
  @CampoNome('o nome da clínica')
  nome!: string;

  @CampoNome('o nome do gestor')
  gestor_nome!: string;

  @CampoEmail()
  email!: string;

  /** A política (8 a 128, não só números) é a do serviço: 422 SENHA_FRACA */
  @CampoSenha()
  senha!: string;

  @CampoTelefone({ opcional: true })
  telefone?: string | null;

  @CampoTexto('o endereço', { maximo: 300 })
  endereco?: string | null;

  @IsOptional()
  @IsBoolean({ message: 'O plano de redes sociais deve ser sim ou não (true ou false).' })
  plano_social?: boolean;
}

/**
 * PUT /api/admin/clinicas/:id: os campos do cadastro com as regras do PUT
 * /api/clinica (ausente ou null não muda; "" limpa) e os add-ons, que valem
 * até a próxima sincronização com a Stripe (= antigo).
 */
export class AlterarClinicaAdminDto extends PickType(AlterarClinicaDto, [
  'nome',
  'cnpj',
  'email',
  'telefone',
  'endereco',
  'horario',
] as const) {
  @CampoBooleano('o plano de redes sociais')
  plano_social?: boolean;

  @CampoBooleano('o plano de cursos')
  plano_cursos?: boolean;
}

/** PATCH /api/admin/clinicas/:id */
export class AtivaDto {
  @IsBoolean({ message: 'Informe ativa: true ou false.' })
  ativa!: boolean;
}

/** POST /api/admin/clinicas/:id/impersonar: o motivo vai para a auditoria (R14); o front não o manda */
export class ImpersonarDto {
  @CampoTexto('o motivo', { maximo: 300 })
  motivo?: string | null;
}

/** POST /api/admin/fisios: a clínica e as colunas da ficha (ADMIN_FISIO_COLS, S:3965) */
export class CriarFichaAdminDto extends CamposDaFicha {
  @CampoId('a clínica', { obrigatorio: true })
  clinica_id!: string;

  @CampoNome('o nome do profissional')
  nome!: string;
}

/** POST /api/admin/usuarios: a senha e o perfil são exigidos (L2-15: o antigo aceitava qualquer texto) */
export class CriarUsuarioAdminDto {
  @CampoId('a clínica', { obrigatorio: true })
  clinica_id!: string;

  @CampoNome('o nome')
  nome!: string;

  @CampoEmail()
  email!: string;

  @CampoSenha()
  senha!: string;

  @IsIn(PERFIS, { message: 'Perfil inválido: use gestor, recepcao ou fisio.' })
  perfil!: Papel;
}

/** PUT /api/admin/usuarios/:id/senha */
export class SenhaAdminDto {
  @CampoSenha()
  senha!: string;
}
