import { isAuthorized } from '../auth/permissions.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import { OrganizationInventoryController } from './organization-inventory.controller.js';

const rolesOf = (method: keyof OrganizationInventoryController) =>
  Reflect.getMetadata(
    ROLES_KEY,
    Object.getOwnPropertyDescriptor(
      OrganizationInventoryController.prototype,
      method,
    )?.value as object,
  ) as {
    action: Parameters<typeof isAuthorized>[1];
    organizationParam: string;
  };

describe('OrganizationInventoryController', () => {
  it('進貨的預帶建議需要進貨與採購的讀取權限，member 無法查詢', () => {
    const roles = rolesOf('findInventoryReceiptSuggestions');
    expect(roles).toEqual({
      action: { inventoryTransaction: ['create'], purchasing: ['read'] },
      organizationParam: 'organizationSlug',
    });
    const { action } = roles;
    expect(isAuthorized('owner', action)).toBe(true);
    expect(isAuthorized('admin', action)).toBe(true);
    expect(isAuthorized('member', action)).toBe(false);
  });
});
