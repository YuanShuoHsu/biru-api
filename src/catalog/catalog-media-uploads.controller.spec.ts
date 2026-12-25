import type { UserSession } from '@thallesp/nestjs-better-auth';

import { AdminGuard } from '../common/guards/admin.guard.js';
import type { MediaStorageService } from '../images/media-storage.service.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import { forbiddenError } from './catalog-errors.js';
import { CatalogMediaUploadsController } from './catalog-media-uploads.controller.js';
import type { CatalogService } from './catalog.service.js';

const sessionAs = (role: string) =>
  ({ user: { id: 'user', role } }) as unknown as UserSession;

const BODY = { type: 'video', size: 1024 } as const;
const handler = (name: 'createAdmin' | 'createStore') =>
  Object.getOwnPropertyDescriptor(CatalogMediaUploadsController.prototype, name)
    ?.value as object;

const UPLOAD = { uploadUrl: 'https://s3.invalid/x', headers: {}, url: 'x' };

describe('CatalogMediaUploadsController', () => {
  const assertLocalCatalogAllowed = vi.fn();
  const createUpload = vi.fn();
  const controller = new CatalogMediaUploadsController(
    { assertLocalCatalogAllowed } as unknown as CatalogService,
    { createUpload } as unknown as MediaStorageService,
  );

  beforeEach(() => {
    assertLocalCatalogAllowed.mockReset().mockResolvedValue(undefined);
    createUpload.mockReset().mockResolvedValue(UPLOAD);
  });

  it('品牌目錄只有平台管理員能取得上傳網址', async () => {
    expect(Reflect.getMetadata('__guards__', handler('createAdmin'))).toEqual([
      AdminGuard,
    ]);

    await expect(controller.createAdmin(BODY)).resolves.toBe(UPLOAD);
    expect(createUpload).toHaveBeenCalledWith('video', 1024);
  });

  it('本店獨家目錄要有菜單權限並檢查本店獨家開關', async () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler('createStore'))).toEqual({
      action: { menu: { actions: ['create', 'update'], connector: 'OR' } },
      organizationParam: 'organizationSlug',
    });

    for (const [role, isAdmin] of [
      ['user', false],
      ['admin', true],
    ] as const) {
      await expect(
        controller.createStore('org', sessionAs(role), BODY),
      ).resolves.toBe(UPLOAD);
      expect(assertLocalCatalogAllowed).toHaveBeenLastCalledWith(
        'org',
        isAdmin,
      );
    }
  });

  it('本店獨家關閉時不簽發', async () => {
    assertLocalCatalogAllowed.mockRejectedValue(
      forbiddenError('catalogLocalItemsDisabled'),
    );

    await expect(
      controller.createStore('org', sessionAs('user'), BODY),
    ).rejects.toMatchObject({
      response: { code: 'catalogLocalItemsDisabled' },
    });
    expect(createUpload).not.toHaveBeenCalled();
  });
});
