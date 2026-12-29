import { AUDIT_KEY } from '../common/decorators/audit.decorator.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import { OrganizationOpeningController } from './organization-opening.controller.js';

const update = Object.getOwnPropertyDescriptor(
  OrganizationOpeningController.prototype,
  'update',
)?.value as object;

describe('OrganizationOpeningController', () => {
  it('需要門市設定的修改權限', () => {
    expect(Reflect.getMetadata(ROLES_KEY, update)).toEqual({
      action: { organization: ['update'] },
      organizationParam: 'organizationSlug',
    });
  });

  it('異動紀錄記在該門市', () => {
    expect(Reflect.getMetadata(AUDIT_KEY, update)).toEqual([
      {
        resource: 'organization',
        idSource: { column: 'id', organization: true },
      },
    ]);
  });
});
