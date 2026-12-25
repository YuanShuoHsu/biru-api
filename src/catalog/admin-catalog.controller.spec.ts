import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  FakeImageStorageService,
  FakeMediaStorageService,
} from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import {
  catalogItem,
  catalogItemComboChoice,
  catalogItemComboGroup,
  catalogItemModifierGroup,
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
} from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import { menu, menuItem } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';

import { AdminCatalogController } from './admin-catalog.controller.js';
import { CatalogMenuEventsService } from './catalog-menu-events.service.js';
import { CatalogService } from './catalog.service.js';
import { StoreCatalogService } from './store-catalog.service.js';

const name = (text: string) => ({ 'zh-TW': text });

describe('AdminCatalogController 的 menuUpdated 推播', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let controller: AdminCatalogController;
  const emit = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const drizzleDb = db as unknown as DrizzleDB;
    controller = new AdminCatalogController(
      new CatalogService(
        drizzleDb,
        new FakeImageStorageService(),
        new FakeMediaStorageService(),
      ),
      new CatalogMenuEventsService(
        drizzleDb,
        new MenuStockService(drizzleDb, { emit } as never),
      ),
      new StoreCatalogService(drizzleDb),
    );
    for (const id of [
      'latte-store',
      'scone-store',
      'set-store',
      'empty-store',
    ]) {
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id],
      );
      await db
        .insert(menu)
        .values({ id: `${id}-menu`, organizationId: id, name: name('菜單') });
    }
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await db.delete(menuItem);
    await db.delete(catalogItem);
    await db.delete(catalogSection);
    await db.delete(catalogModifierGroup);
    await db.insert(catalogSection).values([
      { id: 'drinks', name: name('飲品') },
      { id: 'coffee', name: name('咖啡'), parentCatalogSectionId: 'drinks' },
      { id: 'espresso', name: name('義式'), parentCatalogSectionId: 'coffee' },
      { id: 'food', name: name('餐點') },
    ]);
    await db.insert(catalogItem).values([
      { id: 'latte', catalogSectionId: 'espresso', name: name('拿鐵') },
      { id: 'scone', catalogSectionId: 'food', name: name('司康') },
    ]);
    await db.insert(catalogModifierGroup).values([
      { id: 'milk', displayName: name('鮮奶') },
      { id: 'unlinked', displayName: name('未連結') },
    ]);
    await db.insert(catalogModifier).values([
      {
        id: 'oat',
        catalogModifierGroupId: 'milk',
        displayName: name('燕麥奶'),
      },
      { id: 'soy', catalogModifierGroupId: 'milk', displayName: name('豆奶') },
    ]);
    await db.insert(catalogItemModifierGroup).values({
      id: 'latte-milk',
      catalogItemId: 'latte',
      catalogModifierGroupId: 'milk',
    });
    await db.insert(catalogItem).values([
      { id: 'set', catalogSectionId: 'food', name: name('套餐') },
      { id: 'tea', catalogSectionId: 'food', name: name('紅茶') },
    ]);
    await db.insert(catalogItemComboGroup).values([
      { id: 'set-drinks', catalogItemId: 'set', displayName: name('飲品') },
      {
        id: 'set-mains',
        catalogItemId: 'set',
        displayName: name('主餐'),
        sortOrder: 1,
      },
    ]);
    await db.insert(catalogItemComboChoice).values({
      id: 'set-drinks-tea',
      catalogItemComboGroupId: 'set-drinks',
      choiceCatalogItemId: 'tea',
    });
    await db.insert(menuItem).values(
      ['latte', 'scone'].map((catalogItemId) => ({
        id: `${catalogItemId}-listing`,
        menuId: `${catalogItemId}-store-menu`,
        catalogItemId,
      })),
    );
    await db.insert(menuItem).values({
      id: 'set-listing',
      menuId: 'set-store-menu',
      catalogItemId: 'set',
    });
    emit.mockReset();
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      '建立',
      () =>
        controller.createComboGroup('set', {
          displayName: name('點心'),
          choices: [{ catalogItemId: 'scone' }],
        }),
    ],
    [
      '更新',
      () => controller.updateComboGroup('set-drinks', { includedPrice: '90' }),
    ],
    [
      '重新排序',
      () =>
        controller.reorderComboGroups('set', {
          ids: ['set-mains', 'set-drinks'],
        }),
    ],
    ['刪除', () => controller.deleteComboGroup('set-drinks')],
  ])('%s套餐群組只推給有上架套餐的門市', async (_, change) => {
    await change();

    expect(emit.mock.calls).toEqual([
      ['menu.updated', { organizationId: 'set-store' }],
    ]);
  });

  it('列出套餐群組不推播', async () => {
    const { data, total } = await controller.findAllComboGroups('set');

    expect(data.map(({ id }) => id)).toEqual(['set-drinks', 'set-mains']);
    expect(total).toBe(2);
    expect(emit).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      '更新品項',
      () => controller.updateItem('latte', { suggestedPrice: '150' }),
    ],
    [
      '移除品項的群組連結',
      () => controller.updateItem('latte', { modifierGroupIds: [] }),
    ],
    [
      '重新排序品項',
      () => controller.reorderItems('espresso', { ids: ['latte'] }),
    ],
    [
      '更新品項所屬的分類',
      () => controller.updateSection('espresso', { name: name('濃縮') }),
    ],
    [
      '更新上層分類',
      () => controller.updateSection('drinks', { name: name('飲料') }),
    ],
    [
      '把分類搬到別的上層',
      () =>
        controller.updateSection('coffee', { parentCatalogSectionId: 'food' }),
    ],
    [
      '重新排序分類',
      () => controller.reorderSections({ ids: ['coffee', 'drinks'] }),
    ],
    ['升級分類', () => controller.promoteSection('coffee')],
    [
      '更新群組',
      () => controller.updateModifierGroup('milk', { minSelectionCount: 1 }),
    ],
    [
      '新增選項',
      () => controller.createModifier('milk', { displayName: name('杏仁奶') }),
    ],
    [
      '更新選項',
      () => controller.updateModifier('oat', { priceAdjustment: '20' }),
    ],
    [
      '重新排序選項',
      () => controller.reorderModifiers('milk', { ids: ['soy', 'oat'] }),
    ],
    ['刪除選項', () => controller.deleteModifier('oat')],
  ])('%s只推給有上架受影響品項的門市', async (_, change) => {
    await change();

    expect(emit.mock.calls).toEqual([
      ['menu.updated', { organizationId: 'latte-store' }],
    ]);
  });

  it('沒有門市上架受影響的品項時不推', async () => {
    await controller.updateModifierGroup('unlinked', { minSelectionCount: 1 });

    expect(emit).not.toHaveBeenCalled();
  });

  it('推播失敗不影響已完成的更新', async () => {
    emit.mockImplementation(() => {
      throw new Error('emit failed');
    });

    await expect(
      controller.updateItem('latte', { discontinued: true }),
    ).resolves.toMatchObject({ id: 'latte', discontinued: true });
  });
});
