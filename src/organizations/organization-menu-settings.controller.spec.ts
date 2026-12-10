import { GUARDS_METADATA } from '@nestjs/common/constants';

import { AdminGuard } from '../common/guards/admin.guard.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import { OrganizationMenuSettingsController } from './organization-menu-settings.controller.js';

describe('OrganizationMenuSettingsController', () => {
  it('只有平台管理員能設定門市的目錄開關', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, OrganizationMenuSettingsController),
    ).toEqual([AdminGuard]);
  });

  it('經過 RolesGuard 解析門市，異動紀錄才記得到門市 id', () => {
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        Object.getOwnPropertyDescriptor(
          OrganizationMenuSettingsController.prototype,
          'update',
        )?.value as object,
      ),
    ).toEqual({ organizationParam: 'organizationId' });
  });
});
