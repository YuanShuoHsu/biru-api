import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import { StaffMealNotificationsService } from './staff-meal-notifications.service.js';
import { StaffMealReportService } from './staff-meal-report.service.js';

describe('StaffMealNotificationsService.notifyLimitExceeded', () => {
  let client: PGlite;
  let service: StaffMealNotificationsService;
  const sendStaffMealLimitReminder =
    vi.fn<MailsService['sendStaffMealLimitReminder']>();
  const now = new Date('2026-10-20T09:00:00+08:00');

  const sentTo = () =>
    sendStaffMealLimitReminder.mock.calls
      .map(([{ recipient }]) => recipient.email)
      .sort();

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    service = new StaffMealNotificationsService(
      db,
      { sendStaffMealLimitReminder } as unknown as MailsService,
      new StaffMealReportService(db),
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', '別店', 'other', now(), 'TW', '桃園市', '大園區', '中正東路二段');
       insert into "user" (id, name, first_name, email, lang, banned) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW', false),
         ('platform', 'Platform', 'Platform', 'platform@example.com', 'en', false),
         ('banned', 'Banned', 'Banned', 'banned@example.com', 'zh-TW', true),
         ('admin', 'Admin', 'Admin', 'admin@example.com', 'zh-TW', false),
         ('other-owner', 'Other', 'Other', 'other@example.com', 'zh-TW', false),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW', false),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW', false);
       insert into member (id, organization_id, user_id, role, joined_as_platform_admin, created_at) values
         ('m1', 'org', 'owner', 'owner', false, now()),
         ('m2', 'org', 'platform', 'owner', true, now()),
         ('m3', 'org', 'banned', 'owner', false, now()),
         ('m4', 'org', 'admin', 'admin', false, now()),
         ('m5', 'org', 'amy', 'member', false, now()),
         ('m6', 'other', 'other-owner', 'owner', false, now());
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('amy', 'org', 'amy', '2026-01-01T00:00:00+08:00'),
         ('ben', 'org', 'ben', '2026-01-01T00:00:00+08:00');
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('pasta', '{"zh-TW":"義大利麵"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('pasta', 'menu', 'pasta');
       insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code) values
         ('noodle', 'org', '{"zh-TW":"麵"}', 'GRM', 1000, 1000, 'GRM');
       insert into recipe (id, organization_id, menu_item_id, name, recipe_yield) values
         ('pasta', 'org', 'pasta', '{"zh-TW":"義大利麵"}', 1);
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values
         ('pasta', 'pasta', 'noodle', 100);`,
    );
  });

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    sendStaffMealLimitReminder.mockReset();
    await client.exec('truncate staff_meal_limit_reminder, "order" cascade');
  });

  // 每份成本 100 元
  const serve = async (
    id: string,
    quantity: number,
    { employee = 'amy', signedAt = '2026-10-05T12:00:00+08:00' } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal)
       values ($1, '{"name":"Amy"}', 'counter', $1, 'OrderDelivered', 'Cash', 'org', 0)`,
      [id],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, staff_benefit, staff_benefit_unit_price)
       values ($1, $1, 'pasta', 'pasta', $2, 0, 'meal', 100)`,
      [id, quantity],
    );
    await client.query(
      `insert into staff_meal_signature (order_id, employee_id, content_hash, signed_at) values ($1, $2, 'hash', $3)`,
      [id, employee, signedAt],
    );
  };

  it('只寄給該門市沒被停權的 owner，列出超過 3,000 元的員工', async () => {
    await serve('amy', 31);
    await serve('ben', 30, { employee: 'ben' });

    await expect(service.notifyLimitExceeded(now)).resolves.toBe(2);

    expect(sentTo()).toEqual(['owner@example.com', 'platform@example.com']);
    expect(sendStaffMealLimitReminder.mock.calls[0][0]).toMatchObject({
      organizationName: '碧露',
      currency: 'TWD',
      path: '/reports?organization=biru&tab=staffMeals&month=2026-10',
      month: new Date('2026-10-01T00:00:00+08:00'),
      limit: 3000,
      employees: [{ name: 'Amy', cost: 3100, nonDeductible: 100 }],
    });
  });

  it('剛好 3,000 元不寄', async () => {
    await serve('amy', 30);

    await expect(service.notifyLimitExceeded(now)).resolves.toBe(0);
    expect(sendStaffMealLimitReminder).not.toHaveBeenCalled();
  });

  it('同一位員工同一個月只提醒一次，之後才超過的員工另外提醒', async () => {
    await serve('amy', 31);
    await service.notifyLimitExceeded(now);
    await serve('amy-more', 5);
    await expect(service.notifyLimitExceeded(now)).resolves.toBe(0);

    sendStaffMealLimitReminder.mockReset();
    await serve('ben', 32, { employee: 'ben' });
    await expect(service.notifyLimitExceeded(now)).resolves.toBe(2);
    expect(sendStaffMealLimitReminder.mock.calls[0][0].employees).toEqual([
      { name: 'Ben', cost: 3200, nonDeductible: 200 },
    ]);
  });

  it('寄信失敗的 owner 下次再寄，其他 owner 不重複', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementationOnce(() => {});
    await serve('amy', 31);
    sendStaffMealLimitReminder.mockImplementation(({ recipient }) =>
      recipient.email === 'owner@example.com'
        ? Promise.reject(new Error('smtp'))
        : Promise.resolve(),
    );
    await expect(service.notifyLimitExceeded(now)).resolves.toBe(1);

    sendStaffMealLimitReminder.mockReset();
    await expect(service.notifyLimitExceeded(now)).resolves.toBe(1);
    expect(sentTo()).toEqual(['owner@example.com']);
  });

  it('月底最後一天才超過的，下個月初補寄；過了 7 天不再查上個月', async () => {
    await serve('amy', 31, { signedAt: '2026-10-31T23:00:00+08:00' });

    await expect(
      service.notifyLimitExceeded(new Date('2026-11-08T09:00:00+08:00')),
    ).resolves.toBe(0);
    await expect(
      service.notifyLimitExceeded(new Date('2026-11-01T09:00:00+08:00')),
    ).resolves.toBe(2);
    expect(sendStaffMealLimitReminder.mock.calls[0][0].path).toContain(
      'month=2026-10',
    );
  });
});
