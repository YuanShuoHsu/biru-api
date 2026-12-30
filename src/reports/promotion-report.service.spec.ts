import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { createPGlite } from '../../test/pglite.js';
import { PromotionReportService } from './promotion-report.service.js';

const range = {
  since: '2026-10-01T00:00:00+08:00',
  until: '2026-11-01T00:00:00+08:00',
};

describe('PromotionReportService', () => {
  let client: PGlite;
  let service: PromotionReportService;

  const applied = (promotionId: string, discount: number, name = '舊名稱') => ({
    promotionId,
    promotionName: name,
    menuItemId: 'latte',
    discount: discount.toFixed(2),
  });

  const addOrder = async (
    id: string,
    lines: {
      promotions: ReturnType<typeof applied>[] | null;
      quantity: number;
      staffBenefit?: string;
    }[],
    {
      orderDate = '2026-10-10T06:00:00Z',
      sellerId = 'org',
      status = 'OrderDelivered',
    }: { orderDate?: string; sellerId?: string; status?: string } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date)
       values ($1, '{"name":"客人"}', 'counter', '1', $2, 'Cash', $3, 100, $4::timestamptz at time zone 'UTC')`,
      [id, status, sellerId, orderDate],
    );
    for (const [
      index,
      { promotions, quantity, staffBenefit = null },
    ] of lines.entries())
      await client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, promotions, staff_benefit, staff_benefit_unit_price, created_at)
         values ($1, $2, 'latte', '拿鐵', $3, 100, $4, $5, $6, $7::timestamptz at time zone 'UTC')`,
        [
          `${id}-${index}`,
          id,
          quantity,
          promotions && JSON.stringify(promotions),
          staffBenefit,
          staffBenefit && 100,
          orderDate,
        ],
      );
  };

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PromotionReportService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('empty', 'Empty', 'empty', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into promotion (id, name, discount_type, discount_value, catalog_item_ids, catalog_section_ids) values
         ('tea', '{"zh-TW":"下午茶"}', 'fixed', 20, '{latte}', '{}');`,
    );

    await addOrder('both', [
      { promotions: [applied('tea', 20), applied('gone', 5)], quantity: 2 },
      { promotions: [applied('tea', 20)], quantity: 1 },
      { promotions: null, quantity: 4 },
    ]);
    await addOrder(
      'renamed',
      [{ promotions: [applied('gone', 5, '最後的名稱')], quantity: 1 }],
      { orderDate: '2026-10-20T06:00:00Z' },
    );
    await addOrder('staff', [
      { promotions: [applied('tea', 20)], quantity: 1, staffBenefit: 'drink' },
    ]);
    await addOrder(
      'unpaid',
      [{ promotions: [applied('tea', 20)], quantity: 1 }],
      {
        status: 'OrderPaymentDue',
      },
    );
    await addOrder(
      'elsewhere',
      [{ promotions: [applied('tea', 20)], quantity: 1 }],
      { sellerId: 'other' },
    );
    await addOrder(
      'september',
      [{ promotions: [applied('tea', 20)], quantity: 3 }],
      { orderDate: '2026-09-20T06:00:00Z' },
    );
    await client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, created_at, items)
       values ('refund', 'september', 100, 'partial', 'manual', 'refunded', '2026-10-02T06:00:00Z', $1)`,
      [
        JSON.stringify([
          { orderItemId: 'september-0', quantity: 1, amount: '100.00' },
        ]),
      ],
    );
  }, 60_000);

  afterAll(() => client.close());

  it('依促銷加總訂單數、份數與折扣，退款在退款當期扣回，不含未付款、別店與員工免費的品項', async () => {
    const report = await service.getPromotionReport('org', range);

    expect(report.rows).toEqual([
      {
        promotionId: 'tea',
        name: '下午茶',
        orders: 1,
        quantity: 2,
        discount: 40,
      },
      {
        promotionId: 'gone',
        name: '最後的名稱',
        orders: 2,
        quantity: 3,
        discount: 15,
      },
    ]);
  });

  it('同一張訂單用到兩個促銷時，合計只算一張；篩選不影響合計', async () => {
    const report = await service.getPromotionReport('org', {
      ...range,
      filterField: 'name',
      filterOperator: 'contains',
      filterValue: '下午茶',
    });

    expect(report.rows.map(({ promotionId }) => promotionId)).toEqual(['tea']);
    expect(report.total).toBe(1);
    expect(report.totals).toEqual({ orders: 2, quantity: 5, discount: 55 });
  });

  it('沒有用過促銷時回傳空列與 0', async () => {
    await expect(service.getPromotionReport('empty', range)).resolves.toEqual({
      rows: [],
      total: 0,
      totals: { orders: 0, quantity: 0, discount: 0 },
    });
  });
});
