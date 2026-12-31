import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import { createPGlite } from '../../test/pglite.js';
import {
  BreakEvenReportService,
  breakEvenRevenueOf,
  pricedAtSale,
} from './break-even-report.service.js';
import type { BreakEvenReportPageQueryDto } from './dto/break-even-report.dto.js';
import type { PayrollService } from '../payroll/payroll.service.js';
import type { PayrollSnapshot } from '../db/schema/payroll.js';
import { payrollPeriod } from '../payroll/payroll-calculation.js';
import { PersonnelCostReportService } from './personnel-cost-report.service.js';
import { SalesReportService } from './sales-report.service.js';

describe('breakEvenRevenueOf', () => {
  it('grosses the fixed cost up by the contribution left after cost of goods, payment fees and tax', () => {
    expect(breakEvenRevenueOf(70000, 0.3, null)).toBe(105000);
    expect(breakEvenRevenueOf(70000, 0.3, 0.2)).toBe(147000);
  });

  it('is null without a cost of goods rate or without any contribution', () => {
    expect(breakEvenRevenueOf(70000, null, 0.02)).toBeNull();
    expect(breakEvenRevenueOf(70000, 1, null)).toBeNull();
    expect(breakEvenRevenueOf(70000, 1.2, null)).toBeNull();
    expect(breakEvenRevenueOf(70000, 0.3, 0.7)).toBeNull();
  });

  it('is null instead of already reached without fixed costs', () => {
    expect(breakEvenRevenueOf(0, 0.3, null)).toBeNull();
  });
});

describe('BreakEvenReportService', () => {
  let client: PGlite;
  let service: BreakEvenReportService;
  let personnel: PersonnelCostReportService;
  const payroll = { estimateSnapshots: vi.fn() };

  const now = new Date('2026-10-20T04:00:00Z');
  const october = { month: '2026-10' } as BreakEvenReportPageQueryDto;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(drizzle(client, { schema }), {
      migrationsFolder: './drizzle',
    });
    personnel = new PersonnelCostReportService(db);
    service = new BreakEvenReportService(
      db,
      payroll as unknown as PayrollService,
      personnel,
      new SalesReportService(db, {} as I18nService<I18nTranslations>),
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Sa 08:00-17:00'),
         ('empty', 'Empty', 'empty', now(), 'TW', '桃園市', '大園區', '中正東路一段', null),
         ('plan', 'Plan', 'plan', now(), 'TW', '桃園市', '大園區', '中正東路一段', null),
         ('tax', 'Tax', 'tax', now(), 'TW', '桃園市', '大園區', '中正東路一段', null);
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values
         ('latte', '{"zh-TW":"拿鐵"}'),
         ('cake', '{"zh-TW":"蛋糕"}'),
         ('cookie', '{"zh-TW":"餅乾"}');
       insert into menu_item (id, menu_id, catalog_item_id) values
         ('latte', 'menu', 'latte'),
         ('cake', 'menu', 'cake'),
         ('cookie', 'menu', 'cookie');
       insert into catalog_modifier_group (id, display_name) values ('milk', '{"zh-TW":"奶類"}');
       insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values
         ('oat', 'milk', '{"zh-TW":"燕麥奶"}'),
         ('less-ice', 'milk', '{"zh-TW":"少冰"}');
       insert into modifier (id, menu_id, catalog_modifier_id) values
         ('oat', 'menu', 'oat'),
         ('less-ice', 'menu', 'less-ice');
       insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code) values
         ('beans', 'org', '{"zh-TW":"咖啡豆"}', 'GRM', 1000, 1000, 'GRM'),
         ('oatmilk', 'org', '{"zh-TW":"燕麥奶"}', 'MLT', 100, 1000, 'MLT'),
         ('butter', 'org', '{"zh-TW":"奶油"}', 'GRM', null, null, null);
       insert into recipe (id, organization_id, menu_item_id, modifier_id, name, recipe_yield) values
         ('latte-recipe', 'org', 'latte', null, '{"zh-TW":"拿鐵"}', 1),
         ('cookie-recipe', 'org', 'cookie', null, '{"zh-TW":"餅乾"}', 1),
         ('oat-recipe', 'org', null, 'oat', '{"zh-TW":"燕麥奶"}', 2);
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values
         ('latte-beans', 'latte-recipe', 'beans', 20),
         ('cookie-butter', 'cookie-recipe', 'butter', 10),
         ('oat-oatmilk', 'oat-recipe', 'oatmilk', 200);
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date, merchant_trade_no) values
         ('o1', '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', 'org', 315, '2026-10-05T02:00:00Z'::timestamptz at time zone 'UTC', null),
         ('o2', '{"name":"客人"}', 'counter', '2', 'OrderDelivered', 'Cash', 'org', 105, '2026-09-30T02:00:00Z'::timestamptz at time zone 'UTC', null),
         ('o3', '{"name":"客人"}', 'pickup', '3', 'OrderDelivered', 'Credit', 'org', 105, '2026-10-06T02:00:00Z'::timestamptz at time zone 'UTC', 'm3'),
         ('o4', '{"name":"客人"}', 'pickup', '4', 'OrderDelivered', 'Credit', 'org', 105, '2026-10-07T02:00:00Z'::timestamptz at time zone 'UTC', 'm4');
       insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, charge_fee) values
         ('m3-failed', 'o3', 'aio', null),
         ('m3', 'o3', 'aio', 3.15),
         ('m4', 'o4', 'aio', null);
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, modifiers) values
         ('o1-latte', 'o1', 'latte', '拿鐵', 2, 105, '[{"modifierGroupId":"milk","modifierGroupName":"奶類","modifierId":"oat","modifierName":"燕麥奶","priceAdjustment":null},{"modifierGroupId":"milk","modifierGroupName":"奶類","modifierId":"less-ice","modifierName":"少冰","priceAdjustment":null}]'),
         ('o1-cake', 'o1', 'cake', '蛋糕', 1, 105, null),
         ('o2-latte', 'o2', 'latte', '拿鐵', 1, 105, null),
         ('o3-latte', 'o3', 'latte', '拿鐵', 1, 105, null),
         ('o4-cake', 'o4', 'cake', '蛋糕', 1, 105, null);
       insert into menu (id, organization_id, name) values ('plan-menu', 'plan', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values
         ('plan-latte', '{"zh-TW":"拿鐵"}'),
         ('plan-steak', '{"zh-TW":"牛排"}'),
         ('plan-soup', '{"zh-TW":"湯"}'),
         ('plan-tea', '{"zh-TW":"茶"}');
       insert into menu_item (id, menu_id, catalog_item_id) values
         ('plan-latte', 'plan-menu', 'plan-latte'),
         ('plan-steak', 'plan-menu', 'plan-steak'),
         ('plan-soup', 'plan-menu', 'plan-soup'),
         ('plan-tea', 'plan-menu', 'plan-tea');
       insert into offer (id, menu_item_id, price) values
         ('plan-latte-offer', 'plan-latte', 105),
         ('plan-steak-offer', 'plan-steak', 210),
         ('plan-soup-offer', 'plan-soup', 105);
       insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code) values
         ('plan-beans', 'plan', '{"zh-TW":"咖啡豆"}', 'GRM', 1000, 1000, 'GRM'),
         ('plan-stock', 'plan', '{"zh-TW":"高湯"}', 'GRM', null, null, null);
       insert into recipe (id, organization_id, menu_item_id, name, recipe_yield) values
         ('plan-latte-recipe', 'plan', 'plan-latte', '{"zh-TW":"拿鐵"}', 1),
         ('plan-steak-recipe', 'plan', 'plan-steak', '{"zh-TW":"牛排"}', 1),
         ('plan-soup-recipe', 'plan', 'plan-soup', '{"zh-TW":"湯"}', 1),
         ('plan-tea-recipe', 'plan', 'plan-tea', '{"zh-TW":"茶"}', 1);
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values
         ('plan-latte-beans', 'plan-latte-recipe', 'plan-beans', 30),
         ('plan-steak-beans', 'plan-steak-recipe', 'plan-beans', 20),
         ('plan-soup-stock', 'plan-soup-recipe', 'plan-stock', 100),
         ('plan-tea-beans', 'plan-tea-recipe', 'plan-beans', 5);
       insert into operating_cost (id, organization_id, category, effective_from, monthly_amount, input_tax_deductible) values
         ('rent-old', 'org', 'rent', '2026-01', 60000, false),
         ('rent-new', 'org', 'rent', '2026-11', 70000, false),
         ('power', 'org', 'electricity', '2026-10', 8000, false),
         ('water-old', 'org', 'water', '2026-01', 1000, false),
         ('water-stop', 'org', 'water', '2026-09', 0, false),
         ('staff', 'org', 'personnel', '2026-09', 120000, false),
         ('other-store', 'empty', 'rent', '2026-01', 50000, false),
         ('plan-rent', 'plan', 'rent', '2026-01', 50000, false),
         ('tax-rent', 'tax', 'rent', '2026-01', 30000, false),
         ('tax-power', 'tax', 'electricity', '2026-01', 10500, true);
       insert into supplier (id, organization_id, name, uniform_invoice) values ('tax-supplier', 'tax', '有發票的供應商', true);
       insert into menu (id, organization_id, name) values ('tax-menu', 'tax', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('tax-latte', '{"zh-TW":"拿鐵"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('tax-latte', 'tax-menu', 'tax-latte');
       insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code, supplier_id) values
         ('tax-beans', 'tax', '{"zh-TW":"咖啡豆"}', 'GRM', 1050, 1000, 'GRM', 'tax-supplier');
       insert into recipe (id, organization_id, menu_item_id, name, recipe_yield) values ('tax-latte-recipe', 'tax', 'tax-latte', '{"zh-TW":"拿鐵"}', 1);
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values ('tax-latte-beans', 'tax-latte-recipe', 'tax-beans', 20);
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date, merchant_trade_no) values
         ('o5', '{"name":"客人"}', 'counter', '5', 'OrderDelivered', 'Cash', 'tax', 210, '2026-10-08T02:00:00Z'::timestamptz at time zone 'UTC', null),
         ('o6', '{"name":"客人"}', 'pickup', '6', 'OrderDelivered', 'Credit', 'tax', 105, '2026-10-08T03:00:00Z'::timestamptz at time zone 'UTC', 'm6');
       insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, charge_fee) values ('m6', 'o6', 'aio', 10.5);
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, modifiers) values
         ('o5-latte', 'o5', 'tax-latte', '拿鐵', 2, 105, null),
         ('o6-latte', 'o6', 'tax-latte', '拿鐵', 1, 105, null);`,
    );
    // 燕麥奶的覆寫列 id 與目錄 id 不同（PR 5c 起新建的覆寫列），成本仍經目錄 id 對到食譜
    await client.exec(
      `update recipe set modifier_id = null where id = 'oat-recipe';
       update modifier set id = 'oat-row' where id = 'oat';
       update recipe set modifier_id = 'oat-row' where id = 'oat-recipe';`,
    );
  });

  beforeEach(() => {
    payroll.estimateSnapshots.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await client.close();
  });

  it('uses the latest fixed cost of each category in force for the month and the personnel estimate without payslips', async () => {
    const report = await service.getBreakEvenReport('org', october, now);

    expect(report.personnel).toEqual({
      source: 'estimate',
      amount: 120000,
      publishedEmployees: 0,
      scheduledEmployees: 0,
      unestimatedEmployees: 0,
    });
    expect(report.fixedCosts).toEqual([
      {
        category: 'rent',
        effectiveFrom: '2026-01',
        amount: 60000,
        inputTax: 0,
      },
      {
        category: 'electricity',
        effectiveFrom: '2026-10',
        amount: 8000,
        inputTax: 0,
      },
    ]);
    expect(report.fixedCostTotal).toBe(188000);
  });

  it('splits the business tax out of the month revenue and charges the recipes and the recorded payment fees', async () => {
    const report = await service.getBreakEvenReport('org', october, now);

    expect(report).toMatchObject({
      revenue: 525,
      outputTax: 25,
      inputTax: 0.15,
      businessTaxPayable: 24.85,
      salesExcludingTax: 500,
      costOfGoodsSold: 80,
      unpricedItems: 1,
      paymentFees: 3.15,
      unknownFeeOrders: 1,
      preTaxProfit: -187583,
      incomeTax: 0,
      afterTaxProfit: -187583,
      total: 2,
    });
    expect(report.rows).toEqual([
      {
        menuItemId: 'latte',
        name: '拿鐵',
        quantity: 3,
        revenue: 300,
        cost: 80,
        grossProfit: 220,
        grossMarginRate: 0.7333,
      },
      {
        menuItemId: 'cake',
        name: '蛋糕',
        quantity: 2,
        revenue: 200,
        cost: null,
        grossProfit: null,
        grossMarginRate: null,
      },
    ]);
  });

  it('does not count a card order brought down to zero as missing its payment fee', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, discount, order_date) values
         ('free', '{"name":"客人"}', 'counter', '99', 'OrderDelivered', 'Credit', 'org', 105, 105, '2026-10-09T02:00:00Z'::timestamptz at time zone 'UTC')`,
    );

    try {
      const report = await service.getBreakEvenReport('org', october, now);

      expect(report).toMatchObject({ paymentFees: 3.15, unknownFeeOrders: 1 });
    } finally {
      await client.exec(`delete from "order" where id = 'free'`);
    }
  });

  it('takes the cost and fee rates from the 90 days of sales up to now and the after-tax target', async () => {
    const report = await service.getBreakEvenReport(
      'org',
      {
        month: '2026-10',
        targetProfit: '50000',
      } as BreakEvenReportPageQueryDto,
      now,
    );

    expect(report).toMatchObject({
      rateSince: '2026-07-22',
      rateUntil: '2026-10-20',
      costRateSource: 'sales',
      costOfGoodsSoldRate: 0.25,
      grossMarginRate: 0.75,
      paymentFeeRate: 0.006,
      openDays: 27,
      remainingOpenDays: 11,
      breakEvenRevenue: 265322.58,
      dailyBreakEvenRevenue: 9826.76,
      remainingDailyBreakEvenRevenue: 24072.51,
      targetProfit: 50000,
      targetPreTaxProfit: 62500,
      targetRevenue: 353528.23,
      dailyTargetRevenue: 13093.64,
    });
  });

  it('counts prepaid drinks when they are redeemed, not when the plan is sold, and keeps them out of the cost rate', async () => {
    const { start, end } = payrollPeriod('2026-10');
    const before = await service.getBreakEvenReport('tax', october, now);
    const itemsBefore = await service.itemsOf('tax', start, end);
    await client.exec(
      `insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values
         ('latte-plan', '{"zh-TW":"寄杯"}', 'tax-latte', 10, 100);
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date, prepaid_plan_id) values
         ('bought', '{"name":"客人"}', 'pickup', '97', 'OrderDelivered', 'Cash', 'tax', 1000, '2026-10-09T02:00:00Z'::timestamptz at time zone 'UTC', 'latte-plan'),
         ('redeemed', '{"name":"客人"}', 'counter', '98', 'OrderDelivered', 'Cash', 'tax', 0, '2026-10-09T03:00:00Z'::timestamptz at time zone 'UTC', null);
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, prepaid_unit_price) values
         ('bought-plan', 'bought', 'latte-plan', '寄杯', 10, 100, null),
         ('redeemed-latte', 'redeemed', 'tax-latte', '拿鐵', 3, 0, 105);
       insert into prepaid_purchase (order_id, gift_quantity) values ('bought', 1);
       insert into prepaid_ticket (id, order_id, type, status, redemption_item_id, redeemed_at) values
         ('paid-1', 'bought', 'paid', 'redeemed', 'redeemed-latte', '2026-10-09T03:00:00'),
         ('paid-2', 'bought', 'paid', 'redeemed', 'redeemed-latte', '2026-10-09T03:00:00'),
         ('gift', 'bought', 'gift', 'redeemed', 'redeemed-latte', '2026-10-09T03:00:00');`,
    );

    try {
      const report = await service.getBreakEvenReport('tax', october, now);

      expect(report.revenue).toBe(before.revenue + 200);
      expect(report.paymentFees).toBe(before.paymentFees);
      expect(report.costOfGoodsSold).toBe(before.costOfGoodsSold * 2);
      expect(report.costOfGoodsSoldRate).toBe(before.costOfGoodsSoldRate);
      expect(report.unpricedItems).toBe(0);
      expect(report.rows.map(({ menuItemId }) => menuItemId)).toEqual([
        'tax-latte',
      ]);
      expect(await service.itemsOf('tax', start, end, pricedAtSale)).toEqual(
        itemsBefore,
      );
    } finally {
      await client.exec(
        `delete from prepaid_ticket; delete from prepaid_purchase; delete from "order" where id in ('bought', 'redeemed'); delete from prepaid_plan where id = 'latte-plan'`,
      );
    }
  });

  it('員工餐視為銷售的稅額由門市負擔，加進銷項稅額並從稅前淨利扣除', async () => {
    const before = await service.getBreakEvenReport('tax', october, now);
    await client.exec(
      `insert into invoice (id, order_id, type, status, invoice_date, deemed_sale_amount) values
         ('deemed', 'o5', 'company', 'issued', '2026-10-08T02:00:00', 210),
         ('deemed-voided', 'o5', 'company', 'voided', '2026-10-08T02:00:00', 420)`,
    );
    onTestFinished(async () => {
      await client.exec(
        `delete from invoice where id in ('deemed', 'deemed-voided')`,
      );
    });

    expect(before.deemedSaleTax).toBe(0);
    expect(await service.getBreakEvenReport('tax', october, now)).toMatchObject(
      {
        businessTaxPayable: before.businessTaxPayable + 10,
        deemedSaleTax: 10,
        outputTax: before.outputTax + 10,
        preTaxProfit: before.preTaxProfit - 10,
        revenue: before.revenue,
      },
    );
  });

  it('costs invoiced purchases, deductible fixed costs and payment fees without their input tax', async () => {
    const report = await service.getBreakEvenReport('tax', october, now);

    expect(report).toMatchObject({
      fixedCostTotal: 40000,
      revenue: 315,
      outputTax: 15,
      salesExcludingTax: 300,
      costOfGoodsSold: 60,
      paymentFees: 10.5,
      inputTax: 503.5,
      businessTaxPayable: -488.5,
      preTaxProfit: -39770,
      costOfGoodsSoldRate: 0.2,
      paymentFeeRate: 0.0333,
      breakEvenRevenue: 54780.23,
    });
    expect(report.fixedCosts).toContainEqual({
      category: 'electricity',
      effectiveFrom: '2026-01',
      amount: 10500,
      inputTax: 500,
    });
    expect(report.rows[0]).toMatchObject({ cost: 60, grossProfit: 240 });
  });

  it('counts the commission of delivery platform orders on what was not refunded, as agreed when each was received', async () => {
    const before = await service.getBreakEvenReport('tax', october, now);
    await client.exec(
      `insert into delivery_platform_store (organization_id, platform, external_store_id, commission_rate) values
         ('tax', 'UberEats', 'uber', 30), ('tax', 'Foodpanda', 'panda', null);
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date) values
         ('ue-1', '{"name":"客人"}', 'pickup', 'UE-1', 'OrderDelivered', 'UberEats', 'tax', 1000, '2026-10-09T02:00:00Z'::timestamptz at time zone 'UTC'),
         ('ue-2', '{"name":"客人"}', 'pickup', 'UE-2', 'OrderDelivered', 'UberEats', 'tax', 200, '2026-10-09T03:00:00Z'::timestamptz at time zone 'UTC'),
         ('fp-1', '{"name":"客人"}', 'pickup', 'FP-1', 'OrderDelivered', 'Foodpanda', 'tax', 300, '2026-10-09T04:00:00Z'::timestamptz at time zone 'UTC');
       insert into delivery_order (order_id, platform, external_order_id, commission_rate) values
         ('ue-1', 'UberEats', 'ue-1', 35), ('ue-2', 'UberEats', 'ue-2', null), ('fp-1', 'Foodpanda', 'fp-1', null);
       insert into refund (id, order_id, scope, channel, status, amount) values ('ue-1-refund', 'ue-1', 'partial', 'manual', 'refunded', 400);`,
    );

    const report = await service
      .getBreakEvenReport('tax', october, now)
      .finally(() =>
        client.exec(
          `delete from refund where order_id = 'ue-1';
           delete from "order" where id in ('ue-1', 'ue-2', 'fp-1');
           delete from delivery_platform_store;`,
        ),
      );

    // (1000 − 400) × 35% + 200 × 30%；foodpanda 還沒填抽成
    expect(before.platformFees).toBe(0);
    expect(report).toMatchObject({
      paymentFees: before.paymentFees + 270,
      platformFees: 270,
      unknownFeeOrders: before.unknownFeeOrders + 1,
    });
  });

  it('adds the schedule estimates of employees without a published payslip to the published ones', async () => {
    vi.spyOn(personnel, 'monthCosts').mockResolvedValue({
      publishedCents: 3_000_000n,
      publishedEmployees: 1,
      unpublishedEmployeeIds: ['e2', 'e3'],
    });
    payroll.estimateSnapshots.mockResolvedValue([
      {
        employeeId: 'e2',
        snapshot: {
          grossCents: '2800000',
          employerCosts: [{ code: 'laborInsurance', amountCents: '300000' }],
          employerPensionCents: '168000',
        } as unknown as PayrollSnapshot,
      },
      { employeeId: 'e3', snapshot: null },
    ]);

    const report = await service.getBreakEvenReport('org', october, now);

    expect(payroll.estimateSnapshots).toHaveBeenCalledWith('org', '2026-10', [
      'e2',
      'e3',
    ]);
    expect(report.personnel).toEqual({
      source: 'schedule',
      amount: 62680,
      publishedEmployees: 1,
      scheduledEmployees: 1,
      unestimatedEmployees: 1,
    });
    expect(report.fixedCostTotal).toBe(60000 + 8000 + 62680);
  });

  it('estimates the cost rate from the menu recipes before there are sales', async () => {
    const report = await service.getBreakEvenReport('plan', october, now);

    expect(report).toMatchObject({
      costRateSource: 'menu',
      costOfGoodsSoldRate: 0.2,
      paymentFeeRate: null,
      fixedCostTotal: 50000,
      breakEvenRevenue: 65625,
      dailyBreakEvenRevenue: 2116.94,
    });
  });

  it('leaves a set meal without its own recipe out and credits its revenue to the chosen items', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date) values
         ('set-order', '{"name":"客人"}', 'counter', '9', 'OrderDelivered', 'Cash', 'org', 210, '2026-12-05T02:00:00Z'::timestamptz at time zone 'UTC');
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, modifiers, add_ons) values
         ('set-line', 'set-order', 'set', '套餐', 1, 210, '[{"modifierId":"less-ice","modifierName":"少冰"}]', '[{"comboGroupId":"drink","listPrice":"150.00","menuItemId":"latte","menuItemName":"拿鐵","modifiers":[],"unitPrice":"0.00"},{"comboGroupId":"dessert","listPrice":"50.00","menuItemId":"cake","menuItemName":"蛋糕","modifiers":[],"unitPrice":"0.00"}]')`,
    );

    const items = await service.itemsOf(
      'org',
      new Date('2026-11-30T16:00:00Z'),
      new Date('2026-12-31T16:00:00Z'),
    );

    expect(
      items.map(({ menuItemId, quantity, revenue, cost }) => [
        menuItemId,
        quantity,
        revenue,
        cost,
      ]),
    ).toEqual([
      ['latte', 1, 150, 20],
      ['cake', 1, 50, null],
    ]);
  });

  it('charges the takeaway packaging of each cup to its drink and leaves dine-in cups without any', async () => {
    const line = (
      id: string,
      quantity: number,
      cupSeal: string | null,
      level: string,
      modifiers: object[] = [],
      addOns: object[] = [],
    ) =>
      client.query(
        `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, modifiers, add_ons, serving_temperature_level, cup_seal)
         values ($1, 'cup-order', 'latte', '拿鐵', $2, 105, $3, $4, $5, $6)`,
        [
          id,
          quantity,
          JSON.stringify(modifiers),
          JSON.stringify(addOns),
          level,
          cupSeal,
        ],
      );
    await client.exec(
      `insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code) values
         ('cup-16', 'org', '{"zh-TW":"大杯"}', 'H87', 4000, 1000, 'H87'),
         ('cup-12', 'org', '{"zh-TW":"小杯"}', 'H87', 3000, 1000, 'H87'),
         ('paper-lid', 'org', '{"zh-TW":"杯蓋"}', 'H87', null, null, null);
       insert into recipe (id, organization_id, name) values
         ('iced-16-film', 'org', '{"zh-TW":"冰飲大杯封膜"}'),
         ('iced-12-film', 'org', '{"zh-TW":"冰飲小杯封膜"}'),
         ('hot-12-lid', 'org', '{"zh-TW":"熱飲杯蓋"}');
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values
         ('iced-16-cup', 'iced-16-film', 'cup-16', 1),
         ('iced-12-cup', 'iced-12-film', 'cup-12', 1),
         ('hot-12-paper-lid', 'hot-12-lid', 'paper-lid', 1);
       insert into takeaway_packaging (id, organization_id, serving_temperature, cup_size, cup_seal, recipe_id) values
         ('iced-16-film', 'org', 'Iced', '16oz', 'film', 'iced-16-film'),
         ('iced-12-film', 'org', 'Iced', '12oz', 'film', 'iced-12-film'),
         ('hot-12-lid', 'org', 'Hot', '12oz', 'lid', 'hot-12-lid');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date) values
         ('cup-order', '{"name":"客人"}', 'counter', '10', 'OrderDelivered', 'Cash', 'org', 420, '2027-01-05T02:00:00Z'::timestamptz at time zone 'UTC');`,
    );
    await line('large-cups', 2, 'film', 'LessIce', [
      { modifierId: 'large', cupSize: '16oz' },
    ]);
    await line('dine-in-cup', 1, null, 'RegularIce');
    await line(
      'add-on-cup',
      1,
      null,
      'RegularIce',
      [],
      [
        {
          menuItemId: 'latte',
          menuItemName: '拿鐵',
          modifiers: [],
          servingTemperatureLevel: 'NoIce',
          cupSeal: 'film',
          unitPrice: '0.00',
        },
      ],
    );

    const costOf = async () => {
      const items = await service.itemsOf(
        'org',
        new Date('2026-12-31T16:00:00Z'),
        new Date('2027-01-31T16:00:00Z'),
      );

      return items.find(({ menuItemId }) => menuItemId === 'latte')?.cost;
    };

    // 5 份拿鐵的咖啡豆 100 元，加上 2 個大杯 8 元與加購那杯的小杯 3 元
    expect(await costOf()).toBe(111);

    await line('unpriced-lid', 1, 'lid', 'Hot');

    expect(await costOf()).toBeNull();
  });

  it('has no break-even without sales whose cost is known', async () => {
    const report = await service.getBreakEvenReport(
      'empty',
      october,
      new Date('2026-11-02T04:00:00Z'),
    );

    expect(report).toMatchObject({
      openDays: 31,
      remainingOpenDays: 0,
      fixedCostTotal: 50000,
      revenue: 0,
      costRateSource: null,
      costOfGoodsSoldRate: null,
      breakEvenRevenue: null,
      dailyBreakEvenRevenue: null,
      remainingDailyBreakEvenRevenue: null,
      targetRevenue: null,
      preTaxProfit: -50000,
      incomeTax: 0,
      afterTaxProfit: -50000,
      rows: [],
    });
    expect(report.personnel.source).toBe('none');
  });
});
