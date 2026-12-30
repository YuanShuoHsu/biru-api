import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import { createPGlite } from '../../test/pglite.js';
import { SalesReportService } from './sales-report.service.js';
import { StoreSalesReportService } from './store-sales-report.service.js';

describe('StoreSalesReportService', () => {
  let client: PGlite;
  let service: StoreSalesReportService;

  const range = {
    since: '2026-10-01T00:00:00+08:00',
    until: '2026-10-04T00:00:00+08:00',
  };

  const addSale = async (
    id: string,
    sellerId: string,
    orderDate: string,
    quantity: number,
    unitPrice: number,
    menuItemId: string,
    catalogItemId: string | null,
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date)
       values ($1, '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', $2, $3, $4::timestamptz at time zone 'UTC')`,
      [id, sellerId, quantity * unitPrice, orderDate],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, catalog_item_id, menu_item_name, order_quantity, unit_price, add_ons)
       values ($1, $1, $2, $3, '品項', $4, $5, '[]')`,
      [id, menuItemId, catalogItemId, quantity, unitPrice],
    );
  };

  const adminStores = () =>
    service.findRevenueStores({ id: 'nobody', isPlatformAdmin: true }, 'a');

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new StoreSalesReportService(
      db as unknown as DrizzleDB,
      new SalesReportService(
        db as unknown as DrizzleDB,
        { t: () => '未分類' } as unknown as I18nService<I18nTranslations>,
      ),
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, closed_at, coming_soon, address_country, address_locality, address_region, street_address) values
         ('a', '一店', 'a', '2026-01-01', null, false, 'TW', '桃園市', '大園區', '中正東路一段'),
         ('b', '二店', 'b', '2026-01-02', null, false, 'TW', '桃園市', '大園區', '中正東路一段'),
         ('quiet', '沒生意', 'quiet', '2026-01-03', null, false, 'TW', '桃園市', '大園區', '中正東路一段'),
         ('soon', '即將開幕', 'soon', '2026-01-04', null, true, 'TW', '桃園市', '大園區', '中正東路一段'),
         ('closed', '已停業', 'closed', '2026-01-05', '2026-09-01', false, 'TW', '桃園市', '大園區', '中正東路一段'),
         ('closed-sold', '月中停業', 'closed-sold', '2026-01-06', '2026-10-02', false, 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, last_name, email) values ('viewer', '店長', '長', '店', 'viewer@example.com');
       insert into member (id, organization_id, user_id, role, created_at) values
         ('m-a', 'a', 'viewer', 'owner', now()),
         ('m-b', 'b', 'viewer', 'member', now()),
         ('m-quiet', 'quiet', 'viewer', 'admin', now());
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');`,
    );

    await addSale(
      'a-1',
      'a',
      '2026-10-01T02:00:00Z',
      2,
      100,
      'a-latte',
      'latte',
    );
    await addSale(
      'a-2',
      'a',
      '2026-10-01T03:00:00Z',
      1,
      100,
      'a-latte',
      'latte',
    );
    await addSale('a-3', 'a', '2026-10-02T02:00:00Z', 1, 60, 'a-local', null);
    await addSale(
      'b-1',
      'b',
      '2026-10-02T02:00:00Z',
      3,
      100,
      'b-latte',
      'latte',
    );
    await addSale(
      'closed-1',
      'closed-sold',
      '2026-10-01T02:00:00Z',
      1,
      40,
      'c-local',
      null,
    );
    await addSale(
      'b-before',
      'b',
      '2026-09-30T02:00:00Z',
      9,
      100,
      'b-latte',
      'latte',
    );
    await client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, created_at)
       values ('refund', 'b-1', 100, 'partial', 'manual', 'refunded', '2026-10-03T02:00:00Z')`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('只和同幣別的門市並排比較', async () => {
    await client.exec(
      `insert into organization (id, name, slug, currency, created_at, address_country, address_locality, address_region, street_address)
       values ('jp', '東京店', 'jp', 'JPY', '2026-01-07', 'JP', '東京都', '千代田区', '丸の内')`,
    );
    const admin = { id: 'nobody', isPlatformAdmin: true };

    expect((await adminStores()).some(({ id }) => id === 'jp')).toBe(false);
    expect(
      (await service.findRevenueStores(admin, 'jp')).map(({ id }) => id),
    ).toEqual(['jp']);
  });

  it('只包含使用者有權看營收的門市，平台管理員看得到全部', async () => {
    const stores = await service.findRevenueStores(
      { id: 'viewer', isPlatformAdmin: false },
      'a',
    );
    expect(stores.map(({ id }) => id)).toEqual(['a', 'quiet']);

    expect((await adminStores()).map(({ id }) => id)).toEqual([
      'a',
      'b',
      'quiet',
      'soon',
      'closed',
      'closed-sold',
    ]);
  });

  it('各門市依淨額排序，日均只除以有銷售的天數；沒有銷售的停業與即將開幕門市不列', async () => {
    const { stores, totals } = await service.getStoreSalesReport(
      await adminStores(),
      { ...range, groupBy: 'day' },
    );

    expect(totals).toEqual({
      orders: 5,
      revenue: 700,
      discount: 0,
      refunded: 100,
      net: 600,
    });
    expect(
      stores.map(
        ({
          id,
          orders,
          net,
          salesDays,
          averageOrderValue,
          dailyNet,
          netShare,
        }) => [
          id,
          orders,
          net,
          salesDays,
          averageOrderValue,
          dailyNet,
          netShare,
        ],
      ),
    ).toEqual([
      ['a', 3, 360, 2, 120, 180, 0.6],
      ['b', 1, 200, 1, 300, 200, 200 / 600],
      ['closed-sold', 1, 40, 1, 40, 40, 40 / 600],
      ['quiet', 0, 0, 0, null, null, 0],
    ]);
  });

  it('同一天的各門市在同一列，退款算在退款當天', async () => {
    const { rows } = await service.getStoreSalesReport(await adminStores(), {
      ...range,
      groupBy: 'day',
    });

    expect(
      rows.map(({ key, stores }) => [
        key,
        Object.fromEntries(
          stores.map(({ organizationId, net }) => [organizationId, net]),
        ),
      ]),
    ).toEqual([
      ['2026-10-01', { a: 300, 'closed-sold': 40 }],
      ['2026-10-02', { a: 60, b: 300 }],
      ['2026-10-03', { b: -100 }],
    ]);
  });

  it('各門市上架的同一個目錄品項合成一列，門市自己的品項各自一列', async () => {
    const { rows } = await service.getStoreSalesReport(await adminStores(), {
      ...range,
      groupBy: 'menuItem',
    });

    expect(
      rows.map(({ key, name, stores, totals }) => [
        key,
        name,
        totals.quantity,
        Object.fromEntries(
          stores.map(({ organizationId, quantity }) => [
            organizationId,
            quantity,
          ]),
        ),
      ]),
    ).toEqual([
      ['latte', { 'zh-TW': '拿鐵' }, 6, { a: 3, b: 3 }],
      ['a-local', { 'zh-TW': '品項' }, 1, { a: 1 }],
      ['c-local', { 'zh-TW': '品項' }, 1, { 'closed-sold': 1 }],
    ]);
  });
});
