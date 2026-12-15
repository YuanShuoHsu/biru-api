import type { ConfigService } from '@nestjs/config';

import { PGlite } from '@electric-sql/pglite';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { catalogItem, catalogSection } from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import { organization } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';

import { CatalogService } from './catalog.service.js';
import { StoreExclusiveCatalogController } from './store-exclusive-catalog.controller.js';

const ORG = 'org';
const OTHER_ORG = 'other-org';

const name = (text: string) => ({ 'zh-TW': text });

const sessionAs = (role: string) =>
  ({ user: { id: 'user', role } }) as unknown as UserSession;

const OWNER = sessionAs('user');
const PLATFORM_ADMIN = sessionAs('admin');

describe('StoreExclusiveCatalogController', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let catalogService: CatalogService;
  let controller: StoreExclusiveCatalogController;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    catalogService = new CatalogService(
      db as unknown as DrizzleDB,
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
    controller = new StoreExclusiveCatalogController(catalogService);
    for (const [id, slug] of [
      [ORG, 'biru'],
      [OTHER_ORG, 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await db.delete(catalogItem);
    await db.delete(catalogSection);
    await db.insert(catalogSection).values([
      { id: 'drinks', name: name('飲品'), sortOrder: 0 },
      {
        id: 'local',
        ownerOrganizationId: ORG,
        name: name('本店限定'),
        sortOrder: 0,
      },
      {
        id: 'other-local',
        ownerOrganizationId: OTHER_ORG,
        name: name('他店限定'),
        sortOrder: 0,
      },
    ]);
    await db
      .update(organization)
      .set({ allowLocalMenuItems: false })
      .where(eq(organization.id, ORG));
  });

  const allowLocalMenuItems = () =>
    db
      .update(organization)
      .set({ allowLocalMenuItems: true })
      .where(eq(organization.id, ORG));

  const errorCode = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (error: { getResponse: () => { code: string } }) =>
        error.getResponse().code,
    );

  const sortOrders = async () =>
    Object.fromEntries(
      (
        await db
          .select({
            id: catalogSection.id,
            sortOrder: catalogSection.sortOrder,
          })
          .from(catalogSection)
          .orderBy(asc(catalogSection.id))
      ).map((row) => [row.id, row.sortOrder]),
    );

  describe('門市未開放獨家項目', () => {
    it('拒絕門市角色新增、修改與刪除', async () => {
      expect(
        await errorCode(
          controller.createSection(ORG, OWNER, { name: name('季節限定') }),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(
        await errorCode(
          controller.updateSection('local', ORG, OWNER, { name: name('x') }),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(
        await errorCode(controller.deleteSection('local', ORG, OWNER)),
      ).toBe('catalogLocalItemsDisabled');
      expect(await sortOrders()).toHaveProperty('local');
    });

    it('平台管理員仍可新增本店獨家分類', async () => {
      const created = await controller.createSection(ORG, PLATFORM_ADMIN, {
        name: name('季節限定'),
      });

      expect(created).toMatchObject({
        ownerOrganizationId: ORG,
        sortOrder: 0,
      });
    });
  });

  describe('門市已開放獨家項目', () => {
    beforeEach(allowLocalMenuItems);

    it('新增的獨家分類排在本店獨家分類最前面，不動品牌與他店的順序', async () => {
      const created = await controller.createSection(ORG, OWNER, {
        name: name('季節限定'),
        parentCatalogSectionId: 'drinks',
      });

      expect(created).toMatchObject({
        ownerOrganizationId: ORG,
        parentCatalogSectionId: 'drinks',
      });
      expect(await sortOrders()).toEqual({
        [created.id]: 0,
        drinks: 0,
        local: 1,
        'other-local': 0,
      });
    });

    it('獨家分類的上層可以是同門市的獨家分類', async () => {
      expect(
        await controller.createSection(ORG, OWNER, {
          name: name('本店子分類'),
          parentCatalogSectionId: 'local',
        }),
      ).toMatchObject({ parentCatalogSectionId: 'local' });
    });

    it('不能把上層設成他店的獨家分類', async () => {
      expect(
        await errorCode(
          controller.createSection(ORG, OWNER, {
            name: name('季節限定'),
            parentCatalogSectionId: 'other-local',
          }),
        ),
      ).toBe('parentCatalogSectionOwnerMismatch');
      expect(
        await errorCode(
          controller.updateSection('local', ORG, OWNER, {
            parentCatalogSectionId: 'other-local',
          }),
        ),
      ).toBe('parentCatalogSectionOwnerMismatch');
    });

    it('修改自己的獨家分類', async () => {
      expect(
        await controller.updateSection('local', ORG, OWNER, {
          name: name('本店新品'),
          parentCatalogSectionId: 'drinks',
        }),
      ).toMatchObject({
        id: 'local',
        name: name('本店新品'),
        ownerOrganizationId: ORG,
        parentCatalogSectionId: 'drinks',
      });
    });

    it('刪除自己的獨家分類', async () => {
      expect(await controller.deleteSection('local', ORG, OWNER)).toMatchObject(
        { id: 'local' },
      );
      expect(await sortOrders()).not.toHaveProperty('local');
    });

    it('還有品項的獨家分類不能刪除', async () => {
      await db.insert(catalogItem).values({
        id: 'seasonal-latte',
        catalogSectionId: 'local',
        name: name('季節拿鐵'),
      });

      expect(
        await errorCode(controller.deleteSection('local', ORG, OWNER)),
      ).toBe('catalogSectionHasItems');
    });

    it('不屬於本店的分類視為找不到', async () => {
      expect(
        await errorCode(
          controller.updateSection('drinks', ORG, OWNER, { name: name('x') }),
        ),
      ).toBe('catalogSectionNotFound');
      expect(
        await errorCode(controller.deleteSection('other-local', ORG, OWNER)),
      ).toBe('catalogSectionNotFound');
    });
  });

  describe('獨家品項', () => {
    beforeEach(async () => {
      await db.insert(catalogItem).values([
        { id: 'brand-latte', catalogSectionId: 'drinks', name: name('拿鐵') },
        {
          id: 'local-latte',
          ownerOrganizationId: ORG,
          catalogSectionId: 'local',
          name: name('季節拿鐵'),
        },
        {
          id: 'local-mocha',
          ownerOrganizationId: ORG,
          catalogSectionId: 'drinks',
          name: name('本店摩卡'),
        },
        {
          id: 'other-latte',
          ownerOrganizationId: OTHER_ORG,
          catalogSectionId: 'other-local',
          name: name('他店拿鐵'),
        },
      ]);
    });

    it('門市未開放時拒絕門市角色新增、修改與刪除', async () => {
      expect(
        await errorCode(
          controller.createItem(ORG, OWNER, {
            catalogSectionId: 'local',
            name: name('季節限定'),
          }),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(
        await errorCode(
          controller.updateItem('local-latte', ORG, OWNER, { name: name('x') }),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(
        await errorCode(controller.deleteItem('local-latte', ORG, OWNER)),
      ).toBe('catalogLocalItemsDisabled');
    });

    it('門市未開放時平台管理員仍可新增本店獨家品項', async () => {
      expect(
        await controller.createItem(ORG, PLATFORM_ADMIN, {
          catalogSectionId: 'local',
          name: name('季節限定'),
        }),
      ).toMatchObject({ ownerOrganizationId: ORG, catalogSectionId: 'local' });
    });

    describe('門市已開放', () => {
      beforeEach(allowLocalMenuItems);

      it('獨家品項可放在品牌分類或本店獨家分類', async () => {
        for (const catalogSectionId of ['drinks', 'local'])
          expect(
            await controller.createItem(ORG, OWNER, {
              catalogSectionId,
              name: name('季節限定'),
            }),
          ).toMatchObject({
            ownerOrganizationId: ORG,
            catalogSectionId,
            sortOrder: 0,
          });
      });

      it('不能放在他店的獨家分類', async () => {
        expect(
          await errorCode(
            controller.createItem(ORG, OWNER, {
              catalogSectionId: 'other-local',
              name: name('季節限定'),
            }),
          ),
        ).toBe('catalogItemSectionOwnerMismatch');
      });

      it('不能加購他店的獨家品項', async () => {
        expect(
          await errorCode(
            controller.updateItem('local-latte', ORG, OWNER, {
              addOns: [{ catalogItemId: 'other-latte' }],
            }),
          ),
        ).toBe('catalogItemAddOnOwnerMismatch');
      });

      it('修改與刪除自己的獨家品項', async () => {
        expect(
          await controller.updateItem('local-latte', ORG, OWNER, {
            name: name('本店新品'),
            addOns: [{ catalogItemId: 'brand-latte' }],
          }),
        ).toMatchObject({
          id: 'local-latte',
          name: name('本店新品'),
          addOns: [{ catalogItemId: 'brand-latte', catalogSectionId: null }],
        });
        expect(
          await controller.deleteItem('local-latte', ORG, OWNER),
        ).toMatchObject({ id: 'local-latte' });
      });

      it('品牌與他店的品項視為找不到', async () => {
        for (const id of ['brand-latte', 'other-latte']) {
          expect(
            await errorCode(
              controller.updateItem(id, ORG, OWNER, { name: name('x') }),
            ),
          ).toBe('catalogItemNotFound');
          expect(await errorCode(controller.deleteItem(id, ORG, OWNER))).toBe(
            'catalogItemNotFound',
          );
        }
      });

      it('守衛放行後品項才被升級為品牌品項時改不到也刪不掉', async () => {
        await catalogService.promoteItem('local-mocha');

        expect(
          await errorCode(
            controller.updateItem('local-mocha', ORG, OWNER, {
              name: name('x'),
            }),
          ),
        ).toBe('catalogItemNotFound');
        expect(
          await errorCode(controller.deleteItem('local-mocha', ORG, OWNER)),
        ).toBe('catalogItemNotFound');
      });
    });
  });
});

describe('CatalogService 門市獨家品項的擁有者比對', () => {
  const lockedAsBrand = () => {
    const calls: string[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: (strength: string) => {
              calls.push(`lock:${strength}`);
              return Promise.resolve([{ ownerOrganizationId: null }]);
            },
          }),
        }),
      }),
      update: () => {
        calls.push('update');
        throw new Error('不該更新');
      },
      selectDistinct: () => {
        calls.push('delete');
        throw new Error('不該刪除');
      },
    };
    const service = new CatalogService(
      {
        transaction: (run: (t: typeof tx) => unknown) => run(tx),
      } as unknown as DrizzleDB,
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );

    return { calls, service };
  };

  it('修改時鎖住品項後才比對擁有者', async () => {
    const { calls, service } = lockedAsBrand();

    await expect(
      service.updateItem('latte', { name: name('x') }, ORG),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'catalogItemNotFound' }),
    });
    expect(calls).toEqual(['lock:update']);
  });

  it('刪除時鎖住品項後才比對擁有者', async () => {
    const { calls, service } = lockedAsBrand();

    await expect(service.deleteItem('latte', ORG)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'catalogItemNotFound' }),
    });
    expect(calls).toEqual(['lock:update']);
  });
});
