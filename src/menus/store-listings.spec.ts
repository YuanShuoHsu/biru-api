import type { PGlite } from '@electric-sql/pglite';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { FakeImageStorageService } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import {
  resolveAuditLabels,
  resolveChangeLabels,
} from '../common/utils/audit-resources.js';
import * as schema from '../db/schema/index.js';
import { menuItem } from '../db/schema/menus.js';
import { DeletedRecordsService } from '../deleted-records/deleted-records.service.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import { menuItemPriceSql } from '../inventory/pricing.js';
import type { RecipePdfService } from '../inventory/recipe-pdf.service.js';
import { RecipesService } from '../inventory/recipes.service.js';
import type { MenuItemSalesService } from '../orders/menu-item-sales.service.js';

import { PublicMenusService } from './menus-public.service.js';
import { MenusService } from './menus.service.js';

describe('本店上架、分類設定與選項覆寫（以目錄 id 建立門市列）', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let menus: MenusService;
  let recipes: RecipesService;
  let publicMenus: PublicMenusService;

  const row = async (table: string, where: string) =>
    (await client.query(`select * from ${table} where ${where}`)).rows[0] as
      Record<string, unknown> | undefined;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    recipes = new RecipesService(
      db as unknown as DrizzleDB,
      {} as unknown as RecipePdfService,
    );
    menus = new MenusService(
      db as unknown as DrizzleDB,
      recipes,
      new FakeImageStorageService(),
    );
    publicMenus = new PublicMenusService(
      db as unknown as DrizzleDB,
      {
        getSalesByMenuItemId: () => Promise.resolve(new Map()),
      } as unknown as MenuItemSalesService,
      {
        resetDailyLimits: () => Promise.resolve(0),
      } as unknown as MenuStockService,
    );

    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into menu (id, organization_id, name) values
        ('menu', 'org', '{"zh-TW":"菜單"}'),
        ('other-menu', 'other', '{"zh-TW":"菜單"}');
      insert into kitchen_station (id, organization_id, name, sort_order) values
        ('bar', 'org', '吧台', 0),
        ('other-station', 'other', '別店吧台', 0);
      insert into catalog_section (id, owner_organization_id, name) values
        ('drinks', null, '{"zh-TW":"飲品"}'),
        ('other-only', 'other', '{"zh-TW":"別店"}');
      insert into catalog_item (id, owner_organization_id, catalog_section_id, name, suggested_price, discontinued) values
        ('latte', null, 'drinks', '{"zh-TW":"拿鐵"}', 120, false),
        ('mocha', null, 'drinks', '{"zh-TW":"摩卡"}', 140, false),
        ('retired', null, 'drinks', '{"zh-TW":"停售品"}', 90, true),
        ('other-cake', 'other', 'other-only', '{"zh-TW":"別店蛋糕"}', 80, false);
      insert into catalog_modifier_group (id, owner_organization_id, display_name) values
        ('milk', null, '{"zh-TW":"換奶"}'),
        ('other-group', 'other', '{"zh-TW":"別店加料"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name, price_adjustment) values
        ('oat', 'milk', '{"zh-TW":"燕麥奶"}', 15),
        ('soy', 'milk', '{"zh-TW":"豆漿"}', 10),
        ('almond', 'milk', '{"zh-TW":"杏仁奶"}', 20),
        ('other-mod', 'other-group', '{"zh-TW":"別店選項"}', 5);
      insert into catalog_item_modifier_group (id, catalog_item_id, catalog_modifier_group_id) values
        ('latte-milk', 'latte', 'milk');
      insert into recipe (id, organization_id, name) values
        ('latte-recipe', 'org', '{"zh-TW":"拿鐵"}');
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  describe('上架目錄品項', () => {
    let latteListingId: string;

    it('建立上架列與跟隨品牌售價的 offer，並以目錄名稱綁定食譜', async () => {
      const listed = await menus.createListing('org', {
        catalogItemId: 'latte',
        kitchenStationId: 'bar',
      });
      latteListingId = listed.id;

      expect(listed).toMatchObject({
        menuId: 'menu',
        catalogItemId: 'latte',
        name: { 'zh-TW': '拿鐵' },
        kitchenStationId: 'bar',
        offer: { price: null, availability: 'InStock', priceCurrency: 'TWD' },
        recipe: { id: 'latte-recipe' },
      });
      expect(listed.id).not.toBe('latte');
      await expect(row('recipe', `id = 'latte-recipe'`)).resolves.toMatchObject(
        { menu_item_id: listed.id },
      );
    });

    it('點餐菜單列出新上架列，售價用建議售價', async () => {
      const orderMenu = (await publicMenus.findOrderMenu('org', 'zh-TW'))!;
      const [section] = orderMenu.sections;

      expect(section).toMatchObject({ id: 'drinks', name: '飲品' });
      expect(section.menuItems).toEqual([
        expect.objectContaining({
          id: latteListingId,
          name: '拿鐵',
          menuSectionId: 'drinks',
          offers: [expect.objectContaining({ price: '120' })],
        }),
      ]);
    });

    it('成本計算與食譜回應的售價在跟隨品牌時用建議售價', async () => {
      const [{ price }] = (
        await db.execute<{ price: string }>(
          sql`select ${menuItemPriceSql(menuItem.id)} as price from ${menuItem} where ${eq(menuItem.id, latteListingId)}`,
        )
      ).rows;
      expect(price).toBe('120.00');

      const recipe = await recipes.findOne('latte-recipe');
      expect(recipe).toMatchObject({ menuItemId: latteListingId, price: 120 });
    });

    it('優惠價結束日早於開始日時回 400，不建立上架列', async () => {
      await expect(
        menus.createListing('org', {
          catalogItemId: 'mocha',
          offer: {
            price: '150',
            priceSpecification: {
              price: '120',
              validFrom: '2025-06-02',
              validThrough: '2025-06-01',
            },
          },
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'promoDateRangeInvalid' },
      });
      await expect(
        row('menu_item', `catalog_item_id = 'mocha'`),
      ).resolves.toBeUndefined();
    });

    it.each([
      ['本店售價', { price: '150', priceSpecification: { price: '1200' } }],
      ['目錄建議售價', { priceSpecification: { price: '1200' } }],
    ])('促銷價高於%s時回 400，不建立上架列', async (_, offer) => {
      await expect(
        menus.createListing('org', { catalogItemId: 'mocha', offer }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'promoPriceAbovePrice' },
      });
      await expect(
        row('menu_item', `catalog_item_id = 'mocha'`),
      ).resolves.toBeUndefined();
    });

    it('工作站屬於別的門市時回 404，不建立上架列', async () => {
      await expect(
        menus.createListing('org', {
          catalogItemId: 'mocha',
          kitchenStationId: 'other-station',
        }),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'kitchenStationNotFound' },
      });
      await expect(
        row('menu_item', `catalog_item_id = 'mocha'`),
      ).resolves.toBeUndefined();
    });

    it('可以帶本店售價上架', async () => {
      const listed = await menus.createListing('org', {
        catalogItemId: 'mocha',
        offer: { price: '150' },
      });

      expect(listed.offer).toMatchObject({ price: '150.00' });
    });

    it('已上架的品項回 409 並帶上架列 id', async () => {
      const error: unknown = await menus
        .createListing('org', { catalogItemId: 'latte' })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'menuItemListed',
        menuItemId: latteListingId,
      });
    });

    it('品牌停止供應的品項不能上架，別店獨家品項找不到', async () => {
      await expect(
        menus.createListing('org', { catalogItemId: 'retired' }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        menus.createListing('org', { catalogItemId: 'other-cake' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        row('menu_item', `catalog_item_id in ('retired', 'other-cake')`),
      ).resolves.toBeUndefined();
    });
  });

  describe('分類設定', () => {
    it('第一次設定時建立設定列，之後沿用同一列並保留沒送的欄位', async () => {
      const created = await menus.updateSectionSettings('org', 'drinks', {
        hidden: true,
      });
      expect(created).toMatchObject({
        menuId: 'menu',
        catalogSectionId: 'drinks',
        hidden: true,
        kitchenStationId: null,
      });

      const updated = await menus.updateSectionSettings('org', 'drinks', {
        kitchenStationId: 'bar',
      });
      expect(updated).toMatchObject({
        id: created.id,
        hidden: true,
        kitchenStationId: 'bar',
      });

      await expect(
        menus.updateSectionSettings('org', 'drinks', {
          kitchenStationId: 'other-station',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);

      const orderMenu = (await publicMenus.findOrderMenu('org', 'zh-TW'))!;
      expect(orderMenu.sections).toEqual([]);

      await menus.updateSectionSettings('org', 'drinks', { hidden: false });
    });

    it('別店獨家分類找不到', async () => {
      await expect(
        menus.updateSectionSettings('org', 'other-only', { hidden: true }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('選項覆寫', () => {
    it('第一次設定時建立覆寫列，點餐菜單用本店加價', async () => {
      const created = await menus.updateModifierSettings('org', 'oat', {
        priceAdjustment: '20',
      });
      expect(created).toMatchObject({
        menuId: 'menu',
        catalogModifierId: 'oat',

        priceAdjustment: '20.00',
        priceCurrency: 'TWD',
      });
      expect(created.id).not.toBe('oat');

      const updated = await menus.updateModifierSettings('org', 'oat', {
        availableModes: ['pickup'],
      });
      expect(updated).toMatchObject({
        id: created.id,
        priceAdjustment: '20.00',
        availableModes: ['pickup'],
      });

      const orderMenu = (await publicMenus.findOrderMenu('org', 'zh-TW'))!;
      const [group] = orderMenu.sections[0].menuItems[0].modifierGroups;
      expect(group.modifiers.find(({ id }) => id === 'oat')).toMatchObject({
        priceAdjustment: '20.00',
        availableModes: ['pickup'],
      });
    });

    it('只有供應狀態權限可以設成售完，不能下架', async () => {
      const soldOut = await menus.updateCatalogModifierAvailability({
        organizationId: 'org',
        catalogModifierId: 'soy',
        data: { availability: 'SoldOut' },
        canUpdateMenu: false,
      });
      expect(soldOut).toMatchObject({
        catalogModifierId: 'soy',
        availability: 'SoldOut',
      });

      await expect(
        menus.updateCatalogModifierAvailability({
          organizationId: 'org',
          catalogModifierId: 'almond',
          data: { availability: 'Discontinued' },
          canUpdateMenu: false,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        row('modifier', `catalog_modifier_id = 'almond'`),
      ).resolves.toBeUndefined();
    });

    it('別店獨家選項找不到', async () => {
      await expect(
        menus.updateModifierSettings('org', 'other-mod', {
          priceAdjustment: null,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('以目錄選項 id 建食譜', () => {
    it('食譜掛在本店覆寫列（沒有就建立），回應與查詢都用目錄 id', async () => {
      const created = await recipes.create('org', {
        name: { 'zh-TW': '杏仁奶' },
        modifierId: 'almond',
      });
      const override = await row('modifier', `catalog_modifier_id = 'almond'`);

      expect(override).toMatchObject({ menu_id: 'menu' });
      await expect(
        row('recipe', `id = '${created.id}'`),
      ).resolves.toMatchObject({ modifier_id: override?.id });
      expect(created.modifierId).toBe('almond');
      await expect(
        recipes.findOneByCatalogModifier('org', 'almond'),
      ).resolves.toMatchObject({ id: created.id, modifierId: 'almond' });

      const moved = await recipes.update(created.id, { modifierId: 'oat' });
      const oat = await row('modifier', `catalog_modifier_id = 'oat'`);
      expect(moved.modifierId).toBe('oat');
      await expect(
        row('recipe', `id = '${created.id}'`),
      ).resolves.toMatchObject({ modifier_id: oat?.id });
    });

    it('別店獨家選項回 404，不建立覆寫列', async () => {
      await expect(
        recipes.create('org', {
          name: { 'zh-TW': '別店' },
          modifierId: 'other-mod',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        row('modifier', `catalog_modifier_id = 'other-mod'`),
      ).resolves.toBeUndefined();
    });
  });

  describe('沒有名稱的門市列，標籤取目錄名稱', () => {
    it('異動紀錄的資源標籤與欄位標籤', async () => {
      const listing = await row('menu_item', `catalog_item_id = 'latte'`);
      const override = await row('modifier', `catalog_modifier_id = 'oat'`);
      const section = await row(
        'menu_section',
        `catalog_section_id = 'drinks'`,
      );
      const listingId = listing?.id as string;
      const overrideId = override?.id as string;
      const sectionId = section?.id as string;

      const [items, modifiers, sections, [changeLabels]] = await Promise.all([
        resolveAuditLabels(db, 'menuItem', new Map([[listingId, undefined]])),
        resolveAuditLabels(db, 'modifier', new Map([[overrideId, undefined]])),
        resolveAuditLabels(
          db,
          'menuSection',
          new Map([[sectionId, undefined]]),
        ),
        resolveChangeLabels(db, [
          {
            scope: 'recipe',
            changes: { menuItemId: { before: null, after: listingId } },
          },
        ]),
      ]);

      expect(items.get(listingId)?.resourceLabel).toEqual({ 'zh-TW': '拿鐵' });
      expect(modifiers.get(overrideId)?.resourceLabel).toEqual({
        'zh-TW': '燕麥奶',
      });
      expect(sections.get(sectionId)?.resourceLabel).toEqual({
        'zh-TW': '飲品',
      });
      expect(changeLabels).toEqual({
        menuItemId: { [listingId]: { 'zh-TW': '拿鐵' } },
      });
    });

    it('優惠券指定的門市、品項與分類清單逐項帶出名稱', async () => {
      const [changeLabels] = await resolveChangeLabels(db, [
        {
          scope: 'coupon',
          changes: {
            applicableOrganizationIds: { before: null, after: ['org'] },
            menuItemIds: { before: ['latte'], after: ['latte', 'mocha'] },
            menuSectionIds: { before: null, after: ['drinks', 'deleted'] },
          },
        },
      ]);

      expect(changeLabels).toEqual({
        applicableOrganizationIds: { org: 'Biru' },
        menuItemIds: {
          latte: { 'zh-TW': '拿鐵' },
          mocha: { 'zh-TW': '摩卡' },
        },
        menuSectionIds: { drinks: { 'zh-TW': '飲品' } },
      });
    });

    it('刪除紀錄列出目錄名稱，目錄列也刪了就取它的刪除紀錄', async () => {
      const deletedRecords = new DeletedRecordsService(
        db as unknown as DrizzleDB,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { emit: vi.fn() } as unknown as EventEmitter2,
        {} as never,
        {} as never,
        {} as never,
      );
      for (const statement of [
        `delete from menu_item where catalog_item_id = 'mocha'`,
        `delete from modifier where catalog_modifier_id = 'soy'`,
        `delete from catalog_item where id = 'mocha'`,
      ])
        await client.exec(statement);

      const result = await deletedRecords.list({ limit: 50 });
      const labelOf = (tableName: string) =>
        result.data.find((record) => record.tableName === tableName)?.label;

      expect(labelOf('menu_item')).toEqual({ 'zh-TW': '摩卡' });
      expect(labelOf('modifier')).toEqual({ 'zh-TW': '豆漿' });

      const searched = await deletedRecords.list({ quickFilterValue: '豆漿' });
      expect(searched.data.map(({ tableName }) => tableName)).toEqual([
        'modifier',
      ]);
    });
  });
});
