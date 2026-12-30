import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { OrderStatus } from '../db/schema/orders.js';
import { partnerCodeClick, partnerCodeRefusal } from '../db/schema/partners.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type {
  OrderPricingService,
  ResolvedOrderItem,
} from '../orders/order-pricing.service.js';

import type { CreatePartnerCodeDto } from './dto/partner.dto.js';
import { PartnerCodesService } from './partner-codes.service.js';
import { PartnerCommissionPlansService } from './partner-commission-plans.service.js';
import { PartnersService } from './partners.service.js';

const items = [
  {
    catalogItemId: 'latte',
    menuSectionIds: [],
    orderQuantity: 1,
    prepaidUnitPrice: null,
    unitPrice: '200.00',
  },
] as unknown as ResolvedOrderItem[];

const refusedWith = (status: number, code: string) => ({
  response: { code },
  status,
});

describe('用合作連結領券', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let codes: PartnerCodesService;
  let coupons: CouponsService;
  let partners: PartnersService;
  let partnerId: string;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    coupons = new CouponsService(db, {
      resolveOrderItems: () => Promise.resolve(items),
    } as unknown as OrderPricingService);
    codes = new PartnerCodesService(db, coupons);
    partners = new PartnersService(db, coupons);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `truncate partner_order, partner_code, partner, partner_commission_plan, "order", user_coupon, coupon, organization, "user", deleted_record cascade;
       insert into "user" (id, name, email, first_name) values ('member', 'Member', 'member@example.com', 'Member');
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
    const plan = await new PartnerCommissionPlansService(db).create({
      commissionType: 'percentage',
      commissionValue: 10,
      name: '一般',
    });
    ({ id: partnerId } = await partners.create({
      commissionPlanId: plan.id,
      name: 'Amy',
    }));
  });

  const createCode = (terms: Partial<CreatePartnerCodeDto> = {}) =>
    partners.createCode(partnerId, {
      code: 'BIRU-AMY',
      discountType: 'percentage',
      discountValue: 10,
      ...terms,
    });

  const order = (
    id: string,
    couponId: string | null,
    orderStatus: OrderStatus = 'OrderPaymentDue',
  ) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id, coupon_id)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', 'org', 200, 'member', $3)`,
      [id, orderStatus, couponId],
    );

  const show = (userId: string | null = 'member') =>
    codes.findPublic('biru-amy', userId);
  const claim = () => codes.claim(' biru-amy ', 'member');
  const refusals = () => db.select().from(partnerCodeRefusal);

  it('領取後存進我的優惠券，同一組碼只能領一次', async () => {
    const { id } = await createCode({ applicableOrganizationIds: ['org'] });
    await expect(show(null)).resolves.toMatchObject({
      applicableOrganizationNames: ['Biru'],
      code: 'BIRU-AMY',
      holdsNewCustomerOffer: false,
      refusal: null,
      verificationRequired: false,
    });

    await expect(claim()).resolves.toMatchObject({
      coupon: { id },
      source: 'claimed',
    });

    await expect(coupons.getAllMine('member')).resolves.toHaveLength(1);
    await expect(show()).resolves.toMatchObject({ refusal: 'alreadyClaimed' });
    await expect(claim()).rejects.toMatchObject(
      refusedWith(400, 'alreadyClaimed'),
    );
    await expect(refusals()).resolves.toEqual([]);
  });

  it('合作碼只能用在台幣門市，分潤不混幣別', async () => {
    await client.exec(
      `insert into organization (id, name, slug, currency, created_at, address_country, address_locality, address_region, street_address)
       values ('jp', 'Biru 東京', 'jp', 'JPY', now(), 'JP', '東京都', '千代田区', '丸の内')`,
    );
    for (const applicableOrganizationIds of [['jp'], ['org', 'jp'], null])
      await expect(
        createCode({ applicableOrganizationIds }),
      ).rejects.toMatchObject(refusedWith(400, 'currencyUnsupported'));

    await createCode({ applicableOrganizationIds: ['org'] });
    await expect(
      coupons.getApplicableCoupon('org', 'biru-amy', items, 'member'),
    ).resolves.toMatchObject({ discount: 20 });
  });

  it('輸入代碼用過就不能再領，訂單取消後恢復', async () => {
    const { id } = await createCode();
    await order('typed', id);

    await expect(show()).resolves.toMatchObject({
      refusal: 'perUserLimitReached',
    });
    await expect(claim()).rejects.toMatchObject(
      refusedWith(400, 'perUserLimitReached'),
    );
    await expect(refusals()).resolves.toMatchObject([
      { couponId: id, userId: 'member' },
    ]);

    await client.query(`update "order" set order_status = 'OrderCancelled'`);
    await expect(claim()).resolves.toMatchObject({ source: 'claimed' });
  });

  it('領券前已輸入代碼下單，領到的券也不能用第二次', async () => {
    const { id } = await createCode();
    const { id: userCouponId } = await claim();
    await order('typed', id);

    await expect(
      coupons.getApplicableCoupon('org', 'BIRU-AMY', items, 'member'),
    ).rejects.toMatchObject(refusedWith(400, 'perUserLimitReached'));

    await order('voucher', id);
    const found = await db.query.coupon.findFirst();
    await expect(
      db.transaction((tx) =>
        coupons.redeem(tx, {
          coupon: found!,
          orderId: 'voucher',
          userCouponId,
          userId: 'member',
        }),
      ),
    ).rejects.toMatchObject(refusedWith(400, 'perUserLimitReached'));
  });

  it('限新客的碼，完成首次消費的會員不能領', async () => {
    await createCode({ newCustomerOnly: true });
    await order('served', null, 'OrderDelivered');

    await expect(show()).resolves.toMatchObject({
      refusal: 'firstPurchaseCompleted',
    });
    await expect(claim()).rejects.toMatchObject(
      refusedWith(400, 'firstPurchaseCompleted'),
    );
    await expect(refusals()).resolves.toHaveLength(1);
  });

  it('已有其他沒用過的新客優惠時提醒只能擇一', async () => {
    await createCode({ newCustomerOnly: true });
    await expect(show()).resolves.toMatchObject({
      holdsNewCustomerOffer: false,
    });

    const { id } = await coupons.create({
      code: 'WELCOME',
      discountType: 'fixed',
      discountValue: 20,
      isClaimable: true,
      newCustomerOnly: true,
    });
    await coupons.claim(id, 'member');

    await expect(show()).resolves.toMatchObject({
      holdsNewCustomerOffer: true,
      refusal: null,
    });
    await claim();
    await expect(show()).resolves.toMatchObject({
      holdsNewCustomerOffer: true,
      refusal: 'alreadyClaimed',
    });
  });

  it.each([
    ['expired', { validThrough: '2020-01-01T00:00:00Z' }],
    ['notYetValid', { validFrom: '2999-01-01T00:00:00Z' }],
  ])('期限不符時回 %s', async (refusal, terms) => {
    await createCode(terms);

    await expect(show(null)).resolves.toMatchObject({ refusal });
    await expect(claim()).rejects.toMatchObject(refusedWith(400, 'notFound'));
  });

  it('總上限用完時回 usedUp', async () => {
    const { id } = await createCode({ totalLimit: 1 });
    await client.query('update coupon set used_count = 1 where id = $1', [id]);

    await expect(show(null)).resolves.toMatchObject({ refusal: 'usedUp' });
    await expect(claim()).rejects.toMatchObject(refusedWith(400, 'usedUp'));
  });

  it('停用的碼與一般優惠券都不能用合作連結領取', async () => {
    const { id } = await createCode();
    await partners.updateCode(partnerId, id, { isDisabled: true });
    await coupons.create({
      code: 'SUMMER',
      discountType: 'fixed',
      discountValue: 20,
      isClaimable: true,
    });
    const missing = refusedWith(404, 'codeNotFound');

    await expect(show()).rejects.toMatchObject(missing);
    await expect(claim()).rejects.toMatchObject(missing);
    await expect(codes.recordClick('BIRU-AMY')).rejects.toMatchObject(missing);
    await expect(codes.claim('SUMMER', 'member')).rejects.toMatchObject(
      missing,
    );
    await expect(coupons.claim(id, 'member')).rejects.toMatchObject(
      refusedWith(400, 'notFound'),
    );
  });

  it('點擊依日期累加', async () => {
    const { id } = await createCode();
    await codes.recordClick('biru-amy');
    await codes.recordClick('BIRU-AMY');

    await expect(db.select().from(partnerCodeClick)).resolves.toMatchObject([
      { clicks: 2, couponId: id },
    ]);
  });

  it('結帳輸入被擋下時每人記一次，金額不符等其他原因不記', async () => {
    const { id } = await createCode({ minSubtotal: 500 });
    const validate = () =>
      coupons.validate(
        'biru',
        { code: 'BIRU-AMY', items: [], mode: 'pickup' },
        'member',
      );

    await expect(validate()).rejects.toMatchObject(
      refusedWith(400, 'minSubtotal'),
    );
    await expect(refusals()).resolves.toEqual([]);

    await order('typed', id);
    for (let i = 0; i < 2; i++)
      await expect(validate()).rejects.toMatchObject(
        refusedWith(400, 'perUserLimitReached'),
      );
    await expect(refusals()).resolves.toHaveLength(1);
  });
});
