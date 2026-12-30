import { readFileSync } from 'fs';

import { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import {
  memberTierHistory,
  memberTierStatus,
  type MemberTier,
  type MemberTierChangeReason,
} from '../db/schema/member-tiers.js';
import { pointTransaction } from '../db/schema/points.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';
import { toExpiresAt } from '../points/point-expiry.js';

import { MemberTierNotificationsService } from './member-tier-notifications.service.js';
import { MemberTiersService } from './member-tiers.service.js';

const NOW = new Date('2026-12-22T04:00:00Z');
const HOUR_MS = 60 * 60 * 1000;
const DUE_LAST_DAY = new Date('2027-01-21T15:59:59.999Z');
const NOT_YET_DUE = new Date('2027-01-22T15:59:59.999Z');
const AFTER_EXPIRY = new Date('2027-11-30T15:59:59.999Z');

describe('MemberTierNotificationsService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let tiers: MemberTiersService;
  let service: MemberTierNotificationsService;
  let logged: ReturnType<typeof vi.spyOn>;
  let nextId = 0;
  const sendChanged = vi.fn<MailsService['sendMemberTierChanged']>();
  const sendReminder = vi.fn<MailsService['sendMemberTierRetentionReminder']>();

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    tiers = new MemberTiersService(db as unknown as DrizzleDB);
    service = new MemberTierNotificationsService(
      db as unknown as DrizzleDB,
      {
        sendMemberTierChanged: sendChanged,
        sendMemberTierRetentionReminder: sendReminder,
      } as unknown as MailsService,
      tiers,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    sendChanged.mockReset().mockResolvedValue(undefined);
    sendReminder.mockReset().mockResolvedValue(true);
    logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    await client.exec('truncate point_transaction, "user" cascade');
    for (const id of ['amy', 'bob'])
      await client.query(
        `insert into "user" (id, name, email, first_name, email_verified) values ($1, $1, $2, $1, true)`,
        [id, `${id}@example.com`],
      );
  });

  afterEach(() => {
    logged.mockRestore();
    vi.useRealTimers();
  });

  const addPoints = (
    points: number,
    expiresAt = AFTER_EXPIRY,
    type: 'earn' | 'revoke' = 'earn',
  ) =>
    db.insert(pointTransaction).values({
      id: `t${nextId++}`,
      expiresAt,
      points,
      remainingPoints: Math.max(points, 0),
      type,
      userId: 'amy',
    });

  const addChange = (
    fromTier: MemberTier,
    toTier: MemberTier,
    reason: MemberTierChangeReason,
    { createdAt = NOW, userId = 'amy' } = {},
  ) =>
    db.insert(memberTierHistory).values({
      id: `h${nextId++}`,
      createdAt,
      fromTier,
      reason,
      toTier,
      userId,
    });

  const setStatus = (tier: MemberTier, expiresAt: Date, userId = 'amy') =>
    db.insert(memberTierStatus).values({
      expiresAt,
      qualifiedAt: new Date('2026-01-01T00:00:00Z'),
      tier,
      userId,
    });

  const remindedAt = async () =>
    (
      await db
        .select()
        .from(memberTierStatus)
        .where(eq(memberTierStatus.userId, 'amy'))
    )[0]?.retentionRemindedAt;

  const unnotified = async () =>
    (await db.select().from(memberTierHistory)).filter(
      ({ notifiedAt }) => !notifiedAt,
    ).length;

  const upgrade = () =>
    db.transaction((tx) => tiers.upgrade(tx as unknown as DrizzleDB, 'amy'));

  it('0366 把既有歷程回填為已通知，不補寄', async () => {
    await addChange('starter', 'bronze', 'qualified');
    const backfill = readFileSync(
      './drizzle/0366_member_tier_notifications.sql',
      'utf8',
    )
      .split('--> statement-breakpoint')
      .find((statement) => statement.trim().startsWith('UPDATE'))!;

    await client.exec(backfill);

    expect(await unnotified()).toBe(0);
    await expect(service.notifyPending()).resolves.toBe(0);
    expect(sendChanged).not.toHaveBeenCalled();
  });

  describe('notifyPending', () => {
    it('一次跨多級只寄一封，再跑不重複寄', async () => {
      await addPoints(200);
      await upgrade();

      await expect(service.notifyPending()).resolves.toBe(1);
      await expect(service.notifyPending()).resolves.toBe(0);

      expect(sendChanged.mock.calls).toEqual([
        [
          { id: 'amy', email: 'amy@example.com', lang: 'zh-TW' },
          {
            expiresAt: toExpiresAt(NOW),
            fromTier: 'starter',
            gifts: {
              discount: 0,
              expiresAt: new Date('2027-03-22T16:00:00Z'),
              freeDrink: 3,
            },
            kind: 'upgraded',
            returnOffer: null,
            toTier: 'gold',
          },
        ],
      ]);
    });

    it('同時觸發多次只寄一封', async () => {
      await addChange('starter', 'bronze', 'qualified');

      const results = await Promise.all([
        service.notifyPending(),
        service.notifyPending('amy'),
        service.notifyPending(),
      ]);

      expect(results.filter(Boolean)).toEqual([1]);
      expect(sendChanged).toHaveBeenCalledTimes(1);
    });

    it('寄信失敗時不蓋章、不影響其他會員，下次重試；超過 24 小時就放棄', async () => {
      await addChange('starter', 'bronze', 'qualified');
      await addChange('starter', 'silver', 'qualified', { userId: 'bob' });
      sendChanged.mockImplementation(({ email }) =>
        email === 'amy@example.com'
          ? Promise.reject(new Error('smtp down'))
          : Promise.resolve(),
      );

      await expect(service.notifyPending()).resolves.toBe(1);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(await unnotified()).toBe(1);

      vi.setSystemTime(NOW.getTime() + 23 * HOUR_MS);
      await expect(service.notifyPending()).resolves.toBe(0);
      expect(sendChanged).toHaveBeenCalledTimes(3);

      vi.setSystemTime(NOW.getTime() + 24 * HOUR_MS);
      sendChanged.mockResolvedValue(undefined);
      await expect(service.notifyPending()).resolves.toBe(0);
      expect(sendChanged).toHaveBeenCalledTimes(3);
    });

    it('尚未通知的多筆變更合併成一封，只說最後的結果', async () => {
      await addChange('silver', 'gold', 'qualified', {
        createdAt: new Date(NOW.getTime() - 2 * HOUR_MS),
      });
      await addChange('gold', 'bronze', 'refund', {
        createdAt: new Date(NOW.getTime() - HOUR_MS),
      });

      await expect(service.notifyPending()).resolves.toBe(1);

      expect(sendChanged).toHaveBeenCalledTimes(1);
      expect(sendChanged.mock.calls[0][1]).toMatchObject({
        fromTier: 'silver',
        kind: 'refund',
        toTier: 'bronze',
      });
      expect(await unnotified()).toBe(0);
    });

    it('寄信時已 commit 認領，不占用 transaction', async () => {
      await addChange('starter', 'bronze', 'qualified');
      const transaction = vi.spyOn(db, 'transaction');
      sendChanged.mockImplementationOnce(async () => {
        expect(await unnotified()).toBe(0);
      });

      await expect(service.notifyPending()).resolves.toBe(1);

      expect(transaction).not.toHaveBeenCalled();
      expect(logged).not.toHaveBeenCalled();
      transaction.mockRestore();
    });

    it('寄信失敗期間新增的變更，重試時與清回的歷程合併成一封', async () => {
      await addChange('starter', 'bronze', 'qualified');
      sendChanged.mockImplementationOnce(async () => {
        await addChange('bronze', 'silver', 'qualified', {
          createdAt: new Date(NOW.getTime() + 1000),
        });
        throw new Error('smtp down');
      });
      await expect(service.notifyPending()).resolves.toBe(0);
      expect(await unnotified()).toBe(2);

      vi.setSystemTime(NOW.getTime() + HOUR_MS);
      await expect(service.notifyPending()).resolves.toBe(1);

      expect(sendChanged).toHaveBeenCalledTimes(2);
      expect(sendChanged.mock.calls[1][1]).toMatchObject({
        fromTier: 'starter',
        toTier: 'silver',
      });
      expect(await unnotified()).toBe(0);
    });

    it('較新的變更已先寄出時，清回的舊變更不再寄，也不併入之後的信', async () => {
      await addChange('starter', 'bronze', 'qualified');
      sendChanged.mockImplementationOnce(async () => {
        await addChange('bronze', 'silver', 'qualified', {
          createdAt: new Date(NOW.getTime() + 1000),
        });
        await service.notifyPending('amy');
        throw new Error('smtp down');
      });
      await service.notifyPending();
      expect(sendChanged).toHaveBeenCalledTimes(2);
      expect(await unnotified()).toBe(1);

      await addChange('silver', 'gold', 'qualified', {
        createdAt: new Date(NOW.getTime() + 2000),
      });
      vi.setSystemTime(NOW.getTime() + HOUR_MS);
      await expect(service.notifyPending()).resolves.toBe(1);
      await expect(service.notifyPending()).resolves.toBe(0);

      expect(sendChanged).toHaveBeenCalledTimes(3);
      expect(sendChanged.mock.calls[2][1]).toMatchObject({
        fromTier: 'silver',
        toTier: 'gold',
      });
      expect(await unnotified()).toBe(0);
    });

    it('通知前升級又因退款降回原等級時不寄信', async () => {
      await addPoints(40);
      await upgrade();
      vi.setSystemTime(NOW.getTime() + 1000);
      await addPoints(-40, AFTER_EXPIRY, 'revoke');
      await db.transaction((tx) =>
        tiers.reassessAfterRefund(tx as unknown as DrizzleDB, 'amy', [
          { expiresAt: AFTER_EXPIRY, points: -40 },
        ]),
      );

      await expect(service.notifyPending()).resolves.toBe(0);

      expect(sendChanged).not.toHaveBeenCalled();
      expect(await unnotified()).toBe(0);
    });

    it('到期評定的降級寄到期通知', async () => {
      await setStatus('gold', new Date('2026-12-21T15:59:59.999Z'));
      await tiers.expireDue();

      await expect(service.notifyPending()).resolves.toBe(1);

      expect(sendChanged.mock.calls[0][1]).toMatchObject({
        fromTier: 'gold',
        gifts: null,
        kind: 'expired',
        returnOffer: { gift: 'freeDrink', points: 200 },
        toTier: 'silver',
      });
    });

    it('保級成功有送禮才通知', async () => {
      await setStatus('gold', new Date('2026-12-21T15:59:59.999Z'));
      await addPoints(200);
      await tiers.expireDue();

      await expect(service.notifyPending()).resolves.toBe(1);
      expect(sendChanged.mock.calls[0][1]).toMatchObject({
        gifts: { discount: 0, freeDrink: 1 },
        kind: 'retained',
        toTier: 'gold',
      });

      await addChange('bronze', 'bronze', 'retained', { userId: 'bob' });
      await expect(service.notifyPending()).resolves.toBe(0);
      expect(await unnotified()).toBe(0);
    });

    it('停權中與 email 未驗證的會員不寄', async () => {
      await addChange('starter', 'bronze', 'qualified');
      await addChange('starter', 'bronze', 'qualified', { userId: 'bob' });
      await client.exec(
        `update "user" set banned = true where id = 'amy'; update "user" set email_verified = false where id = 'bob'`,
      );

      await expect(service.notifyPending()).resolves.toBe(0);

      expect(sendChanged).not.toHaveBeenCalled();
    });
  });

  describe('onOrderPaid', () => {
    it('只通知該訂單的會員', async () => {
      const notify = vi.spyOn(service, 'notifyPending').mockResolvedValue(1);
      const lookup = vi.spyOn(db, 'select').mockReturnValueOnce({
        from: () => ({ where: () => Promise.resolve([{ userId: 'amy' }]) }),
      } as never);

      await service.onOrderPaid({ orderId: 'o1' });
      expect(notify.mock.calls).toEqual([['amy']]);

      lookup.mockReturnValueOnce({
        from: () => ({ where: () => Promise.resolve([{ userId: null }]) }),
      } as never);
      await service.onOrderPaid({ orderId: 'guest' });
      expect(notify).toHaveBeenCalledTimes(1);

      notify.mockRestore();
      lookup.mockRestore();
    });
  });

  describe('remindRetention', () => {
    it('到期前 30 天內且未達門檻時提醒還差的點數，每個資格期間只寄一次', async () => {
      await addPoints(30);
      await addPoints(100, DUE_LAST_DAY);
      await setStatus('silver', DUE_LAST_DAY);

      await expect(service.remindRetention()).resolves.toBe(1);
      await expect(service.remindRetention()).resolves.toBe(0);

      expect(sendReminder.mock.calls).toEqual([
        [
          {
            expiresAt: DUE_LAST_DAY,
            points: 30,
            tier: 'silver',
            userId: 'amy',
          },
        ],
      ]);
      expect(await remindedAt()).toEqual(NOW);
    });

    it('同時執行只寄一次', async () => {
      await setStatus('silver', DUE_LAST_DAY);

      const results = await Promise.all([
        service.remindRetention(),
        service.remindRetention(),
      ]);

      expect(results.filter(Boolean)).toEqual([1]);
      expect(sendReminder).toHaveBeenCalledTimes(1);
    });

    it('距到期超過 30 天、已到期或已達門檻的不提醒', async () => {
      await setStatus('silver', NOT_YET_DUE);
      await setStatus('silver', new Date(NOW.getTime() - 1), 'bob');
      await expect(service.remindRetention()).resolves.toBe(0);

      await db
        .update(memberTierStatus)
        .set({ expiresAt: DUE_LAST_DAY })
        .where(eq(memberTierStatus.userId, 'amy'));
      await addPoints(100);
      await expect(service.remindRetention()).resolves.toBe(0);

      expect(sendReminder).not.toHaveBeenCalled();
      expect(await remindedAt()).toBeNull();
    });

    it('寄信失敗或會員未訂閱而沒寄出時，不算已提醒', async () => {
      await setStatus('silver', DUE_LAST_DAY);

      sendReminder.mockRejectedValueOnce(new Error('smtp down'));
      await expect(service.remindRetention()).resolves.toBe(0);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(await remindedAt()).toBeNull();

      sendReminder.mockResolvedValueOnce(false);
      await expect(service.remindRetention()).resolves.toBe(0);
      expect(await remindedAt()).toBeNull();

      await expect(service.remindRetention()).resolves.toBe(1);
    });

    it('續期與換級後清回 null，下一個資格期間重新提醒', async () => {
      await setStatus('silver', DUE_LAST_DAY);
      await service.remindRetention();
      expect(await remindedAt()).toEqual(NOW);

      await addPoints(100);
      vi.setSystemTime(DUE_LAST_DAY.getTime() + 1);
      await tiers.expireDue();
      expect(await remindedAt()).toBeNull();

      await db
        .update(memberTierStatus)
        .set({ retentionRemindedAt: new Date() });
      await addPoints(100);
      await upgrade();
      expect(await remindedAt()).toBeNull();
    });
  });
});
