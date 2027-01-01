import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { toPlatformTime } from '../common/constants/timezone.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { InsufficientStockError } from '../inventory/inventory-transactions.service.js';

import { OrdersService } from './orders.service.js';

describe('OrdersService 取消後才付款', () => {
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;
  let service: OrdersService;
  const consume = vi.fn();
  const earnForOrder = vi.fn();

  const paid = (merchantTradeNo: string) => ({
    MerchantTradeNo: merchantTradeNo,
    PaymentDate: '2026/12/22 12:00:00',
    PaymentTypeChargeFee: '3',
    RtnCode: '1',
    RtnMsg: '交易成功',
    TradeAmt: '100',
    TradeNo: `t-${merchantTradeNo}`,
  });

  const paymentDate = (minutesAgo: number) =>
    toPlatformTime(new Date(Date.now() - minutesAgo * 60_000))
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ')
      .replaceAll('-', '/');

  const stateOf = async (orderId: string) =>
    (
      await client.query<{
        order_status: string;
        refund_reason: string | null;
        refund_status: string | null;
        trade_no: string | null;
      }>(
        `select o.order_status, a.refund_status, a.refund_reason, a.trade_no
         from "order" o join ecpay_payment_attempt a on a.order_id = o.id where o.id = $1`,
        [orderId],
      )
    ).rows[0];

  const insertCancelled = async (
    id: string,
    {
      discountCode = null,
      expired = true,
      pickupInMinutes = 60,
    }: {
      discountCode?: string | null;
      expired?: boolean;
      pickupInMinutes?: number;
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at, pickup_time, payment_expired_at, discount_code)
       values ($1, '{"name":"客人"}', 'pickup', $1, 'OrderCancelled', 'Jkopay', $1, 'org', 100, now(), now() + make_interval(mins => $2), $3, $4)`,
      [id, pickupInMinutes, expired ? new Date() : null, discountCode],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity)
       values ($1, $1, 'latte', '{"zh-TW":"拿鐵"}', 100, 1)`,
      [id],
    );
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration) values ($1, $1, 'aio')`,
      [id],
    );
  };

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OrdersService(
      db as unknown as DrizzleDB,
      {} as never,
      { consume } as never,
      {} as never,
      {} as never,
      new EventEmitter2(),
      {
        refresh: vi.fn(),
        resetDailyLimits: vi.fn().mockResolvedValue(0),
      } as never,
      {} as never,
      { earnForOrder } as never,
      {
        schedule: (_tx: unknown, rows: unknown[]) => Promise.resolve(rows),
      } as never,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
       insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now());
       insert into catalog_modifier_group (id, display_name) values ('milk', '{"zh-TW":"奶類"}');
       insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values ('oat', 'milk', '{"zh-TW":"燕麥奶"}');
       insert into modifier (id, menu_id, catalog_modifier_id) values ('oat-row', 'menu', 'oat');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    consume.mockReset().mockResolvedValue({
      lowStock: [],
      offerStockChanged: false,
    });
    earnForOrder.mockReset();
    await client.exec(
      `update offer set availability = 'InStock' where id = 'latte-offer';
       update modifier set availability = 'InStock' where id = 'oat-row';`,
    );
  });

  it('逾時自動取消、還能照原單製作時恢復成製作中，以限量檢查扣庫存', async () => {
    await insertCancelled('ok');

    await expect(service.recordPaymentResult(paid('ok'))).resolves.toBe(
      'handled',
    );

    expect(await stateOf('ok')).toEqual({
      order_status: 'OrderProcessing',
      refund_reason: null,
      refund_status: null,
      trade_no: 't-ok',
    });
    expect(consume).toHaveBeenCalledWith('ok', expect.anything(), {
      enforceStock: true,
    });
    expect(earnForOrder).toHaveBeenCalledWith(expect.anything(), 'ok');
  });

  it('通知沒帶付款時間時，以收到通知的時間為準', async () => {
    await insertCancelled('no-date');
    const before = Date.now();

    await expect(
      service.recordPaymentResult({ ...paid('no-date'), PaymentDate: '' }),
    ).resolves.toBe('handled');

    const [row] = await db
      .select({ paymentDate: schema.order.paymentDate })
      .from(schema.order)
      .where(eq(schema.order.id, 'no-date'));
    expect(row.paymentDate!.getTime()).toBeGreaterThanOrEqual(before);
  });

  it.each([
    ['店員取消的訂單', 'staff', { expired: false }],
    ['用了優惠券的訂單', 'coupon', { discountCode: 'SAVE10' }],
    ['取餐時間已過', 'late', { pickupInMinutes: -5 }],
  ] as const)('%s不恢復，標記待退回', async (_, id, options) => {
    await insertCancelled(id, options);

    await expect(service.recordPaymentResult(paid(id))).resolves.toBe(
      'refundPending',
    );

    expect(await stateOf(id)).toMatchObject({
      order_status: 'OrderCancelled',
      refund_reason: 'cancelled',
      refund_status: 'pending',
    });
  });

  it.each([
    ['剛付款', 5, 'handled'],
    ['付款超過一小時才得知', 61, 'refundPending'],
  ] as const)(
    '沒有取餐時間的訂單%s（%i 分鐘前）：%s',
    async (_, minutesAgo, outcome) => {
      const id = `counter-${minutesAgo}`;
      await insertCancelled(id);
      await client.exec(
        `update "order" set mode = 'counter', pickup_time = null where id = '${id}';
         update organization set opening_hours = '24/7' where id = 'org';`,
      );

      await expect(
        service.recordPaymentResult({
          ...paid(id),
          PaymentDate: paymentDate(minutesAgo),
        }),
      ).resolves.toBe(outcome);
    },
  );

  it.each([
    ['試點餐的訂單照常恢復', true, 'handled'],
    ['一般訂單不恢復', false, 'refundPending'],
  ] as const)('門市尚未開幕時，%s', async (_, isTrial, outcome) => {
    const id = `coming-soon-${isTrial}`;
    await insertCancelled(id);
    await client.exec(
      `update "order" set is_trial = ${isTrial} where id = '${id}';
       update organization set coming_soon = true where id = 'org';`,
    );
    onTestFinished(async () => {
      await client.exec(
        `update organization set coming_soon = false where id = 'org'`,
      );
    });

    await expect(service.recordPaymentResult(paid(id))).resolves.toBe(outcome);
  });

  it.each([
    ['有貓速通的門市照常恢復', true, 'handled'],
    ['門市已經沒有貓速通時不恢復', false, 'refundPending'],
  ] as const)('貓速通訂單：%s', async (_, enabled, outcome) => {
    const id = `drive-thru-${enabled}`;
    await insertCancelled(id);
    await client.exec(
      `update "order" set mode = 'driveThru', pickup_time = null where id = '${id}';
       update organization set drive_thru_enabled = ${enabled}, opening_hours = '24/7' where id = 'org';`,
    );
    onTestFinished(async () => {
      await client.exec(
        `update organization set drive_thru_enabled = false, opening_hours = null where id = 'org'`,
      );
    });

    await expect(
      service.recordPaymentResult({ ...paid(id), PaymentDate: paymentDate(5) }),
    ).resolves.toBe(outcome);
  });

  it('用了員工免費額度的訂單不恢復，取消時額度已還給員工', async () => {
    await insertCancelled('staff-meal');
    await client.exec(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, staff_benefit, staff_benefit_unit_price) values ('staff-meal-item', 'staff-meal', 'latte', '拿鐵', 1, 20, 'drink', 100)`,
    );

    await expect(service.recordPaymentResult(paid('staff-meal'))).resolves.toBe(
      'refundPending',
    );
  });

  it('品項已售完不恢復，標記待退回', async () => {
    await insertCancelled('sold-out');
    await client.exec(
      `update offer set availability = 'SoldOut' where id = 'latte-offer'`,
    );

    await expect(service.recordPaymentResult(paid('sold-out'))).resolves.toBe(
      'refundPending',
    );
    expect(consume).not.toHaveBeenCalled();
  });

  it('選項已售完不恢復：快照的目錄選項 id 經本店覆寫列查供應狀態', async () => {
    await insertCancelled('modifier-sold-out');
    await client.exec(
      `update order_item set modifiers = '[{"modifierId":"oat"}]' where id = 'modifier-sold-out';
       update modifier set availability = 'SoldOut' where id = 'oat-row';`,
    );

    await expect(
      service.recordPaymentResult(paid('modifier-sold-out')),
    ).resolves.toBe('refundPending');
    expect(consume).not.toHaveBeenCalled();
  });

  it('限量不夠時整個恢復復原，訂單維持取消、付款資訊仍留著並標記待退回', async () => {
    await insertCancelled('short');
    consume.mockRejectedValue(
      new InsufficientStockError({ menuItemId: 'latte' }),
    );

    await expect(service.recordPaymentResult(paid('short'))).resolves.toBe(
      'refundPending',
    );

    expect(await stateOf('short')).toEqual({
      order_status: 'OrderCancelled',
      refund_reason: 'cancelled',
      refund_status: 'pending',
      trade_no: 't-short',
    });
    expect(
      (
        await client.query<{ payment_date: Date | null }>(
          `select payment_date from "order" where id = 'short'`,
        )
      ).rows[0].payment_date,
    ).toBeNull();
  });

  it('逾時取消時記下逾時時間', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at)
       values ('due', '{"name":"客人"}', 'counter', 'due', 'OrderPaymentDue', 'Credit', 'due', 'org', 100, now())`,
    );
    const restoringService = new OrdersService(
      drizzle(client, { schema }) as unknown as DrizzleDB,
      {} as never,
      { restoreAll: vi.fn().mockResolvedValue(false) } as never,
      {} as never,
      {} as never,
      new EventEmitter2(),
      { refresh: vi.fn() } as never,
      {} as never,
      { revokeForCancelledOrder: vi.fn() } as never,
      {} as never,
    );

    await restoringService.cancelOrders(['due']);

    const [row] = (
      await client.query<{
        order_status: string;
        payment_expired_at: Date | null;
      }>(
        `select order_status, payment_expired_at from "order" where id = 'due'`,
      )
    ).rows;
    expect(row.order_status).toBe('OrderCancelled');
    expect(row.payment_expired_at).toBeInstanceOf(Date);
  });
});
