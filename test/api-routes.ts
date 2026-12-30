import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants.js';

import { globSync } from 'node:fs';
import { resolve } from 'node:path';

import type { PermissionRequest } from '../src/auth/permissions.js';
import {
  type OrganizationParam,
  ROLES_KEY,
} from '../src/menus/decorators/roles.decorator.js';

export interface Route {
  guards: unknown[];
  isPublic: boolean;
  key: string;
  required?: {
    action?: PermissionRequest;
    organizationParam: OrganizationParam;
  };
}

type Constructor = { prototype: Record<string, object> };

const metadata = <T>(key: string, target: object) =>
  Reflect.getMetadata(key, target) as T | undefined;

const routesOf = (controller: Constructor): Route[] =>
  Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => controller.prototype[name])
    .filter((handler) => metadata(METHOD_METADATA, handler) !== undefined)
    .flatMap((handler) => {
      const method = RequestMethod[metadata<number>(METHOD_METADATA, handler)!];
      const override = <T>(key: string) =>
        metadata<T>(key, handler) ?? metadata<T>(key, controller);
      const paths = (target: object) =>
        [metadata<string | string[]>(PATH_METADATA, target) ?? ''].flat();

      return paths(controller).flatMap((prefix) =>
        paths(handler).map((path) => ({
          guards: [
            ...(metadata<unknown[]>(GUARDS_METADATA, controller) ?? []),
            ...(metadata<unknown[]>(GUARDS_METADATA, handler) ?? []),
          ],
          // @thallesp/nestjs-better-auth 的 @AllowAnonymous
          isPublic: !!override<boolean>('PUBLIC'),
          key: `${method} /${[prefix, path]
            .flatMap((part) => part.split('/'))
            .filter(Boolean)
            .join('/')}`,
          required: override<Route['required']>(ROLES_KEY),
        })),
      );
    });

const SRC = resolve(import.meta.dirname, '../src');

// 從每個 controller 的 decorator 讀出所有端點與它要求的權限
export const loadRoutes = async (): Promise<Route[]> => {
  const modules = await Promise.all(
    globSync('**/*.controller.ts', { cwd: SRC }).map(
      (file) => import(resolve(SRC, file)) as Promise<Record<string, unknown>>,
    ),
  );

  return modules
    .flatMap((module) => Object.values(module))
    .filter(
      (exported): exported is Constructor =>
        typeof exported === 'function' &&
        metadata(PATH_METADATA, exported) !== undefined,
    )
    .flatMap(routesOf);
};
