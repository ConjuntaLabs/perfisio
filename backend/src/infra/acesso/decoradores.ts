import { applyDecorators, SetMetadata } from '@nestjs/common';

export const PUBLICO = 'acesso:publico';
export const ESCOPO_PUBLICO = 'acesso:escopo-publico';

// As partes seguintes acrescentam aqui os decoradores de quem pode o quê
// (@Papeis('gestor'), @DaClinica(), @DaPlataforma()...), e o AcessoGuard os
// lê. Até lá, toda rota sem @Publico responde 401.

/**
 * Rota sem login (saúde, cadastro, entrar, link de e-mail). Sem este
 * decorador, toda rota exige sessão: o padrão é fechado.
 */
export const Publico = () => SetMetadata(PUBLICO, true);

/**
 * Rota sem login que lê dado das clínicas (o diretório, o perfil público). A
 * transação roda no escopo 'publico': o banco só entrega o que as políticas
 * públicas liberam (perfil publicado, clínica ativa).
 */
export const DoPublico = () => applyDecorators(SetMetadata(PUBLICO, true), SetMetadata(ESCOPO_PUBLICO, true));
