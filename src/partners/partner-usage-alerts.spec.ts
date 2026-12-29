import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import { PartnerUsageAlertsService } from './partner-usage-alerts.service.js';

const NOW = new Date('2027-02-01T01:00:00Z');

describe('合作碼用量異常通知', () => {
  let client: PGlite;
  let alerts: PartnerUsageAlertsService;
  const sendPartnerUsageAlert = vi.fn<MailsService['sendPartnerUsageAlert']>();

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    alerts = new PartnerUsageAlertsService(
      db as unknown as DrizzleDB,
      { sendPartnerUsageAlert } as unknown as MailsService,
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Biru 2', 'biru-2', now(), 'TW', '桃園市', '大園區', '中正東路二段');
       insert into "user" (id, name, first_name, email, lang, role) values
         ('admin', 'Admin', 'Admin', 'admin@example.com', 'zh-TW', 'admin'),
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'ja', 'user'),
         ('staff', 'Staff', 'Staff', 'staff@example.com', 'zh-TW', 'user');
       insert into member (id, organization_id, user_id, role, created_at) values
         ('m1', 'org', 'admin', 'owner', now()),
         ('m2', 'org', 'owner', 'owner', now()),
         ('m3', 'org', 'staff', 'member', now());
       insert into partner_commission_plan (id, name, commission_type, commission_value) values ('plan', '10%', 'percentage', 10);
       insert into partner (id, name, commission_plan_id) values ('amy', '小美', 'plan');`,
    );
  }, 60_000);

  afterAll(() => client.close());

  beforeEach(async () => {
    sendPartnerUsageAlert.mockReset();
    await client.exec(
      `truncate "order", coupon cascade;
       insert into coupon (id, code, discount_type, discount_value, issue_trigger) values ('code', 'AMY', 'fixed', 20, 'partner');
       insert into partner_code (coupon_id, partner_id, created_at) values ('code', 'amy', '2026-12-01');`,
    );
  });

  const use = (count: number, at: string, sellerId = 'org') =>
    client.query(
      `with placed as (
         insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, created_at)
         select gen_random_uuid()::text, '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', $3, 100, $2
         from generate_series(1, $1::int)
         returning id
       )
       insert into partner_order (order_id, coupon_id, commission_type, commission_value, is_new_customer)
       select id, 'code', 'percentage', 10, false from placed`,
      [count, at, sellerId],
    );

  it('昨天的用量是平常的 3 倍以上時通知平台管理員與用到的門市店主，7 天內不重複', async () => {
    await use(28, '2027-01-10T04:00:00Z');
    await use(9, '2027-01-31T04:00:00Z');
    await use(3, '2027-01-31T04:00:00Z', 'other');

    expect(await alerts.notifyUsageSpikes(NOW)).toBe(2);
    expect(
      sendPartnerUsageAlert.mock.calls.map(([mail]) => mail),
    ).toMatchObject([
      {
        codes: [{ average: 1, code: 'AMY', partnerName: '小美', uses: 12 }],
        organizationName: null,
        path: '/partners/list/amy',
        recipient: { email: 'admin@example.com' },
      },
      {
        codes: [{ average: 1, uses: 9 }],
        organizationName: 'Biru',
        path: '/reports/partners?month=2027-01&organization=biru',
        recipient: { email: 'owner@example.com' },
      },
    ]);

    expect(await alerts.notifyUsageSpikes(NOW)).toBe(0);
  });

  it.each([
    ['用量在平常的範圍內', 5 * 28, 12],
    ['次數太少', 0, 9],
  ])('%s時不通知', async (_, usual, yesterday) => {
    await use(usual, '2027-01-10T04:00:00Z');
    await use(yesterday, '2027-01-31T04:00:00Z');

    expect(await alerts.notifyUsageSpikes(NOW)).toBe(0);
  });

  it('剛建立的碼還沒有平常的用量，不通知', async () => {
    await client.exec(`update partner_code set created_at = '2027-01-28'`);
    await use(30, '2027-01-31T04:00:00Z');

    expect(await alerts.notifyUsageSpikes(NOW)).toBe(0);
  });

  it('全部寄不出去時復原，下次還會通知', async () => {
    await use(12, '2027-01-31T04:00:00Z');
    sendPartnerUsageAlert.mockRejectedValue(new Error('SMTP'));
    await expect(alerts.notifyUsageSpikes(NOW)).rejects.toThrow('SMTP');

    sendPartnerUsageAlert.mockReset();
    expect(await alerts.notifyUsageSpikes(NOW)).toBe(2);
  });
});
