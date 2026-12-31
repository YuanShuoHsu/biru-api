import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nContext } from 'nestjs-i18n';
import { Logger } from '@nestjs/common';
import { and, eq, gt, inArray, isNotNull, lt } from 'drizzle-orm';

import { createPGlite } from '../../test/pglite.js';
import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import { order } from '../db/schema/orders.js';
import {
  memberTierHistory,
  memberTierStatus,
} from '../db/schema/member-tiers.js';
import { pointAllocation, pointTransaction } from '../db/schema/points.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';
import { MemberTiersService } from '../member-tiers/member-tiers.service.js';
import type {
  OrderPricingService,
  ResolvedOrderItem,
} from '../orders/order-pricing.service.js';
import { pointsSnapshotOf } from '../orders/points-snapshot.js';

import { PointsService } from './points.service.js';

const USER = 'user';

describe('PointsService.getAllMine', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PointsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PointsService(
      db as unknown as DrizzleDB,
      {} as MailsService,
      new MemberTiersService(db as unknown as DrizzleDB),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate point_transaction, "user" cascade');
    await client.query(
      `insert into "user" (id, name, email, first_name) values ($1, '王小明', 'a@example.com', '小明')`,
      [USER],
    );
  });

  const addTransactions = (
    rows: Partial<typeof pointTransaction.$inferInsert>[],
  ) =>
    db.insert(pointTransaction).values(
      rows.map((row, index) => ({
        id: `t${index}`,
        createdAt: new Date(Date.UTC(2026, 0, 1 + index)),
        points: 10,
        remainingPoints: 10,
        type: 'earn' as const,
        userId: USER,
        ...row,
      })),
    );

  it('分頁只取當頁明細，總數與餘額仍以全部明細計算', async () => {
    await addTransactions([
      {},
      { remainingPoints: 4 },
      { expiresAt: new Date('2020-01-01T00:00:00Z') },
      { expiresAt: new Date('2999-01-01T00:00:00Z') },
      { points: -6, remainingPoints: 0, type: 'redeem' },
      { points: -3, remainingPoints: -3, type: 'revoke' },
      {
        expiresAt: new Date('2020-01-01T00:00:00Z'),
        points: -5,
        remainingPoints: -5,
        type: 'revoke',
      },
    ]);

    const result = await service.getAllMine(USER, { limit: 2, offset: 1 });

    expect(result.transactions.map(({ id }) => id)).toEqual(['t5', 't4']);
    expect(result.transactionsTotal).toBe(7);
    expect(result.balance).toBe(16);
  });

  it('沒有操作者的調整是排行榜或里程碑獎勵', async () => {
    await addTransactions([
      { type: 'adjust' },
      { adjustedBy: 'staff', type: 'adjust' },
      {},
    ]);

    const { transactions } = await service.getAllMine(USER);

    expect(transactions.map(({ isReward }) => isReward)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('同一時間建立的明細依 id 排序，翻頁不重複也不遺漏', async () => {
    const createdAt = new Date('2026-01-01T00:00:00Z');
    await addTransactions([{ createdAt }, { createdAt }, { createdAt }]);

    const pages = await Promise.all(
      [0, 1, 2].map((offset) => service.getAllMine(USER, { limit: 1, offset })),
    );

    expect(
      pages.flatMap((page) => page.transactions.map(({ id }) => id)),
    ).toEqual(['t2', 't1', 't0']);
  });

  it('沒有明細時餘額與總數為 0', async () => {
    await expect(service.getAllMine(USER)).resolves.toMatchObject({
      balance: 0,
      transactions: [],
      transactionsTotal: 0,
      expiringSoon: [],
    });
  });

  it('公開的可兌換優惠券不看會員的兌換次數，不列停用與不用點數換的', async () => {
    await client.exec(
      `insert into coupon (id, code, discount_type, discount_value, is_active, points_cost, per_user_limit) values
         ('once', 'ONCE', 'fixed', 50, true, 10, 1),
         ('off', 'OFF', 'fixed', 50, false, 10, null),
         ('free', 'FREE', 'fixed', 50, true, null, null);
       insert into user_coupon (id, user_id, coupon_id, source) values ('used', '${USER}', 'once', 'redeemed');`,
    );

    try {
      expect((await service.getAllMine(USER)).redeemableCoupons).toEqual([]);
      expect(await service.findPublicRedeemables()).toMatchObject({
        redeemableCoupons: [{ id: 'once', pointsCost: 10 }],
      });
    } finally {
      await client.exec('truncate coupon cascade');
    }
  });

  describe('expiringSoon', () => {
    const inPlatformDays = (days: number, hours: number) =>
      new Date(platformMidnight(Date.now()) + days * DAY_MS + hours * 3600_000);

    it('30 天內到期的剩餘點數依台灣日期分組，取當天最早到期時間，由近到遠排列', async () => {
      await addTransactions([
        { expiresAt: inPlatformDays(12, 9), remainingPoints: 7 },
        { expiresAt: inPlatformDays(5, 18), remainingPoints: 4 },
        { expiresAt: inPlatformDays(5, 2) },
        {
          expiresAt: inPlatformDays(5, 3),
          points: 6,
          remainingPoints: 6,
          type: 'adjust',
        },
        { expiresAt: inPlatformDays(30, 23), remainingPoints: 2 },
      ]);

      const { expiringSoon } = await service.getAllMine(USER);

      expect(expiringSoon).toEqual([
        { expiresAt: inPlatformDays(5, 2), points: 20 },
        { expiresAt: inPlatformDays(12, 9), points: 7 },
        { expiresAt: inPlatformDays(30, 23), points: 2 },
      ]);
    });

    it('同一天到期的收回點數從當天扣除', async () => {
      const expiresAt = inPlatformDays(5, 2);
      await addTransactions([
        { expiresAt },
        { expiresAt, points: -3, remainingPoints: -3, type: 'revoke' },
      ]);

      const { expiringSoon } = await service.getAllMine(USER);

      expect(expiringSoon).toEqual([{ expiresAt, points: 7 }]);
    });

    it('收回造成的欠點使合計超過餘額時，從最近到期的日期起只列到餘額為止', async () => {
      await addTransactions([
        { expiresAt: inPlatformDays(3, 2), points: 20, remainingPoints: 20 },
        { expiresAt: inPlatformDays(8, 2) },
        { expiresAt: null, points: -15, remainingPoints: -15, type: 'revoke' },
      ]);

      const { balance, expiringSoon } = await service.getAllMine(USER);

      expect(balance).toBe(15);
      expect(expiringSoon).toEqual([
        { expiresAt: inPlatformDays(3, 2), points: 15 },
      ]);
    });

    it('不含第 31 天起、已過期、不會過期、已用完、只有收回與其他會員的點數', async () => {
      await client.query(
        `insert into "user" (id, name, email, first_name) values ('other', '陳小華', 'b@example.com', '小華')`,
      );
      await addTransactions([
        { expiresAt: inPlatformDays(31, 0) },
        { expiresAt: new Date(Date.now() - 60_000) },
        { expiresAt: null },
        { expiresAt: inPlatformDays(5, 4), remainingPoints: 0 },
        {
          expiresAt: inPlatformDays(5, 5),
          points: -3,
          remainingPoints: -3,
          type: 'revoke',
        },
        { expiresAt: inPlatformDays(5, 6), userId: 'other' },
      ]);

      const { expiringSoon } = await service.getAllMine(USER);

      expect(expiringSoon).toEqual([]);
    });
  });
});

describe('PointsService.notifyExpiringPoints', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PointsService;
  const sendPointsExpiryReminder =
    vi.fn<MailsService['sendPointsExpiryReminder']>();

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PointsService(
      db as unknown as DrizzleDB,
      { sendPointsExpiryReminder } as unknown as MailsService,
      new MemberTiersService(db as unknown as DrizzleDB),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    sendPointsExpiryReminder.mockReset().mockResolvedValue(true);
    await client.exec('truncate point_transaction, "user" cascade');
    for (const id of [USER, 'other'])
      await client.query(
        `insert into "user" (id, name, email, first_name) values ($1, $1, $1 || '@example.com', $1)`,
        [id],
      );
  });

  const inPlatformDays = (days: number, hours: number) =>
    new Date(platformMidnight(Date.now()) + days * DAY_MS + hours * 3600_000);

  const addTransactions = (
    rows: Partial<typeof pointTransaction.$inferInsert>[],
  ) =>
    db.insert(pointTransaction).values(
      rows.map((row, index) => ({
        id: `t${index}`,
        points: 10,
        remainingPoints: 10,
        type: 'earn' as const,
        userId: USER,
        ...row,
      })),
    );

  const remindedIds = async () =>
    (
      await db
        .select({ id: pointTransaction.id })
        .from(pointTransaction)
        .where(isNotNull(pointTransaction.expiryRemindedAt))
        .orderBy(pointTransaction.id)
    ).map(({ id }) => id);

  it('提醒第 24～30 個台灣日到期的點數，一個到期日一封，依當天加總、取當天最早到期時間', async () => {
    const endOfPlatformDay = (days: number) =>
      new Date(inPlatformDays(days + 1, 0).getTime() - 1);
    await addTransactions([
      { expiresAt: endOfPlatformDay(23) },
      { expiresAt: inPlatformDays(24, 0) },
      { expiresAt: endOfPlatformDay(30), remainingPoints: 4 },
      { expiresAt: inPlatformDays(30, 1) },
      { expiresAt: inPlatformDays(31, 0) },
    ]);

    await expect(service.notifyExpiringPoints()).resolves.toBe(2);

    expect(sendPointsExpiryReminder.mock.calls).toEqual([
      [{ userId: USER, expiresAt: inPlatformDays(24, 0), points: 10 }],
      [{ userId: USER, expiresAt: inPlatformDays(30, 1), points: 14 }],
    ]);
    expect(await remindedIds()).toEqual(['t1', 't2', 't3']);
  });

  it('已提醒過的點數再跑一次不再寄', async () => {
    await addTransactions([{ expiresAt: inPlatformDays(30, 1) }]);

    await service.notifyExpiringPoints();
    await expect(service.notifyExpiringPoints()).resolves.toBe(0);

    expect(sendPointsExpiryReminder).toHaveBeenCalledOnce();
  });

  it('已用完或被當天收回扣光的點數不寄', async () => {
    await addTransactions([
      { expiresAt: inPlatformDays(30, 1), remainingPoints: 0 },
      { expiresAt: inPlatformDays(30, 2), userId: 'other' },
      {
        expiresAt: inPlatformDays(30, 3),
        points: -10,
        remainingPoints: -10,
        type: 'revoke',
        userId: 'other',
      },
    ]);

    await expect(service.notifyExpiringPoints()).resolves.toBe(0);

    expect(sendPointsExpiryReminder).not.toHaveBeenCalled();
  });

  it('較早到期的點數先佔用餘額，提醒點數只到剩下的餘額為止', async () => {
    await addTransactions([
      { expiresAt: inPlatformDays(10, 1), points: 20, remainingPoints: 20 },
      { expiresAt: inPlatformDays(30, 1), points: 20, remainingPoints: 20 },
      { expiresAt: null, points: -15, remainingPoints: -15, type: 'revoke' },
    ]);

    await service.notifyExpiringPoints();

    expect(sendPointsExpiryReminder).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ points: 5 }),
    );
  });

  it('寄送失敗時不標記，隔天重跑會補寄原本的到期日', async () => {
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const expiresAt = inPlatformDays(30, 1);
    await addTransactions([{ expiresAt }]);
    sendPointsExpiryReminder.mockRejectedValueOnce(new Error('smtp down'));

    await expect(service.notifyExpiringPoints()).resolves.toBe(0);
    expect(await remindedIds()).toEqual([]);

    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(Date.now() + DAY_MS);

    await expect(service.notifyExpiringPoints()).resolves.toBe(1);
    expect(sendPointsExpiryReminder).toHaveBeenLastCalledWith({
      userId: USER,
      expiresAt,
      points: 10,
    });
    expect(await remindedIds()).toEqual(['t0']);
  });
});

describe('PointsService.findAllForOrganization', () => {
  const ORG = 'org';
  const OTHER_ORG = 'other';

  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PointsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PointsService(
      db as unknown as DrizzleDB,
      {} as MailsService,
      new MemberTiersService(db as unknown as DrizzleDB),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate point_transaction, order_item, "order", organization, "user" cascade',
    );
    for (const [id, slug] of [
      [ORG, 'biru'],
      [OTHER_ORG, 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
    await client.exec(
      `update point_setting set amount_per_point = 10, points_enabled_at = '2026-01-01'`,
    );
    for (const [id, email] of [
      ['amy', 'amy@example.com'],
      ['bob', 'bob@example.com'],
    ])
      await client.query(
        `insert into "user" (id, name, email, first_name) values ($1, $1, $2, $1)`,
        [id, email],
      );
  });

  const addPaidOrder = async (
    id: string,
    sellerId: string,
    userId: string | null,
    {
      amountPerPoint = null as string | null,
      discount = null as string | null,
      orderStatus = 'OrderDelivered',
      paymentDate = '2026-02-01' as string | null,
      unitPrice = '100',
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status, user_id, amount_per_point, discount)
       values ($1, '{"name":"客人"}', 'pickup', $1, 'Cash', $2, $6, $4, $7, $3, $5, $8)`,
      [
        id,
        sellerId,
        userId,
        paymentDate,
        amountPerPoint,
        unitPrice,
        orderStatus,
        discount,
      ],
    );
    await client.query(
      `insert into order_item (id, menu_item_id, menu_item_name, order_id, order_quantity, unit_price)
       values ($1, 'item', '拿鐵', $1, 1, $2)`,
      [id, unitPrice],
    );
  };

  const settledOrderIds = async () =>
    (
      await db
        .select({ id: order.id })
        .from(order)
        .where(isNotNull(order.pointsSettledAt))
    )
      .map(({ id }) => id)
      .sort();

  const syncOrganization = (organizationId = ORG) =>
    service['syncEarned']({ organizationId });

  const syncOrganizations = async () => {
    for (const organizationId of [ORG, OTHER_ORG])
      await syncOrganization(organizationId);
  };

  it('補漏為本店已付款的會員訂單補入點數，不含他店與訪客訂單', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await addPaidOrder('o2', ORG, null);
    await addPaidOrder('o3', OTHER_ORG, 'bob');

    await syncOrganization();
    const result = await service.findAllForOrganization('biru');

    expect(result.total).toBe(1);
    expect(result.data).toEqual([
      expect.objectContaining({
        orderNumber: 'o1',
        points: 10,
        type: 'earn',
        userEmail: 'amy@example.com',
      }),
    ]);
    expect(await db.select().from(pointTransaction)).toHaveLength(1);
  });

  it('啟用前付款且沒有快照的訂單不入點，有快照的訂單照快照入點', async () => {
    await addPaidOrder('o1', ORG, 'amy', { paymentDate: '2025-12-01' });
    await addPaidOrder('o2', ORG, 'amy', {
      amountPerPoint: '20',
      paymentDate: '2025-12-01',
    });

    await syncOrganization();
    const result = await service.findAllForOrganization('biru');

    expect(result.data).toEqual([
      expect.objectContaining({ orderNumber: 'o2', points: 5 }),
    ]);
  });

  it('點數自取得日起一年有效，到期時間是台灣時間那天的最後一刻', async () => {
    await addPaidOrder('o1', ORG, 'amy', { paymentDate: '2026-02-01' });
    await addPaidOrder('o2', ORG, 'amy', {
      paymentDate: '2026-02-01T17:00:00Z',
    });
    await addPaidOrder('o3', ORG, 'amy', { paymentDate: '2028-02-29' });

    await syncOrganization();
    const { data } = await service.findAllForOrganization('biru');

    expect(data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          orderNumber: 'o1',
          expiresAt: new Date('2027-02-01T15:59:59.999Z'),
        }),
        expect.objectContaining({
          orderNumber: 'o2',
          expiresAt: new Date('2027-02-02T15:59:59.999Z'),
        }),
        expect.objectContaining({
          orderNumber: 'o3',
          expiresAt: new Date('2029-02-28T15:59:59.999Z'),
        }),
      ]),
    );
  });

  it('補點自補點日起一年有效，扣點沒有到期日', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    vi.useFakeTimers({ now: new Date('2026-11-04T03:30:00Z') });
    try {
      const added = await service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '補償', points: 30 },
        'bob',
        'admin',
      );
      const deducted = await service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '誤發', points: -10 },
        'bob',
        'admin',
      );

      expect(added.expiresAt).toEqual(new Date('2027-11-04T15:59:59.999Z'));
      expect(deducted.expiresAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('每點金額有小數時以整數分計算，不因浮點誤差少給一點', async () => {
    await addPaidOrder('o1', ORG, 'amy', {
      amountPerPoint: '1.1',
      unitPrice: '33',
    });
    await addPaidOrder('o2', ORG, 'amy', {
      amountPerPoint: '0.07',
      unitPrice: '7',
    });

    await syncOrganization();
    const result = await service.findAllForOrganization('biru');

    expect(result.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ orderNumber: 'o1', points: 30 }),
        expect.objectContaining({ orderNumber: 'o2', points: 100 }),
      ]),
    );
  });

  it('尚未入點的訂單部分退款時，以整數分算出應得點數再收回', async () => {
    await addPaidOrder('o1', ORG, 'amy', {
      amountPerPoint: '1.1',
      unitPrice: '33',
    });

    await service.revokeForOrder(db as unknown as DrizzleDB, {
      orderBecomesTerminal: false,
      orderId: 'o1',
      refundedRatio: 1,
    });

    expect(await db.select().from(pointTransaction)).toEqual([
      expect.objectContaining({ points: -30, type: 'revoke' }),
    ]);
  });

  describe('多次退款累計收回', () => {
    const refund = (refundedRatio: number, orderBecomesTerminal = false) =>
      service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal,
        orderId: 'o1',
        refundedRatio,
      });

    const totalRevoked = async () =>
      (
        await db
          .select()
          .from(pointTransaction)
          .where(eq(pointTransaction.type, 'revoke'))
      ).reduce((total, row) => total - row.points, 0);

    it('1 點的訂單兩次退一半，只收回 1 點', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '10' });
      await syncOrganization();

      await refund(0.5);
      await refund(1);

      expect(await totalRevoked()).toBe(1);
    });

    it('5 點的訂單分 30%、30%、40% 退款，合計收回 5 點', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '50' });
      await syncOrganization();

      await refund(0.3);
      await refund(0.6);
      await refund(1);

      expect(await totalRevoked()).toBe(5);
    });

    it.each([
      ['少收', [0.04, 0.08, 0.12, 0.16, 0.2], 2],
      ['多收', [0.16, 0.32, 0.48], 5],
    ])(
      '10 點的訂單分多次小額退款，不因逐次四捨五入而%s',
      async (_, refundedRatios, expected) => {
        await addPaidOrder('o1', ORG, 'amy', { unitPrice: '100' });
        await syncOrganization();

        for (const refundedRatio of refundedRatios) await refund(refundedRatio);

        expect(await totalRevoked()).toBe(expected);
      },
    );

    it('部分退款後再全額退款，收回剩下全部點數', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '50' });
      await syncOrganization();

      await refund(0.5);
      await refund(1, true);

      expect(await totalRevoked()).toBe(5);
    });

    it('尚未入點的 1 點訂單兩次退一半，只收回 1 點', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '10' });

      await refund(0.5);
      await refund(1);

      expect(await totalRevoked()).toBe(1);
    });
  });

  it('點數停用時，沒有快照的訂單不入點', async () => {
    await client.exec(
      `update point_setting set amount_per_point = null, points_enabled_at = null`,
    );
    await addPaidOrder('o1', ORG, 'amy');

    await syncOrganization();
    expect((await service.findAllForOrganization('biru')).total).toBe(0);
  });

  it('預估點數與實際入點同一算法：未付款用每 50 元 1 點，已付款用快照', async () => {
    await client.exec(`update point_setting set amount_per_point = 1.1`);
    await addPaidOrder('unpaid', ORG, 'amy', {
      discount: '3',
      orderStatus: 'OrderPaymentDue',
      paymentDate: null,
      unitPrice: '360',
    });
    await addPaidOrder('paid', ORG, 'amy', {
      amountPerPoint: '0.07',
      unitPrice: '7',
    });

    const expected = await service.expectedPoints(['unpaid', 'paid']);

    expect(expected).toEqual(
      new Map([
        ['unpaid', 7],
        ['paid', 100],
      ]),
    );
    await db
      .update(order)
      .set({
        ...pointsSnapshotOf('TWD'),
        orderStatus: 'OrderProcessing',
        paymentDate: new Date('2026-02-02T00:00:00Z'),
      })
      .where(eq(order.id, 'unpaid'));
    await syncOrganization();

    const earned = await db.select().from(pointTransaction);
    expect(earned).toHaveLength(2);
    expect(earned).toEqual(
      expect.arrayContaining(
        [...expected].map(([orderId, points]) =>
          expect.objectContaining({ orderId, points }),
        ),
      ),
    );
  });

  it('讀取列表、會員點數、兌換與補扣點都不補入點數，只由每日補漏補入', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await client.query(
      `insert into coupon (id, code, discount_type, discount_value, points_cost) values ('no-sync', 'NOSYNC', 'fixed', 10, 1)
       on conflict (id) do nothing`,
    );

    expect((await service.findAllForOrganization('biru')).total).toBe(0);
    expect((await service.getAllMine('amy')).balance).toBe(0);
    await expect(service.redeem('amy', 'no-sync')).rejects.toMatchObject({
      response: { code: 'insufficient' },
    });
    await service.adjustForOrganization(
      'biru',
      { email: 'amy@example.com', note: '補償', points: 5 },
      'bob',
      'admin',
    );
    expect(
      await db
        .select()
        .from(pointTransaction)
        .where(eq(pointTransaction.type, 'earn')),
    ).toEqual([]);
    expect(await settledOrderIds()).toEqual([]);

    await syncOrganization();

    expect((await service.getAllMine('amy')).balance).toBe(15);
    expect(await settledOrderIds()).toEqual(['o1']);
  });

  describe('入點判定蓋章', () => {
    it('補入點數時，已付款且未結束的會員訂單都蓋章，不滿 1 點與啟用前付款的也算', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await addPaidOrder('small', ORG, 'amy', { unitPrice: '9' });
      await addPaidOrder('beforeEnabled', ORG, 'amy', {
        paymentDate: '2025-12-01',
      });
      await addPaidOrder('guest', ORG, null);
      await addPaidOrder('unpaid', ORG, 'amy', {
        orderStatus: 'OrderPaymentDue',
        paymentDate: null,
      });
      await addPaidOrder('cancelled', ORG, 'amy', {
        orderStatus: 'OrderCancelled',
      });

      await syncOrganization();

      expect(await settledOrderIds()).toEqual(['beforeEnabled', 'o1', 'small']);
    });

    it('已蓋章的訂單不再掃描入點', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await client.query(
        `update "order" set points_settled_at = now() where id = 'o1'`,
      );

      await syncOrganization();
      expect((await service.findAllForOrganization('biru')).total).toBe(0);
      expect((await service.getAllMine('amy')).balance).toBe(0);
    });

    it('已入點但還沒蓋章的訂單補蓋章，不重複入點', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await db.insert(pointTransaction).values({
        id: 'earned',
        orderId: 'o1',
        points: 10,
        remainingPoints: 10,
        type: 'earn',
        userId: 'amy',
      });

      await syncOrganizations();

      expect(await settledOrderIds()).toEqual(['o1']);
      expect(await db.select().from(pointTransaction)).toHaveLength(1);
    });

    it('補蓋章不改動訂單的 updated_at', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await client.query(
        `update "order" set updated_at = '2026-02-01' where id = 'o1'`,
      );

      await syncOrganization();

      const [found] = await db
        .select({ updatedAt: order.updatedAt })
        .from(order)
        .where(eq(order.id, 'o1'));
      expect(found.updatedAt).toEqual(new Date('2026-02-01T00:00:00Z'));
      expect(await settledOrderIds()).toEqual(['o1']);
    });
  });

  describe('earnForOrder', () => {
    it('只為這筆已付款的會員訂單入點，重複呼叫不重複入點', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await addPaidOrder('o2', ORG, 'amy');

      await db.transaction((tx) =>
        service.earnForOrder(tx as unknown as DrizzleDB, 'o1'),
      );
      await db.transaction((tx) =>
        service.earnForOrder(tx as unknown as DrizzleDB, 'o1'),
      );

      expect(
        await db
          .select({
            orderId: pointTransaction.orderId,
            points: pointTransaction.points,
          })
          .from(pointTransaction),
      ).toEqual([{ orderId: 'o1', points: 10 }]);
    });

    it('買預購券的點數由品牌發放，不算開發票門市的，買家也不算它的客人', async () => {
      await addPaidOrder('voucher', ORG, 'amy');
      await client.exec(`
        insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}') on conflict do nothing;
        insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 100) on conflict do nothing;
        update "order" set prepaid_plan_id = 'plan' where id = 'voucher';
      `);

      await db.transaction((tx) =>
        service.earnForOrder(tx as unknown as DrizzleDB, 'voucher'),
      );

      expect(
        await db
          .select({
            organizationId: pointTransaction.organizationId,
            points: pointTransaction.points,
          })
          .from(pointTransaction),
      ).toEqual([{ organizationId: null, points: 10 }]);
      expect(await service['isCustomerOf'](ORG, 'amy')).toBe(false);

      await client.exec(
        `update "order" set order_status = 'OrderReturned' where id = 'voucher'`,
      );
      await syncOrganization();

      expect((await service.getAllMine('amy')).balance).toBe(0);
    });

    it('訪客、未付款、已取消、不滿 1 點與啟用前付款的訂單不入點', async () => {
      await addPaidOrder('guest', ORG, null);
      await addPaidOrder('unpaid', ORG, 'amy', {
        orderStatus: 'OrderPaymentDue',
        paymentDate: null,
      });

      await addPaidOrder('cancelled', ORG, 'amy', {
        orderStatus: 'OrderCancelled',
      });
      await addPaidOrder('small', ORG, 'amy', { unitPrice: '9' });
      await addPaidOrder('beforeEnabled', ORG, 'amy', {
        paymentDate: '2025-12-01',
      });

      for (const id of [
        'guest',
        'unpaid',
        'cancelled',
        'small',
        'beforeEnabled',
      ])
        await db.transaction((tx) =>
          service.earnForOrder(tx as unknown as DrizzleDB, id),
        );

      expect(await db.select().from(pointTransaction)).toEqual([]);
      expect(await settledOrderIds()).toEqual(['beforeEnabled', 'small']);
    });

    it('入點後蓋章，已入點的訂單再付款時也蓋章', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await addPaidOrder('earned', ORG, 'amy');
      await db.insert(pointTransaction).values({
        id: 'earned',
        orderId: 'earned',
        points: 10,
        remainingPoints: 4,
        type: 'earn',
        userId: 'amy',
      });

      for (const id of ['o1', 'earned'])
        await db.transaction((tx) =>
          service.earnForOrder(tx as unknown as DrizzleDB, id),
        );

      expect(await settledOrderIds()).toEqual(['earned', 'o1']);
      expect(await db.select().from(pointTransaction)).toHaveLength(2);
    });

    it('入點後先抵扣會員的欠點', async () => {
      await db.insert(pointTransaction).values({
        id: 'debt',
        points: -3,
        remainingPoints: -3,
        type: 'revoke',
        userId: 'amy',
      });
      await addPaidOrder('o1', ORG, 'amy');

      await db.transaction((tx) =>
        service.earnForOrder(tx as unknown as DrizzleDB, 'o1'),
      );

      const rows = await db
        .select({
          id: pointTransaction.id,
          remainingPoints: pointTransaction.remainingPoints,
          type: pointTransaction.type,
        })
        .from(pointTransaction);
      expect(rows).toEqual(
        expect.arrayContaining([
          { id: 'debt', remainingPoints: 0, type: 'revoke' },
          expect.objectContaining({ remainingPoints: 7, type: 'earn' }),
        ]),
      );
    });
  });

  describe('會員等級', () => {
    const tiers = () =>
      db
        .select({
          tier: memberTierStatus.tier,
          userId: memberTierStatus.userId,
        })
        .from(memberTierStatus);
    const reasons = async () =>
      (await db.select().from(memberTierHistory)).map(
        ({ fromTier, reason, toTier }) => `${fromTier}>${toTier}:${reason}`,
      );
    const addEarnedOrder = async (id: string, unitPrice = '600') => {
      await addPaidOrder(id, ORG, 'amy', {
        paymentDate: new Date().toISOString(),
        unitPrice,
      });
      await db.transaction((tx) =>
        service.earnForOrder(tx as unknown as DrizzleDB, id),
      );
    };

    it('補漏中途失敗時不留下沒評定等級的入點，下次補漏照樣升級', async () => {
      for (const [id, userId] of [
        ['o1', 'amy'],
        ['o2', 'bob'],
      ])
        await addPaidOrder(id, ORG, userId, {
          paymentDate: new Date().toISOString(),
          unitPrice: '600',
        });
      vi.spyOn(MemberTiersService.prototype, 'upgrade').mockRejectedValueOnce(
        new Error('connection lost'),
      );

      await expect(syncOrganization()).rejects.toThrow('connection lost');
      expect(await db.select().from(pointTransaction)).toEqual([]);
      vi.restoreAllMocks();
      await syncOrganization();

      expect(await tiers()).toEqual(
        expect.arrayContaining([
          { tier: 'bronze', userId: 'amy' },
          { tier: 'bronze', userId: 'bob' },
        ]),
      );
      expect(await settledOrderIds()).toEqual(['o1', 'o2']);
    });

    it('補漏收回中途失敗時不留下沒重新評定的刪除，下次補漏照樣降級', async () => {
      await addPaidOrder('o1', ORG, 'amy', {
        paymentDate: new Date().toISOString(),
        unitPrice: '600',
      });
      await syncOrganization();
      await client.query(
        `update "order" set order_status = 'OrderCancelled' where id = 'o1'`,
      );
      vi.spyOn(
        MemberTiersService.prototype,
        'reassessAfterRefund',
      ).mockRejectedValueOnce(new Error('connection lost'));

      await expect(syncOrganization()).rejects.toThrow('connection lost');
      expect(await db.select().from(pointTransaction)).toHaveLength(1);
      vi.restoreAllMocks();
      await syncOrganization();

      expect(await db.select().from(pointTransaction)).toEqual([]);
      expect(await reasons()).toEqual([
        'starter>bronze:qualified',
        'bronze>starter:refund',
      ]);
    });

    it('入點後在同一個 transaction 升級', async () => {
      await addEarnedOrder('o1');

      expect(await tiers()).toEqual([{ tier: 'bronze', userId: 'amy' }]);
      expect(await reasons()).toEqual(['starter>bronze:qualified']);
    });

    it('全額退款收回點數後立即降回對應等級', async () => {
      await addEarnedOrder('o1');

      await db.transaction((tx) =>
        service.revokeForOrder(tx as unknown as DrizzleDB, {
          orderBecomesTerminal: true,
          orderId: 'o1',
          refundedRatio: 1,
        }),
      );

      expect(await tiers()).toEqual([]);
      expect(await reasons()).toEqual([
        'starter>bronze:qualified',
        'bronze>starter:refund',
      ]);
    });

    const partialRefund = (orderId: string, refundedRatio: number) =>
      db.transaction((tx) =>
        service.revokeForOrder(tx as unknown as DrizzleDB, {
          orderBecomesTerminal: false,
          orderId,
          refundedRatio,
        }),
      );

    it('部分退款讓點數從達標變成未達標時降級', async () => {
      await addEarnedOrder('o1');

      await partialRefund('o1', 0.5);

      expect(await tiers()).toEqual([]);
      expect(await reasons()).toEqual([
        'starter>bronze:qualified',
        'bronze>starter:refund',
      ]);
    });

    it('部分退款只少一點且仍達門檻時不降級', async () => {
      await addEarnedOrder('o1', '610');

      await partialRefund('o1', 0.01);

      expect(
        (
          await db
            .select({ points: pointTransaction.points })
            .from(pointTransaction)
            .where(eq(pointTransaction.type, 'revoke'))
        ).map(({ points }) => points),
      ).toEqual([-1]);
      expect(await tiers()).toEqual([{ tier: 'bronze', userId: 'amy' }]);
      expect(await reasons()).toEqual(['starter>bronze:qualified']);
    });

    it('取消訂單移除未用的入點後立即重評', async () => {
      await addEarnedOrder('o1');

      await db.transaction((tx) =>
        service.withdrawUnusedEarn(tx as unknown as DrizzleDB, 'o1'),
      );

      expect(await tiers()).toEqual([]);
      expect(await reasons()).toEqual([
        'starter>bronze:qualified',
        'bronze>starter:refund',
      ]);
    });
  });

  describe('withdrawUnusedEarn', () => {
    it('移除還沒用到的入點，已用掉一部分或已有收回的保留', async () => {
      for (const id of ['unused', 'used', 'revoked'])
        await addPaidOrder(id, ORG, 'amy');
      await db.insert(pointTransaction).values([
        {
          id: 'unused',
          orderId: 'unused',
          points: 10,
          remainingPoints: 10,
          type: 'earn',
          userId: 'amy',
        },
        {
          id: 'used',
          orderId: 'used',
          points: 10,
          remainingPoints: 4,
          type: 'earn',
          userId: 'amy',
        },
        {
          id: 'revoked',
          orderId: 'revoked',
          points: 10,
          remainingPoints: 10,
          type: 'earn',
          userId: 'amy',
        },
        {
          id: 'revoke',
          orderId: 'revoked',
          points: -5,
          remainingPoints: 0,
          type: 'revoke',
          userId: 'amy',
        },
      ]);

      for (const id of ['unused', 'used', 'revoked'])
        await db.transaction((tx) =>
          service.withdrawUnusedEarn(tx as unknown as DrizzleDB, id),
        );

      expect(
        (await db.select({ id: pointTransaction.id }).from(pointTransaction))
          .map(({ id }) => id)
          .sort(),
      ).toEqual(['revoke', 'revoked', 'used']);
    });

    it('清掉入點判定的蓋章，之後再付款時重新判定', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await db.transaction((tx) =>
        service.earnForOrder(tx as unknown as DrizzleDB, 'o1'),
      );

      await db.transaction((tx) =>
        service.withdrawUnusedEarn(tx as unknown as DrizzleDB, 'o1'),
      );

      expect(await settledOrderIds()).toEqual([]);
    });
  });

  it('訪客與已取消的訂單沒有預估點數，資料庫設定清空時未付款訂單仍以每 50 元 1 點預估', async () => {
    await addPaidOrder('guest', ORG, null);
    await addPaidOrder('cancelled', ORG, 'amy', {
      orderStatus: 'OrderCancelled',
    });

    expect(await service.expectedPoints(['guest', 'cancelled'])).toEqual(
      new Map(),
    );

    await client.exec(
      `update point_setting set amount_per_point = null, points_enabled_at = null`,
    );
    await addPaidOrder('unpaid', ORG, 'amy', {
      orderStatus: 'OrderPaymentDue',
      paymentDate: null,
    });

    expect(await service.expectedPoints(['unpaid'])).toEqual(
      new Map([['unpaid', 2]]),
    );
  });

  it('部分退款收回的點數從訂單可得點數扣掉，全數收回時為 0', async () => {
    await addPaidOrder('partial', ORG, 'amy', { unitPrice: '500' });
    await addPaidOrder('unsettled', ORG, 'amy', { unitPrice: '500' });
    await addPaidOrder('full', ORG, 'amy', { unitPrice: '500' });
    await service.earnForOrder(db as unknown as DrizzleDB, 'partial');
    await service.earnForOrder(db as unknown as DrizzleDB, 'full');
    const before = await service.expectedPoints([
      'partial',
      'unsettled',
      'full',
    ]);
    const revoke = (orderId: string, refundedRatio: number) =>
      service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: false,
        orderId,
        refundedRatio,
      });

    await revoke('partial', 0.2);
    await revoke('partial', 0.5);
    await revoke('unsettled', 0.5);
    await revoke('full', 1);

    const half = before.get('partial')! / 2;
    expect(half).toBeGreaterThan(0);
    expect(
      await service.expectedPoints(['partial', 'unsettled', 'full']),
    ).toEqual(
      new Map([
        ['partial', half],
        ['unsettled', half],
        ['full', 0],
      ]),
    );
  });

  it('下單前預估點數與未付款訂單的預估一致', async () => {
    await addPaidOrder('unpaid', ORG, 'amy', {
      discount: '3',
      orderStatus: 'OrderPaymentDue',
      paymentDate: null,
      unitPrice: '360',
    });

    const expected = await service.expectedPoints(['unpaid']);

    expect(service.estimatePoints(360, 3, 'TWD')).toBe(expected.get('unpaid'));
    expect(service.estimatePoints(400, 0, 'TWD')).toBe(8);
  });

  it('優惠券折扣取整後超過小計時預估為 0 點而不是負數', async () => {
    await client.exec(`update point_setting set amount_per_point = 1`);
    await addPaidOrder('unpaid', ORG, 'amy', {
      discount: '36',
      orderStatus: 'OrderPaymentDue',
      paymentDate: null,
      unitPrice: '35.50',
    });

    expect((await service.expectedPoints(['unpaid'])).get('unpaid')).toBe(0);
    expect(service.estimatePoints(35.5, 36, 'TWD')).toBe(0);
  });

  it('下單前預估一律以每 50 元 1 點計算，不讀資料庫的舊設定', async () => {
    await client.exec(
      `update point_setting set amount_per_point = null, points_enabled_at = null`,
    );

    expect(service.estimatePoints(149, 0, 'TWD')).toBe(2);
  });

  it('新訂單付款時快照每 50 元 1 點並入點，資料庫沒有啟用時間也一樣', async () => {
    await client.exec(
      `update point_setting set amount_per_point = null, points_enabled_at = null`,
    );
    await addPaidOrder('o1', ORG, 'amy', {
      orderStatus: 'OrderPaymentDue',
      paymentDate: null,
      unitPrice: '149',
    });
    await db
      .update(order)
      .set({
        ...pointsSnapshotOf('TWD'),
        orderStatus: 'OrderProcessing',
        paymentDate: new Date('2026-02-02T00:00:00Z'),
      })
      .where(eq(order.id, 'o1'));

    await syncOrganization();
    expect((await service.findAllForOrganization('biru')).data).toEqual([
      expect.objectContaining({ orderNumber: 'o1', points: 2, type: 'earn' }),
    ]);
  });

  it('可依調整原因與調整人 email 篩選、排序與快速搜尋', async () => {
    await db.insert(pointTransaction).values([
      {
        id: 'a1',
        adjustedBy: 'bob',
        note: '補登漏掉的訂單',
        organizationId: ORG,
        points: 5,
        type: 'adjust',
        userId: 'amy',
      },
      {
        id: 'a2',
        adjustedBy: 'amy',
        note: '客訴補償',
        organizationId: ORG,
        points: 3,
        type: 'adjust',
        userId: 'bob',
      },
      {
        id: 'a3',
        organizationId: ORG,
        points: 1,
        type: 'adjust',
        userId: 'bob',
      },
    ]);

    const ids = async (
      query: Parameters<typeof service.findAllForOrganization>[1],
    ) => {
      const { data, total } = await service.findAllForOrganization(
        'biru',
        query,
      );
      return { ids: data.map(({ id }) => id), total };
    };

    expect(
      await ids({
        filterField: 'adjustedByEmail',
        filterOperator: 'equals',
        filterValue: 'bob@example.com',
      }),
    ).toEqual({ ids: ['a1'], total: 1 });
    expect(
      await ids({
        filterField: 'note',
        filterOperator: 'contains',
        filterValue: '客訴',
      }),
    ).toEqual({ ids: ['a2'], total: 1 });
    expect(await ids({ quickFilterValue: 'bob@' })).toEqual({
      ids: ['a3', 'a2', 'a1'],
      total: 3,
    });
    expect(await ids({ quickFilterValue: '漏掉' })).toEqual({
      ids: ['a1'],
      total: 1,
    });
    expect(
      await ids({ sortBy: 'adjustedByEmail', sortDirection: 'asc' }),
    ).toEqual({ ids: ['a2', 'a1', 'a3'], total: 3 });
  });

  it('退款收回的列沒有到期日，篩選與排序也一致', async () => {
    const expiresAt = new Date('2026-12-31T00:00:00Z');
    const createdAt = new Date('2026-02-01T00:00:00Z');
    await db.insert(pointTransaction).values(
      [
        { id: 'earn', points: 10, type: 'earn' as const },
        { id: 'revoke', points: -4, type: 'revoke' as const },
      ].map((row) => ({
        createdAt,
        expiresAt,
        organizationId: ORG,
        userId: 'amy',
        ...row,
      })),
    );

    const rows = async (
      query: Parameters<typeof service.findAllForOrganization>[1],
    ) =>
      (await service.findAllForOrganization('biru', query)).data.map(
        ({ expiresAt, id }) => [id, expiresAt],
      );

    for (const sortDirection of ['asc', 'desc'] as const)
      expect(await rows({ sortBy: 'expiresAt', sortDirection })).toEqual([
        ['earn', expiresAt],
        ['revoke', null],
      ]);
    expect(
      await rows({ filterField: 'expiresAt', filterOperator: 'isEmpty' }),
    ).toEqual([['revoke', null]]);
    expect(
      await rows({
        filterField: 'expiresAt',
        filterOperator: 'is',
        filterValue: '2026-12-31',
      }),
    ).toEqual([['earn', expiresAt]]);
  });

  it('收回本店已取消訂單的點數，且不列出他店與品牌層的明細', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await addPaidOrder('o2', OTHER_ORG, 'amy');
    await syncOrganization();
    await syncOrganization(OTHER_ORG);
    await client.query(
      `update "order" set order_status = 'OrderCancelled' where id in ('o1', 'o2')`,
    );
    await db.insert(pointTransaction).values({
      id: 'redeem',
      points: -5,
      type: 'redeem',
      userId: 'amy',
    });

    await syncOrganization();
    const result = await service.findAllForOrganization('biru');

    expect(result.data).toEqual([]);
    expect(
      (await db.select().from(pointTransaction)).map(({ id }) => id),
    ).toContain('redeem');
    expect(
      await db
        .select()
        .from(pointTransaction)
        .where(eq(pointTransaction.organizationId, OTHER_ORG)),
    ).toHaveLength(1);
  });

  it('收回已取消訂單時，同時被兌換掉的點數也算進欠點', async () => {
    await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
    await syncOrganization();
    await client.query(
      `update point_transaction set remaining_points = 30 where order_id = 'o1'`,
    );
    await client.query(
      `update "order" set order_status = 'OrderCancelled' where id = 'o1'`,
    );
    const transaction = db.transaction.bind(db);
    const spy = vi
      .spyOn(db, 'transaction')
      .mockImplementationOnce(async (run, config) => {
        await client.query(
          `update point_transaction set remaining_points = 0 where order_id = 'o1'`,
        );
        return transaction(run, config);
      });
    onTestFinished(() => spy.mockRestore());

    await syncOrganization();

    expect(
      await db
        .select({
          remainingPoints: pointTransaction.remainingPoints,
          type: pointTransaction.type,
        })
        .from(pointTransaction)
        .where(eq(pointTransaction.orderId, 'o1'))
        .orderBy(pointTransaction.type),
    ).toEqual([
      { remainingPoints: 0, type: 'earn' },
      { remainingPoints: -100, type: 'revoke' },
    ]);
  });

  it('同時收回兩次已取消訂單，部分使用的點數只扣一次', async () => {
    await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
    await syncOrganization();
    await client.query(
      `update point_transaction set remaining_points = 30 where order_id = 'o1'`,
    );
    await client.query(
      `update "order" set order_status = 'OrderCancelled' where id = 'o1'`,
    );

    await Promise.all([syncOrganization(), syncOrganization()]);

    expect(
      await db
        .select({
          remainingPoints: pointTransaction.remainingPoints,
          type: pointTransaction.type,
        })
        .from(pointTransaction)
        .where(eq(pointTransaction.orderId, 'o1'))
        .orderBy(pointTransaction.type),
    ).toEqual([
      { remainingPoints: 0, type: 'earn' },
      { remainingPoints: -70, type: 'revoke' },
    ]);
  });

  describe('欠點', () => {
    const spendAll = async (orderId: string) => {
      const [earn] = await db
        .select()
        .from(pointTransaction)
        .where(eq(pointTransaction.orderId, orderId));
      await db
        .update(pointTransaction)
        .set({ remainingPoints: 0 })
        .where(eq(pointTransaction.id, earn.id));
      await db.insert(pointTransaction).values({
        id: `redeem-${orderId}`,
        points: -earn.remainingPoints,
        type: 'redeem',
        userId: earn.userId,
      });
    };

    const remainingByType = (orderId: string) =>
      db
        .select({
          remainingPoints: pointTransaction.remainingPoints,
          type: pointTransaction.type,
        })
        .from(pointTransaction)
        .where(eq(pointTransaction.orderId, orderId))
        .orderBy(pointTransaction.type);

    const balanceAt = async (now: string) => {
      vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] });
      try {
        return (await service.getAllMine('amy')).balance;
      } finally {
        vi.useRealTimers();
      }
    };

    it('已取消訂單的點數全部兌換掉時也收回，成為欠點且不重複收回', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await syncOrganization();
      await spendAll('o1');
      await client.query(
        `update "order" set order_status = 'OrderCancelled' where id = 'o1'`,
      );

      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(-100);
      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(-100);
    });

    it('退款造成的欠點過了收回列的到期日仍計入餘額', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await syncOrganization();
      await spendAll('o1');
      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: true,
        orderId: 'o1',
        refundedRatio: 1,
      });

      expect(await balanceAt('2027-03-01T00:00:00Z')).toBe(-100);
    });

    it('欠點從之後取得的點數抵扣，那筆點數到期後餘額為 0 而不是負數', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await syncOrganization();
      await client.query(
        `update point_transaction set remaining_points = 30 where order_id = 'o1'`,
      );
      await client.query(
        `update "order" set order_status = 'OrderCancelled' where id = 'o1'`,
      );
      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(-70);

      await addPaidOrder('o2', ORG, 'amy', {
        paymentDate: '2026-03-01',
        unitPrice: '1000',
      });
      await syncOrganizations();
      await syncOrganizations();

      expect(await remainingByType('o1')).toEqual([
        { remainingPoints: 0, type: 'earn' },
        { remainingPoints: 0, type: 'revoke' },
      ]);
      expect(await remainingByType('o2')).toEqual([
        { remainingPoints: 30, type: 'earn' },
      ]);
      expect(await balanceAt('2027-03-02T00:00:00Z')).toBe(0);
    });

    it('舊版直接記在 earn 上的欠點，之後取得點數時改為收回列並抵扣，且不重複收回', async () => {
      await addPaidOrder('o1', ORG, 'amy', {
        orderStatus: 'OrderCancelled',
        unitPrice: '1000',
      });
      await db.insert(pointTransaction).values({
        id: 'legacy',
        expiresAt: new Date('2027-02-01T15:59:59.999Z'),
        orderId: 'o1',
        organizationId: ORG,
        points: 100,
        remainingPoints: -70,
        type: 'earn',
        userId: 'amy',
      });
      await addPaidOrder('o2', ORG, 'amy', { unitPrice: '1000' });

      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(30);
      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(30);
      expect(await remainingByType('o1')).toEqual([
        { remainingPoints: 0, type: 'earn' },
        { remainingPoints: 0, type: 'revoke' },
      ]);
      expect(await remainingByType('o2')).toEqual([
        { remainingPoints: 30, type: 'earn' },
      ]);
    });

    it('舊版 earn 上的欠點已有收回列時，之後取得點數直接抵扣 earn，不再新增收回列', async () => {
      await addPaidOrder('o1', ORG, 'amy', {
        orderStatus: 'OrderCancelled',
        unitPrice: '1000',
      });
      await db.insert(pointTransaction).values([
        {
          id: 'legacy',
          createdAt: new Date('2026-02-01T00:00:00Z'),
          expiresAt: new Date('2027-02-01T15:59:59.999Z'),
          orderId: 'o1',
          organizationId: ORG,
          points: 100,
          remainingPoints: -70,
          type: 'earn',
          userId: 'amy',
        },
        {
          id: 'legacy-revoke',
          createdAt: new Date('2026-03-01T00:00:00Z'),
          expiresAt: new Date('2027-02-01T15:59:59.999Z'),
          orderId: 'o1',
          organizationId: ORG,
          points: -100,
          remainingPoints: -100,
          type: 'revoke',
          userId: 'amy',
        },
      ]);
      await addPaidOrder('o2', ORG, 'amy', { unitPrice: '1000' });

      await syncOrganizations();
      await syncOrganizations();

      expect(await remainingByType('o1')).toEqual([
        { remainingPoints: 0, type: 'earn' },
        { remainingPoints: -70, type: 'revoke' },
      ]);
      expect(await remainingByType('o2')).toEqual([
        { remainingPoints: 0, type: 'earn' },
      ]);
    });

    it('舊版直接記在 earn 上的欠點遇到部分退款，不再多記一筆欠點', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await db.insert(pointTransaction).values({
        id: 'legacy',
        expiresAt: new Date('2027-02-01T15:59:59.999Z'),
        orderId: 'o1',
        organizationId: ORG,
        points: 100,
        remainingPoints: -70,
        type: 'earn',
        userId: 'amy',
      });

      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: false,
        orderId: 'o1',
        refundedRatio: 0.5,
      });

      const rows = await db
        .select()
        .from(pointTransaction)
        .where(eq(pointTransaction.orderId, 'o1'));
      expect(
        rows
          .filter(({ type }) => type === 'revoke')
          .reduce((total, row) => total - row.points, 0),
      ).toBe(100);
      expect(rows.reduce((total, row) => total + row.remainingPoints, 0)).toBe(
        -70,
      );
    });

    it('現金訂單退回未付款時不收回已用掉的點數，再付款不重複入點，取消後只收回一次', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await syncOrganizations();
      await client.query(
        `update point_transaction set remaining_points = 70 where order_id = 'o1'`,
      );

      await client.query(
        `update "order" set order_status = 'OrderPaymentDue', payment_date = null, amount_per_point = null where id = 'o1'`,
      );
      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(70);
      expect(await remainingByType('o1')).toEqual([
        { remainingPoints: 70, type: 'earn' },
      ]);

      await client.query(
        `update "order" set order_status = 'OrderProcessing', payment_date = '2026-02-02', amount_per_point = 10 where id = 'o1'`,
      );
      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(70);
      expect(await remainingByType('o1')).toEqual([
        { remainingPoints: 70, type: 'earn' },
      ]);

      await client.query(
        `update "order" set order_status = 'OrderCancelled' where id = 'o1'`,
      );
      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(-30);
      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(-30);
      expect(await remainingByType('o1')).toEqual([
        { remainingPoints: 0, type: 'earn' },
        { remainingPoints: -30, type: 'revoke' },
      ]);
    });

    it('退款時會員還有其他點數就立即抵扣，不留下欠點', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await addPaidOrder('o2', OTHER_ORG, 'amy', { unitPrice: '1000' });
      await syncOrganizations();
      await client.query(
        `update point_transaction set remaining_points = 30 where order_id = 'o1'`,
      );

      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: true,
        orderId: 'o1',
        refundedRatio: 1,
      });

      expect((await service.getAllMine('amy')).balance).toBe(30);
      expect(
        await db
          .select()
          .from(pointTransaction)
          .where(lt(pointTransaction.remainingPoints, 0)),
      ).toEqual([]);
      expect(await remainingByType('o2')).toEqual([
        { remainingPoints: 30, type: 'earn' },
      ]);
    });
  });

  describe('扣點明細', () => {
    const lotOf = async (orderId: string) => {
      const [lot] = await db
        .select()
        .from(pointTransaction)
        .where(
          and(
            eq(pointTransaction.orderId, orderId),
            eq(pointTransaction.type, 'earn'),
          ),
        );
      return lot;
    };

    const revokeOf = async (orderId: string) => {
      const [row] = await db
        .select()
        .from(pointTransaction)
        .where(
          and(
            eq(pointTransaction.orderId, orderId),
            eq(pointTransaction.type, 'revoke'),
          ),
        );
      return row;
    };

    const allocations = () =>
      db
        .select({
          consumerTransactionId: pointAllocation.consumerTransactionId,
          kind: pointAllocation.kind,
          points: pointAllocation.points,
          sourceOrganizationId: pointAllocation.sourceOrganizationId,
          sourceTransactionId: pointAllocation.sourceTransactionId,
          userId: pointAllocation.userId,
        })
        .from(pointAllocation)
        .orderBy(pointAllocation.kind, pointAllocation.sourceTransactionId);

    const expectLotsAllocated = async () => {
      const [lots, rows] = await Promise.all([
        db
          .select()
          .from(pointTransaction)
          .where(
            and(
              inArray(pointTransaction.type, ['earn', 'adjust']),
              gt(pointTransaction.points, 0),
            ),
          ),
        db.select().from(pointAllocation),
      ]);
      expect(lots.length).toBeGreaterThan(0);
      for (const lot of lots)
        expect(
          rows
            .filter((row) => row.sourceTransactionId === lot.id)
            .reduce((sum, row) => sum + row.points, 0),
        ).toBe(lot.points - lot.remainingPoints);
    };

    const redeemFor = async (pointsCost: number) => {
      await client.query(
        `insert into coupon (id, code, discount_type, discount_value, points_cost) values ('alloc', 'ALLOC', 'fixed', 10, $1)
         on conflict (id) do update set points_cost = excluded.points_cost`,
        [pointsCost],
      );
      await service.redeem('amy', 'alloc');
      const [row] = await db
        .select()
        .from(pointTransaction)
        .where(eq(pointTransaction.type, 'redeem'));
      return row;
    };

    it('兌換依扣點順序記下每筆被扣的點數與發點門市', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await addPaidOrder('o2', OTHER_ORG, 'amy', { paymentDate: '2026-03-01' });

      await syncOrganizations();
      const redeemed = await redeemFor(15);

      const rows = await allocations();
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            consumerTransactionId: redeemed.id,
            kind: 'redeem',
            points: 10,
            sourceOrganizationId: ORG,
            sourceTransactionId: (await lotOf('o1')).id,
            userId: 'amy',
          },
          {
            consumerTransactionId: redeemed.id,
            kind: 'redeem',
            points: 5,
            sourceOrganizationId: OTHER_ORG,
            sourceTransactionId: (await lotOf('o2')).id,
            userId: 'amy',
          },
        ]),
      );
      await expectLotsAllocated();
    });

    it('部分退款收回記在收回列，來源是該訂單的點數', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await syncOrganizations();

      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: false,
        orderId: 'o1',
        refundedRatio: 0.5,
      });

      expect(await allocations()).toEqual([
        {
          consumerTransactionId: (await revokeOf('o1')).id,
          kind: 'revoke',
          points: 5,
          sourceOrganizationId: ORG,
          sourceTransactionId: (await lotOf('o1')).id,
          userId: 'amy',
        },
      ]);
      await expectLotsAllocated();
    });

    it('全額退款收不回的部分立即從他店點數抵扣，記為 settle', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await addPaidOrder('o2', OTHER_ORG, 'amy', {
        paymentDate: '2026-03-01',
        unitPrice: '1000',
      });
      await syncOrganizations();
      const redeemed = await redeemFor(70);

      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: true,
        orderId: 'o1',
        refundedRatio: 1,
      });

      const [o1, o2, revoked] = [
        await lotOf('o1'),
        await lotOf('o2'),
        await revokeOf('o1'),
      ];
      expect(await allocations()).toEqual([
        {
          consumerTransactionId: redeemed.id,
          kind: 'redeem',
          points: 70,
          sourceOrganizationId: ORG,
          sourceTransactionId: o1.id,
          userId: 'amy',
        },
        {
          consumerTransactionId: revoked.id,
          kind: 'revoke',
          points: 30,
          sourceOrganizationId: ORG,
          sourceTransactionId: o1.id,
          userId: 'amy',
        },
        {
          consumerTransactionId: revoked.id,
          kind: 'settle',
          points: 70,
          sourceOrganizationId: OTHER_ORG,
          sourceTransactionId: o2.id,
          userId: 'amy',
        },
      ]);
      await expectLotsAllocated();
    });

    it('取消訂單收回剩餘點數記為 cancel，欠點之後從新取得的點數抵扣', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await syncOrganizations();
      await redeemFor(70);
      await client.query(
        `update "order" set order_status = 'OrderCancelled' where id = 'o1'`,
      );
      await syncOrganizations();
      await addPaidOrder('o2', OTHER_ORG, 'amy', {
        paymentDate: '2026-03-01',
        unitPrice: '1000',
      });

      await syncOrganizations();
      expect((await service.getAllMine('amy')).balance).toBe(30);

      const revoked = await revokeOf('o1');
      expect(revoked.remainingPoints).toBe(0);
      expect(
        (await allocations()).filter(({ kind }) => kind !== 'redeem'),
      ).toEqual([
        {
          consumerTransactionId: revoked.id,
          kind: 'cancel',
          points: 30,
          sourceOrganizationId: ORG,
          sourceTransactionId: (await lotOf('o1')).id,
          userId: 'amy',
        },
        {
          consumerTransactionId: revoked.id,
          kind: 'settle',
          points: 70,
          sourceOrganizationId: OTHER_ORG,
          sourceTransactionId: (await lotOf('o2')).id,
          userId: 'amy',
        },
      ]);
      await expectLotsAllocated();
    });

    it('補點抵扣欠點時來源是補點列', async () => {
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await syncOrganizations();
      await redeemFor(100);
      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: true,
        orderId: 'o1',
        refundedRatio: 1,
      });

      const created = await service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '補償', points: 40 },
        'bob',
        'admin',
      );

      expect(
        (await allocations()).filter(({ kind }) => kind === 'settle'),
      ).toEqual([
        {
          consumerTransactionId: (await revokeOf('o1')).id,
          kind: 'settle',
          points: 40,
          sourceOrganizationId: ORG,
          sourceTransactionId: created.id,
          userId: 'amy',
        },
      ]);
      await expectLotsAllocated();
    });

    it('人工扣點記在扣點列，只扣本店的點數', async () => {
      await addPaidOrder('o1', ORG, 'amy');
      await addPaidOrder('o2', OTHER_ORG, 'amy');

      await syncOrganizations();
      const created = await service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '誤發', points: -4 },
        'bob',
        'admin',
      );

      expect(await allocations()).toEqual([
        {
          consumerTransactionId: created.id,
          kind: 'adjust',
          points: 4,
          sourceOrganizationId: ORG,
          sourceTransactionId: (await lotOf('o1')).id,
          userId: 'amy',
        },
      ]);
      await expectLotsAllocated();
    });

    it('舊版 earn 上的欠點改為收回列後抵扣，明細的使用方是新的收回列', async () => {
      await addPaidOrder('o1', ORG, 'amy', {
        orderStatus: 'OrderCancelled',
        unitPrice: '1000',
      });
      await db.insert(pointTransaction).values({
        id: 'legacy',
        expiresAt: new Date('2027-02-01T15:59:59.999Z'),
        orderId: 'o1',
        organizationId: ORG,
        points: 100,
        remainingPoints: -70,
        type: 'earn',
        userId: 'amy',
      });
      await addPaidOrder('o2', OTHER_ORG, 'amy', { unitPrice: '1000' });

      await syncOrganizations();

      expect(await allocations()).toEqual([
        {
          consumerTransactionId: (await revokeOf('o1')).id,
          kind: 'settle',
          points: 70,
          sourceOrganizationId: OTHER_ORG,
          sourceTransactionId: (await lotOf('o2')).id,
          userId: 'amy',
        },
      ]);
    });

    it('尚未入點的訂單結束時，刪掉的欠點已抵扣的他店點數退回原本那筆', async () => {
      await addPaidOrder('o2', OTHER_ORG, 'amy', { unitPrice: '1000' });
      await syncOrganizations();
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: false,
        orderId: 'o1',
        refundedRatio: 0.5,
      });
      expect((await lotOf('o2')).remainingPoints).toBe(50);

      await client.query(
        `update "order" set order_status = 'OrderReturned' where id = 'o1'`,
      );
      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: true,
        orderId: 'o1',
        refundedRatio: 1,
      });

      expect(await revokeOf('o1')).toBeUndefined();
      expect((await lotOf('o2')).remainingPoints).toBe(100);
      expect(await allocations()).toEqual([]);
      expect((await service.getAllMine('amy')).balance).toBe(100);
      await expectLotsAllocated();
    });

    it('多次部分退款從同一筆點數抵扣時，全部退回', async () => {
      await addPaidOrder('o2', OTHER_ORG, 'amy', { unitPrice: '1000' });
      await syncOrganizations();
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      for (const refundedRatio of [0.3, 0.6])
        await service.revokeForOrder(db as unknown as DrizzleDB, {
          orderBecomesTerminal: false,
          orderId: 'o1',
          refundedRatio,
        });
      expect((await lotOf('o2')).remainingPoints).toBe(40);

      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: true,
        orderId: 'o1',
        refundedRatio: 1,
      });

      expect((await lotOf('o2')).remainingPoints).toBe(100);
      expect(await allocations()).toEqual([]);
    });

    it('扣點明細上線前就抵扣掉的部分無從退回，記下警告', async () => {
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      await addPaidOrder('o1', ORG, 'amy', {
        orderStatus: 'OrderReturned',
        unitPrice: '1000',
      });
      await db.insert(pointTransaction).values({
        id: 'legacy-revoke',
        orderId: 'o1',
        organizationId: ORG,
        points: -50,
        remainingPoints: -20,
        type: 'revoke',
        userId: 'amy',
      });

      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: true,
        orderId: 'o1',
        refundedRatio: 1,
      });

      expect(await revokeOf('o1')).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('30'));
      warn.mockRestore();
    });

    it('退回的點數先抵扣會員其他未抵完的欠點', async () => {
      await addPaidOrder('o2', OTHER_ORG, 'amy', { unitPrice: '1000' });
      await syncOrganizations();
      await addPaidOrder('o1', ORG, 'amy', { unitPrice: '1000' });
      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: false,
        orderId: 'o1',
        refundedRatio: 1,
      });
      await db.insert(pointTransaction).values({
        id: 'debt',
        organizationId: ORG,
        points: -30,
        remainingPoints: -30,
        type: 'revoke',
        userId: 'amy',
      });

      await client.query(
        `update "order" set order_status = 'OrderReturned' where id = 'o1'`,
      );
      await service.revokeForOrder(db as unknown as DrizzleDB, {
        orderBecomesTerminal: true,
        orderId: 'o1',
        refundedRatio: 1,
      });

      expect((await lotOf('o2')).remainingPoints).toBe(70);
      expect(await allocations()).toEqual([
        {
          consumerTransactionId: 'debt',
          kind: 'settle',
          points: 30,
          sourceOrganizationId: OTHER_ORG,
          sourceTransactionId: (await lotOf('o2')).id,
          userId: 'amy',
        },
      ]);
      expect((await service.getAllMine('amy')).balance).toBe(70);
      await expectLotsAllocated();
    });
  });

  it('依會員 email 篩選', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await addPaidOrder('o2', ORG, 'bob');

    await syncOrganization();
    const result = await service.findAllForOrganization('biru', {
      filterField: 'userEmail',
      filterOperator: 'contains',
      filterValue: 'bob',
    });

    expect(result.data.map(({ userEmail }) => userEmail)).toEqual([
      'bob@example.com',
    ]);
    expect(result.total).toBe(1);
  });

  it('可依訂單編號篩選、快速搜尋與排序，沒有訂單的補點排在最後', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await addPaidOrder('o2', ORG, 'bob');
    await client.exec(
      `update "order" set confirmation_number = case id when 'o1' then 'BIRUBBB' else 'BIRUAAA' end`,
    );
    await syncOrganization();
    const adjusted = await service.adjustForOrganization(
      'biru',
      { email: 'amy@example.com', note: '客訴補償', points: 5 },
      'bob',
      'admin',
    );
    expect(adjusted.confirmationNumber).toBeNull();

    const o1 = {
      data: [
        expect.objectContaining({
          confirmationNumber: 'BIRUBBB',
          orderNumber: 'o1',
        }),
      ],
      total: 1,
    };
    expect(
      await service.findAllForOrganization('biru', {
        filterField: 'confirmationNumber',
        filterOperator: 'equals',
        filterValue: 'BIRUBBB',
      }),
    ).toEqual(o1);
    expect(
      await service.findAllForOrganization('biru', {
        quickFilterValue: 'birubbb',
      }),
    ).toEqual(o1);

    for (const [sortDirection, expected] of [
      ['asc', ['BIRUAAA', 'BIRUBBB', null]],
      ['desc', ['BIRUBBB', 'BIRUAAA', null]],
    ] as const) {
      const { data } = await service.findAllForOrganization('biru', {
        sortBy: 'confirmationNumber',
        sortDirection,
      });
      expect(data.map((row) => row.confirmationNumber)).toEqual(expected);
    }
  });

  it('補點記下原因與操作者，列入本店明細與會員餘額', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await syncOrganizations();
    const created = await service.adjustForOrganization(
      'biru',
      { email: 'AMY@example.com', note: ' 客訴補償 ', points: 30 },
      'bob',
      'admin',
    );

    expect(created).toEqual(
      expect.objectContaining({
        note: '客訴補償',
        points: 30,
        remainingPoints: 30,
        type: 'adjust',
        userEmail: 'amy@example.com',
      }),
    );
    const [row] = await db
      .select()
      .from(pointTransaction)
      .where(eq(pointTransaction.id, created.id));
    expect(row).toEqual(
      expect.objectContaining({ adjustedBy: 'bob', organizationId: ORG }),
    );
    expect((await service.findAllForOrganization('biru')).data).toContainEqual(
      expect.objectContaining({ id: created.id, note: '客訴補償' }),
    );
    expect((await service.getAllMine('amy')).balance).toBe(40);
  });

  it('補扣點列出調整人的姓名與 email，其他明細為 null', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await syncOrganization();
    await db
      .update(schema.user)
      .set({ name: 'Bob 店長' })
      .where(eq(schema.user.id, 'bob'));
    const created = await service.adjustForOrganization(
      'biru',
      { email: 'amy@example.com', note: '客訴補償', points: 30 },
      'bob',
      'admin',
    );

    expect(created).toEqual(
      expect.objectContaining({
        adjustedByEmail: 'bob@example.com',
        adjustedByName: 'Bob 店長',
      }),
    );
    const { data } = await service.findAllForOrganization('biru');
    expect(data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          adjustedByEmail: 'bob@example.com',
          adjustedByName: 'Bob 店長',
          id: created.id,
          isReward: false,
          type: 'adjust',
          userEmail: 'amy@example.com',
        }),
        expect.objectContaining({
          adjustedByEmail: null,
          adjustedByName: null,
          type: 'earn',
        }),
      ]),
    );
    expect(data).toHaveLength(2);
    await db
      .update(pointTransaction)
      .set({ adjustedBy: null })
      .where(eq(pointTransaction.id, created.id));
    expect((await service.findAllForOrganization('biru')).data).toContainEqual(
      expect.objectContaining({
        adjustedByName: null,
        id: created.id,
        isReward: true,
      }),
    );
  });

  it('扣點只從本店剩餘點數扣', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await addPaidOrder('o2', OTHER_ORG, 'amy');

    await syncOrganizations();
    const created = await service.adjustForOrganization(
      'biru',
      { email: 'amy@example.com', note: '誤發', points: -4 },
      'bob',
      'admin',
    );

    expect(created).toEqual(
      expect.objectContaining({ points: -4, remainingPoints: 0 }),
    );
    const earned = await db
      .select({
        organizationId: pointTransaction.organizationId,
        remainingPoints: pointTransaction.remainingPoints,
      })
      .from(pointTransaction)
      .where(eq(pointTransaction.type, 'earn'));
    expect(earned).toEqual(
      expect.arrayContaining([
        { organizationId: ORG, remainingPoints: 6 },
        { organizationId: OTHER_ORG, remainingPoints: 10 },
      ]),
    );
    expect((await service.getAllMine('amy')).balance).toBe(16);
  });

  it('扣點時到期與取得時間相同的點數依 id 扣，與兌換的扣點順序一致', async () => {
    for (const id of ['lot-b', 'lot-a'])
      await client.query(
        `insert into point_transaction (id, user_id, organization_id, type, points, remaining_points, expires_at, created_at)
         values ($1, 'amy', $2, 'adjust', 5, 5, '2027-02-01T15:59:59.999Z', '2026-02-01T00:00:00Z')`,
        [id, ORG],
      );

    await service.adjustForOrganization(
      'biru',
      { email: 'amy@example.com', note: '誤發', points: -3 },
      'bob',
      'admin',
    );

    const lots = await db
      .select({
        id: pointTransaction.id,
        remainingPoints: pointTransaction.remainingPoints,
      })
      .from(pointTransaction)
      .where(inArray(pointTransaction.id, ['lot-a', 'lot-b']))
      .orderBy(pointTransaction.id);
    expect(lots).toEqual([
      { id: 'lot-a', remainingPoints: 2 },
      { id: 'lot-b', remainingPoints: 5 },
    ]);
  });

  it('扣點超過本店剩餘點數時拒絕並說明最多能扣多少，不動任何明細', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await addPaidOrder('o2', OTHER_ORG, 'amy');

    await syncOrganizations();
    const t = vi.fn((key: string) => key);
    const current = vi
      .spyOn(I18nContext, 'current')
      .mockReturnValue({ t } as unknown as I18nContext);
    await expect(
      service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '誤發', points: -11 },
        'bob',
        'admin',
      ),
    ).rejects.toMatchObject({ response: { code: 'adjustInsufficient' } });
    current.mockRestore();
    expect(t).toHaveBeenCalledWith('common.points.adjustInsufficient', {
      args: { available: 10 },
    });
    expect(
      (await db.select().from(pointTransaction)).map(
        ({ remainingPoints, type }) => ({ remainingPoints, type }),
      ),
    ).toEqual([
      { remainingPoints: 10, type: 'earn' },
      { remainingPoints: 10, type: 'earn' },
    ]);
  });

  it('單筆超過 NT$3,000 換算點數時只有 owner 能補點或扣點', async () => {
    await addPaidOrder('o1', ORG, 'amy');

    await expect(
      service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '補償', points: 61 },
        'bob',
        'admin',
      ),
    ).rejects.toMatchObject({ response: { code: 'adjustOwnerOnly' } });
    await expect(
      service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '誤發', points: -61 },
        'bob',
        'member',
      ),
    ).rejects.toMatchObject({ response: { code: 'adjustOwnerOnly' } });
    expect(
      await service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '補償', points: 60 },
        'bob',
        'admin',
      ),
    ).toEqual(expect.objectContaining({ points: 60 }));
    expect(
      await service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '活動', points: 61 },
        'bob',
        'owner',
      ),
    ).toEqual(expect.objectContaining({ points: 61 }));
  });

  it('補扣點上限依每 50 元 1 點換算為 60 點，不讀資料庫的舊設定', async () => {
    for (const amountPerPoint of [null, '1.1', '0']) {
      await client.query(`update point_setting set amount_per_point = $1`, [
        amountPerPoint,
      ]);
      await expect(service.getAdjustmentLimit(ORG, 'admin')).resolves.toEqual({
        ownerOnlyAbovePoints: 60,
      });
    }
  });

  it('owner 不受補扣點上限限制，上限回傳 null', async () => {
    for (const role of ['owner', 'admin,owner']) {
      await expect(service.getAdjustmentLimit(ORG, role)).resolves.toEqual({
        ownerOnlyAbovePoints: null,
      });
    }
  });

  it('非 owner 可補扣到上限為止，超過上限拒絕', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await client.exec(`update point_setting set amount_per_point = 1.1`);
    const { ownerOnlyAbovePoints } = await service.getAdjustmentLimit(
      ORG,
      'admin',
    );
    if (ownerOnlyAbovePoints === null) throw new Error('admin has a limit');

    expect(
      await service.adjustForOrganization(
        'biru',
        {
          email: 'amy@example.com',
          note: '補償',
          points: ownerOnlyAbovePoints,
        },
        'bob',
        'admin',
      ),
    ).toEqual(expect.objectContaining({ points: ownerOnlyAbovePoints }));
    await expect(
      service.adjustForOrganization(
        'biru',
        {
          email: 'amy@example.com',
          note: '補償',
          points: ownerOnlyAbovePoints + 1,
        },
        'bob',
        'admin',
      ),
    ).rejects.toMatchObject({ response: { code: 'adjustOwnerOnly' } });
  });

  it('門市幣別沒有設定規則時不估點也不給補扣點上限，不會當成台幣', async () => {
    expect(() => service.estimatePoints(1000, 0, 'JPY')).toThrow('JPY');

    await client.exec(
      `update organization set currency = 'JPY' where id = '${ORG}'`,
    );
    await addPaidOrder('unpaid', ORG, 'amy', {
      orderStatus: 'OrderPaymentDue',
      paymentDate: null,
    });
    await expect(service.expectedPoints(['unpaid'])).rejects.toThrow('JPY');
    await expect(service.getAdjustmentLimit(ORG, 'admin')).rejects.toThrow(
      'JPY',
    );
  });

  it('不能調整自己的點數', async () => {
    await expect(
      service.adjustForOrganization(
        'biru',
        { email: 'bob@example.com', note: '補償', points: 5 },
        'bob',
        'admin',
      ),
    ).rejects.toMatchObject({ response: { code: 'adjustSelf' } });
  });

  it('資料庫沒有啟用時間時仍可調整點數', async () => {
    await client.exec(
      `update point_setting set amount_per_point = null, points_enabled_at = null`,
    );
    await addPaidOrder('o1', ORG, 'amy');

    expect(
      await service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '補償', points: 5 },
        'bob',
        'admin',
      ),
    ).toEqual(expect.objectContaining({ points: 5 }));
  });

  it('找不到 email 對應的會員時回 404', async () => {
    await expect(
      service.adjustForOrganization(
        'biru',
        { email: 'nobody@example.com', note: '補償', points: 5 },
        'bob',
        'admin',
      ),
    ).rejects.toMatchObject({ response: { code: 'memberNotFound' } });
  });

  it('不是本店顧客的會員與不存在的 email 一樣回 404，owner 也一樣', async () => {
    await client.query(
      `insert into "user" (id, name, email, first_name) values ('cat', 'cat', 'cat@example.com', 'cat')`,
    );
    await addPaidOrder('o1', OTHER_ORG, 'cat');
    await addPaidOrder('o2', ORG, 'cat', { paymentDate: null });

    for (const [email, role] of [
      ['cat@example.com', 'admin'],
      ['cat@example.com', 'owner'],
      ['nobody@example.com', 'admin'],
    ])
      await expect(
        service.adjustForOrganization(
          'biru',
          { email, note: '補償', points: 5 },
          'bob',
          role,
        ),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'memberNotFound' },
      });
    expect(
      await db
        .select()
        .from(pointTransaction)
        .where(eq(pointTransaction.type, 'adjust')),
    ).toEqual([]);
  });

  it('在本店有已付款訂單或本店點數明細的會員可以調整', async () => {
    await client.query(
      `insert into "user" (id, name, email, first_name) values ('cat', 'cat', 'cat@example.com', 'cat')`,
    );
    await addPaidOrder('o1', ORG, 'amy');
    await db.insert(pointTransaction).values({
      id: 'old',
      organizationId: ORG,
      points: 3,
      remainingPoints: 3,
      type: 'adjust',
      userId: 'cat',
    });

    for (const email of ['amy@example.com', 'cat@example.com'])
      expect(
        await service.adjustForOrganization(
          'biru',
          { email, note: '補償', points: 5 },
          'bob',
          'admin',
        ),
      ).toEqual(expect.objectContaining({ points: 5, userEmail: email }));
  });

  it('owner 當天已補點超過上限後，非 owner 當天再補 1 點也拒絕', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await service.adjustForOrganization(
      'biru',
      { email: 'amy@example.com', note: '活動', points: 500 },
      'bob',
      'owner',
    );

    await expect(
      service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '補償', points: 1 },
        'bob',
        'admin',
      ),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'adjustOwnerOnly' },
    });
  });

  it('非 owner 對同一會員在同一個台灣日的補扣點合計不能超過上限，隔天重新計算，owner 不受限', async () => {
    await addPaidOrder('o1', ORG, 'amy');
    await addPaidOrder('o2', OTHER_ORG, 'amy');
    vi.useFakeTimers({ now: new Date('2026-11-04T15:00:00Z') });
    try {
      await service.adjustForOrganization(
        'biru',
        { email: 'amy@example.com', note: '補償', points: 40 },
        'bob',
        'admin',
      );
      vi.setSystemTime(new Date('2026-11-04T15:59:00Z'));
      await expect(
        service.adjustForOrganization(
          'biru',
          { email: 'amy@example.com', note: '誤發', points: -21 },
          'bob',
          'member',
        ),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'adjustOwnerOnly' },
      });
      await service.adjustForOrganization(
        'other',
        { email: 'amy@example.com', note: '補償', points: 60 },
        'bob',
        'admin',
      );
      expect(
        await service.adjustForOrganization(
          'biru',
          { email: 'amy@example.com', note: '補償', points: 20 },
          'bob',
          'admin',
        ),
      ).toEqual(expect.objectContaining({ points: 20 }));
      expect(
        await service.adjustForOrganization(
          'biru',
          { email: 'amy@example.com', note: '活動', points: 500 },
          'bob',
          'owner',
        ),
      ).toEqual(expect.objectContaining({ points: 500 }));

      vi.setSystemTime(new Date('2026-11-04T16:00:00Z'));
      expect(
        await service.adjustForOrganization(
          'biru',
          { email: 'amy@example.com', note: '補償', points: 60 },
          'bob',
          'admin',
        ),
      ).toEqual(expect.objectContaining({ points: 60 }));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('PointsService.redeem', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PointsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PointsService(
      db as unknown as DrizzleDB,
      {} as MailsService,
      new MemberTiersService(db as unknown as DrizzleDB),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate point_transaction, coupon, "user" cascade');
    await client.query(
      `insert into "user" (id, name, email, first_name) values ($1, '王小明', 'a@example.com', '小明')`,
      [USER],
    );
    await client.exec(
      `insert into coupon (id, code, discount_type, discount_value, points_cost, per_user_limit) values ('c1', 'LATTE', 'fixed', 10, 5, 1)`,
    );
    await db.insert(pointTransaction).values({
      id: 'earn',
      points: 20,
      remainingPoints: 20,
      type: 'earn',
      userId: USER,
    });
  });

  it('已達每人兌換上限時拒絕再兌換，不扣點也不發券', async () => {
    await service.redeem(USER, 'c1');

    await expect(service.redeem(USER, 'c1')).rejects.toMatchObject({
      response: { code: 'perUserLimitReached' },
    });
    expect(await db.select().from(schema.userCoupon)).toHaveLength(1);
    const [earn] = await db
      .select()
      .from(pointTransaction)
      .where(eq(pointTransaction.id, 'earn'));
    expect(earn.remainingPoints).toBe(15);
  });

  describe('換到的券的期限', () => {
    beforeEach(() => {
      vi.useFakeTimers({
        now: new Date('2026-12-30T15:30:00Z'),
        toFake: ['Date'],
      });
    });

    afterEach(async () => {
      vi.useRealTimers();
      await client.exec('truncate organization cascade');
    });

    it('從兌換日的隔天起算 90 天，最後一天整天可用', async () => {
      await expect(service.redeem(USER, 'c1')).resolves.toMatchObject({
        expiresAt: new Date('2027-03-30T16:00:00Z'),
      });
    });

    it('最後一天還能折抵，過期後就不能用', async () => {
      const coupons = new CouponsService(
        db as unknown as DrizzleDB,
        {} as OrderPricingService,
      );
      const items = [
        { menuItemId: 'latte', orderQuantity: 1, unitPrice: '100.00' },
      ] as ResolvedOrderItem[];
      const use = () =>
        coupons.getApplicableCoupon('org', 'LATTE', items, USER);
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
           ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      );
      await service.redeem(USER, 'c1');

      vi.setSystemTime(new Date('2027-03-30T15:59:59Z'));
      await expect(use()).resolves.toMatchObject({ coupon: { id: 'c1' } });

      vi.setSystemTime(new Date('2027-03-30T16:00:00Z'));
      await expect(use()).rejects.toMatchObject({
        response: { code: 'expired' },
      });
    });

    it('兌換前就回報幾天內有效', async () => {
      await expect(service.getAllMine(USER)).resolves.toMatchObject({
        redeemedCouponValidDays: 90,
      });
    });
  });

  describe('還能自行取消的預約單給的點數', () => {
    const NOW = new Date('2026-12-24T01:00:00Z');
    const FIRE_AT = new Date('2026-12-24T06:30:00Z');

    beforeEach(async () => {
      vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
          ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      );
      await db.insert(order).values({
        createdAt: NOW,
        customer: { name: '客人' } as typeof order.$inferInsert.customer,
        fireAt: FIRE_AT,
        id: 'reservation',
        mode: 'pickup',
        orderNumber: '1',
        orderStatus: 'OrderProcessing',
        paymentDate: NOW,
        paymentMethod: 'Credit',
        pickupTime: new Date('2026-12-24T07:00:00Z'),
        sellerId: 'org',
        subtotal: '1000',
        userId: USER,
      });
      await db
        .update(pointTransaction)
        .set({ orderId: 'reservation' })
        .where(eq(pointTransaction.id, 'earn'));
    });

    afterEach(async () => {
      vi.useRealTimers();
      await client.exec('truncate "order", organization cascade');
    });

    it('不能換券，開始製作後就可以', async () => {
      await expect(service.redeem(USER, 'c1')).rejects.toMatchObject({
        response: { code: 'heldByOrder' },
      });
      expect(await db.select().from(schema.userCoupon)).toHaveLength(0);

      vi.setSystemTime(new Date(FIRE_AT.getTime() + 60_000));

      await expect(service.redeem(USER, 'c1')).resolves.toMatchObject({
        source: 'redeemed',
      });
    });

    it('有其他點數時只扣其他點數', async () => {
      await db.insert(pointTransaction).values({
        id: 'older',
        points: 5,
        remainingPoints: 5,
        type: 'earn',
        userId: USER,
      });

      await service.redeem(USER, 'c1');

      const lots = await db
        .select({
          id: pointTransaction.id,
          remainingPoints: pointTransaction.remainingPoints,
        })
        .from(pointTransaction)
        .where(eq(pointTransaction.type, 'earn'));
      expect(lots).toEqual(
        expect.arrayContaining([
          { id: 'earn', remainingPoints: 20 },
          { id: 'older', remainingPoints: 0 },
        ]),
      );
    });
  });

  it('確認後價格變了就拒絕兌換並回報新價格，不扣點也不發券', async () => {
    await expect(service.redeem(USER, 'c1', 4)).rejects.toMatchObject({
      status: 400,
      response: { code: 'pointsCostChanged' },
    });
    expect(await db.select().from(schema.userCoupon)).toHaveLength(0);
    const [earn] = await db
      .select()
      .from(pointTransaction)
      .where(eq(pointTransaction.id, 'earn'));
    expect(earn.remainingPoints).toBe(20);

    await service.redeem(USER, 'c1', 5);
    expect(await db.select().from(schema.userCoupon)).toHaveLength(1);
  });

  it('點數商店不列出已達每人兌換上限的優惠券', async () => {
    await client.exec(
      `insert into coupon (id, code, discount_type, discount_value, points_cost) values ('c2', 'MOCHA', 'fixed', 10, 6)`,
    );
    const redeemableIds = async () =>
      (await service.getAllMine(USER)).redeemableCoupons.map(({ id }) => id);

    expect(await redeemableIds()).toEqual(['c1', 'c2']);

    await service.redeem(USER, 'c1');
    await service.redeem(USER, 'c2');

    expect(await redeemableIds()).toEqual(['c2']);
  });

  it('點數商店與兌換結果帶指定品項、需同時點購分類的名稱與份數上限', async () => {
    await client.exec(
      `insert into catalog_section (id, name) values ('food', '{"zh-TW":"餐點"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into coupon (id, code, discount_type, discount_value, points_cost, scope, menu_item_ids, required_menu_section_ids, max_discounted_quantity)
         values ('c2', 'MOCHA', 'fixed', 10, 6, 'item', '{latte,deleted}', '{food}', 1)`,
    );
    onTestFinished(async () => {
      await client.exec('truncate catalog_section, catalog_item cascade');
    });
    const limits = {
      maxDiscountedQuantity: 1,
      menuItemNames: ['拿鐵'],
      menuSectionNames: null,
      requiredMenuSectionNames: ['餐點'],
    };

    const [order, item] = (await service.getAllMine(USER)).redeemableCoupons;
    expect(order).not.toHaveProperty('menuItemNames');
    expect(item).toMatchObject({ id: 'c2', pointsCost: 6, ...limits });

    const { coupon: redeemed } = await service.redeem(USER, 'c2');
    expect(redeemed).toMatchObject({ id: 'c2', ...limits });
  });

  it.each([
    ['沒有總量上限', null],
    ['有總量上限', 10],
  ])(
    '兌換時優惠券剛被刪除回 notRedeemable，不扣點（%s）',
    async (_, totalLimit) => {
      const found = await db.query.coupon.findFirst();
      await db.delete(schema.coupon);
      const findFirst = vi
        .spyOn(db.query.coupon, 'findFirst')
        .mockResolvedValueOnce({ ...found!, totalLimit });
      onTestFinished(() => findFirst.mockRestore());

      await expect(service.redeem(USER, 'c1')).rejects.toMatchObject({
        status: 400,
        response: { code: 'notRedeemable' },
      });
      const [earn] = await db
        .select()
        .from(pointTransaction)
        .where(eq(pointTransaction.id, 'earn'));
      expect(earn.remainingPoints).toBe(20);
    },
  );

  const staleRead = async () => {
    const found = await db.query.coupon.findFirst();
    const findFirst = vi
      .spyOn(db.query.coupon, 'findFirst')
      .mockResolvedValueOnce(found);
    onTestFinished(() => findFirst.mockRestore());
  };

  it('只適用已停業門市的券不列出也不能兌換，不扣點', async () => {
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, closed_at) values
        ('closed', '已停業', 'closed', now(), 'TW', '桃園市', '大園區', '中正東路二段', now())
    `);
    onTestFinished(async () => {
      await client.exec(`delete from organization where id = 'closed'`);
    });
    await db
      .update(schema.coupon)
      .set({ applicableOrganizationIds: ['closed'] });

    expect((await service.getAllMine(USER)).redeemableCoupons).toEqual([]);
    await expect(service.redeem(USER, 'c1')).rejects.toMatchObject({
      response: { code: 'notRedeemable' },
    });
    await staleRead();
    await expect(service.redeem(USER, 'c1')).rejects.toMatchObject({
      response: { code: 'notRedeemable' },
    });
    expect(await db.select().from(schema.userCoupon)).toHaveLength(0);
    const [earn] = await db
      .select()
      .from(pointTransaction)
      .where(eq(pointTransaction.id, 'earn'));
    expect(earn.remainingPoints).toBe(20);
  });

  it('兌換時優惠券剛被停用回 notRedeemable，不扣點也不發券', async () => {
    await staleRead();
    await db.update(schema.coupon).set({ isActive: false });

    await expect(service.redeem(USER, 'c1')).rejects.toMatchObject({
      response: { code: 'notRedeemable' },
    });
    expect(await db.select().from(schema.userCoupon)).toHaveLength(0);
    const [earn] = await db
      .select()
      .from(pointTransaction)
      .where(eq(pointTransaction.id, 'earn'));
    expect(earn.remainingPoints).toBe(20);
  });

  it('兌換時優惠券剛過期回 notRedeemable，不扣點', async () => {
    await staleRead();
    await db
      .update(schema.coupon)
      .set({ validThrough: new Date(Date.now() - DAY_MS) });

    await expect(service.redeem(USER, 'c1')).rejects.toMatchObject({
      response: { code: 'notRedeemable' },
    });
    const [earn] = await db
      .select()
      .from(pointTransaction)
      .where(eq(pointTransaction.id, 'earn'));
    expect(earn.remainingPoints).toBe(20);
  });

  it('兌換時點數價格剛被調整，以調整後的價格扣點', async () => {
    await staleRead();
    await db.update(schema.coupon).set({ pointsCost: 8 });

    await service.redeem(USER, 'c1');

    const [earn] = await db
      .select()
      .from(pointTransaction)
      .where(eq(pointTransaction.id, 'earn'));
    expect(earn.remainingPoints).toBe(12);
    const [redeemed] = await db
      .select()
      .from(pointTransaction)
      .where(eq(pointTransaction.type, 'redeem'));
    expect(redeemed.points).toBe(-8);
  });
});
