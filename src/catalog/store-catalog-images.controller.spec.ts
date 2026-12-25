import type { UserSession } from '@thallesp/nestjs-better-auth';

import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';
import type { ImageStorageService } from '../images/image-storage.service.js';

import type { CatalogService } from './catalog.service.js';
import { forbiddenError } from './catalog-errors.js';
import { StoreCatalogImagesController } from './store-catalog-images.controller.js';

const sessionAs = (role: string) =>
  ({ user: { id: 'user', role } }) as unknown as UserSession;

const FILE = { buffer: Buffer.from('x') } as Express.Multer.File;

describe('StoreCatalogImagesController', () => {
  const assertLocalCatalogAllowed = vi.fn();
  const upload = vi.fn();
  const controller = new StoreCatalogImagesController(
    { assertLocalCatalogAllowed } as unknown as CatalogService,
    { upload } as unknown as ImageStorageService,
  );

  beforeEach(() => {
    assertLocalCatalogAllowed.mockReset().mockResolvedValue(undefined);
    upload.mockReset().mockResolvedValue('https://images.example.com/x.png');
  });

  it.each([
    'catalogSection',
    'catalogItem',
    'catalogModifier',
    'catalogMedia',
  ] as const)('%s 檢查本店獨家開關後上傳並回傳網址', async (kind) => {
    await expect(
      controller.upload(
        { organizationSlug: 'store', kind },
        'org',
        sessionAs('user'),
        FILE,
      ),
    ).resolves.toEqual({ url: 'https://images.example.com/x.png' });

    expect(assertLocalCatalogAllowed).toHaveBeenCalledWith('org', false);
    expect(upload).toHaveBeenCalledWith(kind, FILE);
  });

  it('平台管理員不受本店獨家開關限制', async () => {
    await controller.upload(
      { organizationSlug: 'store', kind: 'catalogItem' },
      'org',
      sessionAs('admin'),
      FILE,
    );

    expect(assertLocalCatalogAllowed).toHaveBeenCalledWith('org', true);
  });

  it('本店獨家關閉時不上傳', async () => {
    assertLocalCatalogAllowed.mockRejectedValue(
      forbiddenError('catalogLocalItemsDisabled'),
    );

    await expect(
      controller.upload(
        { organizationSlug: 'store', kind: 'catalogItem' },
        'org',
        sessionAs('user'),
        FILE,
      ),
    ).rejects.toMatchObject({
      response: { code: 'catalogLocalItemsDisabled' },
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it('依門市菜單的建立或更新權限把關', () => {
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        Object.getOwnPropertyDescriptor(
          StoreCatalogImagesController.prototype,
          'upload',
        )?.value as object,
      ),
    ).toEqual({
      action: { menu: { actions: ['create', 'update'], connector: 'OR' } },
      organizationParam: 'organizationSlug',
    });
  });
});
