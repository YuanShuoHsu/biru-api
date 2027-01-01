import type { HttpException } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';

import type { PGlite } from '@electric-sql/pglite';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { DeletedRecordsService } from '../deleted-records/deleted-records.service.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import type { MailsService } from '../mails/mails.service.js';
import { InputInvoiceReportService } from '../reports/input-invoice-report.service.js';
import { ReportCsvService } from '../reports/report-csv.service.js';

import { CreateSupplierDto } from './dto/create-supplier.dto.js';
import {
  CreateSupplierBillDto,
  type SupplierBillQueryDto,
} from './dto/supplier-bill.dto.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';
import { SupplierBillNotificationsService } from './supplier-bill-notifications.service.js';
import {
  dueOnOf,
  invoicePeriodOf,
  isFilingPeriodAllowed,
} from './supplier-billing.js';
import { SupplierBillsService } from './supplier-bills.service.js';
import { SuppliersService } from './suppliers.service.js';

const ORG = 'org';
const OTHER_ORG = 'other';
const FARM = `${ORG}-farm`;
const NOW = new Date('2026-12-10T04:00:00Z');

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return ((error as HttpException).getResponse() as { code: string }).code;
  }

  throw new Error('expected a rejection');
};

describe('付款期限與申報期別', () => {
  it.each([
    ['onDelivery', null, '2026-11-10', '2026-11-10'],
    ['netDays', 30, '2026-11-10', '2026-12-10'],
    ['monthEnd', 0, '2026-11-10', '2026-11-30'],
    ['monthEnd', 30, '2026-12-05', '2027-01-31'],
    ['monthEnd', 30, '2027-01-31', '2027-02-28'],
    ['monthEnd', 45, '2026-11-10', '2027-01-15'],
    ['monthEnd', 60, '2026-11-10', '2027-01-31'],
  ] as const)('%s %s 天：%s 到貨，%s 到期', (terms, days, from, dueOn) => {
    expect(dueOnOf({ paymentTerms: terms, paymentTermDays: days }, from)).toBe(
      dueOn,
    );
  });

  it('沒設定付款條件時不推算', () => {
    expect(
      dueOnOf({ paymentTerms: null, paymentTermDays: null }, '2026-11-10'),
    ).toBeNull();
  });

  it('申報期別可以晚於發票的期別，不能早於它或超過十年', () => {
    expect(invoicePeriodOf('2026-12-31')).toBe('2026-11');
    expect(isFilingPeriodAllowed('2026-11', '2026-12-31')).toBe(true);
    expect(isFilingPeriodAllowed('2027-01', '2026-12-31')).toBe(true);
    expect(isFilingPeriodAllowed('2026-09', '2026-12-31')).toBe(false);
    expect(isFilingPeriodAllowed('2036-11', '2026-12-31')).toBe(true);
    expect(isFilingPeriodAllowed('2037-01', '2026-12-31')).toBe(false);
  });
});

describe('輸入驗證', () => {
  const errorsOf = async (type: new () => object, value: object) =>
    (await validate(plainToInstance(type, value))).map(
      ({ property }) => property,
    );

  it('帳單的金額、日期、期別與發票號碼', async () => {
    const valid = {
      supplierId: FARM,
      receiptIds: [],
      taxAmount: '0',
      totalAmount: '100',
    };

    expect(await errorsOf(CreateSupplierBillDto, valid)).toEqual([]);
    expect(
      (
        await errorsOf(CreateSupplierBillDto, {
          ...valid,
          receiptIds: ['a', 'a'],
          invoiceNumber: 'ab12345678',
          invoiceDate: '2026-02-30',
          filingPeriod: '2026-12',
          taxAmount: '-1',
          totalAmount: '0.00',
          dueOn: '2026/12/01',
        })
      ).toSorted(),
    ).toEqual([
      'dueOn',
      'filingPeriod',
      'invoiceDate',
      'invoiceNumber',
      'receiptIds',
      'taxAmount',
      'totalAmount',
    ]);
  });

  it('供應商的統一編號要通過檢查碼，固定天數與月結要一起填天數', async () => {
    const supplier = { name: '牧場' };

    expect(
      await errorsOf(CreateSupplierDto, { ...supplier, taxId: '12345678' }),
    ).toEqual(['taxId']);
    expect(
      await errorsOf(CreateSupplierDto, {
        ...supplier,
        paymentTerms: 'monthEnd',
      }),
    ).toEqual(['paymentTermDays']);
    expect(
      await errorsOf(CreateSupplierDto, {
        ...supplier,
        paymentTerms: 'onDelivery',
        paymentTermDays: null,
      }),
    ).toEqual([]);
  });
});

describe('供應商帳單', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: SupplierBillsService;
  let suppliers: SuppliersService;
  let transactions: InventoryTransactionsService;
  let report: InputInvoiceReportService;
  let first: string;
  let second: string;
  let foreign: string;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    const priceHistory = new IngredientPriceHistoryService(db);
    service = new SupplierBillsService(db);
    suppliers = new SuppliersService(db, priceHistory);
    transactions = new InventoryTransactionsService(
      db,
      { emit: vi.fn() } as unknown as EventEmitter2,
      priceHistory,
    );
    report = new InputInvoiceReportService(db);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const receive = async (
    organizationId: string,
    receivedAt: string,
    packages: string,
  ) => {
    const { id } = await transactions.receive(
      organizationId,
      {
        supplierId: `${organizationId}-farm`,
        receivedAt,
        items: [{ ingredientId: `${organizationId}-milk`, packages }],
      },
      null,
    );

    return id;
  };

  beforeEach(async () => {
    await client.exec(
      'truncate "user", organization, deleted_record, audit_log cascade',
    );
    for (const id of [ORG, OTHER_ORG])
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('${id}', '${id}', '${id}', now(), 'TW', '桃園市', '大園區', '中正東路一段');
         insert into supplier (id, organization_id, name, uniform_invoice, payment_terms, payment_term_days, tax_id) values ('${id}-farm', '${id}', '牧場', true, 'monthEnd', 30, '04595257');
         insert into ingredient (id, organization_id, supplier_id, name, unit_code, eligible_quantity, eligible_quantity_unit_code, price) values ('${id}-milk', '${id}', '${id}-farm', '{"zh-TW":"牛奶"}', 'MLT', 2, 'LTR', 200);`,
      );
    await client.exec(
      `insert into supplier (id, organization_id, name) values ('mill', '${ORG}', '麵粉廠');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('admin', 'Admin', 'Admin', 'admin@example.com', 'zh-TW'),
         ('staff', 'Staff', 'Staff', 'staff@example.com', 'zh-TW'),
         ('other-owner', 'Other', 'Other', 'other@example.com', 'zh-TW');
       insert into member (id, organization_id, user_id, role, created_at) values
         ('m1', '${ORG}', 'owner', 'owner', now()),
         ('m2', '${ORG}', 'admin', 'admin', now()),
         ('m3', '${ORG}', 'staff', 'member', now()),
         ('m4', '${OTHER_ORG}', 'other-owner', 'owner', now());`,
    );
    first = await receive(ORG, '2026-11-05T08:00:00+08:00', '1');
    second = await receive(ORG, '2026-11-20T08:00:00+08:00', '2');
    foreign = await receive(OTHER_ORG, '2026-11-20T08:00:00+08:00', '1');
  });

  const createBill = (dto: Partial<CreateSupplierBillDto> = {}) =>
    service.create(
      ORG,
      {
        supplierId: FARM,
        receiptIds: [first, second],
        invoiceNumber: 'AB12345678',
        invoiceDate: '2026-11-30',
        inputTaxDeductible: true,
        taxAmount: '30',
        totalAmount: '630',
        ...dto,
      },
      'owner',
    );

  const list = (query: SupplierBillQueryDto = {}) =>
    service.findAll(ORG, query, NOW);

  const receiptOf = async (id: string) =>
    (
      await client.query<{ supplier_bill_id: string | null }>(
        'select supplier_bill_id from inventory_receipt where id = $1',
        [id],
      )
    ).rows[0].supplier_bill_id;

  it('月結帳單包含多張進貨單，付款期限依付款條件推算，金額差異只標示不擋', async () => {
    const bill = await createBill();

    expect(bill).toMatchObject({
      supplierName: '牧場',
      untaxedAmount: '600.00',
      taxAmount: '30.00',
      totalAmount: '630.00',
      filingPeriod: '2026-11',
      dueOn: '2026-12-31',
      receiptCount: 2,
      receiptsTotalCost: '600.00',
      amountDiffers: true,
      invoiceMissing: false,
      createdByName: 'Owner',
    });
    expect(bill.receipts.map(({ id }) => id)).toEqual([first, second]);
    expect(
      await createBill({
        receiptIds: [],
        invoiceNumber: 'AB12345679',
        taxAmount: '0',
      }),
    ).toMatchObject({ receiptsTotalCost: null, amountDiffers: false });
  });

  it('差異在 1 元內不標示', async () => {
    expect(await createBill({ totalAmount: '601' })).toMatchObject({
      amountDiffers: false,
    });
  });

  it('同一供應商同一年的發票號碼不能重複登記，隔年或別家供應商可以', async () => {
    await createBill({ receiptIds: [] });

    expect(await codeOf(createBill({ receiptIds: [] }))).toBe(
      'supplierBillInvoiceDuplicated',
    );
    await createBill({ receiptIds: [], invoiceDate: '2027-01-05' });
    await createBill({
      receiptIds: [],
      supplierId: 'mill',
      dueOn: '2026-12-31',
    });
    expect((await list()).total).toBe(3);
  });

  it('進貨單只能屬於一張帳單，且要是同一家供應商與門市', async () => {
    await createBill({ receiptIds: [first] });

    for (const receiptIds of [[first], [foreign], ['missing']])
      expect(
        await codeOf(createBill({ receiptIds, invoiceNumber: 'AB00000000' })),
      ).toBe('supplierBillReceiptUnavailable');
    expect(
      await codeOf(
        createBill({
          supplierId: 'mill',
          receiptIds: [second],
          dueOn: '2026-12-31',
        }),
      ),
    ).toBe('supplierBillReceiptUnavailable');
    expect((await list()).total).toBe(1);
    expect(await receiptOf(second)).toBeNull();
  });

  it('別間門市看不到也改不到帳單', async () => {
    const { id } = await createBill();

    expect((await service.findAll(OTHER_ORG)).total).toBe(0);
    for (const attempt of [
      service.findOne(OTHER_ORG, id),
      service.update(OTHER_ORG, id, {
        receiptIds: [],
        taxAmount: '0',
        totalAmount: '1',
        dueOn: '2026-12-31',
      }),
      service.setPayment(OTHER_ORG, id, null),
      service.remove(OTHER_ORG, id),
    ])
      expect(await codeOf(attempt)).toBe('supplierBillNotFound');
    expect(await codeOf(createBill({ supplierId: `${OTHER_ORG}-farm` }))).toBe(
      'supplierNotFound',
    );
  });

  it('不完整或不合理的發票與金額不能登記', async () => {
    expect(await codeOf(createBill({ invoiceDate: null }))).toBe(
      'supplierBillInvoiceIncomplete',
    );
    expect(
      await codeOf(createBill({ invoiceNumber: null, invoiceDate: null })),
    ).toBe('supplierBillInvoiceRequired');
    expect(await codeOf(createBill({ filingPeriod: '2026-09' }))).toBe(
      'supplierBillFilingPeriodInvalid',
    );
    expect(await codeOf(createBill({ taxAmount: '631' }))).toBe(
      'supplierBillTaxExceedsTotal',
    );
    expect(
      await codeOf(createBill({ supplierId: 'mill', receiptIds: [] })),
    ).toBe('supplierBillDueOnMissing');
  });

  it('更新時換掉進貨單；付款期限改變才重新提醒，付款紀錄不受影響', async () => {
    const { id } = await createBill();
    await service.setPayment(ORG, id, {
      paidOn: '2026-12-09',
      paymentMethod: 'bankTransfer',
    });
    await client.exec('update supplier_bill set due_notified_at = now()');
    const dto = {
      receiptIds: [second],
      taxAmount: '20',
      totalAmount: '420',
      dueOn: '2026-12-31',
    };
    const notifiedAt = async () =>
      (
        await client.query<{ due_notified_at: Date | null }>(
          'select due_notified_at from supplier_bill',
        )
      ).rows[0].due_notified_at;

    expect(await service.update(ORG, id, dto)).toMatchObject({
      invoiceNumber: null,
      filingPeriod: null,
      invoiceMissing: true,
      paidOn: '2026-12-09',
      receiptCount: 1,
    });
    expect(await receiptOf(first)).toBeNull();
    expect(await notifiedAt()).not.toBeNull();

    await service.update(ORG, id, { ...dto, dueOn: '2027-01-05' });
    expect(await notifiedAt()).toBeNull();
  });

  it('兩個人同時改同一張帳單，後存的先被擋下，不會蓋掉先存的', async () => {
    const { id, updatedAt } = await createBill();
    const dto = {
      receiptIds: [first, second],
      invoiceNumber: 'AB12345678',
      invoiceDate: '2026-11-30',
      inputTaxDeductible: true,
      taxAmount: '30',
      totalAmount: '630',
    };
    const expectedUpdatedAt = updatedAt.toISOString();

    const saved = await service.update(ORG, id, {
      ...dto,
      expectedUpdatedAt,
      note: '先存的',
    });
    expect(
      await codeOf(
        service.update(ORG, id, {
          ...dto,
          expectedUpdatedAt,
          receiptIds: [first],
          totalAmount: '200',
        }),
      ),
    ).toBe('supplierBillModified');
    expect(await service.findOne(ORG, id)).toMatchObject({
      note: '先存的',
      receiptCount: 2,
      totalAmount: '630.00',
    });

    await expect(
      service.update(ORG, id, {
        ...dto,
        expectedUpdatedAt: saved.updatedAt.toISOString(),
        note: '重新開啟後再存',
      }),
    ).resolves.toMatchObject({ note: '重新開啟後再存' });
  });

  it('列表算出狀態並可篩選，預設未付款的在前', async () => {
    const paid = await createBill({ receiptIds: [], dueOn: '2026-12-01' });
    await service.setPayment(ORG, paid.id, {
      paidOn: '2026-12-01',
      paymentMethod: 'cash',
    });
    await createBill({
      receiptIds: [],
      invoiceNumber: 'AB00000001',
      dueOn: '2026-12-10',
    });
    await createBill({
      receiptIds: [],
      invoiceNumber: 'AB00000002',
      dueOn: '2026-12-09',
    });

    expect((await list()).data.map(({ status }) => status)).toEqual([
      'overdue',
      'unpaid',
      'paid',
    ]);
    const numbersOf = async (query: SupplierBillQueryDto) =>
      (await list(query)).data.map(({ invoiceNumber }) => invoiceNumber);
    expect(
      await numbersOf({
        filterField: 'status',
        filterOperator: 'is',
        filterValue: 'overdue',
      }),
    ).toEqual(['AB00000002']);
    expect(
      await numbersOf({
        filterField: 'dueOn',
        filterOperator: 'is',
        filterValue: '2026-12-10',
      }),
    ).toEqual(['AB00000001']);
    expect(
      await numbersOf({
        filterField: 'invoiceMissing',
        filterOperator: 'is',
        filterValue: 'true',
      }),
    ).toEqual([]);
    expect(await numbersOf({ quickFilterValue: '00000002' })).toEqual([
      'AB00000002',
    ]);

    await service.setPayment(ORG, paid.id, null);
    expect((await service.findOne(ORG, paid.id, NOW)).status).toBe('overdue');
  });

  it('應付貨款依供應商彙總未付、逾期與未登記的進貨單', async () => {
    await createBill({
      receiptIds: [first],
      totalAmount: '200.5',
      dueOn: '2026-12-01',
    });
    await createBill({
      receiptIds: [],
      invoiceNumber: 'AB00000001',
      totalAmount: '100',
      dueOn: '2026-12-20',
    });

    expect(await service.findPayables(ORG, NOW)).toEqual({
      priceCurrency: 'TWD',
      unpaidAmount: 300.5,
      overdueAmount: 200.5,
      suppliers: [
        {
          supplierId: FARM,
          supplierName: '牧場',
          unpaidAmount: 300.5,
          unpaidCount: 2,
          nextDueOn: '2026-12-01',
          overdueAmount: 200.5,
          overdueCount: 1,
          unbilledReceiptCount: 1,
          unbilledCost: 400,
        },
      ],
    });
    expect(await service.findPayables(OTHER_ORG, NOW)).toMatchObject({
      unpaidAmount: 0,
      suppliers: [{ nextDueOn: null, unbilledCost: 200 }],
    });
  });

  it('建議值：門市登記統一編號前預設不可扣抵', async () => {
    const query = { supplierId: FARM, receiptIds: [first, second, foreign] };

    expect(await service.suggest(ORG, query)).toEqual({
      receiptsTotalCost: '600.00',
      dueOn: '2026-12-31',
      inputTaxDeductible: false,
    });
    await client.exec(
      `insert into organization_invoice_setting (organization_id, tax_id) values ('${ORG}', '04595257')`,
    );
    expect(
      await service.suggest(ORG, {
        supplierId: FARM,
        invoiceDate: '2026-12-05',
      }),
    ).toEqual({
      receiptsTotalCost: null,
      dueOn: '2027-01-31',
      inputTaxDeductible: true,
    });
  });

  it('進貨單標出還沒收到發票的，沒有採購權限時看不到', async () => {
    await createBill({ receiptIds: [first] });
    const receipts = await transactions.findAllReceipts(ORG, {}, true);

    expect(
      receipts.data.map(({ id, invoiceMissing, supplierBillId }) => ({
        id,
        invoiceMissing,
        billed: Boolean(supplierBillId),
      })),
    ).toEqual([
      { id: second, invoiceMissing: true, billed: false },
      { id: first, invoiceMissing: false, billed: true },
    ]);
    expect(
      (
        await transactions.findAllReceipts(ORG, { unbilled: true }, true)
      ).data.map(({ id }) => id),
    ).toEqual([second]);
    const [hidden] = (await transactions.findAllReceipts(ORG, {}, false)).data;
    expect(hidden.invoiceMissing).toBeUndefined();
    expect(hidden.supplierBillId).toBeUndefined();
    await expect(
      transactions.findAllReceipts(ORG, { unbilled: true }, false),
    ).rejects.toThrow();
  });

  it('有帳單的供應商不能刪除；刪除整間門市時一起刪除', async () => {
    await createBill();

    expect(await codeOf(suppliers.remove(FARM))).toBe('supplierHasBills');
    expect(await codeOf(suppliers.removeMany(ORG, [FARM, 'mill']))).toBe(
      'supplierHasBills',
    );
    await client.exec(`delete from organization where id = '${ORG}'`);
    expect(
      (await client.query('select id from supplier_bill')).rows,
    ).toHaveLength(0);
  });

  it('刪除帳單後進貨單回到未登記，還原時接回', async () => {
    const { id } = await createBill();
    await service.remove(ORG, id);
    expect(await receiptOf(first)).toBeNull();

    const {
      rows: [{ batch_id: batchId }],
    } = await client.query<{ batch_id: string }>(
      `select batch_id from deleted_record where table_name = 'supplier_bill'`,
    );
    await new DeletedRecordsService(
      db,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: vi.fn() } as unknown as EventEmitter2,
      {} as never,
      {} as never,
      {} as never,
    ).restore([Number(batchId)], {
      id: 'owner',
      name: 'Owner',
      email: 'owner@example.com',
    });

    expect(await receiptOf(first)).toBe(id);
    expect(await service.findOne(ORG, id)).toMatchObject({ receiptCount: 2 });
  });

  describe('到期提醒', () => {
    const sendSupplierBillDigest =
      vi.fn<MailsService['sendSupplierBillDigest']>();
    let notifications: SupplierBillNotificationsService;

    beforeEach(() => {
      sendSupplierBillDigest.mockReset().mockResolvedValue();
      notifications = new SupplierBillNotificationsService(db, {
        sendSupplierBillDigest,
      } as unknown as MailsService);
    });

    const bill = (invoiceNumber: string, dueOn: string) =>
      createBill({ receiptIds: [], invoiceNumber, dueOn });

    it('一間門市合併成一封，寄給能看採購的人，每張帳單到期前與逾期各提醒一次', async () => {
      await bill('AB00000001', '2026-12-09');
      await bill('AB00000002', '2026-12-13');
      await bill('AB00000003', '2026-12-14');

      expect(await notifications.notifyDueDigest(NOW)).toBe(2);
      expect(
        sendSupplierBillDigest.mock.calls
          .map(([{ recipient }]) => recipient.email)
          .toSorted(),
      ).toEqual(['admin@example.com', 'owner@example.com']);
      const [[mail]] = sendSupplierBillDigest.mock.calls;
      expect(mail.path).toBe('/inventory/supplier-bills?organization=org');
      expect(mail.overdue.map(({ invoiceNumber }) => invoiceNumber)).toEqual([
        'AB00000001',
      ]);
      expect(mail.dueSoon.map(({ invoiceNumber }) => invoiceNumber)).toEqual([
        'AB00000002',
      ]);

      expect(await notifications.notifyDueDigest(NOW)).toBe(0);
      sendSupplierBillDigest.mockClear();
      await notifications.notifyDueDigest(new Date('2026-12-14T04:00:00Z'));
      const [[later]] = sendSupplierBillDigest.mock.calls;
      expect(later.overdue.map(({ invoiceNumber }) => invoiceNumber)).toEqual([
        'AB00000002',
      ]);
      expect(later.dueSoon.map(({ invoiceNumber }) => invoiceNumber)).toEqual([
        'AB00000003',
      ]);
    });

    it('已付款的不提醒；全部寄失敗時下次再寄', async () => {
      const { id } = await bill('AB00000001', '2026-12-09');
      sendSupplierBillDigest.mockRejectedValue(new Error('smtp'));
      expect(await notifications.notifyDueDigest(NOW)).toBe(0);
      sendSupplierBillDigest.mockResolvedValue();
      expect(await notifications.notifyDueDigest(NOW)).toBe(2);

      await client.exec('update supplier_bill set overdue_notified_at = null');
      await service.setPayment(ORG, id, {
        paidOn: '2026-12-09',
        paymentMethod: 'cash',
      });
      expect(await notifications.notifyDueDigest(NOW)).toBe(0);
    });
  });

  describe('進項發票清單', () => {
    const storeOf = (id: string) => ({ id, name: id, slug: id });

    it('依實際申報的期別彙總，並列出還沒登記發票的進貨單', async () => {
      await createBill({ receiptIds: [first] });
      await createBill({
        receiptIds: [],
        invoiceNumber: 'AB00000001',
        inputTaxDeductible: false,
        taxAmount: '5',
        totalAmount: '105',
      });
      await createBill({
        receiptIds: [],
        invoiceNumber: 'AB00000002',
        filingPeriod: '2027-01',
      });

      const november = await report.getInputInvoiceReport(
        [storeOf(ORG)],
        '2026-11',
      );
      expect(november.totals).toEqual({
        count: 2,
        untaxedAmount: 700,
        taxAmount: 35,
        totalAmount: 735,
      });
      expect(november.deductible).toMatchObject({ count: 1, taxAmount: 30 });
      expect(november.missing).toMatchObject([
        { receiptId: second, totalCost: 400, organizationSlug: ORG },
      ]);

      const january = await report.getInputInvoiceReport(
        [storeOf(ORG)],
        '2027-01',
      );
      expect(january.rows).toMatchObject([{ invoiceNumber: 'AB00000002' }]);
      expect(january.missing).toHaveLength(1);
      expect(
        (await report.getInputInvoiceReport([storeOf(ORG)], '2026-09')).missing,
      ).toEqual([]);
      expect(
        (
          await report.getInputInvoiceReport(
            [storeOf(ORG), storeOf(OTHER_ORG)],
            '2026-11',
          )
        ).missing.map(({ receiptId }) => receiptId),
      ).toEqual(expect.arrayContaining([second, foreign]));
    });

    it('CSV 列出每張發票與合計，統一編號保留開頭的 0', async () => {
      await createBill();
      const csv = new ReportCsvService(
        {} as never,
        {} as never,
        {
          t: (key: string) => key.split('.').at(-1),
        } as unknown as I18nService<I18nTranslations>,
        report,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      expect(
        (await csv.inputInvoices([storeOf(ORG)], '2026-11'))
          .replace('\uFEFF', '')
          .trimEnd()
          .split('\r\n'),
      ).toEqual([
        'invoiceDate,invoiceNumber,supplier,sellerIdentifier,untaxedAmount,tax,amountIncludingTax,deductibleTax',
        '2026-11-30,AB12345678,牧場,"=""04595257""",600,30,630,30',
        'inputTotal,,,,600,30,630,30',
      ]);
    });
  });
});
