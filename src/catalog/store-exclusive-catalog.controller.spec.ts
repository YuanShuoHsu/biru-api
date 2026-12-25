import { PGlite } from '@electric-sql/pglite';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  FakeImageStorageService,
  FakeMediaStorageService,
} from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import {
  catalogItem,
  catalogItemComboGroup,
  catalogItemModifierGroup,
  catalogModifier,
  catalogModifierGroup,
  catalogModifierRule,
  catalogSection,
} from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import { organization } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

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
      new FakeImageStorageService(),
      new FakeMediaStorageService(),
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
          addOns: [
            {
              catalogItemId: 'brand-latte',
              catalogSectionId: null,
              price: null,
            },
          ],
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

  describe('獨家套餐群組', () => {
    beforeEach(async () => {
      await db.insert(catalogItem).values([
        { id: 'brand-set', catalogSectionId: 'drinks', name: name('套餐') },
        { id: 'brand-latte', catalogSectionId: 'drinks', name: name('拿鐵') },
        {
          id: 'local-set',
          ownerOrganizationId: ORG,
          catalogSectionId: 'local',
          name: name('本店套餐'),
        },
        {
          id: 'other-set',
          ownerOrganizationId: OTHER_ORG,
          catalogSectionId: 'other-local',
          name: name('他店套餐'),
        },
      ]);
      await db.insert(catalogItemComboGroup).values(
        ['brand-set', 'local-set', 'other-set'].map((catalogItemId) => ({
          id: `${catalogItemId}-drinks`,
          catalogItemId,
          displayName: name('飲品'),
        })),
      );
    });

    const dto = {
      displayName: name('點心'),
      choices: [{ catalogItemId: 'brand-latte' }],
    };
    const writes = (itemId: string) => [
      controller.createComboGroup(itemId, ORG, OWNER, dto),
      controller.reorderComboGroups(itemId, ORG, OWNER, { ids: [] }),
      controller.updateComboGroup(`${itemId}-drinks`, ORG, OWNER, dto),
      controller.deleteComboGroup(`${itemId}-drinks`, ORG, OWNER),
    ];

    it('門市未開放時拒絕門市角色新增、排序、修改與刪除', async () => {
      expect(await Promise.all(writes('local-set').map(errorCode))).toEqual(
        Array(4).fill('catalogLocalItemsDisabled'),
      );
    });

    it('門市未開放時平台管理員仍可新增', async () => {
      expect(
        await controller.createComboGroup(
          'local-set',
          ORG,
          PLATFORM_ADMIN,
          dto,
        ),
      ).toMatchObject({ catalogItemId: 'local-set', sortOrder: 0 });
    });

    describe('門市已開放', () => {
      beforeEach(allowLocalMenuItems);

      it('管理自己的獨家套餐群組', async () => {
        const created = await controller.createComboGroup(
          'local-set',
          ORG,
          OWNER,
          dto,
        );
        await controller.reorderComboGroups('local-set', ORG, OWNER, {
          ids: ['local-set-drinks', created.id],
        });
        expect(
          (await controller.findAllComboGroups('local-set')).data.map(
            ({ id }) => id,
          ),
        ).toEqual(['local-set-drinks', created.id]);
        expect(
          await controller.updateComboGroup(created.id, ORG, OWNER, {
            includedPrice: '90',
          }),
        ).toMatchObject({ includedPrice: '90.00' });
        await controller.deleteComboGroup(created.id, ORG, OWNER);
        expect(await controller.findAllComboGroups('local-set')).toMatchObject({
          total: 1,
        });
      });

      it('品牌與他店的套餐與群組視為找不到，不寫入任何變更', async () => {
        const before = await db.select().from(catalogItemComboGroup);
        for (const id of ['brand-set', 'other-set'])
          expect(await Promise.all(writes(id).map(errorCode))).toEqual([
            'catalogItemNotFound',
            'catalogItemNotFound',
            'catalogItemComboGroupNotFound',
            'catalogItemComboGroupNotFound',
          ]);
        expect(await db.select().from(catalogItemComboGroup)).toEqual(before);
      });
    });
  });

  describe('獨家選項群組', () => {
    beforeEach(async () => {
      await db.delete(catalogModifierGroup);
      await db.insert(catalogModifierGroup).values([
        { id: 'sweetness', displayName: name('甜度'), sortOrder: 0 },
        {
          id: 'local-toppings',
          ownerOrganizationId: ORG,
          displayName: name('本店配料'),
          sortOrder: 0,
        },
        {
          id: 'other-toppings',
          ownerOrganizationId: OTHER_ORG,
          displayName: name('他店配料'),
          sortOrder: 0,
        },
      ]);
    });

    const groupSortOrders = async () =>
      Object.fromEntries(
        (
          await db
            .select({
              id: catalogModifierGroup.id,
              sortOrder: catalogModifierGroup.sortOrder,
            })
            .from(catalogModifierGroup)
            .orderBy(asc(catalogModifierGroup.id))
        ).map((row) => [row.id, row.sortOrder]),
      );

    it('門市未開放時拒絕門市角色新增、修改與刪除', async () => {
      expect(
        await errorCode(
          controller.createModifierGroup(ORG, OWNER, {
            displayName: name('季節配料'),
          }),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(
        await errorCode(
          controller.updateModifierGroup('local-toppings', ORG, OWNER, {
            displayName: name('x'),
          }),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(
        await errorCode(
          controller.deleteModifierGroup('local-toppings', ORG, OWNER),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(await groupSortOrders()).toHaveProperty('local-toppings');
    });

    it('門市未開放時平台管理員仍可新增本店獨家選項群組', async () => {
      expect(
        await controller.createModifierGroup(ORG, PLATFORM_ADMIN, {
          displayName: name('季節配料'),
        }),
      ).toMatchObject({ ownerOrganizationId: ORG, sortOrder: 0 });
    });

    describe('門市已開放', () => {
      beforeEach(allowLocalMenuItems);

      it('新增的獨家群組排在本店獨家群組最前面，不動品牌與他店的順序', async () => {
        const created = await controller.createModifierGroup(ORG, OWNER, {
          displayName: name('季節配料'),
          maxSelectionCount: 2,
        });

        expect(created).toMatchObject({
          ownerOrganizationId: ORG,
          maxSelectionCount: 2,
        });
        expect(await groupSortOrders()).toEqual({
          [created.id]: 0,
          'local-toppings': 1,
          'other-toppings': 0,
          sweetness: 0,
        });
      });

      it('修改與刪除自己的獨家群組', async () => {
        expect(
          await controller.updateModifierGroup('local-toppings', ORG, OWNER, {
            displayName: name('本店新配料'),
          }),
        ).toMatchObject({
          id: 'local-toppings',
          displayName: name('本店新配料'),
          ownerOrganizationId: ORG,
        });
        expect(
          await controller.deleteModifierGroup('local-toppings', ORG, OWNER),
        ).toMatchObject({ id: 'local-toppings' });
        expect(await groupSortOrders()).not.toHaveProperty('local-toppings');
      });

      it('還有品項使用的獨家群組不能刪除', async () => {
        await db.insert(catalogItem).values({
          id: 'seasonal-latte',
          ownerOrganizationId: ORG,
          catalogSectionId: 'local',
          name: name('季節拿鐵'),
        });
        await db.insert(catalogItemModifierGroup).values({
          id: 'seasonal-latte-toppings',
          catalogItemId: 'seasonal-latte',
          catalogModifierGroupId: 'local-toppings',
        });

        expect(
          await errorCode(
            controller.deleteModifierGroup('local-toppings', ORG, OWNER),
          ),
        ).toBe('catalogModifierGroupLinked');
      });

      it('品牌與他店的群組視為找不到', async () => {
        for (const id of ['sweetness', 'other-toppings']) {
          expect(
            await errorCode(
              controller.updateModifierGroup(id, ORG, OWNER, {
                displayName: name('x'),
              }),
            ),
          ).toBe('catalogModifierGroupNotFound');
          expect(
            await errorCode(controller.deleteModifierGroup(id, ORG, OWNER)),
          ).toBe('catalogModifierGroupNotFound');
        }
      });

      it('守衛放行後群組才被升級為品牌群組時改不到也刪不掉', async () => {
        await catalogService.promoteModifierGroup('local-toppings');

        expect(
          await errorCode(
            controller.updateModifierGroup('local-toppings', ORG, OWNER, {
              displayName: name('x'),
            }),
          ),
        ).toBe('catalogModifierGroupNotFound');
        expect(
          await errorCode(
            controller.deleteModifierGroup('local-toppings', ORG, OWNER),
          ),
        ).toBe('catalogModifierGroupNotFound');
      });
    });
  });

  describe('獨家選項', () => {
    beforeEach(async () => {
      await db.delete(catalogModifierGroup);
      await db.insert(catalogModifierGroup).values([
        { id: 'sweetness', displayName: name('甜度') },
        {
          id: 'local-toppings',
          ownerOrganizationId: ORG,
          displayName: name('本店配料'),
        },
        {
          id: 'other-toppings',
          ownerOrganizationId: OTHER_ORG,
          displayName: name('他店配料'),
        },
      ]);
      await db.insert(catalogModifier).values([
        {
          id: 'half-sugar',
          catalogModifierGroupId: 'sweetness',
          displayName: name('半糖'),
        },
        {
          id: 'osmanthus-jelly',
          catalogModifierGroupId: 'local-toppings',
          displayName: name('桂花凍'),
          sortOrder: 0,
        },
        {
          id: 'other-jelly',
          catalogModifierGroupId: 'other-toppings',
          displayName: name('他店凍'),
        },
      ]);
    });

    const modifierIds = async () =>
      (
        await db
          .select({ id: catalogModifier.id })
          .from(catalogModifier)
          .orderBy(asc(catalogModifier.id))
      ).map((row) => row.id);

    it('門市未開放時拒絕門市角色新增、修改與刪除', async () => {
      expect(
        await errorCode(
          controller.createModifier('local-toppings', ORG, OWNER, {
            displayName: name('芋圓'),
          }),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(
        await errorCode(
          controller.updateModifier('osmanthus-jelly', ORG, OWNER, {
            displayName: name('x'),
          }),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(
        await errorCode(
          controller.deleteModifier('osmanthus-jelly', ORG, OWNER),
        ),
      ).toBe('catalogLocalItemsDisabled');
      expect(await modifierIds()).toContain('osmanthus-jelly');
    });

    describe('門市已開放', () => {
      beforeEach(allowLocalMenuItems);

      it('在自己的獨家群組新增選項，排在群組最前面並可引用品牌選項', async () => {
        const created = await controller.createModifier(
          'local-toppings',
          ORG,
          OWNER,
          { displayName: name('芋圓'), excludesModifierIds: ['half-sugar'] },
        );

        expect(created).toMatchObject({
          catalogModifierGroupId: 'local-toppings',
          sortOrder: 0,
          excludesModifierIds: ['half-sugar'],
        });
        const [shifted] = await db
          .select({ sortOrder: catalogModifier.sortOrder })
          .from(catalogModifier)
          .where(eq(catalogModifier.id, 'osmanthus-jelly'));
        expect(shifted.sortOrder).toBe(1);
      });

      it('不能引用他店的獨家選項', async () => {
        expect(
          await errorCode(
            controller.createModifier('local-toppings', ORG, OWNER, {
              displayName: name('芋圓'),
              requiresModifierIds: ['other-jelly'],
            }),
          ),
        ).toBe('catalogModifierRuleOwnerMismatch');
        expect(await modifierIds()).toEqual([
          'half-sugar',
          'osmanthus-jelly',
          'other-jelly',
        ]);
      });

      it('修改與刪除自己的獨家選項', async () => {
        expect(
          await controller.updateModifier('osmanthus-jelly', ORG, OWNER, {
            displayName: name('桂花晶凍'),
          }),
        ).toMatchObject({
          id: 'osmanthus-jelly',
          displayName: name('桂花晶凍'),
        });
        expect(
          await controller.deleteModifier('osmanthus-jelly', ORG, OWNER),
        ).toMatchObject({ id: 'osmanthus-jelly' });
        expect(await modifierIds()).not.toContain('osmanthus-jelly');
      });

      it('品牌與他店的群組與選項視為找不到', async () => {
        for (const groupId of ['sweetness', 'other-toppings'])
          expect(
            await errorCode(
              controller.createModifier(groupId, ORG, OWNER, {
                displayName: name('x'),
              }),
            ),
          ).toBe('catalogModifierGroupNotFound');
        for (const id of ['half-sugar', 'other-jelly']) {
          expect(
            await errorCode(
              controller.updateModifier(id, ORG, OWNER, {
                displayName: name('x'),
              }),
            ),
          ).toBe('catalogModifierNotFound');
          expect(
            await errorCode(controller.deleteModifier(id, ORG, OWNER)),
          ).toBe('catalogModifierNotFound');
        }
        expect(await modifierIds()).toEqual([
          'half-sugar',
          'osmanthus-jelly',
          'other-jelly',
        ]);
        expect(await db.select().from(catalogModifierRule)).toEqual([]);
      });

      it('守衛放行後群組才被升級為品牌群組時建立、修改與刪除都做不到', async () => {
        await catalogService.promoteModifierGroup('local-toppings');

        expect(
          await errorCode(
            controller.createModifier('local-toppings', ORG, OWNER, {
              displayName: name('芋圓'),
            }),
          ),
        ).toBe('catalogModifierGroupNotFound');
        expect(
          await errorCode(
            controller.updateModifier('osmanthus-jelly', ORG, OWNER, {
              displayName: name('x'),
            }),
          ),
        ).toBe('catalogModifierNotFound');
        expect(
          await errorCode(
            controller.deleteModifier('osmanthus-jelly', ORG, OWNER),
          ),
        ).toBe('catalogModifierNotFound');
      });
    });
  });
});

describe('CatalogService 門市獨家品項與選項群組的擁有者比對', () => {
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
      new FakeImageStorageService(),
      new FakeMediaStorageService(),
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

  it('修改選項群組時鎖住群組後才比對擁有者', async () => {
    const { calls, service } = lockedAsBrand();

    await expect(
      service.updateModifierGroup('sweetness', { displayName: name('x') }, ORG),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'catalogModifierGroupNotFound',
      }),
    });
    expect(calls).toEqual(['lock:update']);
  });

  it('刪除選項群組時鎖住群組後才比對擁有者', async () => {
    const { calls, service } = lockedAsBrand();

    await expect(
      service.deleteModifierGroup('sweetness', ORG),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'catalogModifierGroupNotFound',
      }),
    });
    expect(calls).toEqual(['lock:update']);
  });
});
