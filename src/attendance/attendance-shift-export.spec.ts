import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  ATTENDANCE_SHIFT_EXPORT_MAX_ROWS,
  AttendanceShiftsService,
} from './attendance-shifts.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

describe('AttendanceShiftsService.exportShifts', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: AttendanceShiftsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceShiftsService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW');
       insert into team (id, name, organization_id, created_at) values
         ('bar', 'Bar', 'org', now());
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp-amy', 'org', 'amy', '2026-01-01T00:00:00+08:00'),
         ('emp-ben', 'org', 'ben', '2026-01-01T00:00:00+08:00'),
         ('emp-other', 'other', 'amy', '2026-01-01T00:00:00+08:00');
       insert into attendance_shift (id, organization_id, employee_id, team_id, starts_at, ends_at, day_kind, status) values
         ('amy-1', 'org', 'emp-amy', 'bar', '2026-01-05T09:00:00+08:00', '2026-01-05T17:00:00+08:00', 'workday', 'scheduled'),
         ('ben-1', 'org', 'emp-ben', null, '2026-01-06T09:00:00+08:00', '2026-01-06T17:00:00+08:00', 'workday', 'scheduled'),
         ('amy-2', 'org', 'emp-amy', null, '2026-01-10T09:00:00+08:00', '2026-01-10T13:00:00+08:00', 'restDay', 'scheduled'),
         ('amy-cancelled', 'org', 'emp-amy', null, '2026-01-08T09:00:00+08:00', '2026-01-08T17:00:00+08:00', 'workday', 'cancelled'),
         ('other-1', 'other', 'emp-other', null, '2026-01-05T09:00:00+08:00', '2026-01-05T17:00:00+08:00', 'workday', 'scheduled');
       insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key) values
         ('amy-1-in', 'org', 'emp-amy', 'amy-1', 'clockIn', '2026-01-05T08:58:00+08:00', 0, 0, 0, '203.0.113.1', 'amy-1-in'),
         ('amy-1-out', 'org', 'emp-amy', 'amy-1', 'clockOut', '2026-01-05T17:02:00+08:00', 0, 0, 0, '203.0.113.1', 'amy-1-out'),
         ('ben-1-in', 'org', 'emp-ben', 'ben-1', 'clockIn', '2026-01-06T09:05:00+08:00', 0, 0, 0, '203.0.113.1', 'ben-1-in');`,
    );
  }, 60_000);

  afterEach(async () => {
    await db.delete(schema.attendanceAudit);
  });

  afterAll(async () => {
    await client.close();
  });

  it('輸出店內所有未取消的班次與打卡，不受列表分頁限制，順序與狀態與列表相同', async () => {
    const rows = await service.exportShifts(actor, {});
    const { data } = await service.shifts(actor, {}, false);

    expect(rows).toEqual([
      {
        employeeName: 'Amy',
        employeeEmail: 'amy@example.com',
        teamName: null,
        dayKind: 'restDay',
        startsAt: new Date('2026-01-10T01:00:00Z'),
        endsAt: new Date('2026-01-10T05:00:00Z'),
        clockInAt: null,
        clockOutAt: null,
        state: 'scheduled',
      },
      {
        employeeName: 'Ben',
        employeeEmail: 'ben@example.com',
        teamName: null,
        dayKind: 'workday',
        startsAt: new Date('2026-01-06T01:00:00Z'),
        endsAt: new Date('2026-01-06T09:00:00Z'),
        clockInAt: new Date('2026-01-06T01:05:00Z'),
        clockOutAt: null,
        state: 'working',
      },
      {
        employeeName: 'Amy',
        employeeEmail: 'amy@example.com',
        teamName: 'Bar',
        dayKind: 'workday',
        startsAt: new Date('2026-01-05T01:00:00Z'),
        endsAt: new Date('2026-01-05T09:00:00Z'),
        clockInAt: new Date('2026-01-05T00:58:00Z'),
        clockOutAt: new Date('2026-01-05T09:02:00Z'),
        state: 'completed',
      },
    ]);
    expect(
      rows.map(({ employeeName, startsAt, state }) => [
        employeeName,
        startsAt,
        state,
      ]),
    ).toEqual(
      data.map(({ employeeName, startsAt, state }) => [
        employeeName,
        startsAt,
        state,
      ]),
    );
  });

  it('套用與列表相同的篩選與排序', async () => {
    const query = {
      filterField: 'dayKind',
      filterOperator: 'is',
      filterValue: 'workday',
      sortBy: 'startsAt',
      sortDirection: 'asc',
    } as const;

    const rows = await service.exportShifts(actor, query);
    const { data } = await service.shifts(actor, query, false);

    expect(rows.map(({ employeeName }) => employeeName)).toEqual([
      'Amy',
      'Ben',
    ]);
    expect(data.map(({ id }) => id)).toEqual(['amy-1', 'ben-1']);
  });

  it.each([
    [
      '快速搜尋一律遮蔽',
      { quickFilterValue: 'amy', sortBy: 'startsAt' },
      {
        quickFilterValue: { redacted: true },
        sortBy: 'startsAt',
        rowCount: 2,
      },
    ],
    [
      '篩選員工或團隊欄位時遮蔽篩選值',
      {
        filterField: 'teamName',
        filterOperator: 'equals',
        filterValue: 'Bar',
      },
      {
        filterField: 'teamName',
        filterOperator: 'equals',
        filterValue: { redacted: true },
        rowCount: 1,
      },
    ],
    [
      '篩選其他欄位時照原樣記下',
      { filterField: 'dayKind', filterOperator: 'is', filterValue: 'restDay' },
      {
        filterField: 'dayKind',
        filterOperator: 'is',
        filterValue: 'restDay',
        rowCount: 1,
      },
    ],
  ] as const)(
    '把匯出者、篩選條件與筆數記進 attendance_audit（%s）',
    async (_, query, changes) => {
      await service.exportShifts(actor, query);

      expect(await db.select().from(schema.attendanceAudit)).toEqual([
        expect.objectContaining({
          organizationId: 'org',
          actorId: 'owner',
          action: 'shift.export',
          resourceId: 'org',
          changes,
        }),
      ]);
    },
  );

  it('符合的班次超過上限時拒絕匯出，也不寫 attendance_audit', async () => {
    const employees = Math.ceil(ATTENDANCE_SHIFT_EXPORT_MAX_ROWS / 100) + 1;
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('big', 'Big', 'big', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang)
         select 'big' || n, 'Big ' || n, 'Big', 'big' || n || '@example.com', 'zh-TW'
         from generate_series(1, ${employees}) as n;
       insert into attendance_employee (id, organization_id, user_id, hired_at)
         select 'big' || n, 'big', 'big' || n, '2000-01-01T00:00:00+08:00'
         from generate_series(1, ${employees}) as n;
       insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at)
         select 'big' || n || '-' || d, 'big', 'big' || n,
                timestamptz '2000-01-01T09:00:00+08:00' + make_interval(days => d),
                timestamptz '2000-01-01T17:00:00+08:00' + make_interval(days => d)
         from generate_series(1, ${employees}) as n, generate_series(0, 99) as d;`,
    );
    const big = { ...actor, organizationId: 'big' };

    await expect(service.exportShifts(big, {})).rejects.toMatchObject({
      response: { code: 'attendanceShiftExportTooLarge' },
    });
    expect(
      await db
        .select()
        .from(schema.attendanceAudit)
        .where(eq(schema.attendanceAudit.organizationId, 'big')),
    ).toEqual([]);
  });
});
