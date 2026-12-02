import '../db/schema/index.js';

import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import { SpecialHoursController } from './special-hours.controller.js';

const handler = (method: 'findAll' | 'create' | 'update' | 'remove') =>
  Object.getOwnPropertyDescriptor(SpecialHoursController.prototype, method)
    ?.value as object;

describe('SpecialHoursController', () => {
  it('查詢與增改刪都由 RolesGuard 依 slug 解析門市，並需要門市設定的修改權限', () => {
    for (const method of ['findAll', 'create', 'update', 'remove'] as const) {
      expect(Reflect.getMetadata(ROLES_KEY, handler(method))).toEqual({
        action: { organization: ['update'] },
        organizationParam: 'organizationSlug',
      });
    }
  });
});
