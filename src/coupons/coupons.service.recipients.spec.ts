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
});
