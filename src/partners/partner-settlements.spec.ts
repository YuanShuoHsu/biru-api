import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import type { OrderPricingService } from '../orders/order-pricing.service.js';
import { PayrollRulesService } from '../payroll/payroll-rules.service.js';

import { PartnerCommissionPlansService } from './partner-commission-plans.service.js';
import { PartnerReportsService } from './partner-reports.service.js';
import { PartnerResultsService } from './partner-results.service.js';
import { PartnerSettlementsService } from './partner-settlements.service.js';
import { PartnersService } from './partners.service.js';

const refusedWith = (status: number, code: string) => ({
  response: { code },
  status,
});

describe('分潤結算', () => {
  let client: PGlite;
  let partners: PartnersService;
  let plans: PartnerCommissionPlansService;
  let reports: PartnerReportsService;
  let results: PartnerResultsService;
  let settlements: PartnerSettlementsService;
  let partnerId: string;
  let couponId: string;

  const at = (iso: string) => vi.setSystemTime(new Date(iso));

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    partners = new PartnersService(
      db,
      new CouponsService(db, {} as OrderPricingService),
    );
    plans = new PartnerCommissionPlansService(db);
    reports = new PartnerReportsService(db);
    settlements = new PartnerSettlementsService(
      db,
      { t: (key: string) => key } as unknown as I18nService<I18nTranslations>,
      new PayrollRulesService(db),
    );
    results = new PartnerResultsService(db, settlements);
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await client.close();
  });

  beforeEach(async () => {
    at('2027-02-01T00:20:00+08:00');
    await client.exec(
      `truncate partner_settlement, partner_order, partner_code, partner, partner_commission_plan, refund, "order", user_coupon, coupon, organization, "user", deleted_record cascade;
       insert into "user" (id, name, email, first_name) values ('member', 'Member', 'member@example.com', 'Member');
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Biru 2', 'biru-2', now(), 'TW', '桃園市', '大園區', '中正東路二段');`,
    );
    const { id: commissionPlanId } = await plans.create({
      commissionType: 'percentage',
      commissionValue: 10,
      name: '一般',
    });
    ({ id: partnerId } = await partners.create({
      commissionPlanId,
      name: 'Amy',
    }));
    ({ id: couponId } = await partners.createCode(partnerId, {
      code: 'BIRU-AMY',
      discountType: 'percentage',
      discountValue: 10,
    }));
  });

  const order = async (
    id: string,
    {
      commission = ['percentage', 10],
      discount = 20,
      isNewCustomer = false,
      paidAt = '2027-01-15T04:00:00Z',
      sellerId = 'org',
      status = 'OrderDelivered',
      subtotal = 200,
    }: {
      commission?: ['fixed' | 'percentage', number];
      discount?: number;
      isNewCustomer?: boolean;
      paidAt?: string;
      sellerId?: string;
      status?: string;
      subtotal?: number;
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, confirmation_number, order_status, payment_method, seller_id, subtotal, discount, user_id, coupon_id, payment_date)
       values ($1, '{"name":"客人"}', 'pickup', '1', $1, $2, 'Cash', $3, $4, $5, 'member', $6, $7)`,
      [id, status, sellerId, subtotal, discount, couponId, paidAt],
    );
    await client.query(
      `insert into partner_order (order_id, coupon_id, commission_type, commission_value, is_new_customer) values ($1, $2, $3, $4, $5)`,
      [id, couponId, ...commission, isNewCustomer],
    );
  };

  const refund = (orderId: string, amount: number, scope = 'partial') =>
    client.query(
      `insert into refund (id, order_id, amount, scope, status, channel) values (gen_random_uuid()::text, $1, $2, $3, 'refunded', 'manual')`,
      [orderId, amount, scope],
    );

  const deliver = (id: string) =>
    client.query(
      `update "order" set order_status = 'OrderDelivered' where id = $1`,
      [id],
    );

  it('只結算上個月底前付款且已出餐的訂單，重跑不會重複，未出餐的留到下一期', async () => {
    await order('delivered');
    await order('late', { status: 'OrderProcessing' });
    await order('lastSecond', { paidAt: '2027-01-31T15:59:59Z' });
    await order('february', { paidAt: '2027-01-31T16:00:00Z' });

    await expect(settlements.settlePreviousMonth()).resolves.toBe(1);
    await expect(settlements.settlePreviousMonth()).resolves.toBe(0);
    await expect(settlements.findAll('2027')).resolves.toMatchObject([
      { clawback: 0, commission: 36, month: '2027-01', payable: 36 },
    ]);

    await deliver('late');
    at('2027-03-01T00:20:00+08:00');
    await expect(settlements.settlePreviousMonth()).resolves.toBe(1);
    await expect(settlements.findAll('2027')).resolves.toMatchObject([
      { commission: 36, month: '2027-02' },
      { commission: 36, month: '2027-01' },
    ]);
  });

  it('結算後退款在下一期扣回，不夠扣的繼續往後結轉', async () => {
    await order('first');
    await settlements.settlePreviousMonth();
    await refund('first', 90);

    at('2027-03-01T00:20:00+08:00');
    await settlements.settlePreviousMonth();
    await order('second', {
      paidAt: '2027-03-10T04:00:00Z',
      subtotal: 100,
      discount: 0,
    });
    at('2027-04-01T00:20:00+08:00');
    await settlements.settlePreviousMonth();

    await expect(settlements.findAll('2027')).resolves.toMatchObject([
      { carriedOver: -9, commission: 10, month: '2027-03', payable: 1 },
      { clawback: -9, commission: 0, month: '2027-02', payable: 0 },
      { commission: 18, month: '2027-01', payable: 18 },
    ]);
  });

  it('全額退款不計分潤，每單固定金額遇部分退款依比例計算', async () => {
    await order('full');
    await refund('full', 180, 'full');
    await order('fixed', { commission: ['fixed', 50] });
    await refund('fixed', 90);
    await order('free', { commission: ['fixed', 50], discount: 200 });

    await settlements.settlePreviousMonth();
    await expect(settlements.findAll('2027')).resolves.toMatchObject([
      { commission: 75 },
    ]);
  });

  it('沒有要結算的金額時不產生結算', async () => {
    await order('tracking', { commission: ['percentage', 0] });

    await expect(settlements.settlePreviousMonth()).resolves.toBe(0);
  });

  it('登記付款時定下扣繳，之後改受款人身分不影響；取消後重新試算', async () => {
    await order('big', { discount: 0, subtotal: 300_000 });
    await settlements.settlePreviousMonth();
    const [{ id }] = await settlements.findAll('2027');

    await expect(settlements.pay(id, '2027-02-02')).rejects.toMatchObject(
      refusedWith(400, 'paidOnInFuture'),
    );
    await expect(settlements.cancelPayment(id)).rejects.toMatchObject(
      refusedWith(409, 'notPaid'),
    );
    const deductions = {
      healthSupplement: 633,
      netPay: 26_367,
      payable: 30_000,
      withholdingTax: 3_000,
    };
    await expect(settlements.pay(id, '2027-02-01')).resolves.toMatchObject({
      ...deductions,
      paidOn: '2027-02-01',
    });
    await expect(settlements.pay(id, '2027-02-01')).rejects.toMatchObject(
      refusedWith(409, 'alreadyPaid'),
    );

    await partners.update(partnerId, { payeeType: 'company' });
    await expect(settlements.findAll('2027')).resolves.toMatchObject([
      { ...deductions, payeeType: 'residentIndividual' },
    ]);
    await expect(settlements.cancelPayment(id)).resolves.toMatchObject({
      netPay: 30_000,
      paidOn: null,
      payeeType: 'company',
      withholdingTax: 0,
    });
  });

  it('應付為 0 時不能登記付款', async () => {
    await order('first');
    await settlements.settlePreviousMonth();
    await refund('first', 90);
    at('2027-03-01T00:20:00+08:00');
    await settlements.settlePreviousMonth();
    const [{ id }] = await settlements.findAll('2027');

    await expect(settlements.pay(id, '2027-03-01')).rejects.toMatchObject(
      refusedWith(400, 'nothingToPay'),
    );
  });

  it('匯出各期結算與單期的訂單明細', async () => {
    await order('first');
    await settlements.settlePreviousMonth();
    const [{ id }] = await settlements.findAll('2027');

    await expect(settlements.exportAll('2027')).resolves.toContain(
      '2027-01,Amy,common.partners.payeeTypes.residentIndividual,18,0,0,18,0,0,18,',
    );
    await expect(settlements.exportItems(id)).resolves.toContain(
      'first,Biru,2027-01-15 12:00:00,18',
    );
    await expect(settlements.exportItems('missing')).rejects.toMatchObject(
      refusedWith(404, 'settlementNotFound'),
    );
  });

  it('成效報表依門市拆開，門市只看得到自己的', async () => {
    await order('first', { isNewCustomer: true });
    await refund('first', 90);
    await order('elsewhere', { sellerId: 'other' });
    await order('pending', { status: 'OrderProcessing' });
    await client.exec(
      `insert into partner_code_click (coupon_id, date, clicks) values ('${couponId}', '2027-01-31', 3), ('${couponId}', '2027-02-01', 5);
       insert into partner_code_refusal (coupon_id, user_id, created_at) values ('${couponId}', 'member', '2027-01-20');
       insert into user_coupon (id, coupon_id, user_id, source, created_at) values ('wallet', '${couponId}', 'member', 'claimed', '2027-01-20');`,
    );

    const noTreats = { treatCost: 0, treats: 0, unpricedTreatItems: 0 };
    const store = {
      ...noTreats,
      commission: 9,
      newCustomers: 1,
      orders: 1,
      revenue: '90.00',
    };
    await expect(reports.getReport('2027-01')).resolves.toEqual({
      currency: 'TWD',
      month: '2027-01',
      partners: [
        {
          ...noTreats,
          claims: 1,
          clicks: 3,
          commission: 27,
          newCustomers: 1,
          orders: 2,
          partnerId,
          partnerName: 'Amy',
          refusals: 1,
          revenue: '270.00',
          stores: [
            { ...store, organizationId: 'org', organizationName: 'Biru' },
            {
              ...noTreats,
              commission: 18,
              newCustomers: 0,
              orders: 1,
              organizationId: 'other',
              organizationName: 'Biru 2',
              revenue: '180.00',
            },
          ],
        },
      ],
    });
    await expect(reports.getStoreReport('org', '2027-01')).resolves.toEqual({
      currency: 'TWD',
      month: '2027-01',
      partners: [{ ...store, partnerId, partnerName: 'Amy' }],
    });
  });

  it('合作對象用祕密連結看自己的彙總，換連結或停用後舊的失效', async () => {
    const { token } = await partners.createResultsLink(partnerId);
    await expect(partners.findOne(partnerId)).resolves.not.toHaveProperty(
      'resultsTokenHash',
    );
    await order('january', { isNewCustomer: true });
    await order('february', { paidAt: '2027-01-31T16:00:00Z' });
    await client.exec(
      `insert into partner_code_click (coupon_id, date, clicks) values ('${couponId}', '2027-01-31', 3);`,
    );
    await settlements.settlePreviousMonth();
    await refund('january', 90);

    const page = await results.getResults(token);
    expect(page).toMatchObject({
      codes: [{ code: 'BIRU-AMY', isDisabled: false }],
      partnerName: 'Amy',
      settlements: [{ month: '2027-01', netPay: 18, paidOn: null }],
      unsettledCommission: 9,
    });
    expect(page.months).toHaveLength(12);
    expect(page.months.slice(0, 3)).toEqual([
      {
        clicks: 0,
        commission: 18,
        month: '2027-02',
        newCustomers: 0,
        orders: 1,
      },
      {
        clicks: 3,
        commission: 9,
        month: '2027-01',
        newCustomers: 1,
        orders: 1,
      },
      {
        clicks: 0,
        commission: 0,
        month: '2026-12',
        newCustomers: 0,
        orders: 0,
      },
    ]);
    expect(page.settlements[0]).not.toHaveProperty('id');

    const { token: next } = await partners.createResultsLink(partnerId);
    const invalid = refusedWith(404, 'resultsLinkInvalid');
    await expect(results.getResults(token)).rejects.toMatchObject(invalid);
    await expect(results.getResults(next)).resolves.toMatchObject({
      partnerName: 'Amy',
    });
    await partners.removeResultsLink(partnerId);
    await expect(results.getResults(next)).rejects.toMatchObject(invalid);
  });
});
