import { Injectable } from '@nestjs/common';

import { I18nContext, I18nService } from 'nestjs-i18n';

import { toPlatformTime } from '../common/constants/timezone.js';
import type { Language } from '../db/schema/enums.js';
import type { OrderMode, PaymentMethod } from '../db/schema/orders.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import { toLanguage } from '../common/utils/language.js';
import { roundMoney } from '../common/utils/money.js';
import { localize } from '../menus/menus-public.service.js';
import { payrollPeriod } from '../payroll/payroll-calculation.js';

import {
  BreakEvenReportService,
  costOfGoodsSoldOf,
} from './break-even-report.service.js';
import { CustomerReportService } from './customer-report.service.js';
import type { BreakEvenReportQueryDto } from './dto/break-even-report.dto.js';
import type { CustomerReportQueryDto } from './dto/customer-report.dto.js';
import type { MenuEngineeringRowDto } from './dto/menu-engineering-report.dto.js';
import type { ReportRangeQueryDto } from './dto/report-range-query.dto.js';
import type {
  SalesReportQueryDto,
  SalesReportRowDto,
  SalesReportTotalsDto,
} from './dto/sales-report.dto.js';
import { InputInvoiceReportService } from './input-invoice-report.service.js';
import { InventoryReportService } from './inventory-report.service.js';
import {
  InvoicePeriodReportService,
  type TaxpayerStore,
} from './invoice-period-report.service.js';
import { MenuEngineeringReportService } from './menu-engineering-report.service.js';
import { PersonnelCostReportService } from './personnel-cost-report.service.js';
import { PromotionReportService } from './promotion-report.service.js';
import { SalesReportService, isItemGroupBy } from './sales-report.service.js';
import { StaffMealReportService } from './staff-meal-report.service.js';
import {
  type RevenueStore,
  StoreSalesReportService,
} from './store-sales-report.service.js';

type CsvCell = string | number | null | undefined;
export type CsvColumn = keyof I18nTranslations['common']['reports']['csv'];

// https://owasp.org/www-community/attacks/CSV_Injection
const NUMERIC = /^-?\d+(\.\d+)?$/;
const FORMULA_PREFIX = /^[=+\-@\t\r]/;
const LEADING_ZERO_DIGITS = /^0\d+$/;

const csvCell = (value: CsvCell): string => {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (FORMULA_PREFIX.test(text) && !NUMERIC.test(text)) text = `'${text}`;
  // 0 開頭的代碼（統一編號、電話）會被試算表當成數字去掉開頭的 0，包成 ="…" 才保留
  else if (typeof value === 'string' && LEADING_ZERO_DIGITS.test(text))
    text = `="${text}"`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const SALES_AMOUNTS = ['revenue', 'discount', 'refunded', 'net'] as const;

const salesAmounts = (row: SalesReportTotalsDto) =>
  SALES_AMOUNTS.map((field) => row[field]);

export const dollars = (cents: string) => Number(cents) / 100;

export const platformTime = (date: Date | null) =>
  date && toPlatformTime(date).toISOString().slice(0, 19).replace('T', ' ');

export const toCsv = (rows: CsvCell[][]): string =>
  `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;

export const csvTranslator = (i18n: I18nService<I18nTranslations>) => {
  const lang = toLanguage(I18nContext.current()?.lang);
  const t = (key: CsvColumn) => i18n.t(`common.reports.csv.${key}`, { lang });
  return { lang, t };
};

@Injectable()
export class ReportCsvService {
  constructor(
    private readonly breakEvenReportService: BreakEvenReportService,
    private readonly customerReportService: CustomerReportService,
    private readonly i18n: I18nService<I18nTranslations>,
    private readonly inputInvoiceReportService: InputInvoiceReportService,
    private readonly inventoryReportService: InventoryReportService,
    private readonly invoicePeriodReportService: InvoicePeriodReportService,
    private readonly menuEngineeringReportService: MenuEngineeringReportService,
    private readonly personnelCostReportService: PersonnelCostReportService,
    private readonly promotionReportService: PromotionReportService,
    private readonly salesReportService: SalesReportService,
    private readonly staffMealReportService: StaffMealReportService,
    private readonly storeSalesReportService: StoreSalesReportService,
  ) {}

  async sales(
    organizationId: string,
    query: SalesReportQueryDto,
  ): Promise<string> {
    const { groupBy, rows, staffSales, totals } =
      await this.salesReportService.getSalesReport(organizationId, query);
    const { lang, t } = csvTranslator(this.i18n);
    const isItem = isItemGroupBy(groupBy);

    return toCsv([
      [
        t(groupBy),
        t('orders'),
        ...(isItem
          ? [t('quantity'), t('refundedQuantity'), t('likes'), t('dislikes')]
          : []),
        ...SALES_AMOUNTS.map(t),
      ],
      ...rows.map((row) => [
        this.salesGroupLabel(groupBy, row, lang),
        row.orders,
        ...(isItem
          ? [row.quantity, row.refundedQuantity, row.likes, row.dislikes]
          : []),
        ...salesAmounts(row),
      ]),
      ...(
        [
          ['total', totals],
          ['staffSales', staffSales],
        ] as const
      )
        .filter(([key, row]) => key === 'total' || row.orders || row.refunded)
        .map(([key, row]) => [
          t(key),
          row.orders,
          ...(isItem ? [null, null, null, null] : []),
          ...salesAmounts(row),
        ]),
    ]);
  }

  private salesGroupLabel(
    groupBy: SalesReportQueryDto['groupBy'],
    { key, name }: Pick<SalesReportRowDto, 'key' | 'name'>,
    lang: Language,
  ): string {
    switch (groupBy) {
      case 'mode':
        return this.i18n.t(`common.orderModes.${key as OrderMode}`, { lang });
      case 'paymentMethod':
        return this.i18n.t(
          `common.reports.paymentMethods.${key as PaymentMethod}`,
          { lang },
        );
      case 'menuItem':
      case 'category':
        return localize(name, lang) ?? key;
      case 'hour':
        return `${key.padStart(2, '0')}:00`;
      default:
        return key;
    }
  }

  async storeSales(
    viewableStores: RevenueStore[],
    query: SalesReportQueryDto,
  ): Promise<string> {
    const { groupBy, rows, stores, totals } =
      await this.storeSalesReportService.getStoreSalesReport(
        viewableStores,
        query,
      );
    const { lang, t } = csvTranslator(this.i18n);
    const quantities = isItemGroupBy(groupBy)
      ? (['quantity', 'refundedQuantity'] as const)
      : [];
    const names = new Map(stores.map(({ id, name }) => [id, name]));

    return toCsv([
      [
        t(groupBy),
        t('store'),
        t('orders'),
        ...quantities.map(t),
        ...SALES_AMOUNTS.map(t),
      ],
      ...rows.flatMap((row) =>
        row.stores.map((cell) => [
          this.salesGroupLabel(groupBy, row, lang),
          names.get(cell.organizationId),
          cell.orders,
          ...quantities.map((field) => cell[field]),
          ...salesAmounts(cell),
        ]),
      ),
      ...[...stores, { ...totals, name: null }].map((store) => [
        t('total'),
        store.name,
        store.orders,
        ...quantities.map(() => null),
        ...salesAmounts(store),
      ]),
    ]);
  }

  async inventory(
    organizationId: string,
    query: ReportRangeQueryDto,
    canReadPurchasing: boolean,
  ): Promise<string> {
    const { rows } = await this.inventoryReportService.getInventoryReport(
      organizationId,
      query,
      canReadPurchasing,
    );
    const { lang, t } = csvTranslator(this.i18n);
    const columns = [
      'opening',
      'received',
      'transferredIn',
      'transferredOut',
      'consumed',
      'wasted',
      ...(canReadPurchasing ? (['wastedCost'] as const) : []),
      'adjusted',
      'closing',
      'theoreticalConsumption',
      'actualConsumption',
      'variance',
    ] as const;

    return toCsv([
      [t('ingredient'), t('unit'), ...columns.map(t)],
      ...rows.map((row) => [
        localize(row.name, lang),
        this.i18n.t(`common.reports.units.${row.unitCode}`, { lang }),
        ...columns.map((column) => row[column]),
      ]),
    ]);
  }

  async invoices(stores: TaxpayerStore[], period: string): Promise<string> {
    const [rows, report] = await Promise.all([
      this.invoicePeriodReportService.getInvoiceDetails(
        stores.map(({ id }) => id),
        period,
      ),
      this.invoicePeriodReportService.getInvoicePeriodReport(stores, period),
    ]);
    const { lang, t } = csvTranslator(this.i18n);
    const isMultiStore = stores.length > 1;

    return toCsv([
      [
        t('documentType'),
        t('issuedAt'),
        t('invoiceNumber'),
        t('allowanceNumber'),
        t('invoiceType'),
        t('buyerIdentifier'),
        t('orderNumber'),
        t('amountIncludingTax'),
        t('tax'),
        t('status'),
        t('voidedAt'),
        ...(isMultiStore ? [t('store')] : []),
      ],
      ...rows.map((row) => [
        this.i18n.t(`common.reports.invoiceDocuments.${row.kind}`, { lang }),
        platformTime(row.issuedAt),
        row.invoiceNumber,
        row.allowanceNumber,
        this.i18n.t(`common.reports.invoiceTypes.${row.type}`, { lang }),
        row.customerIdentifier,
        row.confirmationNumber,
        row.amount,
        row.tax,
        row.status &&
          this.i18n.t(`common.invoices.status.${row.status}`, { lang }),
        platformTime(row.voidedAt),
        ...(isMultiStore ? [row.storeName] : []),
      ]),
      ...(
        [
          ['issuedTotal', report.issued],
          ['voidedTotal', report.voided],
          ['allowanceTotal', report.allowances],
          ['net', report.net],
        ] as const
      ).map(([label, { amount, tax }]) => [
        t(label),
        null,
        null,
        null,
        null,
        null,
        null,
        amount,
        tax,
        null,
        null,
        ...(isMultiStore ? [null] : []),
      ]),
    ]);
  }

  async inputInvoices(
    stores: TaxpayerStore[],
    period: string,
  ): Promise<string> {
    const { deductible, rows, totals } =
      await this.inputInvoiceReportService.getInputInvoiceReport(
        stores,
        period,
      );
    const { t } = csvTranslator(this.i18n);
    const isMultiStore = stores.length > 1;

    return toCsv([
      [
        t('invoiceDate'),
        t('invoiceNumber'),
        t('supplier'),
        t('sellerIdentifier'),
        t('untaxedAmount'),
        t('tax'),
        t('amountIncludingTax'),
        t('deductibleTax'),
        ...(isMultiStore ? [t('store')] : []),
      ],
      ...rows.map((row) => [
        row.invoiceDate,
        row.invoiceNumber,
        row.supplierName,
        row.supplierTaxId,
        row.untaxedAmount,
        row.taxAmount,
        row.totalAmount,
        row.inputTaxDeductible ? row.taxAmount : 0,
        ...(isMultiStore ? [row.organizationName] : []),
      ]),
      [
        t('inputTotal'),
        null,
        null,
        null,
        totals.untaxedAmount,
        totals.taxAmount,
        totals.totalAmount,
        deductible.taxAmount,
        ...(isMultiStore ? [null] : []),
      ],
    ]);
  }

  async personnel(organizationId: string, month: string): Promise<string> {
    const { rows, totals } =
      await this.personnelCostReportService.getPersonnelCostReport(
        organizationId,
        { month },
      );
    const { t } = csvTranslator(this.i18n);
    const amounts = (row: typeof totals) => [
      row.headcount,
      dollars(row.grossCents),
      row.employerInsuranceCents === null
        ? null
        : dollars(row.employerInsuranceCents),
      dollars(row.employerPensionCents),
      dollars(row.totalCents),
      row.missingEmployerInsurance,
    ];

    return toCsv([
      [
        t('jobTitle'),
        t('headcount'),
        t('gross'),
        t('employerInsurance'),
        t('employerPension'),
        t('personnelCost'),
        t('missingEmployerInsurance'),
      ],
      ...rows.map((row) => [row.jobTitle ?? t('noJobTitle'), ...amounts(row)]),
      [t('total'), ...amounts(totals)],
    ]);
  }

  async staffMeals(organizationId: string, month: string): Promise<string> {
    const { rows, totals } =
      await this.staffMealReportService.getStaffMealReport(organizationId, {
        month,
      });
    const { t } = csvTranslator(this.i18n);
    const values = (row: typeof totals) => [
      row.meals,
      row.drinks,
      row.cost,
      row.unpricedServings,
      row.nonDeductible,
    ];

    return toCsv([
      [
        t('employee'),
        t('staffMeals'),
        t('staffDrinks'),
        t('staffMealCost'),
        t('unpricedServings'),
        t('nonDeductible'),
      ],
      ...rows.map((row) => [row.employeeName, ...values(row)]),
      [t('total'), ...values(totals)],
    ]);
  }

  async breakEven(
    organizationId: string,
    query: BreakEvenReportQueryDto,
  ): Promise<string> {
    const { start, end } = payrollPeriod(query.month);
    const items = await this.breakEvenReportService.itemsOf(
      organizationId,
      start,
      end,
    );
    const costOfGoodsSold = costOfGoodsSoldOf(items);
    const { t } = csvTranslator(this.i18n);
    const sum = (values: number[]) =>
      roundMoney(values.reduce((total, value) => total + value, 0));

    return toCsv([
      [
        t('menuItem'),
        t('quantity'),
        t('revenueExcludingTax'),
        t('standardCost'),
        t('grossProfit'),
        t('grossMarginRate'),
      ],
      ...items.map((row) => [
        row.name,
        row.quantity,
        row.revenue,
        row.cost,
        row.grossProfit,
        row.grossMarginRate,
      ]),
      [
        t('total'),
        sum(items.map(({ quantity }) => quantity)),
        sum(items.map(({ revenue }) => revenue)),
        costOfGoodsSold,
        null,
        null,
      ],
    ]);
  }

  async menuEngineering(
    organizationId: string,
    query: ReportRangeQueryDto,
  ): Promise<string> {
    const { rows } =
      await this.menuEngineeringReportService.getMenuEngineeringReport(
        organizationId,
        query,
      );
    const { lang, t } = csvTranslator(this.i18n);
    const label = ({ category, cost, quantity }: MenuEngineeringRowDto) => {
      if (category)
        return this.i18n.t(
          `common.reports.menuEngineeringCategories.${category}`,
          { lang },
        );
      return cost === null && quantity !== 0
        ? this.i18n.t('common.reports.menuEngineeringCategories.unpriced', {
            lang,
          })
        : null;
    };

    return toCsv([
      [
        t('menuItem'),
        t('menuEngineeringCategory'),
        t('quantity'),
        t('revenueExcludingTax'),
        t('standardCost'),
        t('grossProfit'),
        t('grossMarginRate'),
        t('unitGrossProfit'),
      ],
      ...rows.map((row) => [
        row.name,
        label(row),
        row.quantity,
        row.revenue,
        row.cost,
        row.grossProfit,
        row.grossMarginRate,
        row.unitGrossProfit,
      ]),
    ]);
  }

  async promotions(
    organizationId: string,
    query: ReportRangeQueryDto,
  ): Promise<string> {
    const { rows, totals } =
      await this.promotionReportService.getPromotionReport(
        organizationId,
        query,
      );
    const { t } = csvTranslator(this.i18n);
    const columns = ['orders', 'quantity', 'discount'] as const;

    return toCsv([
      [t('promotion'), ...columns.map(t)],
      ...rows.map((row) => [row.name, ...columns.map((key) => row[key])]),
      [t('total'), ...columns.map((key) => totals[key])],
    ]);
  }

  async customers(
    organizationId: string | undefined,
    query: CustomerReportQueryDto,
  ): Promise<string> {
    const { rows } = await this.customerReportService.getCustomerReport(
      organizationId,
      query,
    );
    const { t } = csvTranslator(this.i18n);
    const columns = [
      'spending',
      'spendingRank',
      'visits',
      'visitsRank',
      'serial',
    ] as const;

    return toCsv([
      [t('customerName'), t('customerEmail'), ...columns.map(t)],
      ...rows.map((row) => [
        row.name,
        row.email,
        ...columns.map((column) => row[column]),
      ]),
    ]);
  }
}
