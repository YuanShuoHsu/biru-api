import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import { InvoiceNotificationsService } from './invoice-notifications.service.js';
import { InvoicePeriodReportService } from './invoice-period-report.service.js';

describe('InvoiceNotificationsService.notifyFilingReminder', () => {
  let client: PGlite;
  let service: InvoiceNotificationsService;
  const sendInvoiceFilingReminder =
    vi.fn<MailsService['sendInvoiceFilingReminder']>();
  const now = new Date('2026-12-31T16:00:00Z');

  const sentTo = (email: string) =>
    sendInvoiceFilingReminder.mock.calls.find(
      ([{ recipient }]) => recipient.email === email,
    )?.[0];

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new InvoiceNotificationsService(
      db as unknown as DrizzleDB,
      { sendInvoiceFilingReminder } as unknown as MailsService,
      new InvoicePeriodReportService(db as unknown as DrizzleDB),
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('missing', 'Missing', 'missing', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('quiet', 'Quiet', 'quiet', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, email, first_name, lang, banned) values
         ('owner', 'owner', 'owner@example.com', 'owner', 'zh-TW', false),
         ('platformAdmin', 'platformAdmin', 'platformAdmin@example.com', 'platformAdmin', 'en', false),
         ('admin', 'admin', 'admin@example.com', 'admin', 'zh-TW', false),
         ('staff', 'staff', 'staff@example.com', 'staff', 'zh-TW', false),
         ('bannedOwner', 'bannedOwner', 'bannedOwner@example.com', 'bannedOwner', 'zh-TW', true),
         ('missingOwner', 'missingOwner', 'missingOwner@example.com', 'missingOwner', 'zh-TW', false),
         ('quietOwner', 'quietOwner', 'quietOwner@example.com', 'quietOwner', 'zh-TW', false);
       insert into member (id, organization_id, user_id, role, joined_as_platform_admin, created_at) values
         ('m1', 'org', 'owner', 'owner', false, now()),
         ('m2', 'org', 'platformAdmin', 'owner', true, now()),
         ('m3', 'org', 'admin', 'admin', false, now()),
         ('m4', 'org', 'staff', 'member', false, now()),
         ('m5', 'org', 'bannedOwner', 'owner', false, now()),
         ('m6', 'missing', 'missingOwner', 'owner', false, now()),
         ('m7', 'quiet', 'quietOwner', 'owner', false, now());
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, order_date, payment_date) values
         ('issued', '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', 'org', 105, '2026-11-05T02:00:00', '2026-11-05T02:00:00'),
         ('not-issued', '{"name":"客人"}', 'counter', '2', 'OrderDelivered', 'Cash', 'missing', 80, '2026-12-05T02:00:00', '2026-12-05T02:00:00'),
         ('quiet-earlier', '{"name":"客人"}', 'counter', '3', 'OrderDelivered', 'Cash', 'quiet', 105, '2026-10-31T15:00:00', '2026-10-31T15:00:00');
       insert into invoice (id, order_id, type, status, invoice_date, created_at) values
         ('inv-issued', 'issued', 'personal', 'issued', '2026-11-05T02:00:00', '2026-11-05T02:00:00'),
         ('inv-quiet', 'quiet-earlier', 'personal', 'issued', '2026-10-31T15:00:00', '2026-10-31T15:00:00');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    sendInvoiceFilingReminder.mockReset().mockResolvedValue(undefined);
  });

  it('台灣時間 1 月 1 日寄前一年 11 月那一期，期限為當月 15 日', async () => {
    expect(await service.notifyFilingReminder(now)).toBe(3);

    expect(sentTo('owner@example.com')).toEqual({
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
      ]),
    );
  });

  it('期內沒開發票但有異常的門市也會寄，沒有發票、折讓也沒有異常的門市不寄', async () => {
    await service.notifyFilingReminder(now);

    expect(sentTo('missingOwner@example.com')?.report.anomalies).toEqual([
      expect.objectContaining({ orderNumber: '2', kind: 'notIssued' }),
    ]);
    expect(sentTo('quietOwner@example.com')).toBeUndefined();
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

    expect(await service.notifyFilingReminder(now)).toBe(2);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });
});
