import { readFileSync } from 'node:fs';

import type { I18nService } from 'nestjs-i18n';

import { unitCodeEnum } from '../db/schema/inventory.js';
import { invoiceTypeEnum } from '../db/schema/invoices.js';
import { paymentMethodEnum } from '../db/schema/orders.js';
import { languagesEnum } from '../db/schema/enums.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import type { BreakEvenReportService } from './break-even-report.service.js';
import type { CustomerReportService } from './customer-report.service.js';
import { MENU_ENGINEERING_CATEGORIES } from './dto/menu-engineering-report.dto.js';
import type { InventoryReportService } from './inventory-report.service.js';
import type { InvoicePeriodReportService } from './invoice-period-report.service.js';
import type { MenuEngineeringReportService } from './menu-engineering-report.service.js';
import type { PersonnelCostReportService } from './personnel-cost-report.service.js';
import { ReportCsvService, toCsv } from './report-csv.service.js';
import type { PromotionReportService } from './promotion-report.service.js';
import type { SalesReportService } from './sales-report.service.js';
import type { StaffMealReportService } from './staff-meal-report.service.js';
import type { StoreSalesReportService } from './store-sales-report.service.js';

const translations = (lang: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../i18n/${lang}/common.json`, import.meta.url),
      'utf8',
    ),
  ) as Record<string, unknown>;

const i18n = {
  t: (key: string, { lang }: { lang: string }) =>
    key
      .split('.')
      .slice(1)
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown>)[part],
        translations(lang),
      ),
} as unknown as I18nService<I18nTranslations>;

describe('report csv labels', () => {
  it.each(languagesEnum.enumValues)(
    '%s labels every payment method, unit and menu engineering class',
    (lang) => {
      const { invoiceTypes, menuEngineeringCategories, paymentMethods, units } =
        translations(lang).reports as Record<string, Record<string, string>>;
      expect(Object.keys(menuEngineeringCategories).sort()).toEqual(
        [...MENU_ENGINEERING_CATEGORIES, 'unpriced'].sort(),
      );
      expect(Object.keys(paymentMethods).sort()).toEqual(
        [...paymentMethodEnum.enumValues].sort(),
      );
      expect(Object.keys(units).sort()).toEqual(
        [...unitCodeEnum.enumValues].sort(),
      );
      expect(Object.keys(invoiceTypes).sort()).toEqual(
        [...invoiceTypeEnum.enumValues].sort(),
      );
    },
  );
});

describe('toCsv', () => {
  it('starts with a BOM, quotes cells that need it and ends rows with CRLF', () => {
    expect(toCsv([['a,b', 'say "hi"', 'line\nbreak', 1, null]])).toBe(
      '\uFEFF"a,b","say ""hi""","line\nbreak",1,\r\n',
    );
  });

  it('defuses cells that a spreadsheet would run as a formula but keeps negative numbers', () => {
    expect(toCsv([['=SUM(A1)', '+1+1', '@cmd', '-1.500', -2]])).toBe(
      "\uFEFF'=SUM(A1),'+1+1,'@cmd,-1.500,-2\r\n",
    );
  });

  it('keeps the leading zero of digit codes as a text formula but leaves numbers alone', () => {
    expect(toCsv([['04595257', '0912345678', '0', '0.5', '12345678', 0]])).toBe(
      '\uFEFF"=""04595257""","=""0912345678""",0,0.5,12345678,0\r\n',
    );
  });
});

describe('ReportCsvService', () => {
  const promotionReportService = { getPromotionReport: vi.fn() };
  const salesReportService = { getSalesReport: vi.fn() };
  const inventoryReportService = { getInventoryReport: vi.fn() };
  const personnelCostReportService = { getPersonnelCostReport: vi.fn() };
  const breakEvenReportService = { itemsOf: vi.fn() };
  const menuEngineeringReportService = { getMenuEngineeringReport: vi.fn() };
  const invoicePeriodReportService = {
    getInvoiceDetails: vi.fn(),
    getInvoicePeriodReport: vi.fn(),
  };
  const staffMealReportService = { getStaffMealReport: vi.fn() };
  const storeSalesReportService = { getStoreSalesReport: vi.fn() };
  const customerReportService = { getCustomerReport: vi.fn() };
  const service = new ReportCsvService(
    breakEvenReportService as unknown as BreakEvenReportService,
    customerReportService as unknown as CustomerReportService,
    i18n,
    {} as never,
    inventoryReportService as unknown as InventoryReportService,
    invoicePeriodReportService as unknown as InvoicePeriodReportService,
    menuEngineeringReportService as unknown as MenuEngineeringReportService,
    personnelCostReportService as unknown as PersonnelCostReportService,
    promotionReportService as unknown as PromotionReportService,
    salesReportService as unknown as SalesReportService,
    staffMealReportService as unknown as StaffMealReportService,
    storeSalesReportService as unknown as StoreSalesReportService,
  );
  const range = {
    since: '2026-10-01T00:00:00+08:00',
    until: '2026-10-02T00:00:00+08:00',
  };
  const totals = {
    orders: 3,
    revenue: 300,
    discount: 10,
    refunded: 50,
    net: 250,
  };
  const staffSales = {
    orders: 1,
    revenue: 85,
    discount: 0,
    refunded: 0,
    net: 85,
  };

  beforeEach(() => vi.clearAllMocks());

  it('lists every store of a group on its own line, then the total of each store and of all', async () => {
    const amounts = { discount: 0, refunded: 0 };
    storeSalesReportService.getStoreSalesReport.mockResolvedValue({
      groupBy: 'menuItem',
      stores: [
        {
          id: 'a',
          name: '一店',
          orders: 2,
          ...amounts,
          revenue: 200,
          net: 200,
        },
        { id: 'b', name: '二店', orders: 1, ...amounts, revenue: 90, net: 90 },
      ],
      rows: [
        {
          key: 'latte',
          name: { 'zh-TW': '拿鐵' },
          stores: [
            {
              organizationId: 'b',
              orders: 1,
              quantity: 1,
              refundedQuantity: 0,
              ...amounts,
              revenue: 90,
              net: 90,
            },
          ],
        },
      ],
      totals: { orders: 3, ...amounts, revenue: 290, net: 290 },
    });

    await expect(
      service.storeSales([], { ...range, groupBy: 'menuItem' }),
    ).resolves.toBe(
      [
        '\uFEFF品項,門市,訂單數,份數,退款份數,營收,折扣,退款,淨額',
        '拿鐵,二店,1,1,0,90,0,0,90',
        '合計,一店,2,,,200,0,0,200',
        '合計,二店,1,,,90,0,0,90',
        '合計,,3,,,290,0,0,290',
        '',
      ].join('\r\n'),
    );
  });

  it('leaves out the staff sales row when no staff ordered or were refunded', async () => {
    salesReportService.getSalesReport.mockResolvedValue({
      groupBy: 'mode',
      rows: [],
      totals,
      staffSales: { orders: 0, revenue: 0, discount: 0, refunded: 0, net: 0 },
    });

    await expect(
      service.sales('org', { ...range, groupBy: 'mode' }),
    ).resolves.toBe(
      '\uFEFF點餐方式,訂單數,營收,折扣,退款,淨額\r\n合計,3,300,10,50,250\r\n',
    );
  });

  it('labels order modes and appends the totals row', async () => {
    salesReportService.getSalesReport.mockResolvedValue({
      groupBy: 'mode',
      rows: [{ key: 'dineIn', ...totals }],
      totals,
      staffSales,
    });

    await expect(
      service.sales('org', { ...range, groupBy: 'mode' }),
    ).resolves.toBe(
      '\uFEFF點餐方式,訂單數,營收,折扣,退款,淨額\r\n' +
        '內用,3,300,10,50,250\r\n' +
        '合計,3,300,10,50,250\r\n' +
        '其中員工銷售,1,85,0,0,85\r\n',
    );
    expect(salesReportService.getSalesReport).toHaveBeenCalledWith('org', {
      ...range,
      groupBy: 'mode',
    });
  });

  it('exports every break-even item row with the cost of goods as the total cost', async () => {
    breakEvenReportService.itemsOf.mockResolvedValue([
      {
        menuItemId: 'latte',
        name: '拿鐵',
        quantity: 3,
        revenue: 300,
        cost: 80,
        grossCost: 84,
        grossProfit: 220,
        grossMarginRate: 0.7333,
      },
      {
        menuItemId: 'cake',
        name: '蛋糕',
        quantity: 2,
        revenue: 200,
        cost: null,
        grossCost: null,
        grossProfit: null,
        grossMarginRate: null,
      },
    ]);

    await expect(service.breakEven('org', { month: '2026-10' })).resolves.toBe(
      '\uFEFF品項,份數,未稅營收,標準成本,毛利,毛利率\r\n' +
        '拿鐵,3,300,80,220,0.7333\r\n' +
        '蛋糕,2,200,,,\r\n' +
        '合計,5,500,80,,\r\n',
    );
    expect(breakEvenReportService.itemsOf).toHaveBeenCalledWith(
      'org',
      new Date('2026-09-30T16:00:00.000Z'),
      new Date('2026-10-31T16:00:00.000Z'),
    );
  });

  it('lists each employee with the meal cost and the part that is not deductible', async () => {
    const amounts = {
      meals: 20,
      drinks: 22,
      cost: 3100,
      unpricedServings: 1,
      nonDeductible: 100,
    };
    staffMealReportService.getStaffMealReport.mockResolvedValue({
      rows: [{ employeeId: 'emp', employeeName: 'Amy', ...amounts }],
      totals: amounts,
    });

    await expect(service.staffMeals('org', '2026-10')).resolves.toBe(
      '\uFEFF員工,免費員工餐,免費飲料,食譜成本,未計成本的份數,不可列為費用\r\n' +
        'Amy,20,22,3100,1,100\r\n' +
        '合計,20,22,3100,1,100\r\n',
    );
  });

  it('labels each menu engineering class and marks unclassified items whose cost is not set', async () => {
    const item = {
      revenue: 300,
      cost: 80,
      grossProfit: 220,
      grossMarginRate: 0.7333,
    };
    menuEngineeringReportService.getMenuEngineeringReport.mockResolvedValue({
      rows: [
        {
          ...item,
          menuItemId: 'latte',
          name: '拿鐵',
          quantity: 3,
          unitGrossProfit: 73.33,
          category: 'star',
        },
        {
          ...item,
          menuItemId: 'mocha',
          name: '摩卡',
          quantity: -1,
          unitGrossProfit: null,
          category: null,
        },
        {
          menuItemId: 'cake',
          name: '蛋糕',
          quantity: 2,
          revenue: 200,
          cost: null,
          grossProfit: null,
          grossMarginRate: null,
          unitGrossProfit: null,
          category: null,
        },
      ],
    });

    await expect(service.menuEngineering('org', range)).resolves.toBe(
      '\uFEFF品項,菜單工程分類,份數,未稅營收,標準成本,毛利,毛利率,每份毛利\r\n' +
        '拿鐵,明星,3,300,80,220,0.7333,73.33\r\n' +
        '摩卡,,-1,300,80,220,0.7333,\r\n' +
        '蛋糕,成本未設定,2,200,,,,\r\n',
    );
    expect(
      menuEngineeringReportService.getMenuEngineeringReport,
    ).toHaveBeenCalledWith('org', range);
  });

  it('writes one row per invoice and credit note in Taiwan time with labelled document, type and status, then the period totals, naming the store only when several share a tax ID', async () => {
    const store = { id: 'org', name: 'Biru', slug: 'biru' };
    invoicePeriodReportService.getInvoiceDetails.mockResolvedValue([
      {
        kind: 'invoice',
        issuedAt: new Date('2026-11-10T02:00:00Z'),
        invoiceNumber: 'AB00000001',
        allowanceNumber: null,
        type: 'personal',
        customerIdentifier: null,
        confirmationNumber: 'ORD2',
        storeName: 'Biru',
        amount: 210,
        tax: null,
        status: 'voided',
        voidedAt: new Date('2026-11-12T02:00:00Z'),
      },
      {
        kind: 'allowance',
        issuedAt: new Date('2026-12-25T02:00:00Z'),
        invoiceNumber: 'AB00000002',
        allowanceNumber: 'A1',
        type: 'company',
        customerIdentifier: '04595257',
        confirmationNumber: 'ORD3',
        storeName: 'Biru',
        amount: 300,
        tax: 14,
        status: null,
        voidedAt: null,
      },
    ]);
    invoicePeriodReportService.getInvoicePeriodReport.mockResolvedValue({
      issued: { count: 2, amount: 1260, tax: 60 },
      voided: { count: 1, amount: 210, tax: 10 },
      allowances: { count: 1, amount: 300, tax: 14 },
      net: { amount: 750, tax: 36 },
    });

    await expect(service.invoices([store], '2026-11')).resolves.toBe(
      '\uFEFF單據,開立時間,發票號碼,折讓單號,發票類型,買方統一編號,訂單編號,含稅金額,稅額,狀態,作廢時間\r\n' +
        '發票,2026-11-10 10:00:00,AB00000001,,個人,,ORD2,210,,已作廢,2026-11-12 10:00:00\r\n' +
        '折讓,2026-12-25 10:00:00,AB00000002,A1,公司（打統編）,"=""04595257""",ORD3,300,14,,\r\n' +
        '開立合計,,,,,,,1260,60,,\r\n' +
        '其中作廢合計,,,,,,,210,10,,\r\n' +
        '折讓合計,,,,,,,300,14,,\r\n' +
        '淨額,,,,,,,750,36,,\r\n',
    );
    expect(invoicePeriodReportService.getInvoiceDetails).toHaveBeenCalledWith(
      ['org'],
      '2026-11',
    );
    expect(
      invoicePeriodReportService.getInvoicePeriodReport,
    ).toHaveBeenCalledWith([store], '2026-11');

    await expect(
      service.invoices(
        [store, { id: 'other', name: 'Other', slug: 'other' }],
        '2026-11',
      ),
    ).resolves.toMatch(
      /作廢時間,門市\r\n發票,.*,2026-11-12 10:00:00,Biru\r\n折讓,.*,,,Biru\r\n開立合計,.*,1260,60,,,\r\n/,
    );
  });

  it('writes hour rows as hh:00 like the reports page', async () => {
    salesReportService.getSalesReport.mockResolvedValue({
      groupBy: 'hour',
      rows: [
        { key: '9', ...totals },
        { key: '14', ...totals },
      ],
      totals,
      staffSales,
    });

    await expect(
      service.sales('org', { ...range, groupBy: 'hour' }),
    ).resolves.toBe(
      '\uFEFF小時,訂單數,營收,折扣,退款,淨額\r\n' +
        '09:00,3,300,10,50,250\r\n' +
        '14:00,3,300,10,50,250\r\n' +
        '合計,3,300,10,50,250\r\n' +
        '其中員工銷售,1,85,0,0,85\r\n',
    );
  });

  it('labels payment methods', async () => {
    salesReportService.getSalesReport.mockResolvedValue({
      groupBy: 'paymentMethod',
      rows: [
        { key: 'Credit', ...totals },
        { key: 'TWQR', ...totals },
      ],
      totals,
      staffSales,
    });

    await expect(
      service.sales('org', { ...range, groupBy: 'paymentMethod' }),
    ).resolves.toBe(
      '\uFEFF付款方式,訂單數,營收,折扣,退款,淨額\r\n' +
        '信用卡,3,300,10,50,250\r\n' +
        'TWQR 行動支付,3,300,10,50,250\r\n' +
        '合計,3,300,10,50,250\r\n' +
        '其中員工銷售,1,85,0,0,85\r\n',
    );
  });

  it('names menu items, labels uncategorized rows and leaves the total quantity and feedback empty', async () => {
    salesReportService.getSalesReport.mockResolvedValue({
      groupBy: 'category',
      rows: [
        {
          key: 'section-1',
          name: { 'zh-TW': '咖啡' },
          quantity: 4,
          refundedQuantity: 1,
          likes: 3,
          dislikes: 1,
          ...totals,
        },
        {
          key: 'uncategorized',
          name: { 'zh-TW': '未分類' },
          quantity: 1,
          refundedQuantity: 0,
          likes: 0,
          dislikes: 0,
          ...totals,
        },
      ],
      totals,
      staffSales,
    });

    await expect(
      service.sales('org', { ...range, groupBy: 'category' }),
    ).resolves.toBe(
      '\uFEFF分類,訂單數,份數,退款份數,讚,倒讚,營收,折扣,退款,淨額\r\n' +
        '咖啡,3,4,1,3,1,300,10,50,250\r\n' +
        '未分類,3,1,0,0,0,300,10,50,250\r\n' +
        '合計,3,,,,,300,10,50,250\r\n' +
        '其中員工銷售,1,,,,,85,0,0,85\r\n',
    );
  });

  const milk = {
    ingredientId: 'milk',
    name: { 'zh-TW': '牛奶' },
    unitCode: 'MLT',
    opening: '1000.000',
    received: '500.000',
    transferredIn: '40.000',
    transferredOut: '40.000',
    consumed: '300.000',
    wasted: '50.000',
    adjusted: '-20.000',
    closing: '1130.000',
    theoreticalConsumption: '280.000',
    actualConsumption: '320.000',
    variance: '40.000',
  };

  it('writes one inventory row per ingredient with its unit and the waste cost', async () => {
    inventoryReportService.getInventoryReport.mockResolvedValue({
      rows: [{ ...milk, wastedCost: '2.50' }],
      wasteByReason: [
        { reason: 'expired', occurrences: 2, cost: '2.00' },
        { reason: 'madeWrong', occurrences: 1, cost: null },
      ],
    });

    await expect(service.inventory('org', range, true)).resolves.toBe(
      '\uFEFF食材,單位,期初,入庫,調入,調出,耗用,報廢,報廢成本,調整,期末,理論耗用,實際耗用,差異\r\n' +
        '牛奶,毫升,1000.000,500.000,40.000,40.000,300.000,50.000,2.50,-20.000,1130.000,280.000,320.000,40.000\r\n',
    );
    expect(inventoryReportService.getInventoryReport).toHaveBeenCalledWith(
      'org',
      range,
      true,
    );
  });

  it('leaves the waste cost out without purchasing access', async () => {
    inventoryReportService.getInventoryReport.mockResolvedValue({
      rows: [milk],
      wasteByReason: [{ reason: 'expired', occurrences: 2, cost: null }],
    });

    await expect(service.inventory('org', range, false)).resolves.toBe(
      '\uFEFF食材,單位,期初,入庫,調入,調出,耗用,報廢,調整,期末,理論耗用,實際耗用,差異\r\n' +
        '牛奶,毫升,1000.000,500.000,40.000,40.000,300.000,50.000,-20.000,1130.000,280.000,320.000,40.000\r\n',
    );
  });

  it('writes every customer with name, email, amounts and ranks for the requested period', async () => {
    customerReportService.getCustomerReport.mockResolvedValue({
      period: '2026-12',
      total: 2,
      rows: [
        {
          userId: 'amy',
          name: '=Amy',
          email: 'amy@example.com',
          spending: 300,
          spendingRank: 1,
          visits: 2,
          visitsRank: 1,
          serial: 12,
        },
        {
          userId: 'bob',
          name: 'Bob',
          email: 'bob@example.com',
          spending: 280.5,
          spendingRank: 2,
          visits: 1,
          visitsRank: 2,
          serial: null,
        },
      ],
    });

    await expect(
      service.customers(undefined, { period: '2026-12' }),
    ).resolves.toBe(
      '\uFEFF顧客姓名,顧客電子郵件,淨消費金額,消費金額名次,來店天數,來店天數名次,顧客序號\r\n' +
        "'=Amy,amy@example.com,300,1,2,1,12\r\n" +
        'Bob,bob@example.com,280.5,2,1,2,\r\n',
    );
    expect(customerReportService.getCustomerReport).toHaveBeenCalledWith(
      undefined,
      { period: '2026-12' },
    );
  });

  it('促銷成效：各促銷的訂單數、份數與折扣，最後一列為合計', async () => {
    promotionReportService.getPromotionReport.mockResolvedValue({
      rows: [
        {
          promotionId: 'tea',
          name: '下午茶 9 折',
          orders: 2,
          quantity: 3,
          discount: 36,
        },
      ],
      total: 1,
      totals: { orders: 2, quantity: 3, discount: 36 },
    });

    const lines = (await service.promotions('org', range)).trim().split('\r\n');

    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('下午茶 9 折,2,3,36');
    expect(lines[2]).toMatch(/,2,3,36$/);
  });
});
