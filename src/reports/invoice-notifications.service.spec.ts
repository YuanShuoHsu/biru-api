import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import { InvoiceNotificationsService } from './invoice-notifications.service.js';
import {
  InvoicePeriodReportService,
  type TaxpayerStore,
} from './invoice-period-report.service.js';

describe('InvoiceNotificationsService.notifyFilingReminder', () => {
  let client: PGlite;
  let service: InvoiceNotificationsService;
  let db: DrizzleDB;
  const sendInvoiceFilingReminder =
    vi.fn<MailsService['sendInvoiceFilingReminder']>();
  const now = new Date('2026-12-31T16:00:00Z');

  const sentTo = (email: string) =>
    sendInvoiceFilingReminder.mock.calls.find(
      ([{ recipient }]) => recipient.email === email,
    )?.[0];

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = new InvoiceNotificationsService(
      db,
      { sendInvoiceFilingReminder } as unknown as MailsService,
      new InvoicePeriodReportService(db),
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, closed_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', '2026-01-01T00:00:00', null, 'TW', '桃園市', '大園區', '中正東路一段'),
         ('missing', 'Missing', 'missing', '2026-01-01T00:00:00', null, 'TW', '桃園市', '大園區', '中正東路一段'),
         ('quiet', 'Quiet', 'quiet', '2026-01-01T00:00:00', null, 'TW', '桃園市', '大園區', '中正東路一段'),
         ('closedDuring', 'ClosedDuring', 'closed-during', '2026-01-01T00:00:00', '2026-12-10T02:00:00', 'TW', '桃園市', '大園區', '中正東路一段'),
         ('closedBefore', 'ClosedBefore', 'closed-before', '2026-01-01T00:00:00', '2026-10-31T15:59:59', 'TW', '桃園市', '大園區', '中正東路一段'),
         ('closedAtStart', 'ClosedAtStart', 'closed-at-start', '2026-01-01T00:00:00', '2026-10-31T16:00:00', 'TW', '桃園市', '大園區', '中正東路一段'),
         ('closedWithRefund', 'ClosedWithRefund', 'closed-with-refund', '2026-01-01T00:00:00', '2026-10-20T02:00:00', 'TW', '桃園市', '大園區', '中正東路一段'),
         ('justBefore', 'JustBefore', 'just-before', '2026-12-31T15:59:59', null, 'TW', '桃園市', '大園區', '中正東路一段'),
         ('later', 'Later', 'later', '2026-12-31T16:00:00', null, 'TW', '桃園市', '大園區', '中正東路一段');
       insert into organization_invoice_setting (organization_id, tax_suspended_from, tax_deregistered_on) values
         ('closedBefore', '2026-10-31', null),
         ('closedWithRefund', null, '2026-10-20');
       insert into "user" (id, name, email, first_name, lang, banned) values
         ('owner', 'owner', 'owner@example.com', 'owner', 'zh-TW', false),
         ('platformAdmin', 'platformAdmin', 'platformAdmin@example.com', 'platformAdmin', 'en', false),
         ('admin', 'admin', 'admin@example.com', 'admin', 'zh-TW', false),
         ('staff', 'staff', 'staff@example.com', 'staff', 'zh-TW', false),
         ('bannedOwner', 'bannedOwner', 'bannedOwner@example.com', 'bannedOwner', 'zh-TW', true),
         ('missingOwner', 'missingOwner', 'missingOwner@example.com', 'missingOwner', 'zh-TW', false),
         ('quietOwner', 'quietOwner', 'quietOwner@example.com', 'quietOwner', 'zh-TW', false),
         ('closedDuringOwner', 'closedDuringOwner', 'closedDuringOwner@example.com', 'closedDuringOwner', 'zh-TW', false),
         ('closedBeforeOwner', 'closedBeforeOwner', 'closedBeforeOwner@example.com', 'closedBeforeOwner', 'zh-TW', false),
         ('closedAtStartOwner', 'closedAtStartOwner', 'closedAtStartOwner@example.com', 'closedAtStartOwner', 'zh-TW', false),
         ('closedWithRefundOwner', 'closedWithRefundOwner', 'closedWithRefundOwner@example.com', 'closedWithRefundOwner', 'zh-TW', false),
         ('justBeforeOwner', 'justBeforeOwner', 'justBeforeOwner@example.com', 'justBeforeOwner', 'zh-TW', false),
         ('laterOwner', 'laterOwner', 'laterOwner@example.com', 'laterOwner', 'zh-TW', false);
       insert into member (id, organization_id, user_id, role, joined_as_platform_admin, created_at) values
         ('m1', 'org', 'owner', 'owner', false, now()),
         ('m2', 'org', 'platformAdmin', 'owner', true, now()),
         ('m3', 'org', 'admin', 'admin', false, now()),
         ('m4', 'org', 'staff', 'member', false, now()),
         ('m5', 'org', 'bannedOwner', 'owner', false, now()),
         ('m6', 'missing', 'missingOwner', 'owner', false, now()),
         ('m7', 'quiet', 'quietOwner', 'owner', false, now()),
         ('m8', 'closedDuring', 'closedDuringOwner', 'owner', false, now()),
         ('m9', 'closedBefore', 'closedBeforeOwner', 'owner', false, now()),
         ('m10', 'later', 'laterOwner', 'owner', false, now()),
         ('m11', 'closedAtStart', 'closedAtStartOwner', 'owner', false, now()),
         ('m12', 'closedWithRefund', 'closedWithRefundOwner', 'owner', false, now()),
         ('m13', 'justBefore', 'justBeforeOwner', 'owner', false, now());
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date, payment_date) values
         ('issued', '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', 'org', 105, '2026-11-05T02:00:00', '2026-11-05T02:00:00'),
         ('not-issued', '{"name":"客人"}', 'counter', '2', 'OrderDelivered', 'Cash', 'missing', 80, '2026-12-05T02:00:00', '2026-12-05T02:00:00'),
         ('quiet-earlier', '{"name":"客人"}', 'counter', '3', 'OrderDelivered', 'Cash', 'quiet', 105, '2026-10-31T15:00:00', '2026-10-31T15:00:00'),
         ('closed-refund', '{"name":"客人"}', 'counter', '4', 'OrderReturned', 'Cash', 'closedWithRefund', 105, '2026-10-10T02:00:00', '2026-10-10T02:00:00');
       insert into invoice (id, order_id, type, status, invoice_date, created_at) values
         ('inv-issued', 'issued', 'personal', 'issued', '2026-11-05T02:00:00', '2026-11-05T02:00:00'),
         ('inv-quiet', 'quiet-earlier', 'personal', 'issued', '2026-10-31T15:00:00', '2026-10-31T15:00:00'),
         ('inv-closed-refund', 'closed-refund', 'personal', 'issued', '2026-10-10T02:00:00', '2026-10-10T02:00:00');
       insert into invoice_allowance (id, invoice_id, allowance_no, amount, remaining_amount, issued_at) values
         ('allowance-closed', 'inv-closed-refund', 'AL0001', 105, 0, '2026-11-10T02:00:00');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.query('truncate invoice_filing_reminder');
    sendInvoiceFilingReminder.mockReset().mockResolvedValue(undefined);
  });

  it('台灣時間 1 月 1 日寄前一年 11 月那一期，期限為當月 15 日', async () => {
    expect(await service.notifyFilingReminder(now)).toBe(8);

    expect(sentTo('owner@example.com')).toEqual({
      closedInSystem: false,
      recipient: { email: 'owner@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      currency: 'TWD',
      path: '/reports?organization=biru&tab=invoices&period=2026-11',
      deadline: new Date('2027-01-14T16:00:00Z'),
      report: expect.objectContaining({
        period: '2026-11',
        issued: { count: 1, amount: 105, tax: 5 },
      }),
    });
  });

  it('只寄給門市未停權的 owner（含以平台管理員身分加入的），不寄給 admin 與 member', async () => {
    await service.notifyFilingReminder(now);

    expect(
      new Set(
        sendInvoiceFilingReminder.mock.calls.map(
          ([{ recipient }]) => recipient.email,
        ),
      ),
    ).toEqual(
      new Set([
        'owner@example.com',
        'platformAdmin@example.com',
        'missingOwner@example.com',
        'quietOwner@example.com',
        'closedDuringOwner@example.com',
        'closedAtStartOwner@example.com',
        'closedWithRefundOwner@example.com',
        'justBeforeOwner@example.com',
      ]),
    );
  });

  it('期內沒開發票的門市也會寄，零申報同樣要在期限內辦理', async () => {
    await service.notifyFilingReminder(now);

    expect(sentTo('missingOwner@example.com')?.report.anomalies).toEqual([
      expect.objectContaining({ orderNumber: '2', kind: 'notIssued' }),
    ]);
    expect(sentTo('quietOwner@example.com')?.report).toEqual(
      expect.objectContaining({
        issued: { count: 0, amount: 0, tax: 0 },
        allowances: { count: 0, amount: 0, tax: 0 },
        anomalies: [],
      }),
    );
  });

  it('期內須申報的門市都寄，整期核備停業且沒有發票異動、或期末後才建立的門市不寄', async () => {
    await service.notifyFilingReminder(now);

    expect(sentTo('closedDuringOwner@example.com')).toBeDefined();
    expect(sentTo('closedAtStartOwner@example.com')).toBeDefined();
    expect(sentTo('justBeforeOwner@example.com')).toBeDefined();
    expect(sentTo('closedBeforeOwner@example.com')).toBeUndefined();
    expect(sentTo('laterOwner@example.com')).toBeUndefined();
  });

  it('期初前已註銷稅籍、但期內開了折讓的門市仍寄', async () => {
    await service.notifyFilingReminder(now);

    expect(
      sentTo('closedWithRefundOwner@example.com')?.report.allowances,
    ).toEqual(expect.objectContaining({ count: 1, amount: 105 }));
  });

  it.each([
    ['沒填日期', {}, true],
    ['期初前停業、未復業', { suspended: '2026-10-31' }, false],
    ['期初當天停業', { suspended: '2026-11-01' }, true],
    ['期內復業', { suspended: '2026-08-01', resumed: '2026-12-31' }, true],
    ['期末後才復業', { suspended: '2026-08-01', resumed: '2027-01-01' }, false],
    ['復業後又停業', { suspended: '2026-10-01', resumed: '2026-05-01' }, false],
    ['期初前註銷', { deregistered: '2026-10-31' }, false],
    ['期內註銷', { deregistered: '2026-11-01' }, true],
  ] as [
    string,
    { deregistered?: string; resumed?: string; suspended?: string },
    boolean,
  ][])(
    '依稅籍日期判斷，不看系統裡有沒有停業：%s',
    async (_, { deregistered, resumed, suspended }, expected) => {
      await client.query(
        `insert into organization_invoice_setting (organization_id, tax_suspended_from, tax_resumed_on, tax_deregistered_on) values ('quiet', $1, $2, $3)`,
        [suspended ?? null, resumed ?? null, deregistered ?? null],
      );
      await client.query(
        `update organization set closed_at = '2026-10-20' where id = 'quiet'`,
      );
      try {
        await service.notifyFilingReminder(now);
      } finally {
        await client.exec(
          `delete from organization_invoice_setting where organization_id = 'quiet';
           update organization set closed_at = null where id = 'quiet';`,
        );
      }

      expect(sentTo('quietOwner@example.com')?.closedInSystem).toBe(
        expected || undefined,
      );
    },
  );

  it('同一位店主同統編的門市合寄一封，不併入別人的門市', async () => {
    await client.exec(
      `insert into organization_invoice_setting (organization_id, tax_id) values
         ('org', '22099131'), ('missing', '22099131'), ('quiet', '22099131');
       insert into member (id, organization_id, user_id, role, created_at) values
         ('both', 'missing', 'owner', 'owner', now());`,
    );
    try {
      expect(await service.notifyFilingReminder(now)).toBe(8);
      expect(
        await service.notifyFilingReminder(new Date('2027-01-02T01:00:00Z')),
      ).toBe(0);
    } finally {
      await client.exec(
        `delete from organization_invoice_setting where tax_id is not null;
         delete from member where id = 'both';`,
      );
    }

    expect(sentTo('owner@example.com')).toMatchObject({
      organizationName: 'Missing、Biru',
      report: {
        issued: { count: 1 },
        anomalies: [{ organizationSlug: 'missing' }],
      },
    });
    expect(sentTo('quietOwner@example.com')?.organizationName).toBe('Quiet');
  });

  it('不在單數月時寄最近一個已結束的期別', async () => {
    await service.notifyFilingReminder(new Date('2027-02-10T04:00:00Z'));

    expect(sentTo('owner@example.com')?.path).toBe(
      '/reports?organization=biru&tab=invoices&period=2026-11',
    );
  });

  it('寄給某位收件者失敗時記錄錯誤、繼續寄其他人，只計成功寄出的', async () => {
    sendInvoiceFilingReminder.mockImplementation(async ({ recipient }) => {
      if (recipient.email === 'owner@example.com') throw new Error('smtp down');
    });
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    expect(await service.notifyFilingReminder(now)).toBe(7);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it('同一期已寄過的人不再寄，下一期照寄', async () => {
    await service.notifyFilingReminder(now);

    expect(
      await service.notifyFilingReminder(new Date('2027-01-02T01:00:00Z')),
    ).toBe(0);
    expect(sendInvoiceFilingReminder).toHaveBeenCalledTimes(8);

    sendInvoiceFilingReminder.mockClear();
    await service.notifyFilingReminder(new Date('2027-03-01T01:00:00Z'));
    expect(sentTo('owner@example.com')?.path).toBe(
      '/reports?organization=biru&tab=invoices&period=2027-01',
    );
  });

  it('前一天寄失敗的人隔天補寄，不重寄給其他人', async () => {
    sendInvoiceFilingReminder.mockImplementation(async ({ recipient }) => {
      if (recipient.email === 'owner@example.com') throw new Error('smtp down');
    });
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    await service.notifyFilingReminder(now);
    logged.mockRestore();
    sendInvoiceFilingReminder.mockReset().mockResolvedValue(undefined);

    expect(
      await service.notifyFilingReminder(new Date('2027-01-02T01:00:00Z')),
    ).toBe(1);
    expect(sentTo('owner@example.com')?.path).toBe(
      '/reports?organization=biru&tab=invoices&period=2026-11',
    );
  });

  it('1 日漏跑時，之後那天照寄同一期', async () => {
    expect(
      await service.notifyFilingReminder(new Date('2027-01-15T01:00:00Z')),
    ).toBe(8);
    expect(sentTo('owner@example.com')).toMatchObject({
      deadline: new Date('2027-01-14T16:00:00Z'),
      path: '/reports?organization=biru&tab=invoices&period=2026-11',
    });
  });

  it('某門市的報表查詢失敗時記錄錯誤、略過該門市，繼續寄其他門市', async () => {
    const reports = new InvoicePeriodReportService(db);
    const failing = new InvoiceNotificationsService(
      db,
      { sendInvoiceFilingReminder } as unknown as MailsService,
      {
        getInvoicePeriodReport: (stores: TaxpayerStore[], period: string) =>
          stores[0].id === 'org'
            ? Promise.reject(new Error('query failed'))
            : reports.getInvoicePeriodReport(stores, period),
      } as unknown as InvoicePeriodReportService,
    );
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    expect(await failing.notifyFilingReminder(now)).toBe(6);
    expect(sentTo('owner@example.com')).toBeUndefined();
    expect(sentTo('quietOwner@example.com')).toBeDefined();
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});
