import type { INestApplication, Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import { ACESSO } from './decoradores.js';

export interface RotaDoInventario {
  /** Controller.metodo */
  nome: string;
  /** A regra de acesso (do handler, ou do controller), ou undefined */
  regra: unknown;
}

/**
 * Todas as rotas HTTP da aplicação montada, com a regra de acesso de cada
 * uma. O teste do inventário quebra com uma rota sem regra: o guard já a
 * fecharia (401), mas a rota sem decorador é quase sempre esquecimento.
 */
export function inventarioDasRotas(app: INestApplication): RotaDoInventario[] {
  const rotas: RotaDoInventario[] = [];
  const vistos = new Set<Type>();
  for (const modulo of app.get(ModulesContainer).values()) {
    for (const wrapper of modulo.controllers.values()) {
      const controller = wrapper.metatype as Type | undefined;
      if (!controller || vistos.has(controller)) continue;
      vistos.add(controller);
      const prototipo = controller.prototype as Record<string, unknown>;
      for (const nome of Object.getOwnPropertyNames(prototipo)) {
        const handler = prototipo[nome];
        if (nome === 'constructor' || typeof handler !== 'function') continue;
        if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
        rotas.push({
          nome: `${controller.name}.${nome}`,
          regra: Reflect.getMetadata(ACESSO, handler) ?? Reflect.getMetadata(ACESSO, controller),
        });
      }
    }
  }
  return rotas.sort((a, b) => a.nome.localeCompare(b.nome));
}
