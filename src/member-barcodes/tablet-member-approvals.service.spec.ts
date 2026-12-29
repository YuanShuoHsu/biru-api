import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { CreateOrderItemDto } from '../orders/dto/create-order.dto.js';
import { OrderPricingService } from '../orders/order-pricing.service.js';
import { PointsService } from '../points/points.service.js';
import { hashSecret } from '../tablets/tablet-credentials.js';
import { findTabletMemberGrant } from '../tablets/tablet-member-grant.js';

import { TabletMemberApprovalsService } from './tablet-member-approvals.service.js';

const toString = vi.hoisted(() => vi.fn(() => Promise.resolve('<svg/>')));
vi.mock('qrcode', () => ({ default: { toString } }));

const notFound = {
  status: 404,
  response: { code: 'tabletMemberApprovalNotFound' },
};

describe('TabletMemberApprovalsService（PGlite）', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: TabletMemberApprovalsService;
  let points: PointsService;

  const cart = {
    items: [
      { addOns: [], menuItemId: 'latte', modifiers: {}, quantity: 2 },
    ] as CreateOrderItemDto[],
    mode: 'counter' as const,
  };

  const request = async () => {
    const { id } = await service.create('tablet', cart);
    const [url] = toString.mock.lastCall as unknown as [string];
    const { origin, pathname, searchParams } = new URL(url);
    expect(`${origin}${pathname}`).toBe(
      'http://store.test/auth/tablet-approval',
    );
    return { id, token: searchParams.get('token')! };
  };

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    const pricing = new OrderPricingService(db);
    points = new PointsService(db, {} as never, {} as never);
    service = new TabletMemberApprovalsService(
      db,
      { getOrThrow: () => 'http://store.test' } as unknown as ConfigService,
      new CouponsService(db, pricing),
      pricing,
      points,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate menu, catalog_item, coupon, organization, "user" cascade;
      insert into "user" (id, name, first_name, email) values
        ('amy', '王小美', '小美', 'amy@example.com'),
        ('bo', 'Bo', 'Bo', 'bo@example.com');
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7');
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
      insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
      insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now());
      insert into tablet_device (id, organization_id, name, purpose) values
        ('tablet', 'org', '櫃檯左', 'order'),
        ('tablet-2', 'org', '櫃檯右', 'order');
      insert into coupon (id, code, discount_type, discount_value, is_claimable) values ('wallet', 'WALLET', 'fixed', 30, true);
      insert into user_coupon (id, coupon_id, source, user_id) values ('amy-wallet', 'wallet', 'claimed', 'amy');
    `);
  });

  it('資料庫只存 QR code 內容的雜湊', async () => {
    const { token } = await request();

    const { rows } = await client.query(
      'select token_hash from tablet_member_approval',
    );
    expect(rows).toEqual([{ token_hash: hashSecret(token) }]);
  });

  it('會員看得到門市、平板、品項與金額', async () => {
    const { token } = await request();

    expect(await service.find('amy', token)).toMatchObject({
      ...cart,
      organizationName: 'Biru',
      organizationSlug: 'biru',
      tabletName: '櫃檯左',
      lines: [{ name: '拿鐵', quantity: 2, amount: '200.00' }],
      total: '200.00',
      currency: 'TWD',
    });
  });

  it('核准後平板取得只能用在這台平板與購物車的會員授權和優惠券', async () => {
    const { id, token } = await request();
    expect(await service.status('tablet', id)).toEqual({
      memberGrant: null,
      couponCode: null,
    });

    await service.approve('amy', token, { couponCode: 'WALLET' });

    const { couponCode, memberGrant } = await service.status('tablet', id);
    expect(couponCode).toBe('WALLET');
    expect(memberGrant).toMatchObject({ memberName: '王*美' });
    await expect(
      findTabletMemberGrant(db, 'tablet', memberGrant!.id, cart),
    ).resolves.toEqual({ id: memberGrant!.id, userId: 'amy' });
    await expect(service.status('tablet-2', id)).rejects.toMatchObject(
      notFound,
    );
  });

  it('核准前可以用點數兌換這間門市的優惠券，並用在這張單', async () => {
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('elsewhere', '別店', 'elsewhere', now(), 'TW', '桃園市', '大園區', '中正東路二段');
      insert into coupon (id, code, discount_type, discount_value, is_claimable, points_cost, applicable_organization_ids) values
        ('redeemable', 'REDEEM', 'fixed', 50, false, 15, null),
        ('elsewhere', 'ELSEWHERE', 'fixed', 50, false, 15, '{elsewhere}');
      insert into point_transaction (id, organization_id, user_id, points, remaining_points, type) values
        ('amy-points', 'org', 'amy', 20, 20, 'earn');
    `);
    const { id, token } = await request();
    const before = await service.find('amy', token);
    expect(before.pointsBalance).toBe(20);
    expect(before.redeemableCoupons).toMatchObject([
      { id: 'redeemable', pointsCost: 15 },
    ]);

    await points.redeem('amy', 'redeemable', 15);

    expect((await service.find('amy', token)).pointsBalance).toBe(5);
    await service.approve('amy', token, { couponCode: 'REDEEM' });
    expect((await service.status('tablet', id)).couponCode).toBe('REDEEM');
  });

  it('只能核准一次，同時核准也只有一次成功', async () => {
    const { token } = await request();

    const results = await Promise.allSettled([
      service.approve('amy', token, {}),
      service.approve('bo', token, {}),
    ]);

    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    await expect(service.approve('amy', token, {})).rejects.toMatchObject(
      notFound,
    );
    await expect(service.find('amy', token)).rejects.toMatchObject(notFound);
    const { rows } = await client.query('select 1 from tablet_member_grant');
    expect(rows).toHaveLength(1);
  });

  it('不能用別人的優惠券核准，換掉後可以再核准', async () => {
    const { id, token } = await request();

    await expect(
      service.approve('bo', token, { couponCode: 'WALLET' }),
    ).rejects.toMatchObject({ response: { code: 'walletOnly' } });
    await service.approve('bo', token, {});

    expect(await service.status('tablet', id)).toMatchObject({
      couponCode: null,
    });
  });

  it.each([
    [
      '過期',
      `update tablet_member_approval set expires_at = now() - interval '1 minute'`,
    ],
    ['平板已撤銷', `update tablet_device set revoked_at = now()`],
  ])('%s後不能核准', async (_, change) => {
    const { token } = await request();
    await client.exec(change);

    await expect(service.find('amy', token)).rejects.toMatchObject(notFound);
    await expect(service.approve('amy', token, {})).rejects.toMatchObject(
      notFound,
    );
  });
});
