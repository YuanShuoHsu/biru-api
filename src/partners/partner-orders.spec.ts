import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import { platformDateString } from '../common/constants/timezone.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ORDER_PAID_EVENT } from '../events/order-paid.event.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import type { CreateOrderDto } from '../orders/dto/create-order.dto.js';
import { OrderFiringService } from '../orders/order-firing.service.js';
import { OrderPricingService } from '../orders/order-pricing.service.js';
import { issueOrderQrSession } from '../orders/order-qr-token.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { PrepEstimateService } from '../orders/prep-estimate.service.js';
import { PayrollRulesService } from '../payroll/payroll-rules.service.js';
import { PointsService } from '../points/points.service.js';

import type { CreatePartnerCodeDto } from './dto/partner.dto.js';
import { PartnerCodesService } from './partner-codes.service.js';
import { PartnerReportsService } from './partner-reports.service.js';
import { PartnerSettlementsService } from './partner-settlements.service.js';
import { PartnersService } from './partners.service.js';

const ORG = 'org';
const QR_SECRET = 'qr-secret';

const TREAT: CreatePartnerCodeDto = {
  code: 'TREAT',
  discountType: 'fixed',
  discountValue: 300,
  isTreat: true,
};

describe('用合作碼與招待券下單', () => {
  let client: PGlite;
  let codes: PartnerCodesService;
  let orders: OrdersService;
  let partners: PartnersService;
  let reports: PartnerReportsService;
  let settlements: PartnerSettlementsService;
  let partnerId: string;
  const onPaid = vi.fn();

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    const events = new EventEmitter2();
    events.on(ORDER_PAID_EVENT, onPaid);
    const pricing = new OrderPricingService(db);
    const coupons = new CouponsService(db, pricing);
    const prepEstimate = new PrepEstimateService(db);
    partners = new PartnersService(db, coupons);
    codes = new PartnerCodesService(db, coupons);
    reports = new PartnerReportsService(db);
    settlements = new PartnerSettlementsService(
      db,
      {} as I18nService<I18nTranslations>,
      new PayrollRulesService(db),
    );
    orders = new OrdersService(
      db,
      coupons,
      {
        consume: () =>
          Promise.resolve({ lowStock: [], offerStockChanged: false }),
        lockHeldStock: () => Promise.resolve(),
      } as never,
      pricing,
      new OrderQrService(db),
      events,
      {
        refresh: () => Promise.resolve(),
        resetDailyLimits: () => Promise.resolve(0),
      } as never,
      prepEstimate,
      new PointsService(
        db,
        {} as never,
        { upgrade: () => Promise.resolve() } as never,
      ),
      new OrderFiringService(db, events, prepEstimate),
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('${ORG}', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7');
       insert into organization_qr_secret (organization_id, secret) values ('${ORG}', '${QR_SECRET}');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into catalog_section (id, name) values ('all', '{"zh-TW":"全部"}');
       insert into catalog_item (id, name, catalog_section_id) values
         ('pasta', '{"zh-TW":"義大利麵"}', 'all'),
         ('latte', '{"zh-TW":"拿鐵"}', 'all');
       insert into menu_item (id, menu_id, catalog_item_id) select id, 'menu', id from catalog_item;
       insert into offer (id, menu_item_id, price, created_at) values
         ('pasta-offer', 'pasta', 240, now()),
         ('latte-offer', 'latte', 120, now());
       insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code) values
         ('milk', '${ORG}', '{"zh-TW":"牛奶"}', 'MLT', 100, 1000, 'MLT');
       insert into recipe (id, organization_id, menu_item_id, name, recipe_yield) values ('latte-recipe', '${ORG}', 'latte', '{"zh-TW":"拿鐵"}', 1);
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values ('latte-milk', 'latte-recipe', 'milk', 300);
       insert into "user" (id, name, first_name, email, lang) values
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');
       insert into partner_commission_plan (id, name, commission_type, commission_value) values ('plan', '10%', 'percentage', 10);`,
    );
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    onPaid.mockReset();
    await client.exec(
      `truncate "order", partner, coupon, organization_invoice_setting cascade;
       insert into organization_invoice_setting (organization_id, tax_id) values ('${ORG}', '12345675');`,
    );
    ({ id: partnerId } = await partners.create({
      commissionPlanId: 'plan',
      name: '小美',
    }));
  });

  const placeOrder = (items: Record<string, number>, discountCode = 'TREAT') =>
    orders.createOrder(
      'biru',
      {
        customer: { name: 'Amy', telephone: '+886912345678' },
        discountCode,
        invoice: { type: 'personal' },
        items: Object.entries(items).map(([menuItemId, quantity]) => ({
          addOns: [],
          menuItemId,
          modifiers: {},
          quantity,
        })),
        mode: 'counter',
        payment: 'Cash',
      } as unknown as CreateOrderDto,
      'amy',
      'zh-TW',
      null,
      issueOrderQrSession(ORG, QR_SECRET, 'counter', null).value,
      undefined,
      null,
      { ipAddress: null },
    );

  const rowsOf = async (query: string) => (await client.query(query)).rows;

  const invoiceRows = () =>
    rowsOf(
      `select type, customer_identifier as buyer, deemed_sale_amount as amount from invoice order by deemed_sale_amount nulls first`,
    );

  it('領券、下單、取餐到隔月結算接得起來，取餐前不算分潤', async () => {
    await partners.createCode(partnerId, {
      code: 'AMY',
      discountType: 'fixed',
      discountValue: 20,
    });
    await codes.claim('AMY', 'amy');
    const { id } = await placeOrder({ latte: 1 }, 'AMY');
    const month = platformDateString(new Date()).slice(0, 7);
    const reportOf = async () => (await reports.getReport(month)).partners;

    for (const status of ['OrderProcessing', 'OrderPickupAvailable'] as const)
      await orders.applyTransitions('biru', [id], status);
    expect(await reportOf()).toMatchObject([
      { claims: 1, commission: 0, orders: 0 },
    ]);
    await orders.applyTransitions('biru', [id], 'OrderDelivered');
    // 拿鐵 120 折 20，實付 100 的 10%
    expect(await reportOf()).toMatchObject([
      {
        claims: 1,
        commission: 10,
        newCustomers: 1,
        orders: 1,
        revenue: '100.00',
      },
    ]);

    const [year, monthNumber] = month.split('-').map(Number);
    vi.useFakeTimers({
      now: Date.UTC(year, monthNumber, 1),
      toFake: ['Date'],
    });
    try {
      expect(await settlements.settlePreviousMonth()).toBe(1);
      expect(await settlements.findByPartner(partnerId)).toMatchObject([
        { commission: 10, month, paidOn: null, payable: 10 },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('招待券建立後固定限用一次、不限新客，改總上限也不變', async () => {
    const created = await partners.createCode(partnerId, {
      ...TREAT,
      newCustomerOnly: true,
      totalLimit: 50,
    });
    expect(created).toMatchObject({
      isTreat: true,
      newCustomerOnly: false,
      totalLimit: 1,
    });
    expect(
      await partners.updateCode(partnerId, created.id, { totalLimit: null }),
    ).toMatchObject({ totalLimit: 1 });
  });

  it('全部招待時訂單免付款，視為銷售的發票照時價以門市為買受人，不算分潤', async () => {
    await partners.createCode(partnerId, TREAT);
    const { id } = await placeOrder({ latte: 2 });

    expect(await invoiceRows()).toEqual([
      { type: 'company', buyer: '12345675', amount: '240.00' },
    ]);
    expect(onPaid).toHaveBeenCalledExactlyOnceWith({ orderId: id });
    expect(await rowsOf(`select * from partner_order`)).toEqual([]);
    await expect(placeOrder({ latte: 1 })).rejects.toMatchObject({
      response: { code: 'usedUp' },
    });
  });

  it('超過金額上限的部分由對方付，兩張發票分開，成本照招待的比例計入報表', async () => {
    await partners.createCode(partnerId, TREAT);
    const { id } = await placeOrder({ latte: 5 });

    expect(await invoiceRows()).toEqual([
      { type: 'personal', buyer: null, amount: null },
      { type: 'company', buyer: '12345675', amount: '300.00' },
    ]);
    expect(onPaid).not.toHaveBeenCalled();

    await client.query(
      `update "order" set order_status = 'OrderDelivered', payment_date = now() where id = $1`,
      [id],
    );
    const month = platformDateString(new Date()).slice(0, 7);
    // 5 杯成本 150，600 元中招待 300 元
    const treats = { treatCost: 75, treats: 1, unpricedTreatItems: 0 };
    const none = { commission: 0, orders: 0, revenue: '0.00' };
    expect(await reports.getReport(month)).toMatchObject({
      partners: [{ ...none, ...treats, partnerName: '小美', stores: [treats] }],
    });
    expect(await reports.getStoreReport(ORG, month)).toMatchObject({
      partners: [{ ...none, ...treats, partnerName: '小美' }],
    });
  });

  it('沒有食譜的品項算不出成本時另外計數', async () => {
    await partners.createCode(partnerId, TREAT);
    await placeOrder({ pasta: 1 });

    const month = platformDateString(new Date()).slice(0, 7);
    expect(await reports.getReport(month)).toMatchObject({
      partners: [{ treatCost: 0, treats: 1, unpricedTreatItems: 1 }],
    });
  });

  it('門市沒有統編就開不出視為銷售的發票，不能用招待券', async () => {
    await partners.createCode(partnerId, TREAT);
    await client.exec(`delete from organization_invoice_setting`);

    await expect(placeOrder({ latte: 1 })).rejects.toMatchObject({
      response: { code: 'notApplicableHere' },
    });
  });
});
