import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { resolveChangeLabels } from '../common/utils/audit-resources.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { coupon, userCoupon } from '../db/schema/coupons.js';
import * as schema from '../db/schema/index.js';
import type { OrderStatus } from '../db/schema/orders.js';
import { partnerOrder } from '../db/schema/partners.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type {
  OrderPricingService,
  ResolvedOrderItem,
} from '../orders/order-pricing.service.js';

import type { CreatePartnerCodeDto } from './dto/partner.dto.js';
import { PartnerCommissionPlansService } from './partner-commission-plans.service.js';
import { recordPartnerOrder } from './partner-orders.js';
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

const terms: CreatePartnerCodeDto = {
  code: 'BIRU-AMY',
  discountType: 'percentage',
  discountValue: 10,
};

const refusedWith = (status: number, code: string) => ({
  response: { code },
  status,
});

describe('合作對象', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let coupons: CouponsService;
  let partners: PartnersService;
  let plans: PartnerCommissionPlansService;
  let planId: string;
  let partnerId: string;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    coupons = new CouponsService(db, {} as OrderPricingService);
    partners = new PartnersService(db, coupons);
    plans = new PartnerCommissionPlansService(db);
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
    ({ id: planId } = await plans.create({
      commissionType: 'percentage',
      commissionValue: 10,
      name: '一般',
      newCustomerCommissionValue: 15,
    }));
    ({ id: partnerId } = await partners.create({
      commissionPlanId: planId,
      contact: '',
      name: 'Amy',
    }));
  });

  const order = async (
    id: string,
    couponId: string | null,
    orderStatus: OrderStatus = 'OrderPaymentDue',
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id, coupon_id)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', 'org', 200, 'member', $3)`,
      [id, orderStatus, couponId],
    );
    const found = couponId
      ? await db.query.coupon.findFirst({ where: eq(coupon.id, couponId) })
      : null;
    if (found)
      await recordPartnerOrder(db, {
        coupon: found,
        orderId: id,
        userId: 'member',
      });
  };

  const apply = (userId: string | null = 'member') =>
    coupons.getApplicableCoupon('org', 'biru-amy', items, userId);

  it('合作碼要登入，每位會員限用一次，不出現在公開或可領取的清單', async () => {
    const code = await partners.createCode(partnerId, terms);

    await expect(apply(null)).rejects.toMatchObject(
      refusedWith(400, 'memberOnly'),
    );
    await expect(apply()).resolves.toMatchObject({ discount: 20 });
    await expect(coupons.getAvailable('biru', 'member')).resolves.toEqual([]);
    await expect(coupons.getAllClaimable('member')).resolves.toEqual([]);

    await order('first', code.id);
    await expect(apply()).rejects.toMatchObject(
      refusedWith(400, 'perUserLimitReached'),
    );
  });

  it('刪除合作碼的異動紀錄仍帶得出代碼', async () => {
    const { id } = await partners.createCode(partnerId, terms);
    await partners.removeCode(partnerId, id);

    await expect(
      resolveChangeLabels(db, [
        {
          changes: { couponId: { after: null, before: id } },
          scope: 'partnerCode',
        },
      ]),
    ).resolves.toEqual([{ couponId: { [id]: terms.code } }]);
  });

  it('停用後不能輸入，已領進帳號的券仍可用，重新啟用後恢復', async () => {
    const { id } = await partners.createCode(partnerId, terms);
    const disabled = await partners.updateCode(partnerId, id, {
      isDisabled: true,
    });
    expect(disabled).toMatchObject({
      disabledAt: expect.any(Date) as Date,
      isActive: true,
    });
    await expect(apply()).rejects.toMatchObject(refusedWith(400, 'notFound'));

    await db.insert(userCoupon).values({
      couponId: id,
      id: 'wallet',
      source: 'claimed',
      userId: 'member',
    });
    await expect(apply()).resolves.toMatchObject({ userCouponId: 'wallet' });
    await expect(coupons.getAllMine('member')).resolves.toHaveLength(1);

    await db.delete(userCoupon);
    await partners.updateCode(partnerId, id, { isDisabled: false });
    await expect(apply()).resolves.toMatchObject({ discount: 20 });
  });

  it('下單時快照分潤，新客用新客的分潤，之後改方案不影響', async () => {
    const { id } = await partners.createCode(partnerId, terms);
    await order('new', id);
    await plans.update(planId, { commissionValue: 20 });
    await order('served', null, 'OrderDelivered');
    await order('returning', id);

    await expect(
      db.select().from(partnerOrder).orderBy(partnerOrder.createdAt),
    ).resolves.toMatchObject([
      { commissionValue: '15.00', isNewCustomer: true, orderId: 'new' },
      { commissionValue: '20.00', isNewCustomer: false, orderId: 'returning' },
    ]);
  });

  it('方案沒設新客分潤時，新客照一般分潤', async () => {
    await plans.update(planId, { newCustomerCommissionValue: null });
    const { id } = await partners.createCode(partnerId, terms);
    await order('new', id);

    await expect(db.select().from(partnerOrder)).resolves.toMatchObject([
      { commissionType: 'percentage', commissionValue: '10.00' },
    ]);
  });

  it('一般優惠券不歸屬任何合作對象', async () => {
    const { id } = await coupons.create({ ...terms, code: 'SUMMER' });
    await order('plain', id);

    await expect(db.select().from(partnerOrder)).resolves.toEqual([]);
  });

  it('合作碼只能在合作對象底下修改，也不能發放給會員', async () => {
    const { id } = await partners.createCode(partnerId, terms);
    const refused = refusedWith(400, 'partnerManaged');

    await expect(coupons.update(id, { isPublic: true })).rejects.toMatchObject(
      refused,
    );
    await expect(
      coupons.create({ ...terms, code: 'OTHER', issueTrigger: 'partner' }),
    ).rejects.toMatchObject(refused);
    await expect(
      coupons.grant(id, 'member@example.com', 'admin'),
    ).rejects.toMatchObject(refused);

    await expect(
      partners.updateCode(partnerId, id, {
        discountValue: 20,
        totalLimit: 100,
      }),
    ).resolves.toMatchObject({
      discountValue: '20.00',
      issueTrigger: 'partner',
      perUserLimit: 1,
      totalLimit: 100,
    });
  });

  it('代碼重複時不留下合作碼，換碼後舊碼留在同一位底下', async () => {
    const first = await partners.createCode(partnerId, terms);
    await expect(
      partners.createCode(partnerId, { ...terms, code: 'biru-amy' }),
    ).rejects.toMatchObject(refusedWith(400, 'codeExists'));

    await partners.updateCode(partnerId, first.id, { isDisabled: true });
    await partners.createCode(partnerId, { ...terms, code: 'BIRU-AMY2' });

    await expect(partners.findAll()).resolves.toMatchObject([
      {
        codes: [
          { code: 'BIRU-AMY2', disabledAt: null },
          { code: 'BIRU-AMY', disabledAt: expect.any(Date) as Date },
        ],
        commissionPlan: { id: planId },
        contact: null,
        name: 'Amy',
      },
    ]);
  });

  it('用過的合作碼、有合作碼的對象與套用中的方案都不能刪除', async () => {
    const used = await partners.createCode(partnerId, terms);
    await order('first', used.id);

    await expect(partners.removeCode(partnerId, used.id)).rejects.toMatchObject(
      refusedWith(409, 'inUse'),
    );
    await expect(partners.remove(partnerId)).rejects.toMatchObject(
      refusedWith(409, 'hasCodes'),
    );
    await expect(plans.remove(planId)).rejects.toMatchObject(
      refusedWith(409, 'commissionPlanInUse'),
    );
  });

  it('沒人用過時可以依序刪除，並留存刪除紀錄', async () => {
    const { id } = await partners.createCode(partnerId, terms);
    await expect(partners.removeCode('someone-else', id)).rejects.toMatchObject(
      refusedWith(404, 'codeNotFound'),
    );

    await partners.removeCode(partnerId, id);
    await partners.remove(partnerId);
    await plans.remove(planId);

    const { rows } = await client.query<{ table_name: string }>(
      'select table_name from deleted_record order by table_name',
    );
    expect(rows.map(({ table_name }) => table_name)).toEqual([
      'coupon',
      'partner',
      'partner_code',
      'partner_commission_plan',
    ]);
    await expect(partners.findOne(partnerId)).rejects.toMatchObject(
      refusedWith(404, 'notFound'),
    );
  });

  it.each([
    ['percentageTooHigh', 'percentage' as const, 101],
    ['fixedValueNotInteger', 'fixed' as const, 9.5],
  ])('分潤不合理時回 %s', async (code, commissionType, commissionValue) => {
    await expect(
      plans.create({ commissionType, commissionValue, name: 'x' }),
    ).rejects.toMatchObject(refusedWith(400, code));
    await expect(
      plans.create({
        commissionType,
        commissionValue: 0,
        name: 'x',
        newCustomerCommissionValue: commissionValue,
      }),
    ).rejects.toMatchObject(refusedWith(400, code));
  });

  it('套用不存在的方案回 commissionPlanNotFound', async () => {
    const refused = refusedWith(400, 'commissionPlanNotFound');

    await expect(
      partners.create({ commissionPlanId: 'gone', name: 'Bob' }),
    ).rejects.toMatchObject(refused);
    await expect(
      partners.update(partnerId, { commissionPlanId: 'gone' }),
    ).rejects.toMatchObject(refused);
  });
});
