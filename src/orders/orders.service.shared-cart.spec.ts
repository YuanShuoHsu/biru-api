import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { diningTablesSql } from '../../test/dining-tables.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { ecpayPaymentAttempt } from '../db/schema/ecpay-payment-attempts.js';
import { order, orderItem } from '../db/schema/orders.js';
import {
  sharedCart,
  sharedCartItem,
  sharedCartParticipant,
} from '../db/schema/shared-carts.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { ImageStorageService } from '../images/image-storage.service.js';
import type { IssuedSharedCartParticipant } from '../shared-carts/shared-cart-participant-token.js';
import {
  SHARED_CART_CHECKOUT_LOCK_MS,
  SHARED_CART_TTL_MS,
  SharedCartsService,
  type SharedCartResult,
} from '../shared-carts/shared-carts.service.js';

import type { CreateOrderDto } from './dto/create-order.dto.js';
import { orderAccessToken } from './order-access-token.js';
import { OrderPricingService } from './order-pricing.service.js';
import { issueOrderQrSession } from './order-qr-token.js';
import { OrderQrService } from './order-qr.service.js';
import { OrdersService } from './orders.service.js';

const ORG = 'org';
const QR_SECRET = 'qr-secret';
const SLUG = 'biru';
const AMY = {
  id: 'amy',
  name: 'Amy',
  nameModerationStatus: 'passed' as const,
  sessionId: 'amy-session',
};

const cookiesOf = ({ name, value }: IssuedSharedCartParticipant) => ({
  [name]: value,
});

const item = (menuItemId: string, quantity = 1) => ({
  addOns: [],
  menuItemId,
  modifiers: {},
  quantity,
});

const dtoOf = (overrides: Partial<CreateOrderDto> = {}) =>
  ({
    customer: { email: 'amy@example.com', name: 'Amy' },
    invoice: { type: 'personal' },
    mode: 'counter',
    payment: 'Credit',
    sharedCart: true,
    ...overrides,
  }) as CreateOrderDto;

describe('OrdersService.createOrder from a shared cart', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let orderPricing: OrderPricingService;
  let orders: OrdersService;
  let carts: SharedCartsService;
  const eventEmitter = new EventEmitter2();

  const counterSession = () =>
    issueOrderQrSession(ORG, QR_SECRET, 'counter', null).value;

  const submit = (
    participant: SharedCartResult | null,
    dto = dtoOf(),
    idempotencyKey: string | null = null,
    userId: string | null = null,
  ) =>
    orders.createOrder(
      SLUG,
      dto,
      userId,
      'zh-TW',
      idempotencyKey,
      counterSession(),
      participant ? cookiesOf(participant.issued) : undefined,
    );

  const startCart = (member: typeof AMY | null = null) =>
    carts.create(
      SLUG,
      { avatar: member ? 'member' : 'cat', mode: 'counter', nickname: '小明' },
      member,
      counterSession(),
      undefined,
    );

  const joinApproved = async (host: SharedCartResult) => {
    const guest = await carts.join(
      SLUG,
      {
        avatar: 'dog',
        code: host.cart.code!,
        mode: 'counter',
        nickname: '小華',
      },
      null,
      counterSession(),
      undefined,
    );
    await carts.approveRequest(
      SLUG,
      guest.cart.me.id,
      null,
      cookiesOf(host.issued),
    );
    return guest;
  };

  const addItems = (
    participant: SharedCartResult,
    items: ReturnType<typeof item>[],
  ) => carts.addItems(SLUG, { items }, null, cookiesOf(participant.issued));

  const lock = (participant: SharedCartResult) =>
    carts.acquireCheckout(SLUG, null, cookiesOf(participant.issued));

  const cartItems = () => db.select().from(sharedCartItem);

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const orderQr = new OrderQrService(db as unknown as DrizzleDB);
    orderPricing = new OrderPricingService(db as unknown as DrizzleDB);
    carts = new SharedCartsService(
      db as unknown as DrizzleDB,
      orderQr,
      orderPricing,
      eventEmitter,
      {
        publicMemberImage: (image: string | null) => image,
      } as ImageStorageService,
    );
    orders = new OrdersService(
      db as unknown as DrizzleDB,
      {} as never,
      {
        consume: () =>
          Promise.resolve({ lowStock: [], offerStockChanged: false }),
        restoreAll: () => Promise.resolve(false),
      } as never,
      orderPricing,
      orderQr,
      eventEmitter,
      {
        refresh: () => Promise.resolve(),
        resetDailyLimits: () => Promise.resolve(0),
      } as never,
      {} as never,
      {
        expectedPoints: () => Promise.resolve(new Map()),
        earnForOrder: () => Promise.resolve(),
        revokeForCancelledOrder: () => Promise.resolve(),
      } as never,
      {
        schedule: (_tx: unknown, rows: unknown[]) => Promise.resolve(rows),
      } as never,
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, drive_thru_enabled, opening_hours) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', true, '24/7');
       insert into organization_operating_type (organization_id, operating_type) values ('org', 'direct');
       ${diningTablesSql('org', 10)}
       insert into organization_qr_secret (organization_id, secret) select id, '${QR_SECRET}' from organization;
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values
         ('latte', '{"zh-TW":"拿鐵"}'),
         ('cake', '{"zh-TW":"蛋糕"}');
       insert into menu_item (id, menu_id, catalog_item_id) values
         ('latte', 'menu', 'latte'),
         ('cake', 'menu', 'cake');
       insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now()), ('cake-offer', 'cake', 80, now());
       insert into "user" (id, name, first_name, email, lang) values ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');`,
    );
  }, 120_000);

  beforeEach(async () => {
    await client.query(
      `insert into session (id, expires_at, token, updated_at, user_id) values ('amy-session', now() + interval '1 day', 'amy-token', now(), 'amy') on conflict (id) do nothing`,
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.delete(sharedCart);
    await db.delete(order);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  it('does not apply the staff discount to a shared order', async () => {
    await client.exec(
      `insert into attendance_employee (id, organization_id, user_id, hired_at) values ('emp', 'org', 'amy', '2026-01-01T00:00:00+08:00');
       insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, breaks) values ('shift', 'org', 'emp', now(), now() + interval '4 hours', '[]');`,
    );
    const host = await startCart();
    await addItems(host, [item('latte')]);
    await lock(host);

    await expect(submit(host, dtoOf(), null, 'amy')).resolves.toMatchObject({
      total: '100.00',
    });
  });

  it('turns the cart into one order, empties it and releases the lock', async () => {
    const host = await startCart();
    const guest = await joinApproved(host);
    await addItems(host, [item('latte', 2)]);
    await addItems(guest, [item('cake')]);
    await lock(guest);

    const created = await submit(guest);

    expect(created).toMatchObject({ subtotal: '280.00' });
    expect(
      created.items
        .map(
          ({
            menuItemId,
            orderQuantity,
            participantAvatar,
            participantNickname,
          }) => ({
            menuItemId,
            orderQuantity,
            participantAvatar,
            participantNickname,
          }),
        )
        .sort((a, b) => a.menuItemId.localeCompare(b.menuItemId)),
    ).toEqual([
      {
        menuItemId: 'cake',
        orderQuantity: 1,
        participantAvatar: 'dog',
        participantNickname: '小華',
      },
      {
        menuItemId: 'latte',
        orderQuantity: 2,
        participantAvatar: 'cat',
        participantNickname: '小明',
      },
    ]);
    const [row] = await db.select().from(sharedCart);
    const [placed] = await db
      .select({ sharedCartId: order.sharedCartId })
      .from(order)
      .where(eq(order.id, created.id));
    expect(placed.sharedCartId).toBe(row.id);
    expect(row).toMatchObject({
      checkoutLockedAt: null,
      checkoutParticipantId: null,
      checkoutStartedAt: null,
    });
    expect(
      (await carts.findCurrent(SLUG, null, cookiesOf(host.issued))).cart,
    ).toMatchObject({ checkout: null, code: host.cart.code, items: [] });
    expect(await db.select().from(sharedCartParticipant)).toHaveLength(2);
  });

  const itemsSeenBy = async ({ issued }: SharedCartResult) =>
    (await carts.findCurrent(SLUG, null, cookiesOf(issued))).cart.items.map(
      ({ menuItemId }) => menuItemId,
    );

  const placeOrder = async (host: SharedCartResult) => {
    await lock(host);
    return submit(host);
  };

  it('brings the items back when the online payment fails, and submits them again', async () => {
    const host = await startCart();
    const guest = await joinApproved(host);
    await addItems(host, [item('latte')]);
    await addItems(guest, [item('cake')]);
    const failed = await placeOrder(host);
    expect(await itemsSeenBy(guest)).toEqual([]);

    await db
      .update(order)
      .set({ orderStatus: 'OrderProblem' })
      .where(eq(order.id, failed.id));
    expect(await itemsSeenBy(guest)).toEqual(['latte', 'cake']);

    await addItems(guest, [item('cake')]);
    const retried = await placeOrder(host);
    expect(retried).toMatchObject({ subtotal: '260.00' });
    expect(retried.items).toHaveLength(3);
    expect(await itemsSeenBy(guest)).toEqual([]);
  });

  it('hides the items again when the failed payment turns out to be paid', async () => {
    const host = await startCart();
    await addItems(host, [item('latte')]);
    const { id } = await placeOrder(host);
    const moveTo = (orderStatus: 'OrderProblem' | 'OrderProcessing') =>
      db.update(order).set({ orderStatus }).where(eq(order.id, id));

    await moveTo('OrderProblem');
    expect(await itemsSeenBy(host)).toEqual(['latte']);
    await moveTo('OrderProcessing');
    expect(await itemsSeenBy(host)).toEqual([]);
  });

  it('brings the items back and tells the cart when the order expires unpaid', async () => {
    const host = await startCart();
    await addItems(host, [item('latte')]);
    const { id } = await placeOrder(host);
    const emit = vi.spyOn(eventEmitter, 'emit');

    await orders.cancelOrders([id]);

    const [row] = await db.select().from(sharedCart);
    expect(emit).toHaveBeenCalledWith('sharedCart.updated', {
      sharedCartId: row.id,
    });
    expect(await itemsSeenBy(host)).toEqual(['latte']);
  });

  const failPayment = (id: string) =>
    db
      .update(order)
      .set({ orderStatus: 'OrderProblem' })
      .where(eq(order.id, id));

  const payLate = async (id: string) => {
    await db
      .insert(ecpayPaymentAttempt)
      .values({ integration: 'aio', merchantTradeNo: id, orderId: id });
    const outcome = await orders.recordPaymentResult({
      MerchantTradeNo: id,
      PaymentDate: '',
      PaymentTypeChargeFee: '3',
      RtnCode: '1',
      RtnMsg: '交易成功',
      TradeAmt: '100',
      TradeNo: `t-${id}`,
    });
    const [state] = await db
      .select({
        orderStatus: order.orderStatus,
        refundReason: ecpayPaymentAttempt.refundReason,
        refundStatus: ecpayPaymentAttempt.refundStatus,
      })
      .from(ecpayPaymentAttempt)
      .innerJoin(order, eq(order.id, ecpayPaymentAttempt.orderId))
      .where(eq(order.id, id));
    return { outcome, ...state };
  };

  describe.each([
    ['fails', failPayment, 'OrderProblem'],
    ['expires', (id: string) => orders.cancelOrders([id]), 'OrderCancelled'],
  ] as const)(
    'when the first payment %s but arrives late',
    (_, end, status) => {
      it('refunds it once the items were ordered again', async () => {
        const host = await startCart();
        await addItems(host, [item('latte')]);
        const { id } = await placeOrder(host);
        await end(id);
        await placeOrder(host);

        await expect(payLate(id)).resolves.toEqual({
          orderStatus: status,
          outcome: 'refundPending',
          refundReason: 'duplicate',
          refundStatus: 'pending',
        });
      });

      it('makes the order when nobody ordered the items again', async () => {
        const host = await startCart();
        await addItems(host, [item('latte')]);
        const { id } = await placeOrder(host);
        await addItems(host, [item('cake')]);
        await placeOrder(host);
        await end(id);

        await expect(payLate(id)).resolves.toEqual({
          orderStatus: 'OrderProcessing',
          outcome: 'handled',
          refundReason: null,
          refundStatus: null,
        });
        expect(await itemsSeenBy(host)).toEqual([]);
      });
    },
  );

  describe('while another payment of the same order has no result yet', () => {
    const MINUTE_MS = 60 * 1000;
    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * MINUTE_MS);

    const attempt = (
      orderId: string,
      merchantTradeNo: string,
      minutes: number,
      sent = true,
      integration: 'aio' | 'embedded' = 'embedded',
    ) =>
      db.insert(ecpayPaymentAttempt).values({
        createdAt: minutesAgo(minutes),
        integration,
        merchantTradeNo,
        orderId,
        paymentRequestedAt:
          sent && integration === 'embedded' ? minutesAgo(minutes) : null,
      });

    const result = (merchantTradeNo: string, RtnCode: string) =>
      orders.recordPaymentResult({
        MerchantTradeNo: merchantTradeNo,
        PaymentDate: '',
        PaymentTypeChargeFee: '3',
        RtnCode,
        RtnMsg: '',
        TradeAmt: '100',
        TradeNo: `t-${merchantTradeNo}`,
      });

    const viewOf = async ({ issued }: SharedCartResult) =>
      (await carts.findCurrent(SLUG, null, cookiesOf(issued))).cart;

    const startOrder = async () => {
      const host = await startCart();
      await addItems(host, [item('latte')]);
      const { id } = await placeOrder(host);
      return { host, id };
    };

    const heldIds = async () =>
      (await orders.findOrdersToReconcile(10))
        .filter(({ isHeld }) => isHeld)
        .map(({ id }) => id);

    it.each(['embedded', 'aio'] as const)(
      'keeps the items out and names the payer (%s), then makes the order',
      async (integration) => {
        const { host, id } = await startOrder();
        const guest = await joinApproved(host);
        await attempt(id, 'first', 5, true, integration);
        await attempt(id, 'second', 1, true, integration);

        await expect(result('second', '10100248')).resolves.toBe('held');
        expect(await viewOf(guest)).toMatchObject({
          items: [],
          pendingPayment: { participantId: host.cart.me.id },
        });
        expect(await heldIds()).toEqual([id]);

        await expect(result('first', '1')).resolves.toBe('handled');
        expect(await viewOf(guest)).toMatchObject({
          items: [],
          pendingPayment: null,
        });
        expect(await heldIds()).toEqual([]);
      },
    );

    it('brings the items back once the last payment fails too', async () => {
      const { host, id } = await startOrder();
      await attempt(id, 'first', 5);
      await attempt(id, 'second', 1);

      await result('second', '10100248');
      await expect(result('first', '10100248')).resolves.toBe('handled');

      expect(await viewOf(host)).toMatchObject({
        items: [{ menuItemId: 'latte' }],
        pendingPayment: null,
      });
    });

    it.each([
      ['was never sent', 5, false],
      ['is older than the bank may take', 41, true],
    ])(
      'brings the items back at once when the other one %s',
      async (_, minutes, sent) => {
        const { host, id } = await startOrder();
        await attempt(id, 'first', minutes, sent);
        await attempt(id, 'second', 1);

        await expect(result('second', '10100248')).resolves.toBe('handled');
        expect(await itemsSeenBy(host)).toEqual(['latte']);
      },
    );

    it('waits for a retry that is still being filled in', async () => {
      const { host, id } = await startOrder();
      await attempt(id, 'first', 5);
      await attempt(id, 'retry', 1, false);

      await expect(result('first', '10100248')).resolves.toBe('held');
      expect(await itemsSeenBy(host)).toEqual([]);
      expect(await heldIds()).toEqual([]);
    });

    it('brings the items back when the payer gives up, and refunds a late payment', async () => {
      const { host, id } = await startOrder();
      await attempt(id, 'first', 5);

      await expect(orders.cancelUnpaidOrder(id)).resolves.toBe(true);
      expect(await viewOf(host)).toMatchObject({
        items: [{ menuItemId: 'latte' }],
        pendingPayment: null,
      });
      await placeOrder(host);

      await expect(result('first', '1')).resolves.toBe('refundPending');
    });

    it('merges the items added during the payment with the ones that come back', async () => {
      const { host, id } = await startOrder();
      const guest = await joinApproved(host);
      await attempt(id, 'first', 5);
      await addItems(guest, [item('latte')]);
      expect(await itemsSeenBy(host)).toEqual(['latte']);

      await orders.cancelUnpaidOrder(id);

      expect(await itemsSeenBy(guest)).toEqual(['latte', 'latte']);
      await expect(result('first', '1')).resolves.toBe('refundPending');
      expect(await itemsSeenBy(guest)).toEqual(['latte', 'latte']);
    });

    it('keeps the cart alive until the payment has a result', async () => {
      const { host, id } = await startOrder();
      const idle = await startCart();
      const almostExpired = new Date(
        Date.now() - SHARED_CART_TTL_MS + 5 * 60_000,
      );
      await db.update(sharedCart).set({ lastActivityAt: almostExpired });

      await carts.keepAwaitingPayment();

      const idleFor = async ({ cart }: SharedCartResult) => {
        const [row] = await db
          .select()
          .from(sharedCart)
          .where(eq(sharedCart.code, cart.code!));
        return Date.now() - row.lastActivityAt.getTime();
      };
      expect(await idleFor(host)).toBeLessThan(60_000);
      expect(await idleFor(idle)).toBeGreaterThan(60 * 60_000);

      await orders.cancelOrders([id]);
      await db.update(sharedCart).set({ lastActivityAt: almostExpired });
      await carts.keepAwaitingPayment();
      expect(await idleFor(host)).toBeGreaterThan(60 * 60_000);
      expect(await itemsSeenBy(host)).toEqual(['latte']);
    });

    it('does not revive a cart that has already ended', async () => {
      const { host } = await startOrder();
      await db.update(sharedCart).set({
        lastActivityAt: new Date(Date.now() - SHARED_CART_TTL_MS),
      });

      await carts.keepAwaitingPayment();

      await expect(viewOf(host)).rejects.toThrow('sharedCartNotFound');
    });

    it('keeps two unpaid orders of one cart apart', async () => {
      const { host, id } = await startOrder();
      const guest = await joinApproved(host);
      await attempt(id, 'first', 5);
      await addItems(guest, [item('latte')]);
      const second = await placeOrder(guest);
      await attempt(second.id, 'second', 1);

      await orders.cancelUnpaidOrder(id);
      expect(await itemsSeenBy(host)).toEqual(['latte']);
      await expect(result('second', '1')).resolves.toBe('handled');
      expect(await viewOf(host)).toMatchObject({
        items: [{ menuItemId: 'latte' }],
        pendingPayment: null,
      });
    });

    it('refuses to send a payment once the items are back', async () => {
      const { id } = await startOrder();
      await attempt(id, 'typing', 5, false);
      await attempt(id, 'sent', 6);
      await db
        .update(ecpayPaymentAttempt)
        .set({ createdAt: minutesAgo(20) })
        .where(eq(ecpayPaymentAttempt.merchantTradeNo, 'typing'));
      await result('sent', '10100248');

      await expect(
        orders.startEmbeddedPayment('typing', null, orderAccessToken(id)),
      ).rejects.toMatchObject({ response: { code: 'notAwaitingPayment' } });
    });
  });

  it('keeps the items out when staff cancel the order', async () => {
    const host = await startCart();
    await addItems(host, [item('latte')]);
    const { id } = await placeOrder(host);

    await db
      .update(order)
      .set({ orderStatus: 'OrderCancelled' })
      .where(eq(order.id, id));

    expect(await itemsSeenBy(host)).toEqual([]);
  });

  it('tells the cart once the order is placed, and not for a replay or a refusal', async () => {
    const host = await startCart();
    const guest = await joinApproved(host);
    await addItems(host, [item('latte')]);
    await lock(host);
    const emit = vi.spyOn(eventEmitter, 'emit');

    await expect(submit(guest)).rejects.toMatchObject({ status: 409 });
    await submit(host, dtoOf(), 'key-1');
    await submit(host, dtoOf(), 'key-1');

    const [row] = await db.select().from(sharedCart);
    expect(
      emit.mock.calls.filter(([event]) => event === 'sharedCart.updated'),
    ).toEqual([['sharedCart.updated', { sharedCartId: row.id }]]);
  });

  it('rejects a participant who does not hold the checkout lock', async () => {
    const host = await startCart();
    const guest = await joinApproved(host);
    await addItems(host, [item('latte')]);

    await expect(submit(host)).rejects.toMatchObject({
      status: 404,
      response: { code: 'sharedCartCheckoutNotFound' },
    });

    await lock(guest);
    await expect(submit(host)).rejects.toMatchObject({
      status: 409,
      response: { code: 'sharedCartCheckoutLocked' },
    });
    expect(await cartItems()).toHaveLength(1);
    expect(await db.select().from(order)).toEqual([]);
  });

  it('rejects the holder once the lock has lapsed', async () => {
    const host = await startCart();
    await addItems(host, [item('latte')]);
    await lock(host);
    await db.update(sharedCart).set({
      checkoutLockedAt: new Date(Date.now() - SHARED_CART_CHECKOUT_LOCK_MS),
    });

    await expect(submit(host)).rejects.toMatchObject({
      response: { code: 'sharedCartCheckoutNotFound' },
    });
    expect(await cartItems()).toHaveLength(1);
  });

  it('rejects a cart whose mode differs from the order', async () => {
    const host = await startCart();
    await addItems(host, [item('latte')]);
    await lock(host);

    await expect(
      orders.createOrder(
        SLUG,
        dtoOf({ mode: 'driveThru' }),
        null,
        'zh-TW',
        null,
        issueOrderQrSession(ORG, QR_SECRET, 'driveThru', null).value,
        cookiesOf(host.issued),
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'sharedCartModeMismatch' },
    });
    expect(await cartItems()).toHaveLength(1);
  });

  it('places the order at the table the submitter is at, wherever the cart started', async () => {
    const tableSession = (table: number) =>
      issueOrderQrSession(ORG, QR_SECRET, 'dineIn', table).value;
    const host = await carts.create(
      SLUG,
      { mode: 'dineIn' },
      null,
      tableSession(3),
      undefined,
    );
    const submitAt = async (table: number) => {
      await addItems(host, [item('latte')]);
      await lock(host);
      return orders.createOrder(
        SLUG,
        dtoOf({ mode: 'dineIn', tableNumber: table }),
        null,
        'zh-TW',
        null,
        tableSession(table),
        cookiesOf(host.issued),
      );
    };

    expect(await submitAt(3)).toMatchObject({ tableNumber: 3 });
    expect(await submitAt(8)).toMatchObject({ tableNumber: 8 });
    expect(
      new Set((await db.select().from(order)).map((row) => row.sharedCartId))
        .size,
    ).toBe(1);
  });

  it('keeps the cart and its lock when the total is not the one shown', async () => {
    const host = await startCart();
    await addItems(host, [item('latte')]);
    const { cart } = await lock(host);

    await expect(
      submit(host, dtoOf({ expectedTotal: '90.00' })),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'orderTotalChanged' },
    });
    expect(await cartItems()).toMatchObject([{ orderId: null }]);

    await expect(
      submit(host, dtoOf({ expectedTotal: cart.subtotal })),
    ).resolves.toMatchObject({ total: '100.00' });
  });

  it('rejects an empty cart and a caller outside any cart', async () => {
    const host = await startCart();
    await lock(host);

    await expect(submit(host)).rejects.toMatchObject({
      response: { code: 'sharedCartEmpty' },
    });
    await expect(submit(null)).rejects.toMatchObject({
      status: 404,
      response: { code: 'sharedCartNotFound' },
    });
  });

  it('rejects the order when the cart changed after it was priced', async () => {
    const host = await startCart();
    await addItems(host, [item('latte')]);
    await lock(host);
    const resolve = orderPricing.resolveOrderItems.bind(orderPricing);
    vi.spyOn(orderPricing, 'resolveOrderItems').mockImplementationOnce(
      async (...args) => {
        await db.update(sharedCartItem).set({ quantity: 3 });
        return resolve(...args);
      },
    );

    await expect(submit(host)).rejects.toMatchObject({
      status: 409,
      response: { code: 'sharedCartItemsChanged' },
    });
    expect(await cartItems()).toEqual([
      expect.objectContaining({ quantity: 3 }),
    ]);
    expect(await db.select().from(order)).toEqual([]);
  });

  it('replays the same order for a retried idempotency key', async () => {
    const host = await startCart();
    await addItems(host, [item('latte')]);
    await lock(host);

    const first = await submit(host, dtoOf(), 'key-1');
    const retried = await submit(host, dtoOf(), 'key-1');

    expect(retried.id).toBe(first.id);
    expect(await db.select().from(order)).toHaveLength(1);
  });

  it('snapshots a signed-out member as their anonymous profile', async () => {
    const host = await startCart(AMY);
    await addItems(host, [item('latte')]);
    await lock(host);
    await client.query(`delete from session where id = 'amy-session'`);

    const created = await submit(host);

    expect(created.items[0].participantAvatar).not.toBe('member');
    expect(created.items[0].participantNickname).not.toBe('Amy');
  });

  it('leaves an order without sharedCart and the cart untouched', async () => {
    const host = await startCart();
    await addItems(host, [item('latte')]);
    await lock(host);

    const created = await submit(
      host,
      dtoOf({ items: [item('cake', 2)], sharedCart: undefined }),
    );

    expect(created.items).toEqual([
      expect.objectContaining({
        menuItemId: 'cake',
        participantAvatar: null,
        participantNickname: null,
      }),
    ]);
    const [placed] = await db
      .select({ sharedCartId: order.sharedCartId })
      .from(order);
    expect(placed.sharedCartId).toBeNull();
    expect(await cartItems()).toHaveLength(1);
    expect(
      (await carts.findCurrent(SLUG, null, cookiesOf(host.issued))).cart
        .checkout,
    ).not.toBeNull();
    expect(await db.select({ id: orderItem.id }).from(orderItem)).toHaveLength(
      1,
    );
  });
});
