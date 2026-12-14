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
  let controller: StoreExclusiveCatalogController;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    controller = new StoreExclusiveCatalogController(
      new CatalogService(
        db as unknown as DrizzleDB,
        new ImageStorageService({
          get: () => undefined,
        } as unknown as ConfigService),
      ),
    );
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
});
