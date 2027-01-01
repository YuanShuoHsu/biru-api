import { createHash } from 'crypto';

import { BadRequestException, ConflictException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { I18nContext } from 'nestjs-i18n';

import type { SpecialOpeningHours } from '../common/utils/opening-hours.js';
import type { CashDeviceStatus } from '../db/schema/cash-devices.js';
import { invoice } from '../db/schema/invoices.js';
import { order, orderItem } from '../db/schema/orders.js';
import type { CouponsService } from '../coupons/coupons.service.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { findPaymentResolution } from '../ecpay/utils/find-payment-resolution.js';
import { LOW_STOCK_REACHED_EVENT } from '../events/low-stock-reached.event.js';
import {
  InsufficientStockError,
  type InventoryTransactionsService,
} from '../inventory/inventory-transactions.service.js';
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import type { PointsService } from '../points/points.service.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import type { CreateOrderDto } from './dto/create-order.dto.js';
import { issueOrderQrSession } from './order-qr-token.js';
import type { OrderQrService } from './order-qr.service.js';
import type { OrderPricingService } from './order-pricing.service.js';
import { OrdersService, toOrderViewer } from './orders.service.js';
import { pointsSnapshotOf } from './points-snapshot.js';
import type { PrepEstimateService } from './prep-estimate.service.js';

vi.mock('../ecpay/utils/find-payment-resolution.js', () => ({
  findPaymentResolution: vi.fn(() => Promise.resolve({ source: 'brand' })),
}));

vi.mock('./staff-discount.js', () => ({
  staffDiscountOf: () => Promise.resolve(null),
}));

const ORG_ID = 'org';
const QR_SECRET = 'qr-secret';

const resolvedItems = [
  {
    id: 'i1',
    leadTimeMinutes: 0,
    menuItemId: 'm1',
    promotions: [],
    orderQuantity: 2,
    unitPrice: '60.00',
  },
  {
    id: 'i2',
    leadTimeMinutes: 0,
    menuItemId: 'm2',
    promotions: [],
    orderQuantity: 1,
    unitPrice: '35.50',
  },
];

const dtoOf = (overrides: Partial<CreateOrderDto> = {}) =>
  ({
    customer: { name: '王小明', telephone: '+886912345678' },
    invoice: { type: 'B2C' },
    items: [],
    mode: 'counter',
    payment: 'Credit',
    ...overrides,
  }) as CreateOrderDto;

const baseDto = dtoOf();

const sessionOf = (
  mode: 'counter' | 'dineIn' | 'driveThru',
  tableNumber: number | null = null,
  organizationId = ORG_ID,
  qrSecret = QR_SECRET,
) => issueOrderQrSession(organizationId, qrSecret, mode, tableNumber).value;

const tabletOf = (overrides: Partial<PairedTablet> = {}): PairedTablet => ({
  id: 'tablet',
  name: '櫃檯左',
  purpose: 'order',
  organizationId: ORG_ID,
  organizationSlug: 'slug',
  organizationName: 'Biru',
  ...overrides,
});

const fingerprintOf = (dto: CreateOrderDto) =>
  createHash('sha256').update(JSON.stringify(dto)).digest('hex');

const selectChain = (rows: unknown[]) => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () =>
      Object.assign(Promise.resolve(rows), {
        for: () => Promise.resolve([]),
        groupBy: () => Promise.resolve(rows),
        orderBy: () => Promise.resolve(rows),
      }),
  };
  return chain;
};

const createService = ({
  applied = null,
  cashDeviceStatuses = ['active'],
  closedAt = null,
  comingSoon = false,
  currency = 'TWD',
  consumeError,
  driveThruEnabled = true,
  lowStock = [],
  offerStockChanged = false,
  openingHours = null,
  qrSecret = QR_SECRET,
  queuedPrepMinutes = 0,
  replayed,
  specialHours = [],
  txDuplicate,
}: {
  applied?: {
    coupon: { code: string; id: string };
    discount: number;
    itemDiscounts: number[];
  } | null;
  cashDeviceStatuses?: CashDeviceStatus[];
  closedAt?: Date | null;
  comingSoon?: boolean;
  currency?: string;
  consumeError?: Error;
  driveThruEnabled?: boolean;
  lowStock?: { id: string; name: Record<string, string> }[];
  offerStockChanged?: boolean;
  openingHours?: string | null;
  qrSecret?: string;
  queuedPrepMinutes?: number;
  replayed?: { id: string; idempotencyFingerprint: string | null };
  specialHours?: SpecialOpeningHours[];
  txDuplicate?: { id: string; orderStatus: string };
} = {}) => {
  const inserted = new Map<unknown, unknown>();

  const tx = {
    insert: vi.fn((table: unknown) => ({
      values: (values: unknown) => {
        inserted.set(table, values);
        return {
          returning: () =>
            Promise.resolve(
              Array.isArray(values) ? values : [values as object],
            ),
        };
      },
    })),
    execute: vi.fn(),
    query: { order: { findFirst: vi.fn().mockResolvedValue(txDuplicate) } },
    select: vi.fn((fields: object) =>
      selectChain('heldOfferStock' in fields ? [] : [{ value: 4 }]),
    ),
  };

  const db = {
    query: {
      cashDevice: {
        findMany: vi.fn().mockResolvedValue(
          cashDeviceStatuses.map((status) => ({
            organizationId: ORG_ID,
            status,
          })),
        ),
      },
      order: {
        findFirst: vi.fn(({ columns }: { columns: object }) =>
          Promise.resolve(
            'idempotencyFingerprint' in columns
              ? replayed
              : {
                  id: 'receipt',
                  invoices: [],
                  items: [],
                  paymentMethod: 'Cash',
                },
          ),
        ),
      },
      diningTable: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ tableNumber: 7 }, { tableNumber: 12 }]),
      },
      organization: {
        findFirst: vi.fn().mockResolvedValue({
          closedAt,
          comingSoon,
          currency,
          driveThruEnabled,
          id: ORG_ID,
          openingHours,
        }),
      },
      organizationSpecialHours: {
        findMany: vi.fn().mockResolvedValue(specialHours),
      },
    },
    select: vi.fn(() => selectChain([{ name: { 'zh-TW': '蛋糕' } }])),
    transaction: vi.fn((callback: (t: typeof tx) => unknown) => callback(tx)),
  };

  const consume = consumeError
    ? vi.fn().mockRejectedValue(consumeError)
    : vi.fn().mockResolvedValue({ lowStock, offerStockChanged });
  const menuStock = { refresh: vi.fn(), resetDailyLimits: vi.fn() };

  const couponsService = {
    getApplicableCoupon: vi
      .fn()
      .mockResolvedValue(applied && { ...applied, userCouponId: null }),
    redeem: vi.fn(),
  };
  const orderPricingService = {
    assertMemberEligibleQuantities: vi.fn(),
    quoteOrderItems: vi.fn(),
    resolveOrderItems: vi.fn().mockResolvedValue(resolvedItems),
  };
  const eventEmitter = new EventEmitter2();
  const emit = vi.spyOn(eventEmitter, 'emit');
  const pointsService = {
    estimatePoints: vi.fn().mockReturnValue(155),
    expectedPoints: vi.fn().mockResolvedValue(new Map([['receipt', 12]])),
  };

  return {
    couponsService,
    db,
    emit,
    inserted,
    orderPricingService,
    pointsService,
    service: new OrdersService(
      db as unknown as DrizzleDB,
      couponsService as unknown as CouponsService,
      { consume } as unknown as InventoryTransactionsService,
      orderPricingService as unknown as OrderPricingService,
      {
        secretOf: vi.fn().mockResolvedValue(qrSecret),
      } as unknown as OrderQrService,
      eventEmitter,
      menuStock as unknown as MenuStockService,
      {
        prepMinutesWith: (_: unknown, ownPrepMinutes: number) =>
          Promise.resolve(queuedPrepMinutes + ownPrepMinutes),
      } as unknown as PrepEstimateService,
      pointsService as unknown as PointsService,
      {} as never,
    ),
    consume,
    menuStock,
    tx,
  };
};

beforeEach(() => {
  vi.spyOn(I18nContext, 'current').mockReturnValue({
    t: (key: string, options?: { args?: { name?: string } }) =>
      options?.args?.name ? `${key}:${options.args.name}` : key,
  } as unknown as I18nContext);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('OrdersService.createOrder', () => {
  beforeAll(() => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  describe('簽章與付款方式', () => {
    it('自取不能付現金', async () => {
      const { db, service } = createService();

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ mode: 'pickup', payment: 'Cash' }),
          null,
          'zh-TW',
          null,
        ),
      ).rejects.toThrow('cashUnavailableForMode');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('門市的現金機台都停用時不能付現金', async () => {
      const { db, service } = createService({
        cashDeviceStatuses: ['inactive'],
      });

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ payment: 'Cash' }),
          null,
          'zh-TW',
          null,
          sessionOf('counter'),
        ),
      ).rejects.toThrow('cashUnavailableForStore');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it.each([
      ['staff', []],
      ['cashDevice', ['active']],
    ] as const)('可以付現金，由 %s 收', async (cashCollector, statuses) => {
      const { service } = createService({ cashDeviceStatuses: [...statuses] });

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ payment: 'Cash' }),
          null,
          'zh-TW',
          null,
          sessionOf('counter'),
        ),
      ).resolves.toMatchObject({ cashCollector, id: 'receipt' });
    });

    it('付現的訂單送出後機台才停用，重送仍回原本的訂單', async () => {
      const dto = dtoOf({ payment: 'Cash' });
      const { service } = createService({
        cashDeviceStatuses: ['inactive'],
        replayed: {
          id: 'receipt',
          idempotencyFingerprint: fingerprintOf(dto),
        },
      });

      await expect(
        service.createOrder(
          'slug',
          dto,
          null,
          'zh-TW',
          'key',
          sessionOf('counter'),
        ),
      ).resolves.toMatchObject({ id: 'receipt' });
    });

    it.each([undefined, '+886223456789'])(
      '走站內付的付款方式沒有合格的信箱或手機時不建單（%s）',
      async (telephone) => {
        const { db, service } = createService();

        await expect(
          service.createOrder(
            'slug',
            dtoOf({ customer: { name: '王小明', telephone } }),
            null,
            'zh-TW',
            null,
          ),
        ).rejects.toMatchObject({
          response: { code: 'paymentContactRequired' },
        });
        expect(db.query.organization.findFirst).not.toHaveBeenCalled();
      },
    );

    it.each([undefined, '', '無'])(
      '付現也要留電子郵件或電話，否則綠界開不出發票（電話：%s）',
      async (telephone) => {
        const { db, service } = createService();

        await expect(
          service.createOrder(
            'slug',
            dtoOf({
              customer: { name: '王小明', telephone },
              payment: 'Cash',
            }),
            null,
            'zh-TW',
            null,
          ),
        ).rejects.toMatchObject({ response: { code: 'contactRequired' } });
        expect(db.query.organization.findFirst).not.toHaveBeenCalled();
      },
    );

    it.each(['ApplePay', 'Credit'] as const)(
      '店內平板送出 %s 會被擋',
      async (payment) => {
        const { db, service } = createService();

        await expect(
          service.createOrder(
            'slug',
            dtoOf({ payment }),
            null,
            'zh-TW',
            null,
            undefined,
            undefined,
            tabletOf(),
          ),
        ).rejects.toThrow('cardUnavailableOnTablet');
        expect(db.transaction).not.toHaveBeenCalled();
      },
    );

    it('門市不能線上付款時擋下線上付款，現金照常', async () => {
      vi.mocked(findPaymentResolution).mockResolvedValueOnce({
        source: null,
        reason: 'unclassified',
      });
      const { db, service } = createService();

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ payment: 'TWQR' }),
          null,
          'zh-TW',
          null,
          undefined,
          undefined,
          tabletOf(),
        ),
      ).rejects.toThrow('onlinePaymentUnavailableForStore');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('店內平板不必掃店內 QR code 就能送出掃碼付款，並記下是哪台平板', async () => {
      const { inserted, service } = createService();

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ payment: 'TWQR' }),
          null,
          'zh-TW',
          null,
          undefined,
          undefined,
          tabletOf(),
        ),
      ).resolves.toMatchObject({ id: 'receipt' });
      expect(inserted.get(order)).toMatchObject({
        mode: 'counter',
        tabletDeviceId: 'tablet',
      });
    });

    it('店內平板內用選桌號就能下單', async () => {
      const { inserted, service } = createService();

      await service.createOrder(
        'slug',
        dtoOf({ mode: 'dineIn', payment: 'Cash', tableNumber: 7 }),
        null,
        'zh-TW',
        null,
        undefined,
        undefined,
        tabletOf(),
      );

      expect(inserted.get(order)).toMatchObject({
        tableNumber: 7,
        tabletDeviceId: 'tablet',
      });
    });

    it.each([
      ['別店的平板', 'counter', undefined, { organizationId: 'other-org' }],
      ['候位取號機', 'counter', undefined, { purpose: 'waitlist' }],
      ['貓速通', 'driveThru', undefined, {}, 'modeUnavailableOnTablet'],
      ['自取', 'pickup', undefined, {}, 'modeUnavailableOnTablet'],
      ['沒選桌號', 'dineIn', undefined, {}, 'tableNumberOutOfRange'],
      ['不存在的桌號', 'dineIn', 13, {}, 'tableNumberOutOfRange'],
    ] as const)(
      '平板送單：%s會被擋',
      async (
        _,
        mode,
        tableNumber,
        tablet,
        code: string = 'tabletPurposeNotAllowed',
      ) => {
        const { db, service } = createService();

        await expect(
          service.createOrder(
            'slug',
            dtoOf({ mode, payment: 'TWQR', tableNumber }),
            null,
            'zh-TW',
            null,
            mode === 'counter' ? sessionOf('counter') : undefined,
            undefined,
            tabletOf(tablet),
          ),
        ).rejects.toMatchObject({ response: { code } });
        expect(db.transaction).not.toHaveBeenCalled();
      },
    );

    it('非自取帶 pickupTime 會被擋', async () => {
      const { service } = createService();

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ pickupTime: '2026-10-22T12:00:00+08:00' }),
          null,
          'zh-TW',
          null,
        ),
      ).rejects.toThrow('pickupTimeUnavailableForMode');
    });

    it.each([
      ['沒掃過桌上 QR code', () => undefined],
      ['掃的是別桌', () => sessionOf('dineIn', 8)],
      ['掃的是別店', () => sessionOf('dineIn', 7, 'other-org')],
      [
        '掃碼後門市換過 QR secret',
        () => sessionOf('dineIn', 7, ORG_ID, 'old-secret'),
      ],
      ['掃的是櫃台 QR code', () => sessionOf('counter')],
    ])('內用%s會被擋', async (_, qrSessionOf) => {
      const { db, service } = createService();

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ mode: 'dineIn', tableNumber: 7 }),
          null,
          'zh-TW',
          null,
          qrSessionOf(),
        ),
      ).rejects.toThrow('common.orders.invalidTable');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('內用掃碼的 session 過期會被擋', async () => {
      const { service } = createService();
      const qrSession = sessionOf('dineIn', 7);
      vi.useFakeTimers({ now: Date.now() + 3 * 60 * 60 * 1000 });

      try {
        await expect(
          service.createOrder(
            'slug',
            dtoOf({ mode: 'dineIn', tableNumber: 7 }),
            null,
            'zh-TW',
            null,
            qrSession,
          ),
        ).rejects.toThrow('common.orders.invalidTable');
      } finally {
        vi.useRealTimers();
      }
    });

    it('店家把桌數調小後，原本掃過的桌號會被擋', async () => {
      const { db, service } = createService();

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ mode: 'dineIn', partySize: 2, tableNumber: 13 }),
          null,
          'zh-TW',
          null,
          sessionOf('dineIn', 13),
        ),
      ).rejects.toThrow('common.orders.invalidTable');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('內用掃過該桌 QR code 可以下單', async () => {
      const { inserted, service } = createService();

      await service.createOrder(
        'slug',
        dtoOf({ mode: 'dineIn', partySize: 2, tableNumber: 7 }),
        null,
        'zh-TW',
        null,
        sessionOf('dineIn', 7),
      );

      expect(inserted.get(order)).toMatchObject({ tableNumber: 7 });
    });

    it('訂單記下顧客下單時的語系', async () => {
      const { inserted, service } = createService();

      await service.createOrder(
        'slug',
        dtoOf({ mode: 'dineIn', partySize: 2, tableNumber: 7 }),
        null,
        'ja',
        null,
        sessionOf('dineIn', 7),
      );

      expect(inserted.get(order)).toMatchObject({ locale: 'ja' });
    });

    it.each<
      [
        'counter' | 'driveThru',
        'Cash' | 'Credit',
        string,
        Parameters<typeof sessionOf> | null,
      ]
    >([
      ['counter', 'Cash', '沒掃過店內 QR code', null],
      ['counter', 'Credit', '沒掃過店內 QR code', null],
      ['counter', 'Cash', '掃的是貓速通', ['driveThru']],
      ['counter', 'Credit', '掃的是別店', ['counter', null, 'other-org']],
      ['driveThru', 'Credit', '沒掃過店內 QR code', null],
      ['driveThru', 'Credit', '掃的是櫃台', ['counter']],
    ])('%s 付 %s %s會被擋', async (mode, payment, _, scanned) => {
      const { db, service } = createService();

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ mode, payment }),
          null,
          'zh-TW',
          null,
          scanned ? sessionOf(...scanned) : undefined,
        ),
      ).rejects.toThrow('common.orders.inStoreQrCodeRequired');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it.each([
      ['counter', 'Cash'],
      ['counter', 'Credit'],
      ['driveThru', 'Credit'],
    ] as const)('%s 付 %s 掃過店內 QR code 可以下單', async (mode, payment) => {
      const { inserted, service } = createService();

      await service.createOrder(
        'slug',
        dtoOf({ mode, payment }),
        null,
        'zh-TW',
        null,
        sessionOf(mode),
      );

      expect(inserted.get(order)).toMatchObject({
        mode,
        paymentMethod: payment,
      });
    });

    it('沒有貓速通的門市不接受貓速通訂單，其他點餐方式不受影響', async () => {
      const { db, inserted, service } = createService({
        driveThruEnabled: false,
      });
      const create = (mode: 'counter' | 'driveThru') =>
        service.createOrder(
          'slug',
          dtoOf({ mode, payment: 'Credit' }),
          null,
          'zh-TW',
          null,
          sessionOf(mode),
        );

      await expect(create('driveThru')).rejects.toThrow(
        'common.orders.driveThruUnavailable',
      );
      expect(db.transaction).not.toHaveBeenCalled();

      await create('counter');
      expect(inserted.get(order)).toMatchObject({ mode: 'counter' });
    });
  });

  describe('自取取餐時間', () => {
    const NOW = new Date('2026-10-28T10:00:00+08:00');
    const pickupAt = (minutes: number) =>
      new Date(NOW.getTime() + minutes * 60 * 1000).toISOString();
    const pickupDto = (minutes: number) =>
      dtoOf({ mode: 'pickup', pickupTime: pickupAt(minutes) });

    beforeEach(() => {
      vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('品項備餐時間比門市長時，太早的取餐時間會被擋', async () => {
      const { db, orderPricingService, service } = createService();
      orderPricingService.resolveOrderItems.mockResolvedValue([
        resolvedItems[0],
        { ...resolvedItems[1], leadTimeMinutes: 40 },
      ]);

      await expect(
        service.createOrder('slug', pickupDto(30), null, 'zh-TW', null),
      ).rejects.toThrow('common.orders.pickupTooSoon');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('取餐時間留足品項備餐時間可以下單', async () => {
      const { inserted, orderPricingService, service } = createService();
      orderPricingService.resolveOrderItems.mockResolvedValue([
        { ...resolvedItems[0], leadTimeMinutes: 40 },
      ]);

      await service.createOrder('slug', pickupDto(45), null, 'zh-TW', null);

      expect(inserted.get(order)).toMatchObject({
        pickupTime: new Date(pickupAt(45)),
      });
    });

    it('早於門市備餐時間的取餐時間會被擋', async () => {
      const { db, service } = createService();

      await expect(
        service.createOrder('slug', pickupDto(0), null, 'zh-TW', null),
      ).rejects.toThrow('common.orders.pickupTooSoon');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('製作中的訂單把最早可取餐時間往後推', async () => {
      const { db, service } = createService({ queuedPrepMinutes: 20 });

      await expect(
        service.createOrder('slug', pickupDto(30), null, 'zh-TW', null),
      ).rejects.toThrow('common.orders.pickupTooSoon');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('取餐時間留足佇列與本單製作時間可以下單', async () => {
      const { inserted, service } = createService({ queuedPrepMinutes: 20 });

      await service.createOrder('slug', pickupDto(45), null, 'zh-TW', null);

      expect(inserted.get(order)).toMatchObject({
        pickupTime: new Date(pickupAt(45)),
      });
    });

    it('品項備餐時間比門市短時，仍以門市備餐時間為準', async () => {
      const { inserted, service } = createService();

      await service.createOrder('slug', pickupDto(15), null, 'zh-TW', null);

      expect(inserted.get(order)).toMatchObject({
        pickupTime: new Date(pickupAt(15)),
      });
    });

    it('最多可預約到 7 天後當天結束', async () => {
      const { inserted, service } = createService();
      const lastSlot = '2026-11-04T23:45:00+08:00';

      await service.createOrder(
        'slug',
        dtoOf({ mode: 'pickup', pickupTime: lastSlot }),
        null,
        'zh-TW',
        null,
      );
      expect(inserted.get(order)).toMatchObject({
        pickupTime: new Date(lastSlot),
      });

      await expect(
        service.createOrder(
          'slug',
          dtoOf({ mode: 'pickup', pickupTime: '2026-11-05T00:00:00+08:00' }),
          null,
          'zh-TW',
          null,
        ),
      ).rejects.toThrow('common.orders.pickupTooFarAhead');
    });

    it.each([
      ['We 09:00-18:00', 'resolves'],
      ['We 09:00-17:55', 'rejects'],
    ] as const)(
      '打烊前 15 分鐘停止自取（營業時間 %s）',
      async (openingHours, outcome) => {
        const { service } = createService({ openingHours });
        const result = service.createOrder(
          'slug',
          dtoOf({ mode: 'pickup', pickupTime: '2026-10-28T17:45:00+08:00' }),
          null,
          'zh-TW',
          null,
        );

        if (outcome === 'resolves') await expect(result).resolves.toBeDefined();
        else
          await expect(result).rejects.toThrow(
            'common.orders.pickupTooCloseToClosing',
          );
      },
    );

    it('特殊營業日整天公休時拒絕自取', async () => {
      const { db, service } = createService({
        specialHours: [
          {
            openingHours: null,
            validFrom: '2026-10-28',
            validThrough: '2026-10-28',
          },
        ],
      });

      await expect(
        service.createOrder('slug', pickupDto(45), null, 'zh-TW', null),
      ).rejects.toThrow('common.orders.pickupOutsideOpeningHours');
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('特殊營業日的時段內可以自取，即使每週營業時間沒開', async () => {
      const { inserted, service } = createService({
        openingHours: 'Mo 09:00-18:00',
        specialHours: [
          {
            openingHours: 'We 10:00-18:00',
            validFrom: '2026-10-28',
            validThrough: '2026-10-28',
          },
        ],
      });

      await service.createOrder('slug', pickupDto(45), null, 'zh-TW', null);

      expect(inserted.get(order)).toMatchObject({
        pickupTime: new Date(pickupAt(45)),
      });
    });

    it('前一天特殊營業日的跨夜時段延到今天凌晨，可以在凌晨自取', async () => {
      const { inserted, service } = createService({
        openingHours: 'Mo 09:00-18:00',
        specialHours: [
          {
            openingHours: 'We 20:00-02:00',
            validFrom: '2026-10-28',
            validThrough: '2026-10-28',
          },
        ],
      });

      await service.createOrder(
        'slug',
        pickupDto(15 * 60),
        null,
        'zh-TW',
        null,
      );
      await expect(
        service.createOrder(
          'slug',
          pickupDto(16 * 60 + 30),
          null,
          'zh-TW',
          null,
        ),
      ).rejects.toThrow('common.orders.pickupOutsideOpeningHours');

      expect(inserted.get(order)).toMatchObject({
        pickupTime: new Date(pickupAt(15 * 60)),
      });
    });

    it('取餐時間在特殊營業日的時段外會被擋', async () => {
      const { service } = createService({
        specialHours: [
          {
            openingHours: 'We 14:00-18:00',
            validFrom: '2026-10-28',
            validThrough: '2026-10-28',
          },
        ],
      });

      await expect(
        service.createOrder('slug', pickupDto(45), null, 'zh-TW', null),
      ).rejects.toThrow('common.orders.pickupOutsideOpeningHours');
    });
  });

  describe('idempotency', () => {
    it('同 key 同內容重送直接回原訂單，不再建單', async () => {
      const { db, service } = createService({
        replayed: {
          id: 'existing',
          idempotencyFingerprint: fingerprintOf(baseDto),
        },
      });

      await service.createOrder(
        'slug',
        baseDto,
        null,
        'zh-TW',
        'key',
        sessionOf('counter'),
      );

      expect(db.transaction).not.toHaveBeenCalled();
      expect(db.query.order.findFirst).toHaveBeenLastCalledWith(
        expect.objectContaining({ with: expect.anything() }),
      );
    });

    it('尚未開幕時拒絕下單', async () => {
      const { db, service } = createService({ comingSoon: true });

      await expect(
        service.createOrder(
          'slug',
          baseDto,
          null,
          'zh-TW',
          null,
          sessionOf('counter'),
        ),
      ).rejects.toMatchObject({ response: { code: 'organizationComingSoon' } });
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('已停業仍可取回停業前建立的訂單', async () => {
      const { db, service } = createService({
        closedAt: new Date(),
        replayed: {
          id: 'existing',
          idempotencyFingerprint: fingerprintOf(baseDto),
        },
      });

      await expect(
        service.createOrder(
          'slug',
          baseDto,
          null,
          'zh-TW',
          'key',
          sessionOf('counter'),
        ),
      ).resolves.toBeDefined();
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('同 key 不同內容回 409', async () => {
      const { db, service } = createService({
        replayed: { id: 'existing', idempotencyFingerprint: 'other' },
      });

      await expect(
        service.createOrder(
          'slug',
          baseDto,
          null,
          'zh-TW',
          'key',
          sessionOf('counter'),
        ),
      ).rejects.toThrow(ConflictException);
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('交易內才發現重複時不新增也不廣播', async () => {
      const { emit, service, tx } = createService({
        txDuplicate: { id: 'existing', orderStatus: 'OrderPaymentDue' },
      });

      await service.createOrder(
        'slug',
        baseDto,
        null,
        'zh-TW',
        'key',
        sessionOf('counter'),
      );

      expect(tx.insert).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('寫入的指紋就是重送時比對的指紋', async () => {
      const { inserted, service } = createService();

      await service.createOrder(
        'slug',
        baseDto,
        null,
        'zh-TW',
        'key',
        sessionOf('counter'),
      );

      expect(inserted.get(order)).toMatchObject({
        idempotencyFingerprint: fingerprintOf(baseDto),
        idempotencyKey: 'key',
      });
    });
  });

  describe('金額', () => {
    it('沒用券時小計取品項加總並開發票', async () => {
      const { emit, inserted, service } = createService();

      await service.createOrder(
        'slug',
        baseDto,
        null,
        'zh-TW',
        null,
        sessionOf('counter'),
      );

      expect(inserted.get(order)).toMatchObject({
        orderNumber: '5',
        orderStatus: 'OrderPaymentDue',
        subtotal: '156.00',
      });
      expect(inserted.get(order)).not.toHaveProperty('discount');
      expect(inserted.has(invoice)).toBe(true);
      expect(emit).toHaveBeenCalledOnce();
    });

    it('回傳的收據帶上這張單付款後可得的點數', async () => {
      const { pointsService, service } = createService();

      await expect(
        service.createOrder(
          'slug',
          baseDto,
          'member',
          'zh-TW',
          null,
          sessionOf('counter'),
        ),
      ).resolves.toMatchObject({ expectedPoints: 12 });
      expect(pointsService.expectedPoints).toHaveBeenCalledWith(['receipt']);
    });

    it('扣庫存後跌破門檻的食材在交易完成後廣播', async () => {
      const lowStock = [{ id: 'milk', name: { 'zh-TW': '鮮奶' } }];
      const { emit, service } = createService({ lowStock });

      await service.createOrder(
        'slug',
        baseDto,
        null,
        'zh-TW',
        null,
        sessionOf('counter'),
      );

      expect(emit).toHaveBeenCalledWith(LOW_STOCK_REACHED_EVENT, {
        organizationId: ORG_ID,
        ingredients: lowStock,
      });
    });

    it('建單時檢查剩餘數量，交易完成後同步售完狀態', async () => {
      const { consume, menuStock, service } = createService({
        offerStockChanged: true,
      });

      await service.createOrder(
        'slug',
        baseDto,
        null,
        'zh-TW',
        null,
        sessionOf('counter'),
      );

      expect(consume).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        {
          enforceStock: true,
        },
      );
      expect(menuStock.refresh).toHaveBeenCalledWith(ORG_ID, true);
    });

    it('判斷品項能否下單前先在交易外補做該門市的每日限量恢復', async () => {
      const { db, menuStock, orderPricingService, service } = createService();

      await service.createOrder(
        'slug',
        baseDto,
        null,
        'zh-TW',
        null,
        sessionOf('counter'),
      );

      expect(menuStock.resetDailyLimits).toHaveBeenCalledWith(ORG_ID);
      expect(
        menuStock.resetDailyLimits.mock.invocationCallOrder[0],
      ).toBeLessThan(
        orderPricingService.resolveOrderItems.mock.invocationCallOrder[0],
      );
      expect(
        menuStock.resetDailyLimits.mock.invocationCallOrder[0],
      ).toBeLessThan(db.transaction.mock.invocationCallOrder[0]);
    });

    it('剩餘數量不足時回傳品項名稱，不同步售完狀態', async () => {
      const { menuStock, service } = createService({
        consumeError: new InsufficientStockError({ menuItemId: 'cake' }),
      });

      await expect(
        service.createOrder(
          'slug',
          baseDto,
          null,
          'zh-TW',
          null,
          sessionOf('counter'),
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          code: 'menuItemInsufficientStock',
          message: 'common.orders.menuItemInsufficientStock:蛋糕',
        },
      });
      expect(menuStock.refresh).not.toHaveBeenCalled();
    });

    it('選項的剩餘數量不足時回傳選項名稱', async () => {
      const { service } = createService({
        consumeError: new InsufficientStockError({ modifierId: 'cheese' }),
      });

      await expect(
        service.createOrder(
          'slug',
          baseDto,
          null,
          'zh-TW',
          null,
          sessionOf('counter'),
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          code: 'modifierInsufficientStock',
          message: 'common.orders.modifierInsufficientStock:蛋糕',
        },
      });
    });

    it('折扣寫入訂單並核銷優惠券', async () => {
      const { couponsService, inserted, service } = createService({
        applied: {
          coupon: { code: 'SAVE30', id: 'save30' },
          discount: 30,
          itemDiscounts: [30, 0],
        },
      });

      await service.createOrder(
        'slug',
        dtoOf({ discountCode: 'save30' }),
        'user',
        'zh-TW',
        null,
        sessionOf('counter'),
      );

      expect(couponsService.getApplicableCoupon).toHaveBeenCalledWith(
        ORG_ID,
        'save30',
        resolvedItems,
        'user',
      );
      expect(inserted.get(order)).toMatchObject({
        couponId: 'save30',
        discount: '30.00',
        discountCode: 'SAVE30',
        discountCurrency: 'TWD',
        orderStatus: 'OrderPaymentDue',
        subtotal: '156.00',
      });
      expect(inserted.get(orderItem)).toMatchObject([
        { discount: '30.00', id: 'i1' },
        { discount: '0.00', id: 'i2' },
      ]);
      expect(couponsService.redeem).toHaveBeenCalledOnce();
      expect(inserted.has(invoice)).toBe(true);
    });

    it('會員下單時在交易內以今日已買重新檢查限購，未登入不檢查', async () => {
      const { orderPricingService, service, tx } = createService();

      await service.createOrder(
        'slug',
        dtoOf(),
        'user',
        'zh-TW',
        null,
        sessionOf('counter'),
      );
      await service.createOrder(
        'slug',
        dtoOf(),
        null,
        'zh-TW',
        null,
        sessionOf('counter'),
      );

      expect(
        orderPricingService.assertMemberEligibleQuantities,
      ).toHaveBeenCalledExactlyOnceWith(tx, ORG_ID, resolvedItems, 'user');
    });

    it('全額折抵直接成立、不必等補漏就蓋入點判定章，且不開發票', async () => {
      const { inserted, service } = createService({
        applied: {
          coupon: { code: 'FREE', id: 'free' },
          discount: 156,
          itemDiscounts: [120, 36],
        },
      });

      await service.createOrder(
        'slug',
        dtoOf({ discountCode: 'FREE' }),
        'user',
        'zh-TW',
        null,
        sessionOf('counter'),
      );

      expect(inserted.get(order)).toMatchObject({
        ...pointsSnapshotOf('TWD'),
        orderStatus: 'OrderProcessing',
        paymentDate: expect.any(Date),
        pointsSettledAt: expect.any(Date),
      });
      expect(inserted.has(invoice)).toBe(false);
    });

    it('門市幣別沒有設定點數規則時不建單，不會當成台幣', async () => {
      const { inserted, service } = createService({ currency: 'JPY' });

      await expect(
        service.createOrder(
          'slug',
          baseDto,
          null,
          'zh-TW',
          null,
          sessionOf('counter'),
        ),
      ).rejects.toThrow('JPY');
      expect(inserted.has(order)).toBe(false);
    });

    it('總額超過上限會被擋', async () => {
      const { db, orderPricingService, service } = createService();
      orderPricingService.resolveOrderItems.mockResolvedValue([
        { id: 'i1', menuItemId: 'm1', orderQuantity: 2, unitPrice: '50000000' },
      ]);

      await expect(
        service.createOrder(
          'slug',
          baseDto,
          null,
          'zh-TW',
          null,
          sessionOf('counter'),
        ),
      ).rejects.toThrow('common.orders.orderTotalTooLarge');
      expect(db.transaction).not.toHaveBeenCalled();
    });
  });

  describe('發票買受人', () => {
    const stray = {
      carrierNum: '/ABC1234',
      carrierType: 'mobile',
      customerAddr: '台北市信義區',
      customerIdentifier: '12345678',
      customerName: '比如股份有限公司',
      donateCode: '168',
      email: 'amy@example.com',
    } as const;

    const insertedInvoiceOf = async (
      type: 'company' | 'donate' | 'personal',
    ) => {
      const { inserted, service } = createService();

      await service.createOrder(
        'slug',
        dtoOf({ invoice: { ...stray, type } }),
        null,
        'zh-TW',
        null,
        sessionOf('counter'),
      );

      return inserted.get(invoice);
    };

    it('個人發票只留載具，丟掉公司抬頭與捐贈碼', async () => {
      expect(await insertedInvoiceOf('personal')).toMatchObject({
        carrierNum: '/ABC1234',
        carrierType: 'mobile',
        customerAddr: null,
        customerIdentifier: null,
        customerName: null,
        donateCode: null,
        email: 'amy@example.com',
        type: 'personal',
      });
    });

    it('捐贈發票只留捐贈碼', async () => {
      expect(await insertedInvoiceOf('donate')).toMatchObject({
        carrierNum: null,
        carrierType: null,
        customerAddr: null,
        customerIdentifier: null,
        customerName: null,
        donateCode: '168',
        type: 'donate',
      });
    });

    it('公司發票只留統編、抬頭與地址', async () => {
      expect(await insertedInvoiceOf('company')).toMatchObject({
        carrierNum: null,
        carrierType: null,
        customerAddr: '台北市信義區',
        customerIdentifier: '12345678',
        customerName: '比如股份有限公司',
        donateCode: null,
        type: 'company',
      });
    });

    it('個人發票沒選載具時不留載具號碼', async () => {
      const { inserted, service } = createService();

      await service.createOrder(
        'slug',
        dtoOf({ invoice: { carrierNum: '/ABC1234', type: 'personal' } }),
        null,
        'zh-TW',
        null,
        sessionOf('counter'),
      );

      expect(inserted.get(invoice)).toMatchObject({
        carrierNum: null,
        carrierType: null,
      });
    });
  });
});

describe('OrdersService.quote', () => {
  it('以網址上的門市計價', async () => {
    const { orderPricingService, service } = createService();
    const quote = { items: [], subtotal: '0.00' };
    orderPricingService.quoteOrderItems.mockResolvedValue(quote);

    await expect(
      service.quote('slug', { items: [], mode: 'pickup' }, 'ann'),
    ).resolves.toEqual(quote);
    expect(orderPricingService.quoteOrderItems).toHaveBeenCalledWith(
      ORG_ID,
      [],
      'pickup',
      'ann',
      { staffContext: { canSignMeals: false, pickupTime: null } },
    );
  });
});

describe('OrdersService.estimatePoints', () => {
  const dto = { items: [], mode: 'pickup' as const };

  it('沒帶優惠碼時以品項小計估點', async () => {
    const { couponsService, orderPricingService, pointsService, service } =
      createService();

    await expect(service.estimatePoints('slug', dto, null)).resolves.toEqual({
      expectedPoints: 155,
    });
    // 估的是登入後可得的點數，沒登入也用會員價
    expect(orderPricingService.resolveOrderItems.mock.calls[0].at(-1)).toEqual({
      isMember: true,
    });
    expect(couponsService.getApplicableCoupon).not.toHaveBeenCalled();
    expect(pointsService.estimatePoints).toHaveBeenCalledWith(155.5, 0, 'TWD');
  });

  it('部分品項優惠碼以折扣後金額估點', async () => {
    const { couponsService, pointsService, service } = createService({
      applied: {
        coupon: { code: 'LATTE', id: 'latte' },
        discount: 36,
        itemDiscounts: [0, 36],
      },
    });

    await service.estimatePoints(
      'slug',
      { ...dto, discountCode: 'latte' },
      'user',
    );

    expect(couponsService.getApplicableCoupon).toHaveBeenCalledWith(
      ORG_ID,
      'latte',
      resolvedItems,
      'user',
    );
    expect(pointsService.estimatePoints).toHaveBeenCalledWith(155.5, 36, 'TWD');
  });

  it('優惠碼無效時當作沒折扣估點', async () => {
    const { couponsService, pointsService, service } = createService();
    couponsService.getApplicableCoupon.mockRejectedValue(
      new BadRequestException('notFound'),
    );

    await expect(
      service.estimatePoints('slug', { ...dto, discountCode: 'nope' }, null),
    ).resolves.toEqual({ expectedPoints: 155 });
    expect(pointsService.estimatePoints).toHaveBeenCalledWith(155.5, 0, 'TWD');
  });

  it('優惠碼檢查出其他錯誤時照樣拋出', async () => {
    const { couponsService, pointsService, service } = createService();
    couponsService.getApplicableCoupon.mockRejectedValue(new Error('db'));

    await expect(
      service.estimatePoints('slug', { ...dto, discountCode: 'nope' }, null),
    ).rejects.toThrow('db');
    expect(pointsService.estimatePoints).not.toHaveBeenCalled();
  });
});

describe('toOrderViewer', () => {
  it.each([
    ['twoFactor', true],
    ['passkey', true],
    ['password', false],
    ['social', false],
    ['emailOtp', false],
  ])('以 %s 登入時 hasTwoFactorSession 為 %s', (loginMethod, expected) => {
    expect(
      toOrderViewer({
        user: { id: 'staff', role: 'user', twoFactorEnabled: true },
        session: { loginMethod },
      } as unknown as Parameters<typeof toOrderViewer>[0]),
    ).toEqual({ id: 'staff', role: 'user', hasTwoFactorSession: expected });
  });
});

describe('OrdersService.canReadOrderById', () => {
  const serviceWith = (role: string | null) => {
    const { db, service } = createService();
    const findMember = vi.fn().mockResolvedValue(role && { role });
    Object.assign(db.query, {
      member: { findFirst: findMember },
      order: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'o1',
          sellerId: ORG_ID,
          userId: 'customer',
        }),
      },
    });
    return { findMember, service };
  };

  it('沒有成員資格的平台管理員可以讀', async () => {
    const { findMember, service } = serviceWith(null);

    await expect(
      service.canReadOrderById(
        'o1',
        { id: 'platform', role: 'admin', hasTwoFactorSession: true },
        null,
      ),
    ).resolves.toBe(true);
    expect(findMember).not.toHaveBeenCalled();
  });

  it('沒有成員資格的一般使用者不能讀', async () => {
    await expect(
      serviceWith(null).service.canReadOrderById(
        'o1',
        { id: 'stranger', role: 'user', hasTwoFactorSession: true },
        null,
      ),
    ).resolves.toBe(false);
  });

  it('門市成員可以讀', async () => {
    await expect(
      serviceWith('member').service.canReadOrderById(
        'o1',
        { id: 'staff', role: 'user', hasTwoFactorSession: true },
        null,
      ),
    ).resolves.toBe(true);
  });

  it.each([
    ['平台管理員', 'admin', null],
    ['門市成員', 'user', 'member'],
  ])('%s沒通過兩步驟驗證時不能讀', async (_, role, memberRole) => {
    await expect(
      serviceWith(memberRole).service.canReadOrderById(
        'o1',
        { id: 'staff', role, hasTwoFactorSession: false },
        null,
      ),
    ).resolves.toBe(false);
  });

  it('下單的會員不需要兩步驟驗證', async () => {
    await expect(
      serviceWith(null).service.canReadOrderById(
        'o1',
        { id: 'customer', role: 'user', hasTwoFactorSession: false },
        null,
      ),
    ).resolves.toBe(true);
  });
});
