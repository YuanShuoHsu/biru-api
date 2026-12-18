import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  ATTENDANCE_LEAVE_CASE_EXPORT_MAX_ROWS,
  AttendanceLeavesService,
} from './attendance-leaves.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

describe('AttendanceLeavesService.exportLeaveCases', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: AttendanceLeavesService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceLeavesService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp-amy', 'org', 'amy', '2026-01-01T00:00:00+08:00'),
         ('emp-ben', 'org', 'ben', '2026-01-01T00:00:00+08:00'),
         ('emp-other', 'other', 'amy', '2026-01-01T00:00:00+08:00');
       insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent, requires_balance) values
         ('marriage', 'org', '婚假', 'marriage', null, null),
         ('birthday', 'org', 'Birthday', 'custom', 100, false),
         ('other-birthday', 'other', 'Birthday', 'custom', 100, false);
       insert into attendance_leave_case (id, organization_id, employee_id, leave_type_id, reference, event_date, starts_at, ends_at, granted_minutes, paid_percent, reason, created_by, created_at) values
         ('amy-marriage', 'org', 'emp-amy', 'marriage', 'M-1', '2026-02-01T00:00:00+08:00', '2026-02-01T00:00:00+08:00', '2026-02-09T00:00:00+08:00', 3840, 100, '結婚', 'owner', '2026-01-10T00:00:00+08:00'),
         ('ben-birthday', 'org', 'emp-ben', 'birthday', null, '2026-03-01T00:00:00+08:00', '2026-03-01T00:00:00+08:00', '2026-03-31T00:00:00+08:00', 480, 100, '生日', 'owner', '2026-01-11T00:00:00+08:00'),
         ('other-birthday', 'other', 'emp-other', 'other-birthday', null, '2026-03-01T00:00:00+08:00', '2026-03-01T00:00:00+08:00', '2026-03-31T00:00:00+08:00', 480, 100, '生日', 'owner', '2026-01-12T00:00:00+08:00');
       insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason, leave_minutes, leave_type_id, leave_case_id) values
         ('ben-used', 'org', 'emp-ben', 'leave', 'approved', '2026-03-02T09:00:00+08:00', '2026-03-02T12:00:00+08:00', '生日', 180, 'birthday', 'ben-birthday'),
         ('ben-rejected', 'org', 'emp-ben', 'leave', 'rejected', '2026-03-03T09:00:00+08:00', '2026-03-03T12:00:00+08:00', '生日', 180, 'birthday', 'ben-birthday');`,
    );
  }, 60_000);

  afterEach(async () => {
    await db.delete(schema.attendanceAudit);
  });

  afterAll(async () => {
    await client.close();
  });

  it('輸出店內所有請假案件與已用額度，不受列表分頁限制，順序與列表相同', async () => {
    const rows = await service.exportLeaveCases(actor, {});
    const { data } = await service.leaveCases(actor, { limit: 1 }, false);

    expect(rows).toEqual([
      expect.objectContaining({
        id: 'ben-birthday',
        employeeName: 'Ben',
        employeeEmail: 'ben@example.com',
        leaveTypeName: 'Birthday',
        leaveTypeStatutoryKind: 'custom',
        reference: null,
        grantedMinutes: 480,
        usedMinutes: 180,
        calendarLeave: false,
      }),
      expect.objectContaining({
        id: 'amy-marriage',
        employeeName: 'Amy',
        leaveTypeStatutoryKind: 'marriage',
        reference: 'M-1',
        grantedMinutes: 3840,
        usedMinutes: 0,
        calendarLeave: false,
      }),
    ]);
    expect(data).toEqual([rows[0]]);
  });

  it('套用與列表相同的篩選與排序', async () => {
    const query = {
      filterField: 'leaveTypeStatutoryKind',
      filterOperator: 'is',
      filterValue: 'marriage',
      sortBy: 'startsAt',
      sortDirection: 'asc',
    } as const;

    const rows = await service.exportLeaveCases(actor, query);
    const { data } = await service.leaveCases(actor, query, false);

    expect(rows.map(({ id }) => id)).toEqual(['amy-marriage']);
    expect(data).toEqual(rows);
  });

  it.each([
    [
      '快速搜尋一律遮蔽',
      { quickFilterValue: 'amy', sortBy: 'startsAt' },
      {
        quickFilterValue: { redacted: true },
        sortBy: 'startsAt',
        rowCount: 1,
      },
    ],
    [
      '篩選員工或文字欄位時遮蔽篩選值',
      {
        filterField: 'employeeEmail',
        filterOperator: 'equals',
        filterValue: 'ben@example.com',
      },
      {
        filterField: 'employeeEmail',
        filterOperator: 'equals',
        filterValue: { redacted: true },
        rowCount: 1,
      },
    ],
    [
      '篩選其他欄位時照原樣記下',
      {
        filterField: 'leaveTypeStatutoryKind',
        filterOperator: 'is',
        filterValue: 'custom',
      },
      {
        filterField: 'leaveTypeStatutoryKind',
        filterOperator: 'is',
        filterValue: 'custom',
        rowCount: 1,
      },
    ],
  ] as const)(
    '把匯出者、篩選條件與筆數記進 attendance_audit（%s）',
    async (_, query, changes) => {
      await service.exportLeaveCases(actor, query);

      expect(await db.select().from(schema.attendanceAudit)).toEqual([
        expect.objectContaining({
          organizationId: 'org',
          actorId: 'owner',
          action: 'leaveCase.export',
          resourceId: 'org',
          changes,
        }),
      ]);
    },
  );

  it('符合的請假案件超過上限時拒絕匯出，也不寫 attendance_audit', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('big', 'Big', 'big', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('big', 'Big', 'Big', 'big@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('big', 'big', 'big', '2000-01-01T00:00:00+08:00');
       insert into attendance_leave_type (id, organization_id, name, paid_percent, requires_balance) values
         ('big', 'big', 'Big', 100, false);
       insert into attendance_leave_case (id, organization_id, employee_id, leave_type_id, reference, event_date, starts_at, ends_at, granted_minutes, paid_percent, reason, created_by)
         select 'big' || n, 'big', 'big', 'big', 'big' || n,
                timestamptz '2000-01-01T00:00:00+08:00',
                timestamptz '2000-01-01T00:00:00+08:00',
                timestamptz '2000-01-02T00:00:00+08:00',
                60, 100, 'big', 'owner'
         from generate_series(1, ${ATTENDANCE_LEAVE_CASE_EXPORT_MAX_ROWS + 1}) as n;`,
    );
    const big = { ...actor, organizationId: 'big' };

    await expect(service.exportLeaveCases(big, {})).rejects.toMatchObject({
      response: { code: 'attendanceLeaveCaseExportTooLarge' },
    });
    expect(
      await db
        .select()
        .from(schema.attendanceAudit)
        .where(eq(schema.attendanceAudit.organizationId, 'big')),
    ).toEqual([]);
  });
});
