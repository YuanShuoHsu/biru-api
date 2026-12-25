import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { DeletedRecordsService } from '../deleted-records/deleted-records.service.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { TasksService } from './tasks.service.js';

const NOW = new Date('2026-12-24T03:00:00+08:00');

describe('每天凌晨 3 點清除過期資料', () => {
  let client: PGlite;
  let service: TasksService;

  const idsIn = async (table: string) =>
    (
      await client.query<{ id: string }>(
        `select id::text as id from ${table} order by id`,
      )
    ).rows.map(({ id }) => id);

  const deletedRecords = async () =>
    (await client.query('select 1 from deleted_record')).rows.length;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(db as never, { migrationsFolder: './drizzle' });
    service = new (
      TasksService as unknown as new (...args: unknown[]) => TasksService
    )(
      db,
      undefined,
      undefined,
      new (
        DeletedRecordsService as unknown as new (
          ...args: unknown[]
        ) => DeletedRecordsService
      )(db),
    );
  }, 120_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await client.exec(`
      truncate organization, "user", verification, tablet_pairing, audit_log, ecpay_callback_log, deleted_record cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email) values
        ('amy', 'Amy', 'Amy', 'amy@example.com');
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('只清除過期的登入、驗證碼、平板綁定代碼、平板會員授權和核准', async () => {
    await client.exec(`
      insert into session (id, user_id, token, expires_at, updated_at) values
        ('expired', 'amy', 'a', '2026-12-23T18:59:59', now()),
        ('valid', 'amy', 'b', '2026-12-23T19:00:01', now());
      insert into verification (id, identifier, value, expires_at) values
        ('expired', 'a', 'a', '2026-12-23T18:59:59'),
        ('valid', 'b', 'b', '2026-12-23T19:00:01');
      insert into tablet_pairing (id, code_hash, poll_secret_hash, expires_at) values
        ('expired', 'a', 'a', '2026-12-23T18:59:59'),
        ('valid', 'b', 'b', '2026-12-23T19:00:01');
      insert into tablet_device (id, organization_id, name, purpose) values
        ('tablet', 'biru', '點餐平板', 'order');
      insert into tablet_member_grant (id, tablet_device_id, user_id, cart_hash, expires_at) values
        ('expired', 'tablet', 'amy', 'a', '2026-12-23T18:59:59'),
        ('valid', 'tablet', 'amy', 'b', '2026-12-23T19:00:01');
      insert into tablet_member_approval (id, tablet_device_id, token_hash, cart, expires_at) values
        ('expired', 'tablet', 'a', '{}', '2026-12-23T18:59:59'),
        ('valid', 'tablet', 'b', '{}', '2026-12-23T19:00:01');
    `);

    await service.handleCleanupCron();

    expect(await idsIn('session')).toEqual(['valid']);
    expect(await idsIn('verification')).toEqual(['valid']);
    expect(await idsIn('tablet_pairing')).toEqual(['valid']);
    expect(await idsIn('tablet_member_grant')).toEqual(['valid']);
    expect(await idsIn('tablet_member_approval')).toEqual(['valid']);
  });

  it('會員條碼核銷紀錄保存一年', async () => {
    await client.exec(`
      insert into tablet_device (id, organization_id, name, purpose) values
        ('tablet', 'biru', '點餐平板', 'order');
      insert into member_barcode_redemption (nonce, user_id, tablet_device_id, created_at) values
        ('expired', 'amy', 'tablet', '2025-12-23T15:59:59'),
        ('kept', 'amy', 'tablet', '2025-12-23T16:00:00');
    `);

    await service.handleMemberBarcodeRedemptionRetentionCron();

    const { rows } = await client.query(
      'select nonce from member_barcode_redemption',
    );
    expect(rows).toEqual([{ nonce: 'kept' }]);
    expect(await deletedRecords()).toBe(0);
  });

  it('拿過新客優惠的 LINE 雜湊保存一年，帳號刪除後也一樣', async () => {
    await client.exec(`
      insert into new_customer_identity (identity_hash, user_id, created_at) values
        ('expired', 'amy', '2025-12-23T15:59:59'),
        ('kept', 'amy', '2025-12-23T16:00:00');
      delete from "user" where id = 'amy';
      delete from deleted_record;
    `);

    await service.handleNewCustomerIdentityRetentionCron();

    const { rows } = await client.query(
      'select identity_hash, user_id from new_customer_identity',
    );
    expect(rows).toEqual([{ identity_hash: 'kept', user_id: null }]);
    expect(await deletedRecords()).toBe(0);
  });

  // 期限算到台灣時間當天零點；沒有時區的欄位存 UTC
  it('異動紀錄保存一年', async () => {
    await client.exec(`
      insert into audit_log (id, actor_name, actor_email, organization_id, resource, resource_id, action, changes, created_at) values
        ('expired', 'Amy', 'amy@example.com', 'biru', 'organization', 'biru', 'update', '{}', '2025-12-23T15:59:59'),
        ('kept', 'Amy', 'amy@example.com', 'biru', 'organization', 'biru', 'update', '{}', '2025-12-23T16:00:00');
    `);

    await service.handleAuditLogRetentionCron();

    expect(await idsIn('audit_log')).toEqual(['kept']);
    expect(await deletedRecords()).toBe(0);
  });

  it('綠界回調紀錄保存半年', async () => {
    await client.exec(`
      insert into ecpay_callback_log (id, endpoint, raw_body, mac_valid, created_at) values
        ('expired', 'return', '{}', true, '2026-06-23T15:59:59'),
        ('kept', 'return', '{}', true, '2026-06-23T16:00:00');
    `);

    await service.handleEcpayCallbackLogRetentionCron();

    expect(await idsIn('ecpay_callback_log')).toEqual(['kept']);
    expect(await deletedRecords()).toBe(0);
  });

  // 勞動基準法 §30：出勤紀錄應保存五年
  // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=30
  it('出勤稽核紀錄保存五年', async () => {
    await client.exec(`
      insert into attendance_audit (id, organization_id, action, resource_id, changes, created_at) values
        ('expired', 'biru', 'shift.create', 'a', '{}', '2021-12-23T23:59:59+08'),
        ('kept', 'biru', 'shift.create', 'b', '{}', '2021-12-24T00:00:00+08');
    `);

    await service.handleAttendanceAuditRetentionCron();

    expect(await idsIn('attendance_audit')).toEqual(['kept']);
    expect(await deletedRecords()).toBe(0);
  });

  it('健康檢查紀錄保存五年，期滿刪除後也不能還原', async () => {
    await client.exec(`
      insert into attendance_employee (id, organization_id, user_id, hired_at) values
        ('amy', 'biru', 'amy', '2020-01-01');
      insert into attendance_health_check (id, organization_id, employee_id, checked_on, created_at) values
        ('expired', 'biru', 'amy', '2021-12-20', '2021-12-23T23:59:59+08'),
        ('kept', 'biru', 'amy', '2021-12-21', '2021-12-24T00:00:00+08');
    `);

    await service.handleHealthCheckRetentionCron();

    expect(await idsIn('attendance_health_check')).toEqual(['kept']);
    expect(await deletedRecords()).toBe(0);
  });

  it('誤刪的資料留存 30 天', async () => {
    await client.exec(`
      insert into deleted_record (id, batch_id, table_name, record_id, data, deleted_at) overriding system value values
        (1, 1, 'ingredient', 'a', '{}', '2026-11-23T18:59:59'),
        (2, 2, 'ingredient', 'b', '{}', '2026-11-23T19:00:01');
    `);

    await service.handleDeletedRecordRetentionCron();

    expect(await idsIn('deleted_record')).toEqual(['2']);
  });
});
