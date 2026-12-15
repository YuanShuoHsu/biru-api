import { AUDIT_KEY } from '../common/decorators/audit.decorator.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import { TaxRegistrationController } from './tax-registration.controller.js';

const handler = (method: 'get' | 'update') =>
  Object.getOwnPropertyDescriptor(TaxRegistrationController.prototype, method)
    ?.value as object;

describe('TaxRegistrationController', () => {
  it.each([
    ['get', 'read'],
    ['update', 'update'],
  ] as const)('%s 需要稅籍資料的 %s 權限', (method, action) => {
    expect(Reflect.getMetadata(ROLES_KEY, handler(method))).toEqual({
      action: { taxRegistration: [action] },
      organizationParam: 'organizationSlug',
    });
  });

  it('設定的異動紀錄記在該門市的店家設定', () => {
    expect(Reflect.getMetadata(AUDIT_KEY, handler('update'))).toEqual([
      {
        resource: 'organization',
        idSource: { column: 'organizationId', organization: true },
        via: { table: 'invoiceSetting', ownerColumn: 'organizationId' },
      },
    ]);
  });
});
