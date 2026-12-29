import { Logger } from '@nestjs/common';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';
import type { NotificationsService } from '../push/notifications.service.js';
import { StaffNotificationsService } from '../push/staff-notifications.service.js';

import { ChecklistRemindersService } from './checklist-reminders.service.js';
import { ChecklistRunsService } from './checklist-runs.service.js';
import { ChecklistTemplatesService } from './checklist-templates.service.js';

const ORG = 'biru';
const amy = { id: 'amy', name: 'Amy', email: 'amy@example.com' };
const at = (time: string) => new Date(`${time}:00+08:00`);

describe('ChecklistRemindersService', () => {
  let client: PGlite;
  let service: ChecklistRemindersService;
  let runs: ChecklistRunsService;
  let templates: ChecklistTemplatesService;
  const pushToAdminUsers = vi.fn<NotificationsService['pushToAdminUsers']>();
  const sendChecklistReminder = vi.fn<MailsService['sendChecklistReminder']>();

  const rows = async () =>
    (
      await client.query<{
        date: string;
        name: string;
        reminded: boolean;
        started: boolean;
      }>(`select business_date::text as date,
                 template_snapshot ->> 'name' as name,
                 reminded_at is not null as reminded,
                 started_at is not null as started
          from checklist_run order by business_date, name`)
    ).rows;

  const createTemplate = async (
    name: string,
    timing: 'opening' | 'closing' | 'anytime',
    createdAt = '2026-12-01',
  ) => {
    const template = await templates.create(ORG, {
      name,
      timing,
      items: [
        { label: '第一項', type: 'check' },
        { label: '第二項', type: 'check' },
      ],
    });
    await client.query(
      'update checklist_template set created_at = $2, updated_at = $2 where id = $1',
      [template.id, createdAt],
    );
    return template;
  };

  const punch = async (time: string) => {
    await client.query(
      `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key)
       values ($1, '${ORG}', 'amy', $2, 'clockIn', $3, 0, 0, 0, '203.0.113.1', $1)`,
      [time, time.slice(0, 10), at(time)],
    );
  };

  const setHours = (openingHours: string | null) =>
    client.query('update organization set opening_hours = $1', [openingHours]);

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(db as never, { migrationsFolder: './drizzle' });
    templates = new ChecklistTemplatesService(db);
    runs = new ChecklistRunsService(db, templates);
    const notifications = {
      pushToAdminUsers,
    } as unknown as NotificationsService;
    service = new ChecklistRemindersService(
      db,
      templates,
      { sendChecklistReminder } as unknown as MailsService,
      notifications,
      new StaffNotificationsService(
        db,
        undefined as never,
        notifications,
        undefined as never,
        undefined as never,
      ),
    );
  }, 120_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    pushToAdminUsers.mockReset().mockResolvedValue(true);
    sendChecklistReminder.mockReset().mockResolvedValue(undefined);
    await client.exec(`
      truncate organization, "user" cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
        ('${ORG}', 'Biru', 'biru', '2026-01-01', 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 08:00-20:00');
      insert into "user" (id, name, first_name, email, lang) values
        ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
        ('admin', 'Admin', 'Admin', 'admin@example.com', 'en'),
        ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
        ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW');
      insert into member (id, organization_id, user_id, role, created_at) values
        ('m-owner', '${ORG}', 'owner', 'owner', now()),
        ('m-admin', '${ORG}', 'admin', 'admin', now()),
        ('m-amy', '${ORG}', 'amy', 'member', now()),
        ('m-ben', '${ORG}', 'ben', 'member', now());
      insert into attendance_employee (id, organization_id, user_id, hired_at) values ('amy', '${ORG}', 'amy', '2026-01-01');
      insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at) values
        ('2026-12-15', '${ORG}', 'amy', '2026-12-15T07:30+08:00', '2026-12-15T21:30+08:00'),
        ('2026-12-16', '${ORG}', 'amy', '2026-12-16T07:30+08:00', '2026-12-16T21:30+08:00');
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('開店 30 分鐘後提醒開店表，打烊 1 小時後提醒打烊與不限時段的表，各只提醒一次', async () => {
    await createTemplate('開店', 'opening');
    await createTemplate('打烊', 'closing');
    await createTemplate('設備', 'anytime');
    await punch('2026-12-16T07:40');

    const remindedAt = async (time: string) => {
      pushToAdminUsers.mockClear();
      const { reminded } = await service.checkStores(at(time));
      const [call] = pushToAdminUsers.mock.calls;
      return [reminded, call?.[1].localizedArgs?.('zh-TW').checklists];
    };

    await expect(remindedAt('2026-12-16T08:20')).resolves.toEqual([
      0,
      undefined,
    ]);
    await expect(remindedAt('2026-12-16T08:30')).resolves.toEqual([3, '開店']);
    await expect(remindedAt('2026-12-16T08:40')).resolves.toEqual([
      0,
      undefined,
    ]);
    await expect(remindedAt('2026-12-16T20:50')).resolves.toEqual([
      0,
      undefined,
    ]);
    await expect(remindedAt('2026-12-16T21:00')).resolves.toEqual([
      3,
      '打烊和設備',
    ]);
    await expect(remindedAt('2026-12-16T21:10')).resolves.toEqual([
      0,
      undefined,
    ]);
  });

  it('推播給在班員工、店長與管理員，不在班的員工不通知；沒送達的人改寄信', async () => {
    const template = await createTemplate('開店', 'opening');
    await punch('2026-12-16T07:40');
    vi.useFakeTimers({ now: at('2026-12-16T08:10'), toFake: ['Date'] });
    await runs.fill(
      ORG,
      template.id,
      template.items[0].id,
      { checked: true },
      amy,
    );
    pushToAdminUsers.mockImplementation(async ([id]) => id === 'amy');

    await expect(
      service.checkStores(at('2026-12-16T08:30')),
    ).resolves.toMatchObject({ reminded: 3 });

    expect(
      pushToAdminUsers.mock.calls.map(([ids]) => ids[0]).toSorted(),
    ).toEqual(['admin', 'amy', 'owner']);
    expect(pushToAdminUsers.mock.calls[0][1]).toMatchObject({
      path: '/checklists/today?organization=biru',
      ttlSeconds: 17.5 * 60 * 60,
    });
    expect(
      sendChecklistReminder.mock.calls
        .map(([mail]) => mail)
        .toSorted((a, b) => a.recipient.email.localeCompare(b.recipient.email)),
    ).toEqual([
      {
        checklists: [{ filled: 1, name: '開店', total: 2 }],
        deadline: at('2026-12-17T02:00'),
        organizationName: 'Biru',
        path: '/checklists/today?organization=biru',
        recipient: { email: 'admin@example.com', lang: 'en' },
      },
      expect.objectContaining({
        recipient: { email: 'owner@example.com', lang: 'zh-TW' },
      }),
    ]);
  });

  it('已填完的表不提醒，也不留未填紀錄', async () => {
    const template = await createTemplate('開店', 'opening');
    await punch('2026-12-16T07:40');
    vi.useFakeTimers({ now: at('2026-12-16T08:10'), toFake: ['Date'] });
    for (const { id } of template.items)
      await runs.fill(ORG, template.id, id, { checked: true }, amy);

    await expect(service.checkStores(at('2026-12-16T09:00'))).resolves.toEqual({
      recorded: 0,
      reminded: 0,
    });
    await expect(service.checkStores(at('2026-12-17T03:00'))).resolves.toEqual({
      recorded: 0,
      reminded: 0,
    });
    await expect(rows()).resolves.toHaveLength(1);
  });

  it('提醒後才開始填的表照範本現況建立，今天頁在開始前仍視為未開始', async () => {
    const template = await createTemplate('開店', 'opening');
    await punch('2026-12-16T07:40');
    await service.checkStores(at('2026-12-16T08:30'));
    vi.useFakeTimers({ now: at('2026-12-16T09:00'), toFake: ['Date'] });
    await templates.update(ORG, template.id, { name: '開店（新）' });

    await expect(runs.today(ORG)).resolves.toMatchObject([
      { id: null, name: '開店（新）', startedAt: null },
    ]);
    await expect(
      runs.fill(ORG, template.id, template.items[0].id, { checked: true }, amy),
    ).resolves.toMatchObject({
      filledCount: 1,
      name: '開店（新）',
      startedAt: at('2026-12-16T09:00'),
    });
    await expect(rows()).resolves.toEqual([
      { date: '2026-12-16', name: '開店（新）', reminded: true, started: true },
    ]);
  });

  it('營業日結束後替沒人填的表留下未填紀錄，篩未完成找得到，重跑不重複', async () => {
    await createTemplate('開店', 'opening');
    await createTemplate('打烊', 'closing');
    await punch('2026-12-15T07:40');

    await expect(service.checkStores(at('2026-12-16T01:50'))).resolves.toEqual({
      recorded: 0,
      reminded: 2,
    });
    await client.exec('truncate checklist_run cascade');
    await expect(service.checkStores(at('2026-12-16T02:00'))).resolves.toEqual({
      recorded: 2,
      reminded: 0,
    });
    await expect(service.checkStores(at('2026-12-16T02:10'))).resolves.toEqual({
      recorded: 0,
      reminded: 0,
    });

    await expect(
      runs.findRuns(ORG, { completed: false }),
    ).resolves.toMatchObject({
      total: 2,
      data: [
        { businessDate: '2026-12-15', filledCount: 0, startedAt: null },
        { businessDate: '2026-12-15', filledCount: 0, startedAt: null },
      ],
    });
  });

  it('公休、特殊營業日整天休息，以及沒有訂單也沒有打卡的日子都不提醒、不留紀錄', async () => {
    await createTemplate('開店', 'opening');
    const nothing = { recorded: 0, reminded: 0 };

    await expect(service.checkStores(at('2026-12-15T21:30'))).resolves.toEqual(
      nothing,
    );
    await expect(service.checkStores(at('2026-12-16T03:00'))).resolves.toEqual(
      nothing,
    );

    await punch('2026-12-15T12:00');
    // 2026-12-15 是星期二
    await setHours('Mo,We-Su 08:00-20:00');
    await expect(service.checkStores(at('2026-12-15T21:30'))).resolves.toEqual(
      nothing,
    );
    await expect(service.checkStores(at('2026-12-16T03:00'))).resolves.toEqual(
      nothing,
    );

    await setHours('Mo-Su 08:00-20:00');
    await client.exec(
      `insert into organization_special_hours (id, organization_id, valid_from, valid_through, opening_hours)
       values ('typhoon', '${ORG}', '2026-12-15', '2026-12-15', null)`,
    );
    await expect(service.checkStores(at('2026-12-15T21:30'))).resolves.toEqual(
      nothing,
    );
    await expect(service.checkStores(at('2026-12-16T03:00'))).resolves.toEqual(
      nothing,
    );
    await expect(rows()).resolves.toEqual([]);
  });

  it('沒人打卡但有開始製作的訂單也算有營業', async () => {
    await createTemplate('開店', 'opening');
    await client.query(
      `insert into "order" (id, seller_id, order_number, customer, mode, order_status, payment_method, subtotal, created_at, fired_at)
       values ('o1', '${ORG}', 'A-001', '{}', 'counter', 'OrderDelivered', 'Cash', 100, $1, $1)`,
      [at('2026-12-15T10:00')],
    );

    await expect(
      service.checkStores(at('2026-12-15T10:10')),
    ).resolves.toMatchObject({ reminded: 2 });
  });

  it('當天才新增、停用中，或營業日結束後才重新啟用的範本不算漏填', async () => {
    await createTemplate('今天新增', 'opening', '2026-12-15T09:00+08:00');
    const disabled = await createTemplate('停用', 'opening');
    await templates.update(ORG, disabled.id, { enabled: false });
    await punch('2026-12-15T07:40');

    await expect(service.checkStores(at('2026-12-15T10:00'))).resolves.toEqual({
      recorded: 0,
      reminded: 0,
    });
    await client.query(
      'update checklist_template set enabled = true, updated_at = $2 where id = $1',
      [disabled.id, at('2026-12-16T02:30')],
    );
    await expect(
      service.checkStores(at('2026-12-16T02:40')),
    ).resolves.toMatchObject({ recorded: 0 });
  });

  it('品牌共用範本也提醒；開幕當天才建立的門市與營業日結束後才改用的不算漏填', async () => {
    const brand = await templates.create(null, {
      name: '開店',
      timing: 'opening',
      items: [{ label: '開燈', type: 'check' }],
    });
    await client.exec(
      "update checklist_template set created_at = '2026-12-01', updated_at = '2026-12-01'",
    );
    await punch('2026-12-15T07:40');

    await client.exec(
      "update organization set created_at = '2026-12-15T07:00+08:00'",
    );
    await expect(service.checkStores(at('2026-12-15T08:30'))).resolves.toEqual({
      recorded: 0,
      reminded: 0,
    });
    await client.exec("update organization set created_at = '2026-01-01'");
    await expect(service.checkStores(at('2026-12-15T08:30'))).resolves.toEqual({
      recorded: 0,
      reminded: 3,
    });

    await client.exec('truncate checklist_run cascade');
    await client.query(
      `insert into checklist_store_setting (id, organization_id, template_id, updated_at) values ('s', '${ORG}', $1, $2)`,
      [brand.id, at('2026-12-16T02:30')],
    );
    await expect(
      service.checkStores(at('2026-12-16T02:40')),
    ).resolves.toMatchObject({ recorded: 0 });
  });

  it('24 小時營業的門市沒有開店與打烊時刻，不提醒，只在營業日結束後留紀錄', async () => {
    await setHours('Mo-Su 00:00-00:00');
    await createTemplate('打烊', 'closing');
    await punch('2026-12-15T07:40');

    await expect(service.checkStores(at('2026-12-16T03:50'))).resolves.toEqual({
      recorded: 0,
      reminded: 0,
    });
    await expect(service.checkStores(at('2026-12-16T04:00'))).resolves.toEqual({
      recorded: 1,
      reminded: 0,
    });
  });

  it('跨午夜打烊的門市在隔天凌晨提醒前一個營業日的表', async () => {
    await setHours('Mo-Su 18:00-02:00');
    await createTemplate('打烊', 'closing');
    await punch('2026-12-15T17:40');

    await expect(
      service.checkStores(at('2026-12-16T02:50')),
    ).resolves.toMatchObject({ reminded: 0 });
    await expect(
      service.checkStores(at('2026-12-16T03:00')),
    ).resolves.toMatchObject({ reminded: 2 });
    await expect(rows()).resolves.toMatchObject([{ date: '2026-12-15' }]);
  });

  it('停業門市不檢查；一間門市失敗時其他門市照常，且不拋出', async () => {
    await createTemplate('開店', 'opening');
    await punch('2026-12-16T07:40');
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours, closed_at) values
        ('closed', 'Closed', 'closed', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 08:00-20:00', now());
      insert into checklist_template (id, organization_id, name, timing, created_at, updated_at) values ('t-closed', 'closed', '開店', 'opening', '2026-12-01', '2026-12-01');
    `);
    pushToAdminUsers.mockRejectedValueOnce(new Error('push down'));

    await expect(service.checkStores(at('2026-12-16T08:30'))).resolves.toEqual({
      recorded: 0,
      reminded: 2,
    });
    expect(logged).toHaveBeenCalledTimes(1);
    await expect(rows()).resolves.toHaveLength(1);
    logged.mockRestore();
  });
});
