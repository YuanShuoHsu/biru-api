import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  BRAND_CREDENTIALS,
  createPaymentMerchants,
  testInvoiceMerchants,
} from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import { CouponsService } from '../../coupons/coupons.service.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { IngredientPriceHistoryService } from '../../inventory/ingredient-price-history.service.js';
import { InventoryTransactionsService } from '../../inventory/inventory-transactions.service.js';
import { MenuStockService } from '../../inventory/menu-stock.service.js';
import type { CreateOrderDto } from '../../orders/dto/create-order.dto.js';
import { orderAccessToken } from '../../orders/order-access-token.js';
import { OrderFiringService } from '../../orders/order-firing.service.js';
import { OrderPricingService } from '../../orders/order-pricing.service.js';
import { OrderQrService } from '../../orders/order-qr.service.js';
import {
  type OrderViewer,
  OrdersService,
} from '../../orders/orders.service.js';
import { PrepEstimateService } from '../../orders/prep-estimate.service.js';
import { PointsService } from '../../points/points.service.js';

import { isAutoCaptureWindow } from '../utils/full-card-refund.js';

import { EcpayResultUnknownError } from './ecpay-do-action.service.js';
import { EcpayOrderCancellationService } from './ecpay-order-cancellation.service.js';
import { EcpayOrderRefundService } from './ecpay-order-refund.service.js';
import { SelfRefundAlertService } from './self-refund-alert.service.js';

vi.mock('../utils/ecpay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/ecpay.js')>()),
  sleep: () => Promise.resolve(),
}));

vi.mock('../utils/full-card-refund.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/full-card-refund.js')>()),
  isAutoCaptureWindow: vi.fn(() => false),
}));

const ORG = 'org';
const SLUG = 'biru';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const viewerOf = (
  id: string,
  role: OrderViewer['role'] = 'user',
): OrderViewer => ({ hasTwoFactorSession: true, id, role });

describe('EcpayOrderCancellationService', () => {
  let client: PGlite;
  let cancellations: EcpayOrderCancellationService;
  let firing: OrderFiringService;
  let orders: OrdersService;
  let refunds: EcpayOrderRefundService;
  const execute = vi.fn();
  const queryCreditDetail = vi.fn();
  const recoverPreviousPayment = vi.fn();
  const sendSelfRefundAlert = vi.fn();

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    const events = new EventEmitter2();
    const inventory = new InventoryTransactionsService(
      db,
      events,
      new IngredientPriceHistoryService(db),
    );
    const menuStock = new MenuStockService(db, events);
    const pricing = new OrderPricingService(db);
    const coupons = new CouponsService(db, pricing);
    const points = new PointsService(
      db,
      {} as never,
      { reassessAfterRefund: vi.fn(), upgrade: vi.fn() } as never,
    );
    const prepEstimate = new PrepEstimateService(db);
    firing = new OrderFiringService(db, events, prepEstimate);
    orders = new OrdersService(
      db,
      coupons,
      inventory,
      pricing,
      new OrderQrService(db),
      events,
      menuStock,
      prepEstimate,
      points,
      firing,
    );
    refunds = new EcpayOrderRefundService(
      db,
      { execute, isAvailable: true } as never,
      {} as never,
      {} as never,
      { isAvailable: () => true, queryCreditDetail } as never,
      {} as never,
      coupons,
      inventory,
      points,
      events,
      { t: (key: string) => key } as never,
      menuStock,
      createPaymentMerchants(db),
      testInvoiceMerchants,
      {} as never,
      {} as never,
    );
    cancellations = new EcpayOrderCancellationService(
      db,
      refunds,
      { recoverPreviousPayment } as never,
      orders,
      new SelfRefundAlertService(db, { sendSelfRefundAlert } as never),
    );
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    vi.mocked(isAutoCaptureWindow).mockReturnValue(false);
    sendSelfRefundAlert.mockReset().mockResolvedValue(undefined);
    execute.mockReset().mockResolvedValue({ RtnCode: '1', RtnMsg: '成功' });
    recoverPreviousPayment.mockReset().mockResolvedValue(false);
    queryCreditDetail.mockReset().mockResolvedValue(detail('已授權', '0'));
    await client.exec(
      `truncate "order", coupon, recipe, ingredient, menu, catalog_item, organization, "user" cascade;
       insert into "user" (id, name, first_name, last_name, email) values
         ('me', '客人', '人', '客', 'me@example.com'),
         ('other', '別人', '人', '別', 'other@example.com');
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values ('${ORG}', 'Biru', '${SLUG}', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7');
       insert into organization_operating_type (organization_id, operating_type) values ('${ORG}', 'direct');
       insert into organization_qr_secret (organization_id, secret) values ('${ORG}', 'qr-secret');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
       insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now());
       insert into ingredient (id, organization_id, name, unit_code, inventory_level) values ('beans', '${ORG}', '{"zh-TW":"咖啡豆"}', 'GRM', 1000);
       insert into recipe (id, organization_id, menu_item_id, name) values ('latte-recipe', '${ORG}', 'latte', '{"zh-TW":"拿鐵"}');
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values ('latte-beans', 'latte-recipe', 'beans', 18);`,
    );
  });

  const detail = (status: string, clsamt: string) => ({
    RtnValue: { amount: '100', close_data: null, clsamt, status },
  });

  const placeUnpaid = async (userId: string | null = 'me'): Promise<string> => {
    const { id } = await orders.createOrder(
      SLUG,
      {
        customer: { email: 'me@example.com', name: '客人' },
        invoice: { type: 'personal' },
        items: [
          { addOns: [], menuItemId: 'latte', modifiers: {}, quantity: 1 },
        ],
        mode: 'pickup',
        payment: 'Credit',
        pickupTime: new Date(
          Math.ceil((Date.now() + DAY_MS) / HOUR_MS) * HOUR_MS,
        ).toISOString(),
      } as unknown as CreateOrderDto,
      userId,
      'zh-TW',
      null,
    );

    return id;
  };

  const reserve = async (userId: string | null = 'me'): Promise<string> => {
    const id = await placeUnpaid(userId);
    await client.query(
      `update "order" set order_status = 'OrderProcessing', payment_date = now(), merchant_trade_no = 'm1', trade_no = 't1', authorization_no = 'a1', fire_at = $2 where id = $1`,
      [id, new Date(Date.now() + DAY_MS / 2)],
    );
    await client.exec(`update invoice set status = 'voided'`);

    return id;
  };

  const fireIn = (minutes: number) =>
    client.query(
      `update "order" set fire_at = (now() at time zone 'utc') + $1 * interval '1 minute'`,
      [minutes],
    );

  const cancel = (
    orderId: string,
    viewer: OrderViewer | null = viewerOf('me'),
    accessToken: string | null = null,
    unpaidOnly = false,
  ) => cancellations.cancel(SLUG, orderId, viewer, accessToken, unpaidOnly);

  const beans = async () =>
    Number(
      (
        await client.query<{ inventory_level: string }>(
          'select inventory_level from ingredient',
        )
      ).rows[0].inventory_level,
    );

  const refundRows = async () =>
    (
      await client.query(
        'select operator_id, reason_code, scope, status from refund',
      )
    ).rows;

  const stateOf = async (orderId: string) =>
    (
      await client.query(
        'select order_status, fired_at is not null as fired from "order" where id = $1',
        [orderId],
      )
    ).rows[0];

  it('會員在截止前取消：全額退款、訂單轉為已退款並還回食材，退款紀錄記下是顧客本人', async () => {
    const orderId = await reserve();
    expect(await beans()).toBe(982);
    expect(
      (await orders.getOrder(SLUG, orderId, viewerOf('me'), null))
        .cancellableUntil,
    ).toBeInstanceOf(Date);

    await expect(cancel(orderId)).resolves.toMatchObject({
      cancellableUntil: null,
      cancellationPending: false,
      orderStatus: 'OrderReturned',
      refundedAmount: '100.00',
    });

    expect(execute).toHaveBeenCalledExactlyOnceWith(
      'N',
      { amount: 100, merchantTradeNo: 'm1', tradeNo: 't1' },
      BRAND_CREDENTIALS,
    );
    expect(await refundRows()).toEqual([
      {
        operator_id: 'me',
        reason_code: 'customerSelfCancelled',
        scope: 'full',
        status: 'settled',
      },
    ]);
    expect(await beans()).toBe(1000);
  });

  describe('反覆付款後自行取消', () => {
    const addCancelled = async (
      times: number,
      {
        amount = 100,
        createdAt = new Date(),
        customer = {},
        userId = null,
      }: {
        amount?: number;
        createdAt?: Date;
        customer?: object;
        userId?: string | null;
      },
    ) => {
      for (let i = 0; i < times; i++) {
        const id = randomUUID();
        await client.query(
          `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id)
           values ($1, $2, 'pickup', $1, 'OrderReturned', 'Credit', '${ORG}', $3, $4)`,
          [id, JSON.stringify(customer), amount, userId],
        );
        await client.query(
          `insert into refund (id, order_id, amount, channel, scope, status, reason_code, created_at)
           values ($1, $1, $2, 'ecpay', 'full', 'settled', 'customerSelfCancelled', $3)`,
          [id, amount, createdAt],
        );
      }
    };
    const limited = { response: { code: 'selfCancelLimitReached' } };

    it('30 天內第 4 張不能自行取消，沒有退款也不動訂單，還沒付款的照樣能取消', async () => {
      await addCancelled(2, { userId: 'me' });
      await expect(cancel(await reserve())).resolves.toMatchObject({
        orderStatus: 'OrderReturned',
      });
      execute.mockClear();

      const orderId = await reserve();
      await expect(cancel(orderId)).rejects.toMatchObject(limited);

      expect(execute).not.toHaveBeenCalled();
      expect(await stateOf(orderId)).toMatchObject({
        order_status: 'OrderProcessing',
      });
      await expect(cancel(await placeUnpaid())).resolves.toMatchObject({
        orderStatus: 'OrderCancelled',
      });
    });

    it('換成訪客但 email 相同也算同一位', async () => {
      await addCancelled(3, { customer: { email: 'ME@example.com' } });
      const orderId = await reserve(null);

      await expect(
        cancel(orderId, null, orderAccessToken(orderId)),
      ).rejects.toMatchObject(limited);
    });

    it('別人的、30 天前的和 0 元的取消不計入', async () => {
      await addCancelled(3, { customer: { email: 'x@example.com' } });
      await addCancelled(3, { userId: 'other' });
      await addCancelled(3, {
        createdAt: new Date(Date.now() - 31 * DAY_MS),
        userId: 'me',
      });
      await addCancelled(3, { amount: 0, userId: 'me' });

      await expect(cancel(await reserve())).resolves.toMatchObject({
        orderStatus: 'OrderReturned',
      });
    });

    it('同時取消兩張時只有一張通過剩下的額度', async () => {
      await addCancelled(2, { userId: 'me' });
      const orderIds = [await reserve(), await reserve()];

      const results = await Promise.allSettled(
        orderIds.map((id) => cancel(id)),
      );

      expect(results.map(({ status }) => status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('全品牌當天第 10 張時通知平台管理員一次，訪客列出聯絡方式', async () => {
      await client.exec(
        `insert into "user" (id, name, first_name, email, role) values ('boss', 'Boss', 'Boss', 'boss@example.com', 'admin')`,
      );
      await addCancelled(9, {
        customer: { name: '訪客', telephone: '+886912345678' },
      });

      const orderId = await reserve();
      vi.mocked(isAutoCaptureWindow).mockReturnValueOnce(true);
      await expect(cancel(orderId)).rejects.toMatchObject({
        response: { code: 'autoCaptureInProgress' },
      });
      expect(sendSelfRefundAlert).not.toHaveBeenCalled();

      await cancel(orderId);
      await vi.waitFor(() =>
        expect(sendSelfRefundAlert).toHaveBeenCalledTimes(1),
      );
      expect(sendSelfRefundAlert).toHaveBeenCalledWith({
        currency: 'TWD',
        customers: [
          { amount: 900, contact: '+886912345678', name: '訪客', refunds: 9 },
          { amount: 100, contact: 'me@example.com', name: '客人', refunds: 1 },
        ],
        kind: 'order',
        recipient: { email: 'boss@example.com', lang: 'zh-TW' },
        total: 10,
      });

      await cancel(await reserve());
      expect(sendSelfRefundAlert).toHaveBeenCalledTimes(1);
    });
  });

  it('還沒付款的訂單直接取消並還回食材，之後到帳的付款要退回', async () => {
    const orderId = await placeUnpaid();
    const receipt = await orders.getOrder(SLUG, orderId, viewerOf('me'), null);
    expect(receipt.paymentDeadline).toBeInstanceOf(Date);
    expect(receipt.cancellableUntil).toEqual(receipt.paymentDeadline);
    const { merchantTradeNo } = await orders.createPaymentAttempt(
      orderId,
      receipt.paymentIntegration!,
      null,
      null,
    );

    await expect(cancel(orderId)).resolves.toMatchObject({
      cancellableUntil: null,
      orderStatus: 'OrderCancelled',
      paymentDeadline: null,
    });

    expect(execute).not.toHaveBeenCalled();
    expect(await refundRows()).toEqual([]);
    expect(await beans()).toBe(1000);
    await expect(
      orders.recordPaymentResult({
        MerchantTradeNo: merchantTradeNo,
        RtnCode: '1',
        TradeAmt: '100',
        TradeNo: 't1',
      }),
    ).resolves.toBe('refundPending');
  });

  it('取消前查到其實已經付款，就不取消', async () => {
    const orderId = await placeUnpaid();
    recoverPreviousPayment.mockImplementation(async () => {
      await client.exec(
        `update "order" set order_status = 'OrderProcessing', payment_date = now()`,
      );

      return true;
    });

    await expect(cancel(orderId)).resolves.toMatchObject({
      orderStatus: 'OrderProcessing',
    });
  });

  describe('只取消還沒付款的訂單', () => {
    const release = (orderId: string) =>
      cancel(orderId, null, orderAccessToken(orderId), true);

    it('已付款的訂單不取消也不退款', async () => {
      const orderId = await reserve(null);

      await expect(release(orderId)).resolves.toMatchObject({
        orderStatus: 'OrderProcessing',
      });
      expect(execute).not.toHaveBeenCalled();
      expect(await refundRows()).toEqual([]);
    });

    it('查不到付款結果時不取消，之後查得到再取消', async () => {
      const orderId = await placeUnpaid(null);
      recoverPreviousPayment.mockRejectedValueOnce(new Error('timeout'));

      await expect(release(orderId)).rejects.toMatchObject({
        response: { code: 'paymentResultUnknown' },
      });
      expect(await stateOf(orderId)).toMatchObject({
        order_status: 'OrderPaymentDue',
      });

      await expect(release(orderId)).resolves.toMatchObject({
        orderStatus: 'OrderCancelled',
      });
    });

    it('連按兩次、取消後再按或付款已失敗時，都只回傳訂單', async () => {
      const orderId = await placeUnpaid(null);

      for (const receipt of await Promise.all([
        release(orderId),
        release(orderId),
      ]))
        expect(receipt).toMatchObject({ orderStatus: 'OrderCancelled' });
      await expect(release(orderId)).resolves.toMatchObject({
        orderStatus: 'OrderCancelled',
      });
      expect(await beans()).toBe(1000);

      await client.exec(`update "order" set order_status = 'OrderProblem'`);
      await expect(release(orderId)).resolves.toMatchObject({
        orderStatus: 'OrderProblem',
      });
    });
  });

  it('訪客憑訂單的存取 token 取消', async () => {
    const orderId = await reserve(null);

    await expect(
      cancel(orderId, null, orderAccessToken(orderId)),
    ).resolves.toMatchObject({ orderStatus: 'OrderReturned' });
    expect(await refundRows()).toMatchObject([{ operator_id: null }]);
  });

  it('不是下單者不能取消，看得到訂單的管理員也看不到可取消時間', async () => {
    const orderId = await reserve();

    for (const viewer of [null, viewerOf('other'), viewerOf('other', 'admin')])
      await expect(cancel(orderId, viewer)).rejects.toMatchObject({
        status: 403,
      });
    await expect(
      orders.getOrder(SLUG, orderId, viewerOf('other', 'admin'), null),
    ).resolves.toMatchObject({ cancellableUntil: null });
    await expect(
      cancellations.cancel('missing', orderId, viewerOf('me'), null),
    ).rejects.toMatchObject({ status: 404 });
    expect(await refundRows()).toEqual([]);
  });

  it('同時按兩次或取消後再按，只退款一次', async () => {
    const orderId = await reserve();

    const receipts = await Promise.all([cancel(orderId), cancel(orderId)]);

    expect(receipts.map(({ id }) => id)).toEqual([orderId, orderId]);
    await expect(cancel(orderId)).resolves.toMatchObject({
      orderStatus: 'OrderReturned',
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(await refundRows()).toHaveLength(1);
  });

  it('開始製作前不到 5 分鐘就不能取消', async () => {
    const orderId = await reserve();
    await fireIn(4);

    await expect(cancel(orderId)).rejects.toMatchObject({
      response: { code: 'cancelDeadlinePassed' },
      status: 409,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(await refundRows()).toEqual([]);
  });

  it('按下取消時廚房剛好開始製作：不取消也不退款', async () => {
    const orderId = await reserve();
    await fireIn(-1);

    const [fired, cancelled] = await Promise.allSettled([
      firing.fireDue(ORG),
      cancel(orderId),
    ]);

    expect(fired.status).toBe('fulfilled');
    expect(cancelled).toMatchObject({
      reason: { response: { code: 'cancelDeadlinePassed' } },
      status: 'rejected',
    });
    expect(await stateOf(orderId)).toEqual({
      fired: true,
      order_status: 'OrderProcessing',
    });
  });

  it('店員提前做好的訂單不能取消', async () => {
    const orderId = await reserve();
    await orders.applyTransitions(SLUG, [orderId], 'OrderPickupAvailable');

    await expect(cancel(orderId)).rejects.toMatchObject({
      response: { code: 'cancelDeadlinePassed' },
    });
  });

  it('付款方式不能自動退款，或門市已退過部分品項時，請顧客聯絡門市', async () => {
    const orderId = await reserve();
    await client.exec(`update "order" set payment_method = 'TWQR'`);
    await expect(cancel(orderId)).rejects.toMatchObject({
      response: { code: 'notCancellable' },
    });

    await client.exec(`update "order" set payment_method = 'Credit'`);
    await client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, reason_code, items) values ('r', $1, 10, 'partial', 'ecpay', 'settled', 'wrongItem', '[]')`,
      [orderId],
    );
    await expect(cancel(orderId)).rejects.toMatchObject({
      response: { code: 'notCancellable' },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('綠界拒絕退款時訂單照常製作，顧客可以再試一次', async () => {
    const orderId = await reserve();
    execute.mockRejectedValueOnce(new Error('declined'));

    await expect(cancel(orderId)).rejects.toMatchObject({
      response: { code: 'cancelFailed' },
      status: 503,
    });
    expect(await refundRows()).toEqual([]);
    expect(await stateOf(orderId)).toMatchObject({
      order_status: 'OrderProcessing',
    });
    expect(await beans()).toBe(982);

    await expect(cancel(orderId)).resolves.toMatchObject({
      orderStatus: 'OrderReturned',
    });
  });

  it('綠界自動關帳時段告訴顧客稍後再試', async () => {
    const orderId = await reserve();
    vi.mocked(isAutoCaptureWindow).mockReturnValue(true);

    await expect(cancel(orderId)).rejects.toMatchObject({
      response: { code: 'autoCaptureInProgress' },
    });
    expect(await refundRows()).toEqual([]);
  });

  describe('綠界沒有回覆退款結果', () => {
    const cancelWithoutReply = async () => {
      const orderId = await reserve();
      execute.mockRejectedValueOnce(
        new EcpayResultUnknownError(new Error('timeout')),
      );
      await expect(cancel(orderId)).resolves.toMatchObject({
        cancellableUntil: null,
        cancellationPending: true,
        orderStatus: 'OrderProcessing',
        refundedAmount: '0.00',
      });

      return orderId;
    };

    const reconcile = async () => {
      await client.exec(
        `update refund set created_at = created_at - interval '31 minutes'`,
      );
      await refunds.repairInterruptedRefunds();
    };

    it('確認前再按不會重複退款，到了開始製作的時間也不製作', async () => {
      const orderId = await cancelWithoutReply();
      await expect(cancel(orderId)).resolves.toMatchObject({
        cancellationPending: true,
      });
      await fireIn(-1);
      await firing.fireDue(ORG);

      expect(execute).toHaveBeenCalledOnce();
      expect(await stateOf(orderId)).toEqual({
        fired: false,
        order_status: 'OrderProcessing',
      });
    });

    it('對帳發現沒退成時再退一次，不會恢復製作', async () => {
      const orderId = await cancelWithoutReply();
      await reconcile();

      expect(execute).toHaveBeenCalledTimes(2);
      expect(await stateOf(orderId)).toMatchObject({
        order_status: 'OrderReturned',
      });
      expect(await refundRows()).toMatchObject([{ status: 'settled' }]);
      expect(await beans()).toBe(1000);
    });

    it('再退一次仍失敗時留著待確認', async () => {
      const orderId = await cancelWithoutReply();
      execute.mockRejectedValueOnce(new Error('declined'));
      await reconcile();

      expect(await refundRows()).toMatchObject([{ status: 'pending' }]);
      expect(await stateOf(orderId)).toMatchObject({
        order_status: 'OrderProcessing',
      });
    });

    it('店員已經做好時，對帳發現沒退成就不再退款', async () => {
      const orderId = await cancelWithoutReply();
      await orders.applyTransitions(SLUG, [orderId], 'OrderPickupAvailable');
      await reconcile();

      expect(execute).toHaveBeenCalledOnce();
      expect(await refundRows()).toEqual([]);
    });
  });

  it('全部用優惠抵掉的訂單直接取消，不向綠界退款', async () => {
    const orderId = await reserve();
    await client.exec(`update "order" set discount = 100`);

    await expect(cancel(orderId)).resolves.toMatchObject({
      orderStatus: 'OrderReturned',
      refundedAmount: '0.00',
    });
    expect(execute).not.toHaveBeenCalled();
    expect(await beans()).toBe(1000);
  });
});
