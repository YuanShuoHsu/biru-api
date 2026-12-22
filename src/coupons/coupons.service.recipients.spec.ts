import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderPricingService } from '../orders/order-pricing.service.js';

import { CouponsService } from './coupons.service.js';

describe('CouponsService 持券紀錄', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate user_coupon, coupon, "user" cascade');
    await client.query(
      `insert into "user" (id, name, email, first_name) values
        ('admin', '王小明', 'admin@example.com', '小明'),
        ('member', '會員', 'member@example.com', '會員')`,
    );
    await db.insert(coupon).values({
      code: 'GIFT',
      discountType: 'fixed',
      discountValue: '50',
      id: 'gift',
    });
  });

  it('發放者的姓名與 email 一起回傳', async () => {
    await db.insert(userCoupon).values({
      couponId: 'gift',
      grantedBy: 'admin',
      id: 'granted',
      source: 'granted',
      userId: 'member',
    });

    const { data } = await service.findRecipients('gift');

    expect(data).toEqual([
      expect.objectContaining({
        grantedByDeleted: false,
        grantedByEmail: 'admin@example.com',
        grantedByName: '王小明',
        userEmail: 'member@example.com',
      }),
    ]);
  });

  it('自行領取的券沒有發放者', async () => {
    await db.insert(userCoupon).values({
      couponId: 'gift',
      id: 'claimed',
      source: 'claimed',
      userId: 'member',
    });

    const { data } = await service.findRecipients('gift');

    expect(data).toEqual([
      expect.objectContaining({
        grantedByDeleted: false,
        grantedByEmail: null,
        grantedByName: null,
      }),
    ]);
  });

  describe('狀態', () => {
    const past = new Date(Date.now() - 86_400_000);
    const future = new Date(Date.now() + 86_400_000);

    beforeEach(async () => {
      await client.query(
        `insert into "user" (id, name, email, first_name)
         select id, id, id || '@example.com', id
         from unnest(array['unused', 'unexpired', 'expired', 'used']) id`,
      );
      await db.insert(coupon).values({
        code: 'ENDED',
        discountType: 'fixed',
        discountValue: '50',
        id: 'ended',
        validThrough: past,
      });
      await db.insert(userCoupon).values(
        [
          { id: 'unused', userId: 'unused' },
          { expiresAt: future, id: 'unexpired', userId: 'unexpired' },
          { expiresAt: past, id: 'expired', userId: 'expired' },
          { expiresAt: past, id: 'used', usedAt: past, userId: 'used' },
          { couponId: 'ended', id: 'couponEnded' },
        ].map((row) => ({
          couponId: 'gift',
          source: 'claimed' as const,
          userId: 'member',
          ...row,
        })),
      );
    });

    it('未使用但券或優惠券已過期限時回報已過期，已使用的不受影響', async () => {
      const { data } = await service.findRecipients('gift');

      expect(
        Object.fromEntries(data.map(({ id, status }) => [id, status])),
      ).toEqual({
        expired: 'expired',
        unexpired: 'unused',
        unused: 'unused',
        used: 'used',
      });
      expect((await service.findRecipients('ended')).data).toMatchObject([
        { id: 'couponEnded', status: 'expired' },
      ]);
    });

    it.each([
      ['is', 'unused', ['unexpired', 'unused']],
      ['is', 'expired', ['expired']],
      ['not', 'expired', ['unexpired', 'unused', 'used']],
      ['isAnyOf', 'used,expired', ['expired', 'used']],
    ] as const)('篩選 %s %s', async (filterOperator, filterValue, ids) => {
      const { data, total } = await service.findRecipients('gift', {
        filterField: 'usedAt',
        filterOperator,
        filterValue,
      });

      expect(data.map(({ id }) => id).toSorted()).toEqual(ids);
      expect(total).toBe(ids.length);
    });

    it('快速篩選「未使用」不含已過期', async () => {
      const { data } = await service.findRecipients('gift', {
        quickFilterEnums: ['usedAt:unused'],
      });

      expect(data.map(({ id }) => id).toSorted()).toEqual([
        'unexpired',
        'unused',
      ]);
    });
  });
});
