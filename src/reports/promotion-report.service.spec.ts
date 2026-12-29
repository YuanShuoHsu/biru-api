import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nContext } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import type { OrderItemPromotionSnapshot } from '../db/schema/orders.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { PromotionReportService } from './promotion-report.service.js';

describe('PromotionReportService', () => {
  let client: PGlite;
  let service: PromotionReportService;

  const range = {
    since: '2026-10-01T00:00:00+08:00',
    until: '2026-11-01T00:00:00+08:00',
  };
  const november = {
    since: '2026-11-01T00:00:00+08:00',
    until: '2026-12-01T00:00:00+08:00',
  };

  const applied = (
    promotionId: string,
    discount: string,
    menuItemId = 'latte',
  ): OrderItemPromotionSnapshot => ({
    promotionId,
    promotionName: `${promotionId} 下單時`,
    menuItemId,
    discount,
  });

  const addOrder = async (
    id: string,
    items: [
      quantity: number,
      promotions: OrderItemPromotionSnapshot[] | null,
    ][],
    {
      orderDate = '2026-10-10T12:00:00+08:00',
      orderStatus = 'OrderDelivered',
      sellerId = 'org',
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date)
       values ($1, '{"name":"客人"}', 'counter', '1', $2, 'Cash', $3, 100, $4::timestamptz at time zone 'UTC')`,
      [id, orderStatus, sellerId, orderDate],
    );
    for (const [index, [quantity, promotions]] of items.entries())
      await client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, promotions, created_at)
         values ($1, $2, 'latte', '拿鐵', $3, 100, $4, $5::timestamptz at time zone 'UTC')`,
        [
          `${id}-${index}`,
          id,
          quantity,
          promotions && JSON.stringify(promotions),
          orderDate,
        ],
      );
  };

  const addRefund = (
    orderId: string,
    scope: 'full' | 'partial',
    items: Record<string, number>,
    { createdAt = '2026-10-11T12:00:00+08:00', status = 'refunded' } = {},
  ) =>
    client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, items, created_at)
       values ($1, $1, 100, $2, 'manual', $3, $4, $5::timestamptz at time zone 'UTC')`,
      [
        orderId,
        scope,
        status,
        JSON.stringify(
          Object.entries(items).map(([orderItemId, quantity]) => ({
            orderItemId,
            quantity,
          })),
        ),
        createdAt,
      ],
    );

  const row = (
    promotionId: string,
    orders: number,
    quantity: number,
    discount: number,
    name = promotionId,
  ) => ({ promotionId, name, orders, quantity, discount });

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PromotionReportService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into promotion (id, name, discount_type, discount_value, catalog_item_ids, catalog_section_ids) values
         ('members', '{"zh-TW":"members","en":"Members day"}', 'fixed', 10, '{}', '{}'),
         ('happy', '{"zh-TW":"happy"}', 'fixed', 10, '{}', '{}'),
         ('unused', '{"zh-TW":"unused"}', 'fixed', 10, '{}', '{}');`,
    );
  }, 60_000);

  beforeEach(() => client.exec('delete from "order"'));

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    await client.close();
  });

  it('leaves out the free part of staff meals but keeps the add-ons staff pay for', async () => {
    await addOrder('o1', [
      [1, [applied('drinks', '12'), applied('cakes', '5', 'cake')]],
    ]);
    await client.query(
      `update order_item set staff_benefit = 'drink', staff_benefit_unit_price = 108`,
    );

    const { rows } = await service.getPromotionReport('org', range);

    expect(rows).toEqual([
      expect.objectContaining({
        promotionId: 'cakes',
        orders: 1,
        quantity: 1,
        discount: 5,
      }),
    ]);
  });

  it('multiplies the discount by the quantity and sorts by the total discount', async () => {
    await addOrder('o1', [
      [3, [applied('members', '12.50')]],
      [1, null],
    ]);
    await addOrder('o2', [[1, [applied('happy', '50.00')]]]);
    await addOrder('o3', [[1, [applied('members', '12.50')]]]);

    await expect(service.getPromotionReport('org', range)).resolves.toEqual({
      rows: [row('happy', 1, 1, 50), row('members', 2, 4, 50)],
      total: 2,
    });
  });

  it('adds both snapshots of a line and every line of an order but counts the order once', async () => {
    await addOrder('o1', [
      [2, [applied('members', '10.00'), applied('members', '5.00', 'cake')]],
      [1, [applied('members', '10.00'), applied('happy', '1.00', 'cake')]],
    ]);

    await expect(service.getPromotionReport('org', range)).resolves.toEqual({
      rows: [row('members', 1, 5, 40), row('happy', 1, 1, 1)],
      total: 2,
    });
  });

  it('takes refunded quantities off the discount but keeps the order', async () => {
    await addOrder('partial', [[3, [applied('members', '10.00')]]]);
    await addRefund('partial', 'partial', { 'partial-0': 1 });
    await addOrder('full', [[2, [applied('happy', '10.00')]]], {
      orderStatus: 'OrderReturned',
    });
    await addRefund('full', 'full', { 'full-0': 2 });
    await addOrder('pending', [[1, [applied('members', '10.00')]]]);
    await addRefund(
      'pending',
      'full',
      { 'pending-0': 1 },
      { status: 'pending' },
    );

    await expect(service.getPromotionReport('org', range)).resolves.toEqual({
      rows: [row('members', 2, 3, 30), row('happy', 1, 0, 0)],
      total: 2,
    });
  });

  it('puts a refund in the period it was made', async () => {
    await addOrder('o1', [[2, [applied('members', '10.00')]]]);
    await addRefund(
      'o1',
      'partial',
      { 'o1-0': 1 },
      { createdAt: november.since },
    );

    await expect(service.getPromotionReport('org', range)).resolves.toEqual({
      rows: [row('members', 1, 2, 20)],
      total: 1,
    });
    await expect(service.getPromotionReport('org', november)).resolves.toEqual({
      rows: [row('members', 0, -1, -10)],
      total: 1,
    });
  });

  it('includes since, excludes until and skips orders that do not count', async () => {
    const items: Parameters<typeof addOrder>[1] = [
      [1, [applied('members', '10.00')]],
    ];
    await addOrder('first', items, { orderDate: range.since });
    await addOrder('before', items, {
      orderDate: '2026-09-30T23:59:59+08:00',
    });
    await addOrder('next', items, { orderDate: range.until });
    await addOrder('unpaid', items, { orderStatus: 'OrderPaymentDue' });
    await addOrder('cancelled', items, { orderStatus: 'OrderCancelled' });

    await expect(service.getPromotionReport('org', range)).resolves.toEqual({
      rows: [row('members', 1, 1, 10)],
      total: 1,
    });
  });

  it('keeps stores apart and adds them up for the brand', async () => {
    await addOrder('o1', [[1, [applied('members', '10.00')]]]);
    await addOrder('o2', [[2, [applied('members', '10.00')]]], {
      sellerId: 'other',
    });
    await addRefund('o2', 'partial', { 'o2-0': 1 });

    await expect(service.getPromotionReport('org', range)).resolves.toEqual({
      rows: [row('members', 1, 1, 10)],
      total: 1,
    });
    await expect(service.getPromotionReport('other', range)).resolves.toEqual({
      rows: [row('members', 1, 1, 10)],
      total: 1,
    });
    await expect(service.getPromotionReport(undefined, range)).resolves.toEqual(
      { rows: [row('members', 2, 2, 20)], total: 1 },
    );
  });

  it('names a promotion in the request language and a deleted one as in its latest order', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'en',
    } as unknown as I18nContext);
    const gone = (promotionName: string) => [
      { ...applied('gone', '5.00'), promotionName },
    ];
    await addOrder('new', [[1, gone('新名稱')]], {
      orderDate: '2026-10-20T12:00:00+08:00',
    });
    await addOrder('old', [[1, gone('舊名稱')]]);
    await addOrder('o1', [[1, [applied('members', '20.00')]]]);

    await expect(service.getPromotionReport('org', range)).resolves.toEqual({
      rows: [
        row('members', 1, 1, 20, 'Members day'),
        row('gone', 2, 2, 10, '新名稱'),
      ],
      total: 2,
    });
  });

  it('filters, sorts and pages the rows', async () => {
    await addOrder('o1', [
      [1, [applied('members', '10.00'), applied('happy', '20.00')]],
    ]);

    await expect(
      service.getPromotionReport('org', {
        ...range,
        sortBy: 'discount',
        sortDirection: 'asc',
        limit: 1,
        offset: 1,
      }),
    ).resolves.toEqual({ rows: [row('happy', 1, 1, 20)], total: 2 });
    await expect(
      service.getPromotionReport('org', {
        ...range,
        filterField: 'name',
        filterOperator: 'contains',
        filterValue: 'mem',
      }),
    ).resolves.toEqual({ rows: [row('members', 1, 1, 10)], total: 1 });
  });
});
