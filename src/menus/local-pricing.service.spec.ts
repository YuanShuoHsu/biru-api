import type { PGlite } from '@electric-sql/pglite';
import { ForbiddenException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  LocalPricingService,
  offerPricingChanged,
} from './local-pricing.service.js';

describe('offerPricingChanged', () => {
  const current = {
    price: '120.00',
    priceSpecification: {
      price: '99.00',
      validFrom: '2026-12-01',
      validThrough: '2026-12-31',
    },
  };

  it.each([
    ['沒有送價格欄位', {}],
    [
      '送回相同的價格與促銷（數字寫法不同）',
      {
        price: '120',
        priceSpecification: {
          price: '99',
          validFrom: '2026-12-01',
          validThrough: '2026-12-31',
        },
      },
    ],
  ])('%s時不算改價', (_, next) => {
    expect(offerPricingChanged(next, current)).toBe(false);
  });

  it.each([
    ['改售價', { price: '130.00' }],
    [
      '改促銷價',
      { priceSpecification: { ...current.priceSpecification, price: '89.00' } },
    ],
    [
      '改促銷期間',
      {
        priceSpecification: {
          ...current.priceSpecification,
          validThrough: '2027-01-31',
        },
      },
    ],
    ['清除促銷', { priceSpecification: null }],
  ])('%s時算改價', (_, next) => {
    expect(offerPricingChanged(next, current)).toBe(true);
  });

  it('既有售價為空時，送出 0 也算改價', () => {
    expect(
      offerPricingChanged(
        { price: '0' },
        { price: null, priceSpecification: null },
      ),
    ).toBe(true);
  });

  it('售價跟隨品牌（null）時送回 null 不算改價，改成自訂售價算改價', () => {
    const following = { price: null, priceSpecification: null };
    expect(offerPricingChanged({ price: null }, following)).toBe(false);
    expect(offerPricingChanged({ price: '120.00' }, following)).toBe(true);
    expect(offerPricingChanged({ price: null }, current)).toBe(true);
  });

  it('還沒有定價時，送出售價就算改價，只清除促銷則不算', () => {
    expect(offerPricingChanged({ price: '120.00' }, undefined)).toBe(true);
    expect(offerPricingChanged({ priceSpecification: null }, undefined)).toBe(
      false,
    );
  });
});

describe('LocalPricingService', () => {
  let client: PGlite;
  let service: LocalPricingService;

  const setAllowLocalPricing = (allow: boolean) =>
    client.query(`update organization set allow_local_pricing = $1`, [allow]);

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new LocalPricingService(db as unknown as DrizzleDB);

    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into catalog_section (id, name, sort_order) values ('section', '{"zh-TW":"飲品"}', 0);
      insert into menu_section (id, menu_id, catalog_section_id) values ('section', 'menu', 'section');
      insert into catalog_item (id, catalog_section_id, name, sort_order) values
        ('latte', 'section', '{"zh-TW":"拿鐵"}', 0),
        ('tea', 'section', '{"zh-TW":"紅茶"}', 1);
      insert into menu_item (id, menu_id, catalog_item_id) values
        ('latte', 'menu', 'latte'),
        ('tea', 'menu', 'tea');
      insert into offer (id, menu_item_id, price) values ('latte-offer', 'latte', '120.00');
      insert into catalog_modifier_group (id, display_name) values ('group', '{"zh-TW":"加料"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name, price_adjustment) values
        ('foam', 'group', '{"zh-TW":"奶蓋"}', 20),
        ('pearl', 'group', '{"zh-TW":"珍珠"}', 10),
        ('ice', 'group', '{"zh-TW":"去冰"}', null);
      insert into modifier (id, menu_id, catalog_modifier_id, price_adjustment) values
        ('foam-override', 'menu', 'foam', 20),
        ('ice-override', 'menu', 'ice', null);
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  describe('門市沒有開放自訂售價時', () => {
    beforeAll(() => setAllowLocalPricing(false));

    it('店家角色改售價、新增定價或新增有價格的品項回 403', async () => {
      await expect(
        service.assertOfferPricing(
          'org',
          false,
          { price: '130' },
          {
            offerId: 'latte-offer',
          },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.assertOfferPricing(
          'org',
          false,
          { price: '60' },
          {
            menuItemId: 'tea',
          },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.assertOfferPricing('org', false, { price: '60' }, null),
      ).rejects.toMatchObject({
        response: { code: 'priceSetByBrand' },
      });
    });

    it('品項有多筆定價時，以品項更新實際寫入的最早一筆比對', async () => {
      await expect(
        service.assertOfferPricing(
          'org',
          false,
          { price: '999' },
          { menuItemId: 'latte' },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('店家角色送回相同的售價，或只改其他欄位時照常通過', async () => {
      await expect(
        service.assertOfferPricing(
          'org',
          false,
          { price: '120' },
          {
            menuItemId: 'latte',
          },
        ),
      ).resolves.toBeUndefined();
      await expect(
        service.assertOfferPricing('org', false, undefined, {
          menuItemId: 'latte',
        }),
      ).resolves.toBeUndefined();
    });

    it('店家角色改選項加價回 403，送回相同加價或新增不加價的選項照常通過', async () => {
      await expect(
        service.assertModifierPricing('org', false, '25', 'foam'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.assertModifierPricing('org', false, '20', 'foam'),
      ).resolves.toBeUndefined();
      await expect(
        service.assertModifierPricing('org', false, null, 'pearl'),
      ).resolves.toBeUndefined();
      await expect(
        service.assertModifierPricing('org', false, '10', 'pearl'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('選項加價跟隨品牌（null）時送出 0 算改價，送回 null 不算', async () => {
      await expect(
        service.assertModifierPricing('org', false, '0', 'ice'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.assertModifierPricing('org', false, null, 'ice'),
      ).resolves.toBeUndefined();
    });

    it('平台管理員照常可改', async () => {
      await expect(
        service.assertOfferPricing(
          'org',
          true,
          { price: '130' },
          {
            offerId: 'latte-offer',
          },
        ),
      ).resolves.toBeUndefined();
      await expect(
        service.assertModifierPricing('org', true, '25', 'foam'),
      ).resolves.toBeUndefined();
    });
  });

  describe('門市開放自訂售價時', () => {
    beforeAll(() => setAllowLocalPricing(true));

    it('店家角色可以改售價與選項加價', async () => {
      await expect(
        service.assertOfferPricing(
          'org',
          false,
          { price: '130' },
          {
            offerId: 'latte-offer',
          },
        ),
      ).resolves.toBeUndefined();
      await expect(
        service.assertModifierPricing('org', false, '25', 'foam'),
      ).resolves.toBeUndefined();
    });
  });
});
