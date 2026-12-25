import type { PGlite } from '@electric-sql/pglite';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { createPGlite } from '../../test/pglite.js';
import { InvoicePeriodReportQueryDto } from './dto/invoice-period-report.dto.js';
import { InvoicePeriodReportService } from './invoice-period-report.service.js';

describe('InvoicePeriodReportQueryDto', () => {
  const errorsOf = async (period: string) =>
    (
      await validate(plainToInstance(InvoicePeriodReportQueryDto, { period }))
    ).map(({ property }) => property);

  it.each(['2026-01', '2026-03', '2026-11'])(
    '接受單數月 %s',
    async (period) => {
      expect(await errorsOf(period)).toEqual([]);
    },
  );

  it.each(['2026-02', '2026-12', '2026-13', '2026-1', '26-01', '2026-01-01'])(
    '拒絕 %s，ValidationPipe 回 400',
    async (period) => {
      expect(await errorsOf(period)).toEqual(['period']);
    },
  );
});

describe('InvoicePeriodReportService', () => {
  let client: PGlite;
  let service: InvoicePeriodReportService;
  const storeOf = (id: string) => ({ id, name: id, slug: id });

  beforeAll(async () => {
    client = createPGlite();
    await migrate(drizzle(client, { schema }), {
      migrationsFolder: './drizzle',
    });
    service = new InvoicePeriodReportService(
      drizzle(client, { schema }) as unknown as DrizzleDB,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date, payment_date) values
         ('issued', '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', 'org', 105, '2026-11-05T02:00:00', '2026-11-05T02:00:00'),
         ('reissued', '{"name":"客人"}', 'counter', '2', 'OrderDelivered', 'Cash', 'org', 210, '2026-11-10T02:00:00', '2026-11-10T02:00:00'),
         ('allowance', '{"name":"客人"}', 'counter', '3', 'OrderDelivered', 'Cash', 'org', 999.6, '2026-12-20T02:00:00', '2026-12-20T02:00:00'),
         ('before', '{"name":"客人"}', 'counter', '4', 'OrderDelivered', 'Cash', 'org', 105, '2026-10-31T15:59:59', '2026-10-31T15:59:59'),
         ('after', '{"name":"客人"}', 'counter', '5', 'OrderDelivered', 'Cash', 'org', 105, '2026-12-31T16:00:00', '2026-12-31T16:00:00'),
         ('pending', '{"name":"客人"}', 'counter', '6', 'OrderDelivered', 'Cash', 'org', 50, '2026-11-20T02:00:00', '2026-11-20T02:00:00'),
         ('missing', '{"name":"客人"}', 'counter', '7', 'OrderProcessing', 'Cash', 'org', 80, '2026-10-31T16:00:00', '2026-10-31T16:00:00'),
         ('free', '{"name":"客人"}', 'counter', '8', 'OrderDelivered', 'Cash', 'org', 0, '2026-11-21T02:00:00', '2026-11-21T02:00:00'),
         ('returned', '{"name":"客人"}', 'counter', '9', 'OrderReturned', 'Cash', 'org', 50, '2026-11-22T02:00:00', '2026-11-22T02:00:00'),
         ('cancelled', '{"name":"客人"}', 'counter', '10', 'OrderCancelled', 'Cash', 'org', 50, '2026-11-23T02:00:00', '2026-11-23T02:00:00'),
         ('unpaid', '{"name":"客人"}', 'counter', '13', 'OrderDelivered', 'Cash', 'org', 60, '2026-11-25T02:00:00', null),
         ('small-1', '{"name":"客人"}', 'counter', '14', 'OrderDelivered', 'Cash', 'org', 10, '2026-11-26T02:00:00', '2026-11-26T02:00:00'),
         ('small-2', '{"name":"客人"}', 'counter', '15', 'OrderDelivered', 'Cash', 'org', 10, '2026-11-26T02:00:00', '2026-11-26T02:00:00'),
         ('small-3', '{"name":"客人"}', 'counter', '16', 'OrderDelivered', 'Cash', 'org', 10, '2026-11-26T02:00:00', '2026-11-26T02:00:00'),
         ('other-issued', '{"name":"客人"}', 'counter', '11', 'OrderDelivered', 'Cash', 'other', 105, '2026-11-05T02:00:00', '2026-11-05T02:00:00'),
         ('other-missing', '{"name":"客人"}', 'counter', '12', 'OrderDelivered', 'Cash', 'other', 105, '2026-11-05T02:00:00', '2026-11-05T02:00:00');
       update "order" set confirmation_number = 'BIRU-' || order_number where id <> 'unpaid';
       insert into invoice (id, order_id, type, status, invoice_date, created_at) values
         ('inv-issued', 'issued', 'personal', 'issued', '2026-11-05T02:00:00', '2026-11-05T02:00:00'),
         ('inv-voided', 'reissued', 'personal', 'voided', '2026-11-10T02:00:00', '2026-11-10T02:00:00'),
         ('inv-reissued', 'reissued', 'company', 'issued', '2026-11-11T02:00:00', '2026-11-11T02:00:00'),
         ('inv-allowance', 'allowance', 'personal', 'issued', '2026-12-20T02:00:00', '2026-12-20T02:00:00'),
         ('inv-before', 'before', 'personal', 'issued', '2026-10-31T15:59:59', now()),
         ('inv-after', 'after', 'personal', 'issued', '2026-12-31T16:00:00', now()),
         ('inv-pending', 'pending', 'personal', 'pending', null, now()),
         ('inv-returned', 'returned', 'personal', 'pending', null, now()),
         ('inv-small-1', 'small-1', 'personal', 'issued', '2026-11-26T02:00:00', now()),
         ('inv-small-2', 'small-2', 'donate', 'issued', '2026-11-26T02:00:00', now()),
         ('inv-small-3', 'small-3', 'personal', 'issued', '2026-11-26T02:00:00', now()),
         ('inv-other', 'other-issued', 'personal', 'issued', '2026-11-05T02:00:00', now());
       insert into invoice_allowance (id, invoice_id, allowance_no, amount, remaining_amount, issued_at) values
         ('allowance-in', 'inv-allowance', 'A1', 300, 700, '2026-12-25T02:00:00'),
         ('allowance-other', 'inv-other', 'A2', 50, 55, '2026-12-25T02:00:00');
       insert into refund (id, order_id, amount, scope, channel, status, invoice_action, invoice_error, created_at) values
         ('refund-failed', 'issued', 50, 'partial', 'manual', 'refunded', 'failed', '綠界逾時', '2026-11-06T02:00:00'),
         ('refund-unwritten', 'reissued', 210, 'full', 'manual', 'refunded', 'voided', '發票已作廢但本機未寫入', '2026-11-12T02:00:00'),
         ('refund-allowance', 'allowance', 300, 'partial', 'manual', 'refunded', 'allowance', null, '2026-12-25T02:00:00'),
         ('refund-earlier', 'before', 50, 'partial', 'manual', 'refunded', 'failed', '綠界逾時', '2026-10-31T15:00:00'),
         ('refund-later', 'after', 50, 'partial', 'manual', 'refunded', 'failed', '綠界逾時', '2026-12-31T16:00:00'),
         ('refund-other', 'other-issued', 50, 'partial', 'manual', 'refunded', 'failed', '綠界逾時', '2026-11-06T02:00:00');`,
    );
  });

  afterAll(async () => {
    await client.close();
  });

  it('以台灣時間的雙月期彙總本門市的開立、作廢與折讓，非營業人的發票整期合計拆稅、打統編的逐張拆稅', async () => {
    const report = await service.getInvoicePeriodReport(
      [storeOf('org')],
      '2026-11',
    );

    expect(report.since).toEqual(new Date('2026-10-31T16:00:00Z'));
    expect(report.until).toEqual(new Date('2026-12-31T16:00:00Z'));
    expect(report.issued).toEqual({ count: 7, amount: 1555, tax: 74 });
    expect(report.voided).toEqual({ count: 1, amount: 210, tax: 10 });
    expect(report.allowances).toEqual({ count: 1, amount: 300, tax: 14 });
    expect(report.net).toEqual({ amount: 1045, tax: 50 });
  });

  it('列出期內計入營收（沒有付款時間時依下單時間）卻沒有已開立發票的訂單，以及期末前建立、至今發票處理失敗或綠界已處理但本機未寫入的退款，依計入時間排序', async () => {
    const report = await service.getInvoicePeriodReport(
      [storeOf('org')],
      '2026-11',
    );

    expect(report.anomalies).toEqual([
      {
        organizationSlug: 'org',
        orderId: 'before',
        confirmationNumber: 'BIRU-4',
        orderNumber: '4',
        total: 105,
        countedAt: new Date('2026-10-31T15:59:59Z'),
        kind: 'refundInvoiceFailed',
        invoiceStatus: 'issued',
        refundId: 'refund-earlier',
        error: '綠界逾時',
      },
      {
        organizationSlug: 'org',
        orderId: 'missing',
        confirmationNumber: 'BIRU-7',
        orderNumber: '7',
        total: 80,
        countedAt: new Date('2026-10-31T16:00:00Z'),
        kind: 'notIssued',
        invoiceStatus: null,
        refundId: null,
        error: null,
      },
      {
        organizationSlug: 'org',
        orderId: 'issued',
        confirmationNumber: 'BIRU-1',
        orderNumber: '1',
        total: 105,
        countedAt: new Date('2026-11-05T02:00:00Z'),
        kind: 'refundInvoiceFailed',
        invoiceStatus: 'issued',
        refundId: 'refund-failed',
        error: '綠界逾時',
      },
      {
        organizationSlug: 'org',
        orderId: 'reissued',
        confirmationNumber: 'BIRU-2',
        orderNumber: '2',
        total: 210,
        countedAt: new Date('2026-11-10T02:00:00Z'),
        kind: 'refundInvoiceFailed',
        invoiceStatus: 'issued',
        refundId: 'refund-unwritten',
        error: '發票已作廢但本機未寫入',
      },
      {
        organizationSlug: 'org',
        orderId: 'pending',
        confirmationNumber: 'BIRU-6',
        orderNumber: '6',
        total: 50,
        countedAt: new Date('2026-11-20T02:00:00Z'),
        kind: 'notIssued',
        invoiceStatus: 'pending',
        refundId: null,
        error: null,
      },
      {
        organizationSlug: 'org',
        orderId: 'unpaid',
        confirmationNumber: null,
        orderNumber: '13',
        total: 60,
        countedAt: new Date('2026-11-25T02:00:00Z'),
        kind: 'notIssued',
        invoiceStatus: null,
        refundId: null,
        error: null,
      },
    ]);
  });

  it('全額退款已作廢發票、訂單還沒轉為已退貨時，不列為未開立', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date, payment_date) values
         ('settling', '{"name":"客人"}', 'counter', '17', 'OrderDelivered', 'Cash', 'org', 70, '2026-11-27T02:00:00', '2026-11-27T02:00:00');
       insert into invoice (id, order_id, type, status, invoice_date) values
         ('inv-settling', 'settling', 'personal', 'voided', '2026-11-27T02:00:00');
       insert into refund (id, order_id, amount, scope, channel, status, invoice_action, created_at) values
         ('refund-settling', 'settling', 70, 'full', 'manual', 'settling', 'voided', '2026-11-28T02:00:00');`,
    );

    try {
      const { anomalies } = await service.getInvoicePeriodReport(
        [storeOf('org')],
        '2026-11',
      );

      expect(anomalies.map(({ orderId }) => orderId)).not.toContain('settling');
    } finally {
      await client.exec(
        `delete from refund where id = 'refund-settling';
         delete from invoice where id = 'inv-settling';
         delete from "order" where id = 'settling';`,
      );
    }
  });

  it('員工餐視為銷售的發票照時價計入銷售並另列合計，沒開出來時列為未開立', async () => {
    const before = await service.getInvoicePeriodReport(
      [storeOf('org')],
      '2026-11',
    );
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date, payment_date) values
         ('staff', '{"name":"員工"}', 'counter', '18', 'OrderDelivered', 'Cash', 'org', 0, '2026-11-28T02:00:00', '2026-11-28T02:00:00'),
         ('staff-pending', '{"name":"員工"}', 'counter', '19', 'OrderDelivered', 'Cash', 'org', 0, '2026-11-29T02:00:00', '2026-11-29T02:00:00');
       insert into invoice (id, order_id, type, status, invoice_date, deemed_sale_amount) values
         ('inv-staff', 'staff', 'company', 'issued', '2026-11-28T02:00:00', 210),
         ('inv-staff-pending', 'staff-pending', 'company', 'pending', null, 105);`,
    );

    try {
      const report = await service.getInvoicePeriodReport(
        [storeOf('org')],
        '2026-11',
      );

      expect(before.deemedSales).toEqual({ count: 0, amount: 0, tax: 0 });
      expect(report.deemedSales).toEqual({ count: 1, amount: 210, tax: 10 });
      expect(report.issued).toEqual({
        count: before.issued.count + 1,
        amount: before.issued.amount + 210,
        tax: before.issued.tax + 10,
      });
      expect(report.anomalies.slice(before.anomalies.length)).toMatchObject([
        {
          orderId: 'staff-pending',
          kind: 'notIssued',
          invoiceStatus: 'pending',
        },
      ]);
    } finally {
      await client.exec(
        `delete from invoice where id in ('inv-staff', 'inv-staff-pending');
         delete from "order" where id in ('staff', 'staff-pending');`,
      );
    }
  });

  it('只算該門市的發票、折讓與訂單', async () => {
    const report = await service.getInvoicePeriodReport(
      [storeOf('other')],
      '2026-11',
    );

    expect(report.issued).toEqual({ count: 1, amount: 105, tax: 5 });
    expect(report.voided).toEqual({ count: 0, amount: 0, tax: 0 });
    expect(report.allowances).toEqual({ count: 1, amount: 50, tax: 2 });
    expect(
      report.anomalies.map(({ orderId, kind }) => ({ orderId, kind })),
    ).toEqual([
      { orderId: 'other-issued', kind: 'refundInvoiceFailed' },
      { orderId: 'other-missing', kind: 'notIssued' },
    ]);
  });

  describe('同統編的門市', () => {
    beforeAll(async () => {
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
           ('stranger', 'Stranger', 'stranger', '2027-01-01', 'TW', '桃園市', '大園區', '中正東路一段'),
           ('no-tax-id', 'NoTaxId', 'no-tax-id', '2027-01-01', 'TW', '桃園市', '大園區', '中正東路一段');
         insert into organization_invoice_setting (organization_id, tax_id) values
           ('org', '22099131'), ('other', '22099131'), ('stranger', '22099131');
         insert into "user" (id, name, email, first_name) values
           ('both', 'both', 'both@example.com', 'both'), ('thief', 'thief', 'thief@example.com', 'thief');
         insert into member (id, organization_id, user_id, role, created_at) values
           ('m1', 'org', 'both', 'owner', now()), ('m2', 'other', 'both', 'owner', now()),
           ('m3', 'stranger', 'thief', 'owner', now()), ('m4', 'org', 'thief', 'admin', now());`,
      );
    });

    afterAll(async () => {
      await client.exec(
        `delete from organization where id in ('stranger', 'no-tax-id');
         delete from organization_invoice_setting;
         delete from "user" where id in ('both', 'thief');`,
      );
    });

    const storesOf = async (
      organizationId: string,
      viewer: { id: string; isPlatformAdmin: boolean },
    ) =>
      (await service.findTaxpayerStores(organizationId, viewer))
        .map(({ id }) => id)
        .sort();

    it('只併入使用者是店主的門市，填別店的統編也看不到別店', async () => {
      const both = { id: 'both', isPlatformAdmin: false };
      expect(await storesOf('org', both)).toEqual(['org', 'other']);
      expect(await storesOf('no-tax-id', both)).toEqual(['no-tax-id']);
      expect(
        await storesOf('stranger', { id: 'thief', isPlatformAdmin: false }),
      ).toEqual(['stranger']);
      expect(
        await storesOf('stranger', { id: 'admin', isPlatformAdmin: true }),
      ).toEqual(['org', 'other', 'stranger']);
    });

    it('彙總各門市，異常帶上所屬門市，核對結果相加且同一張只列一次', async () => {
      const difference = {
        kind: 'missingInBiru',
        invoiceNumber: 'ZZ1',
        orderId: null,
        confirmationNumber: null,
        biruAmount: null,
        ecpayAmount: 105,
        biruVoided: null,
        ecpayVoided: false,
      };
      for (const [id, through, count] of [
        ['org', '2026-12-09', 2],
        ['other', '2026-12-08', 1],
      ])
        await client.query(
          `insert into invoice_reconciliation (id, organization_id, period, checked_through, checked_at, biru_count, biru_amount, ecpay_count, ecpay_amount, differences)
           values ($1, $1, '2026-11', $2, now(), $3, 100, $3, 100, $4)`,
          [id, through, count, JSON.stringify([difference])],
        );

      const stores = [storeOf('org'), storeOf('other')];
      const [alone, other, merged] = [
        await service.getInvoicePeriodReport([stores[0]], '2026-11'),
        await service.getInvoicePeriodReport([stores[1]], '2026-11'),
        await service.getInvoicePeriodReport(stores, '2026-11'),
      ];

      expect(merged.stores).toEqual([
        { name: 'org', slug: 'org' },
        { name: 'other', slug: 'other' },
      ]);
      expect(merged.issued.count).toBe(alone.issued.count + other.issued.count);
      expect(merged.issued.amount).toBe(
        alone.issued.amount + other.issued.amount,
      );
      expect(merged.anomalies).toHaveLength(
        alone.anomalies.length + other.anomalies.length,
      );
      expect(
        merged.anomalies.find(({ orderId }) => orderId === 'other-missing'),
      ).toMatchObject({ organizationSlug: 'other' });
      expect(merged.reconciliation).toMatchObject({
        checkedThrough: '2026-12-08',
        biruCount: 3,
        biruAmount: 200,
        ecpayCount: 3,
        differences: [{ ...difference, organizationSlug: null }],
      });
      await client.exec('truncate invoice_reconciliation');
    });
  });

  describe('getInvoiceDetails', () => {
    beforeAll(async () => {
      await client.exec(
        `update invoice set invoice_number = 'AB' || lpad(right(order_id, 8), 8, '0');
         update invoice set voided_at = '2026-11-12T02:00:00' where id = 'inv-voided';
         update invoice set customer_identifier = '12345678' where id = 'inv-reissued';
         update "order" set confirmation_number = 'ORD' || order_number;`,
      );
    });

    it('列出期內開立的每張發票（含已作廢）與期內開立的折讓，依開立時間排序，稅額只列打統編的單據', async () => {
      const rows = await service.getInvoiceDetails(['org'], '2026-11');

      expect(
        rows.map(({ kind, confirmationNumber, amount, tax, status }) => ({
          kind,
          confirmationNumber,
          amount,
          tax,
          status,
        })),
      ).toEqual([
        {
          kind: 'invoice',
          confirmationNumber: 'ORD1',
          amount: 105,
          tax: null,
          status: 'issued',
        },
        {
          kind: 'invoice',
          confirmationNumber: 'ORD2',
          amount: 210,
          tax: null,
          status: 'voided',
        },
        {
          kind: 'invoice',
          confirmationNumber: 'ORD2',
          amount: 210,
          tax: 10,
          status: 'issued',
        },
        {
          kind: 'invoice',
          confirmationNumber: 'ORD14',
          amount: 10,
          tax: null,
          status: 'issued',
        },
        {
          kind: 'invoice',
          confirmationNumber: 'ORD15',
          amount: 10,
          tax: null,
          status: 'issued',
        },
        {
          kind: 'invoice',
          confirmationNumber: 'ORD16',
          amount: 10,
          tax: null,
          status: 'issued',
        },
        {
          kind: 'invoice',
          confirmationNumber: 'ORD3',
          amount: 1000,
          tax: null,
          status: 'issued',
        },
        {
          kind: 'allowance',
          confirmationNumber: 'ORD3',
          amount: 300,
          tax: null,
          status: null,
        },
      ]);
      expect(rows[1]).toMatchObject({
        voidedAt: new Date('2026-11-12T02:00:00Z'),
        invoiceNumber: 'ABreissued',
      });
      expect(rows[2]).toMatchObject({
        type: 'company',
        customerIdentifier: '12345678',
      });
      expect(rows[7]).toMatchObject({
        issuedAt: new Date('2026-12-25T02:00:00Z'),
        allowanceNumber: 'A1',
        invoiceNumber: 'ABllowance',
      });
    });

    it('只列該門市的發票與折讓', async () => {
      const rows = await service.getInvoiceDetails(['other'], '2026-11');

      expect(rows.map(({ kind, amount }) => ({ kind, amount }))).toEqual([
        { kind: 'invoice', amount: 105 },
        { kind: 'allowance', amount: 50 },
      ]);
    });
  });
});
