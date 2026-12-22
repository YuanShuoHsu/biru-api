import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import type { RecipesService } from '../inventory/recipes.service.js';

import { LocalPricingService } from './local-pricing.service.js';
import { MenusService } from './menus.service.js';
import { StoreMenuController } from './store-menu.controller.js';

const sessionAs = (role: string) =>
  ({ user: { id: 'user', role } }) as unknown as UserSession;

const OWNER = sessionAs('user');
const PLATFORM_ADMIN = sessionAs('admin');

describe('StoreMenuController 的本店售價開關', () => {
  let client: PGlite;
  let controller: StoreMenuController;

  const errorCode = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (error: { getResponse: () => { code: string } }) =>
        error.getResponse().code,
    );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    controller = new StoreMenuController(
      new MenusService(
        db as unknown as DrizzleDB,
        {} as unknown as RecipesService,
        new ImageStorageService({
          get: () => undefined,
        } as unknown as ConfigService),
      ),
      new LocalPricingService(db as unknown as DrizzleDB),
    );

    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into catalog_section (id, name) values ('drinks', '{"zh-TW":"飲品"}');
      insert into catalog_item (id, catalog_section_id, name, suggested_price) values
        ('latte', 'drinks', '{"zh-TW":"拿鐵"}', 120),
        ('mocha', 'drinks', '{"zh-TW":"摩卡"}', 140);
      insert into catalog_modifier_group (id, display_name) values ('milk', '{"zh-TW":"換奶"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name, price_adjustment) values
        ('oat', 'milk', '{"zh-TW":"燕麥奶"}', 15);
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('門市沒開放自訂售價時，上架只能跟隨品牌售價', async () => {
    expect(
      await errorCode(
        controller.createListing('org', OWNER, {
          catalogItemId: 'latte',
          offer: { price: '130' },
        }),
      ),
    ).toBe('priceSetByBrand');

    await expect(
      controller.createListing('org', OWNER, {
        catalogItemId: 'latte',
        offer: { price: null, availability: 'SoldOut' },
      }),
    ).resolves.toMatchObject({
      catalogItemId: 'latte',
      offer: { price: null, availability: 'SoldOut' },
    });
    await expect(
      controller.createListing('org', PLATFORM_ADMIN, {
        catalogItemId: 'mocha',
        offer: { price: '150' },
      }),
    ).resolves.toMatchObject({ offer: { price: '150.00' } });
  });

  it('門市沒開放自訂售價時，選項只能改點餐模式，不能改加價', async () => {
    expect(
      await errorCode(
        controller.updateModifierSettings('org', 'oat', OWNER, {
          priceAdjustment: '15',
        }),
      ),
    ).toBe('priceSetByBrand');

    await expect(
      controller.updateModifierSettings('org', 'oat', OWNER, {
        priceAdjustment: null,
        availableModes: ['dineIn'],
      }),
    ).resolves.toMatchObject({
      catalogModifierId: 'oat',
      priceAdjustment: null,
      availableModes: ['dineIn'],
      imageUrl: null,
    });
  });
});
