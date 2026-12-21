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

  it('批數建議與製作批次同樣需要 inventoryTransaction 的建立權限', () => {
    const roles = rolesOf('findBatchSuggestions');
    expect(roles).toEqual({
      action: { inventoryTransaction: ['create'] },
      organizationParam: 'organizationSlug',
    });
    expect(rolesOf('createIngredientBatch').action).toEqual(roles.action);
  });

  it('整本食譜 PDF 與食譜列表同樣需要庫存的讀取權限', () => {
    expect(rolesOf('findAllRecipesPdf')).toEqual(rolesOf('findAllRecipes'));
    expect(rolesOf('findAllRecipesPdf')).toEqual({
      action: { inventory: ['read'] },
      organizationParam: 'organizationSlug',
    });
  });

  it('營業日資訊開放給門市的任何成員', () => {
    expect(rolesOf('findBusinessDay')).toEqual({
      organizationParam: 'organizationSlug',
    });
  });
});
