import { GUARDS_METADATA } from '@nestjs/common/constants';

import { AUDIT_KEY } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import { EcpayMerchantsController } from './ecpay-merchants.controller.js';

const handler = (method: 'get' | 'update' | 'remove') =>
  Object.getOwnPropertyDescriptor(EcpayMerchantsController.prototype, method)
    ?.value as object;

describe('EcpayMerchantsController', () => {
  it('只有平台管理員能查詢或設定', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, EcpayMerchantsController),
    ).toEqual([AdminGuard]);
  });

  it.each(['update', 'remove'] as const)(
    '%s 經過 RolesGuard 解析門市，兩張表的異動都以修改記在該門市的店家設定',
    (method) => {
      expect(Reflect.getMetadata(ROLES_KEY, handler(method))).toEqual({
        organizationParam: 'organizationId',
      });
      expect(Reflect.getMetadata(AUDIT_KEY, handler(method))).toEqual(
        ['paymentMerchant', 'invoiceSetting'].map((table) => ({
          resource: 'organization',
          idSource: { column: 'organizationId', organization: true },
          via: { table, ownerColumn: 'organizationId' },
          action: 'update',
        })),
      );
    },
  );
});
