import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import type { OrderStatus, PaymentMethod } from '../db/schema/orders.js';
import type { CouponsService } from '../coupons/coupons.service.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { LOW_STOCK_REACHED_EVENT } from '../events/low-stock-reached.event.js';
import { ORDER_PAID_EVENT } from '../events/order-paid.event.js';
import { ORDER_STATUS_UPDATED_EVENT } from '../events/order-status-updated.event.js';
import type { InventoryTransactionsService } from '../inventory/inventory-transactions.service.js';
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import type { PointsService } from '../points/points.service.js';

import {
  findTransition,
  getAvailableTransitions,
  getRefundChannel,
  isRefundable,
  ORDER_TRANSITIONS,
} from './order-transitions.js';
import type { OrderFiringService } from './order-firing.service.js';
import type { OrderPricingService } from './order-pricing.service.js';
import type { OrderQrService } from './order-qr.service.js';
import { OrdersService } from './orders.service.js';
import type { PrepEstimateService } from './prep-estimate.service.js';

const available = (orderStatus: OrderStatus, paymentMethod: PaymentMethod) =>
  getAvailableTransitions({ orderStatus, paymentMethod }).map(
    ({ direction, toStatus }) => `${direction}:${toStatus}`,
  );

describe('訂單狀態轉換規則表', () => {
  it.each<[OrderStatus, PaymentMethod, string[]]>([
    [
      'OrderPaymentDue',
      'Cash',
      ['advance:OrderProcessing', 'cancel:OrderCancelled'],
    ],
    ['OrderPaymentDue', 'Credit', ['cancel:OrderCancelled']],
    [
      'OrderProcessing',
      'Cash',
      ['advance:OrderPickupAvailable', 'revert:OrderPaymentDue'],
    ],
    ['OrderProcessing', 'Credit', ['advance:OrderPickupAvailable']],
    [
      'OrderPickupAvailable',
      'Credit',
      ['advance:OrderDelivered', 'revert:OrderProcessing'],
    ],
    ['OrderDelivered', 'Credit', ['revert:OrderPickupAvailable']],
    ['OrderCancelled', 'Cash', []],
    ['OrderProblem', 'Credit', []],
    ['OrderReturned', 'Credit', []],
  ])('%s／%s 的店員可用操作', (status, method, expected) => {
    expect(available(status, method).sort()).toEqual(expected.sort());
  });

  it('同一觸發來源下，起訖狀態組合不重複', () => {
    const keys = ORDER_TRANSITIONS.flatMap((rule) =>
      rule.triggers.map(
        (trigger) => `${trigger}:${rule.fromStatus}->${rule.toStatus}`,
      ),
    );

    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each([
    ['OrderPaymentDue', ['OrderCancelled']],
    ['OrderDelivered', []],
  ] as const)(
    '預購券訂單在 %s 時，店員只能取消未付款的',
    (orderStatus, expected) => {
      expect(
        getAvailableTransitions({
          orderStatus,
          paymentMethod: 'Credit',
          prepaidPlanId: 'plan',
        }).map(({ toStatus }) => toStatus),
      ).toEqual(expected);
    },
  );

  it('預購券訂單不能走一般退款', () => {
    const paid = {
      orderStatus: 'OrderDelivered',
      paymentDate: new Date(),
    } as const;

    expect(isRefundable(paid)).toBe(true);
    expect(isRefundable({ ...paid, prepaidPlanId: 'plan' })).toBe(false);
  });

  it('店員不能把線上付款的訂單手動標為已付款', () => {
    const rule = findTransition('admin', 'OrderPaymentDue', 'OrderProcessing');

    expect(rule?.cashOnly).toBe(true);
  });

  it('店員不能把異常訂單手動補回製作中', () => {
    expect(
      findTransition('admin', 'OrderProblem', 'OrderProcessing'),
    ).toBeUndefined();
  });

  it('逾時只能取消未付款訂單', () => {
    const expiryRules = ORDER_TRANSITIONS.filter(({ triggers }) =>
      triggers.includes('expiry'),
    );

    expect(
      expiryRules.map(({ fromStatus, toStatus }) => [fromStatus, toStatus]),
    ).toEqual([['OrderPaymentDue', 'OrderCancelled']]);
  });

  it('付款成功會記錄付款', () => {
    const rule = findTransition(
      'payment',
      'OrderPaymentDue',
      'OrderProcessing',
    );

    expect(rule?.recordsPayment).toBe(true);
  });

  it('付款失敗轉異常時還券、還庫存', () => {
    const rule = findTransition('payment', 'OrderPaymentDue', 'OrderProblem');

    expect(rule).toMatchObject({
      restoresCoupon: true,
      restoresInventory: true,
    });
  });

  it('異常訂單後來付款成功，要重新扣庫存且限沒有用券的訂單', () => {
    const rule = findTransition('payment', 'OrderProblem', 'OrderProcessing');

    expect(rule?.consumesInventory).toBe(true);
    expect(rule?.recordsPayment).toBe(true);
    expect(rule?.where).toBeDefined();
  });

  it('現金退回待付款會清掉付款時間、開火時間與點數快照', () => {
    const rule = findTransition('admin', 'OrderProcessing', 'OrderPaymentDue');

    expect(rule?.extraSet?.()).toEqual({
      amountPerPoint: null,
      fireAt: null,
      firedAt: null,
      paymentDate: null,
      preparedItems: null,
    });
    expect(rule?.withdrawsPoints).toBe(true);
  });

  it('製作完成記下出餐時間，退回製作中清除，從已取餐退回保留原值', () => {
    expect(
      findTransition(
        'admin',
        'OrderProcessing',
        'OrderPickupAvailable',
      )?.extraSet?.(),
    ).toEqual({ readyAt: expect.any(Date) });
    expect(
      findTransition(
        'admin',
        'OrderPickupAvailable',
        'OrderProcessing',
      )?.extraSet?.(),
    ).toEqual({ preparedItems: null, readyAt: null });
    expect(
      findTransition('admin', 'OrderDelivered', 'OrderPickupAvailable')
        ?.extraSet,
    ).toBeUndefined();
  });

  it('只有製作完成會寫入出餐時間', () => {
    expect(
      ORDER_TRANSITIONS.filter(
        (rule) => rule.extraSet?.().readyAt instanceof Date,
      ).map(({ fromStatus, toStatus }) => [fromStatus, toStatus]),
    ).toEqual([['OrderProcessing', 'OrderPickupAvailable']]);
  });

  it('從待付款轉成終止狀態的規則都會收回點數，其他規則不會', () => {
    expect(
      ORDER_TRANSITIONS.filter(({ revokesPoints }) => revokesPoints).map(
        ({ fromStatus, toStatus }) => [fromStatus, toStatus],
      ),
    ).toEqual([
      ['OrderPaymentDue', 'OrderCancelled'],
      ['OrderPaymentDue', 'OrderProblem'],
    ]);
  });

  it('凡是會還券的規則也會還庫存', () => {
    for (const rule of ORDER_TRANSITIONS.filter(
      ({ restoresCoupon }) => restoresCoupon,
    ))
      expect(rule.restoresInventory).toBe(true);
  });

  it.each<[OrderStatus, Date | null, boolean]>([
    ['OrderProcessing', new Date(), true],
    ['OrderDelivered', new Date(), true],
    ['OrderPaymentDue', new Date(), false],
    ['OrderProcessing', null, false],
    ['OrderReturned', new Date(), false],
    ['OrderProblem', new Date(), false],
  ])('%s（付款時間 %s）可否退款：%s', (orderStatus, paymentDate, expected) => {
    expect(isRefundable({ orderStatus, paymentDate })).toBe(expected);
  });

  it.each<[PaymentMethod, string]>([
    ['Credit', 'ecpay'],
    ['ApplePay', 'ecpay'],
    ['Cash', 'manual'],
  ])('%s 的退款管道是 %s', (method, channel) => {
    expect(getRefundChannel(method)).toBe(channel);
  });
});

type OrderRow = {
  discountCode: string | null;
  id: string;
  items?: { id: string }[];
  orderStatus: OrderStatus;
  paymentDate?: Date | null;
  paymentMethod: PaymentMethod;
  sellerId: string;
  total?: string;
  tradeNo?: string | null;
};

const createService = ({
  current,
  found,
  updated,
}: {
  current?: OrderRow;
  found?: Partial<OrderRow> & { merchantTradeNo?: string };
  updated: OrderRow[];
}) => {
  const sets: unknown[] = [];

  const tx = {
    select: vi.fn(() => {
      const chain = {
        from: () => chain,
        innerJoin: () => ({
          innerJoin: () => ({
            leftJoin: () => ({ where: () => Promise.resolve([]) }),
          }),
          where: () =>
            Object.assign(Promise.resolve([{ currency: 'TWD' }]), {
              orderBy: () => ({ for: () => Promise.resolve([]) }),
            }),
        }),
        where: () =>
          Object.assign(Promise.resolve(current ? [current] : []), {
            for: () => Promise.resolve(current ? [current] : []),
          }),
      };
      return chain;
    }),
    update: vi.fn(() => ({
      set: (values: unknown) => {
        sets.push(values);
        return { where: () => ({ returning: () => Promise.resolve(updated) }) };
      },
    })),
  };

  const db = {
    query: {
      order: {
        findFirst: vi.fn().mockResolvedValue(found),
        findMany: vi.fn().mockResolvedValue(current ? [current] : []),
      },
      organization: {
        findFirst: vi.fn().mockResolvedValue({ id: 'org' }),
      },
    },
    select: tx.select,
    transaction: vi.fn((callback: (t: typeof tx) => unknown) => callback(tx)),
  };

  const couponsService = {
    restore: vi.fn(),
    revokeUnearnedSpendCoupons: vi.fn(),
  };
  const inventory = { consume: vi.fn(), restoreAll: vi.fn() };
  const menuStock = {
    refresh: vi.fn(),
    resetDailyLimits: vi.fn().mockResolvedValue(undefined),
  };
  const points = {
    earnForOrder: vi.fn(),
    revokeForCancelledOrder: vi.fn(),
    withdrawUnusedEarn: vi.fn(),
  };
  const eventEmitter = new EventEmitter2();
  const emit = vi.spyOn(eventEmitter, 'emit');
  const firing = {
    schedule: vi.fn((_tx: unknown, rows: OrderRow[]) => Promise.resolve(rows)),
  };

  return {
    couponsService,
    db,
    emit,
    firing,
    inventory,
    menuStock,
    points,
    service: new OrdersService(
      db as unknown as DrizzleDB,
      couponsService as unknown as CouponsService,
      inventory as unknown as InventoryTransactionsService,
      {} as OrderPricingService,
      {} as OrderQrService,
      eventEmitter,
      menuStock as unknown as MenuStockService,
      {} as PrepEstimateService,
      points as unknown as PointsService,
      firing as unknown as OrderFiringService,
    ),
    sets,
  };
};

const unpaid: OrderRow = {
  discountCode: 'SAVE10',
  id: 'o1',
  orderStatus: 'OrderPaymentDue',
  paymentMethod: 'Cash',
  sellerId: 'org',
};

const emittedEvents = (emit: { mock: { calls: unknown[][] } }) =>
  emit.mock.calls.map(([event]) => event);

describe('OrdersService.applyTransitions', () => {
  it('取消未付款訂單會還券、還庫存、收回殘留的點數並通知，不算付款', async () => {
    const { couponsService, emit, inventory, points, service } = createService({
      current: unpaid,
      updated: [{ ...unpaid, orderStatus: 'OrderCancelled' }],
    });

    await service.applyTransitions('slug', ['o1'], 'OrderCancelled');

    expect(couponsService.restore).toHaveBeenCalledWith(expect.anything(), {
      code: 'SAVE10',
      orderId: 'o1',
    });
    expect(inventory.restoreAll).toHaveBeenCalledWith('o1', expect.anything());
    expect(points.revokeForCancelledOrder).toHaveBeenCalledWith(
      expect.anything(),
      'o1',
    );
    expect(emittedEvents(emit)).toEqual([ORDER_STATUS_UPDATED_EVENT]);
  });

  it('帶取消原因時，狀態事件一併帶出原因', async () => {
    const { emit, service } = createService({
      current: unpaid,
      updated: [{ ...unpaid, orderStatus: 'OrderCancelled' }],
    });

    await service.applyTransitions(
      'slug',
      ['o1'],
      'OrderCancelled',
      'storeClosed',
    );

    expect(emit).toHaveBeenCalledWith(
      ORDER_STATUS_UPDATED_EVENT,
      expect.objectContaining({ cancelReason: 'storeClosed' }),
    );
  });

  it('製作中推進到可取餐時，狀態事件帶出推進方向', async () => {
    const processing = { ...unpaid, orderStatus: 'OrderProcessing' as const };
    const { emit, service } = createService({
      current: processing,
      updated: [{ ...processing, orderStatus: 'OrderPickupAvailable' }],
    });

    await service.applyTransitions('slug', ['o1'], 'OrderPickupAvailable');

    expect(emit).toHaveBeenCalledWith(ORDER_STATUS_UPDATED_EVENT, {
      orderId: 'o1',
      orderStatus: 'OrderPickupAvailable',
      organizationId: 'org',
      direction: 'advance',
    });
  });

  it('現金收款會送出已付款事件、在同一交易入點並排定開火', async () => {
    const { emit, firing, points, sets, service } = createService({
      current: unpaid,
      updated: [{ ...unpaid, orderStatus: 'OrderProcessing' }],
    });

    await service.applyTransitions('slug', ['o1'], 'OrderProcessing');

    expect(sets[0]).toMatchObject({ orderStatus: 'OrderProcessing' });
    expect(sets[0]).toHaveProperty('paymentDate');
    expect(emittedEvents(emit)).toEqual([
      ORDER_STATUS_UPDATED_EVENT,
      ORDER_PAID_EVENT,
    ]);
    expect(points.earnForOrder).toHaveBeenCalledWith(expect.anything(), 'o1');
    expect(firing.schedule).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({ id: 'o1' }),
    ]);
  });

  it('退回待付款會撤下還沒用到的點數', async () => {
    const processing: OrderRow = {
      ...unpaid,
      items: [{ id: 'i1' }],
      orderStatus: 'OrderProcessing',
    };
    const { couponsService, firing, points, service } = createService({
      current: processing,
      updated: [{ ...processing, orderStatus: 'OrderPaymentDue' }],
    });

    await service.applyTransitions('slug', ['o1'], 'OrderPaymentDue');

    expect(firing.schedule).not.toHaveBeenCalled();
    expect(points.withdrawUnusedEarn).toHaveBeenCalledWith(
      expect.anything(),
      'o1',
    );
    expect(couponsService.revokeUnearnedSpendCoupons).toHaveBeenCalledWith(
      expect.anything(),
      'o1',
    );
    expect(points.earnForOrder).not.toHaveBeenCalled();
  });

  it('店員標為可取餐時寫入出餐時間', async () => {
    const processing: OrderRow = {
      ...unpaid,
      orderStatus: 'OrderProcessing',
      paymentMethod: 'Credit',
    };
    const { sets, service } = createService({
      current: processing,
      updated: [{ ...processing, orderStatus: 'OrderPickupAvailable' }],
    });

    await service.applyTransitions('slug', ['o1'], 'OrderPickupAvailable');

    expect(sets).toEqual([
      { firedAt: expect.any(Date) },
      { orderStatus: 'OrderPickupAvailable', readyAt: expect.any(Date) },
    ]);
  });

  it('線上付款的待付款訂單不能手動推進', async () => {
    const { emit, sets, service } = createService({
      current: { ...unpaid, paymentMethod: 'Credit' },
      updated: [],
    });

    await expect(
      service.applyTransitions('slug', ['o1'], 'OrderProcessing'),
    ).rejects.toThrow(BadRequestException);
    expect(sets).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });

  it('狀態被別人先改掉時整批失敗、不送通知', async () => {
    const { emit, service } = createService({ current: unpaid, updated: [] });

    await expect(
      service.applyTransitions('slug', ['o1'], 'OrderCancelled'),
    ).rejects.toThrow('statusChanged');
    expect(emit).not.toHaveBeenCalled();
  });
});

const paymentBody = (overrides: Record<string, string> = {}) => ({
  MerchantTradeNo: 'mtn1',
  PaymentDate: '2026/10/22 12:00:00',
  RtnCode: '1',
  RtnMsg: 'paid',
  TradeAmt: '155',
  TradeNo: 'tn1',
  ...overrides,
});

describe('OrdersService.recordPaymentResult', () => {
  const pending: OrderRow = {
    discountCode: null,
    id: 'o1',
    orderStatus: 'OrderPaymentDue',
    paymentMethod: 'Credit',
    sellerId: 'org',
  };

  it('模擬付款通知直接忽略', async () => {
    const { service, sets } = createService({ current: pending, updated: [] });

    await expect(
      service.recordPaymentResult(paymentBody({ SimulatePaid: '1' })),
    ).resolves.toBe('ignored');
    expect(sets).toEqual([]);
  });

  it('綠界回報待確認的代碼不改狀態', async () => {
    const { service, sets } = createService({ current: pending, updated: [] });

    await expect(
      service.recordPaymentResult(paymentBody({ RtnCode: '10300066' })),
    ).resolves.toBe('ignored');
    expect(sets).toEqual([]);
  });

  it('付款成功轉製作中、送出已付款事件、在同一交易入點並排定開火', async () => {
    const { emit, firing, points, service, sets } = createService({
      current: pending,
      updated: [{ ...pending, orderStatus: 'OrderProcessing' }],
    });

    await expect(service.recordPaymentResult(paymentBody())).resolves.toBe(
      'handled',
    );
    expect(sets[1]).toMatchObject({
      merchantTradeNo: 'mtn1',
      orderStatus: 'OrderProcessing',
      tradeNo: 'tn1',
    });
    expect(emittedEvents(emit)).toContain(ORDER_PAID_EVENT);
    expect(points.earnForOrder).toHaveBeenCalledWith(expect.anything(), 'o1');
    expect(firing.schedule).toHaveBeenCalledOnce();
  });

  it('付款成功時把綠界回報的交易、金額與交易服務金額記在這次付款嘗試上', async () => {
    const { service, sets } = createService({
      current: pending,
      updated: [{ ...pending, orderStatus: 'OrderProcessing' }],
    });

    await service.recordPaymentResult(
      paymentBody({ PaymentTypeChargeFee: '4.65', gwsr: '12345' }),
    );

    expect(sets[0]).toEqual({
      authorizationNo: '12345',
      chargeFee: '4.65',
      paidAmount: '155',
      paidAt: new Date('2026-10-22T12:00:00+08:00'),
      tradeNo: 'tn1',
      updatedAt: expect.any(Date),
    });
    expect(sets[1]).toMatchObject({ orderStatus: 'OrderProcessing' });
  });

  it('付款失敗時不記付款資訊', async () => {
    const { service, sets } = createService({
      current: pending,
      updated: [{ ...pending, orderStatus: 'OrderProblem' }],
    });

    await service.recordPaymentResult(
      paymentBody({ PaymentTypeChargeFee: '4.65', RtnCode: '10100058' }),
    );

    expect(sets).not.toContainEqual(
      expect.objectContaining({ paidAmount: expect.anything() }),
    );
    expect(sets).not.toContainEqual(
      expect.objectContaining({ chargeFee: expect.anything() }),
    );
  });

  it('金額格式不對時不記該欄', async () => {
    const { service, sets } = createService({
      current: pending,
      updated: [{ ...pending, orderStatus: 'OrderProcessing' }],
    });

    await service.recordPaymentResult(
      paymentBody({ PaymentTypeChargeFee: 'abc', TradeAmt: '1e3' }),
    );

    expect(sets[0]).toMatchObject({
      chargeFee: undefined,
      paidAmount: undefined,
    });
  });

  it('付款失敗轉異常並還券、還庫存、收回殘留的點數，不入點', async () => {
    const { inventory, points, service } = createService({
      current: pending,
      updated: [
        { ...pending, discountCode: 'SAVE10', orderStatus: 'OrderProblem' },
      ],
    });

    await expect(
      service.recordPaymentResult(paymentBody({ RtnCode: '10100058' })),
    ).resolves.toBe('handled');
    expect(inventory.restoreAll).toHaveBeenCalledWith('o1', expect.anything());
    expect(points.revokeForCancelledOrder).toHaveBeenCalledWith(
      expect.anything(),
      'o1',
    );
    expect(points.earnForOrder).not.toHaveBeenCalled();
  });

  it('付款失敗只記下綠界交易編號，不寫入付款憑據', async () => {
    const { service, sets } = createService({
      current: pending,
      updated: [{ ...pending, orderStatus: 'OrderProblem' }],
    });

    await service.recordPaymentResult(
      paymentBody({ RtnCode: '10100058', card4no: '4242', gwsr: '123' }),
    );

    expect(sets[0]).toMatchObject({ failedAt: expect.any(Date) });
    expect(sets[1]).toMatchObject({
      merchantTradeNo: 'mtn1',
      orderStatus: 'OrderProblem',
      tradeNo: 'tn1',
    });
    expect(sets[1]).not.toHaveProperty('paymentDate');
    expect(sets[1]).not.toHaveProperty('authorizationNo');
    expect(sets[1]).not.toHaveProperty('paymentMethodId');
  });

  it('異常訂單補付款重新扣庫存，跌破門檻的食材在交易後推播', async () => {
    const problem: OrderRow = { ...pending, orderStatus: 'OrderProblem' };
    const { emit, inventory, service, sets } = createService({
      current: problem,
      updated: [{ ...problem, orderStatus: 'OrderProcessing' }],
    });
    const ingredients = [{ id: 'i1', name: { 'zh-TW': '牛奶' } }];
    inventory.consume.mockResolvedValue({
      lowStock: ingredients,
      offerStockChanged: false,
    });

    await expect(
      service.recordPaymentResult(
        paymentBody({ card4no: '4242', gwsr: '123' }),
      ),
    ).resolves.toBe('handled');
    expect(sets[1]).toMatchObject({
      authorizationNo: '123',
      orderStatus: 'OrderProcessing',
      paymentDate: expect.any(Date),
      paymentMethodId: '4242',
    });
    expect(inventory.consume).toHaveBeenCalledWith('o1', expect.anything(), {
      enforceStock: false,
    });
    expect(emit).toHaveBeenCalledWith(LOW_STOCK_REACHED_EVENT, {
      ingredients,
      organizationId: 'org',
    });
  });

  it('付款成功時先在交易外補做該門市的每日限量恢復', async () => {
    const problem: OrderRow = { ...pending, orderStatus: 'OrderProblem' };
    const { db, inventory, menuStock, service } = createService({
      current: problem,
      updated: [{ ...problem, orderStatus: 'OrderProcessing' }],
    });
    inventory.consume.mockResolvedValue({
      lowStock: [],
      offerStockChanged: false,
    });

    await service.recordPaymentResult(paymentBody());

    expect(menuStock.resetDailyLimits).toHaveBeenCalledWith('org');
    expect(menuStock.resetDailyLimits.mock.invocationCallOrder[0]).toBeLessThan(
      db.transaction.mock.invocationCallOrder[0],
    );
  });

  it('每日限量恢復失敗時仍記錄付款結果', async () => {
    const problem: OrderRow = { ...pending, orderStatus: 'OrderProblem' };
    const { db, inventory, menuStock, service } = createService({
      current: problem,
      updated: [{ ...problem, orderStatus: 'OrderProcessing' }],
    });
    inventory.consume.mockResolvedValue({
      lowStock: [],
      offerStockChanged: false,
    });
    menuStock.resetDailyLimits.mockRejectedValue(new Error('lock timeout'));

    await service.recordPaymentResult(paymentBody());

    expect(db.transaction).toHaveBeenCalled();
  });

  it('付款失敗時不補做每日限量恢復', async () => {
    const { menuStock, service } = createService({
      current: pending,
      updated: [{ ...pending, orderStatus: 'OrderProblem' }],
    });

    await service.recordPaymentResult(paymentBody({ RtnCode: '10100058' }));

    expect(menuStock.resetDailyLimits).not.toHaveBeenCalled();
  });

  it('重新扣庫存沒有跌破門檻時不推播', async () => {
    const problem: OrderRow = { ...pending, orderStatus: 'OrderProblem' };
    const { emit, inventory, service } = createService({
      current: problem,
      updated: [{ ...problem, orderStatus: 'OrderProcessing' }],
    });
    inventory.consume.mockResolvedValue({
      lowStock: [],
      offerStockChanged: false,
    });

    await service.recordPaymentResult(paymentBody());

    expect(emittedEvents(emit)).not.toContain(LOW_STOCK_REACHED_EVENT);
  });

  it('金額不符時不認列，標記待退回', async () => {
    const { emit, service, sets } = createService({
      current: { ...pending, paymentDate: null, total: '200' },
      updated: [],
    });

    await expect(service.recordPaymentResult(paymentBody())).resolves.toBe(
      'refundPending',
    );
    expect(sets).toContainEqual(
      expect.objectContaining({ refundReason: 'amountMismatch' }),
    );
    expect(emit).not.toHaveBeenCalled();
  });

  it('付款失敗的通知不標記待退回', async () => {
    const { service, sets } = createService({
      current: { ...pending, orderStatus: 'OrderCancelled', total: '155' },
      found: { orderStatus: 'OrderCancelled', total: '155' },
      updated: [],
    });

    await expect(
      service.recordPaymentResult(paymentBody({ RtnCode: '10100058' })),
    ).resolves.toBe('unmatched');
    expect(sets).not.toContainEqual(
      expect.objectContaining({ refundStatus: expect.anything() }),
    );
  });

  it('同一筆付款重送視為已處理，不標記待退回', async () => {
    const recognized: OrderRow = {
      ...pending,
      orderStatus: 'OrderProcessing',
      paymentDate: new Date(),
      total: '155',
      tradeNo: 'tn1',
    };
    const { service, sets } = createService({
      current: recognized,
      found: recognized,
      updated: [],
    });

    await expect(service.recordPaymentResult(paymentBody())).resolves.toBe(
      'handled',
    );
    expect(sets).not.toContainEqual(
      expect.objectContaining({ refundStatus: expect.anything() }),
    );
  });

  it('已付款的訂單又收到另一筆付款，標記待退回', async () => {
    const { service, sets } = createService({
      current: {
        ...pending,
        orderStatus: 'OrderProcessing',
        paymentDate: new Date(),
        total: '155',
        tradeNo: 'tn-old',
      },
      updated: [],
    });

    await expect(service.recordPaymentResult(paymentBody())).resolves.toBe(
      'refundPending',
    );
    expect(sets).toContainEqual(
      expect.objectContaining({ refundReason: 'duplicate' }),
    );
  });

  it('找不到對應訂單', async () => {
    const { service } = createService({ updated: [] });

    await expect(service.recordPaymentResult(paymentBody())).resolves.toBe(
      'unmatched',
    );
  });
});
