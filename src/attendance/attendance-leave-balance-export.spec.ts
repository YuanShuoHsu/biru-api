import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  ATTENDANCE_LEAVE_BALANCE_EXPORT_MAX_ROWS,
  AttendanceLeavesService,
} from './attendance-leaves.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

describe('AttendanceLeavesService.exportLeaveBalances', () => {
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
       insert into attendance_leave_type (id, organization_id, name, paid_percent, requires_balance) values
         ('birthday', 'org', 'Birthday', 100, true),
         ('volunteer', 'org', 'Volunteer', 100, true),
         ('other-birthday', 'other', 'Birthday', 100, true);
       insert into attendance_leave_balance (id, organization_id, employee_id, leave_type_id, year, granted_minutes, used_minutes) values
         ('amy-birthday', 'org', 'emp-amy', 'birthday', 2026, 480, 120),
         ('ben-birthday', 'org', 'emp-ben', 'birthday', 2026, 480, 0),
         ('ben-volunteer', 'org', 'emp-ben', 'volunteer', 2026, 960, 480),
         ('other-birthday', 'other', 'emp-other', 'other-birthday', 2026, 480, 0);`,
    );
  }, 60_000);

  afterEach(async () => {
    await db.delete(schema.attendanceAudit);
  });

  afterAll(async () => {
    await client.close();
  });

  it('輸出店內所有假別餘額，不受列表分頁限制，順序與列表相同', async () => {
    const rows = await service.exportLeaveBalances(actor, {});
    const { data } = await service.leaveBalances(actor, { limit: 1 }, false);

    expect(rows).toEqual([
      expect.objectContaining({
        id: 'amy-birthday',
        employeeName: 'Amy',
        employeeEmail: 'amy@example.com',
        leaveTypeName: 'Birthday',
        leaveTypeStatutoryKind: 'custom',
        year: 2026,
        grantedMinutes: 480,
        usedMinutes: 120,
        remainingMinutes: 360,
      }),
      expect.objectContaining({ id: 'ben-birthday', employeeName: 'Ben' }),
      expect.objectContaining({ id: 'ben-volunteer', employeeName: 'Ben' }),
    ]);
    expect(data).toEqual([rows[0]]);
  });

  it('套用與列表相同的篩選與排序', async () => {
    const query = {
      filterField: 'usedMinutes',
      filterOperator: '>',
      filterValue: '0',
      sortBy: 'grantedMinutes',
      sortDirection: 'desc',
    } as const;

    const rows = await service.exportLeaveBalances(actor, query);
    const { data } = await service.leaveBalances(actor, query, false);

    expect(rows.map(({ id }) => id)).toEqual(['ben-volunteer', 'amy-birthday']);
    expect(data).toEqual(rows);
  });

  it('依剩餘額度篩選與排序', async () => {
    const rows = await service.exportLeaveBalances(actor, {
      filterField: 'remainingMinutes',
      filterOperator: '>',
      filterValue: '360',
      sortBy: 'remainingMinutes',
      sortDirection: 'desc',
    });

    expect(
      rows.map(({ id, remainingMinutes }) => [id, remainingMinutes]),
    ).toEqual([
      ['ben-birthday', 480],
      ['ben-volunteer', 480],
    ]);
  });

  it('家庭照顧假的剩餘額度不超過事假的剩餘額度', async () => {
    await client.exec(
      `insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent, requires_balance) values
         ('personal', 'org', 'Personal', 'personal', null, null),
         ('family-care', 'org', 'Family care', 'familyCare', null, null);
       insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason, leave_minutes, leave_type_id) values
         ('personal-leave', 'org', 'emp-amy', 'leave', 'approved', now(), now() + interval '1 hour', 'x', 6240, 'personal');`,
    );

    try {
      const rows = await service.exportLeaveBalances(actor, {
        filterField: 'employeeEmail',
        filterOperator: 'equals',
        filterValue: 'amy@example.com',
      });
      const balanceOf = (kind: string) =>
        rows.find(
          ({ leaveTypeStatutoryKind }) => leaveTypeStatutoryKind === kind,
        );

      expect(balanceOf('personal')).toMatchObject({
        grantedMinutes: 6720,
        remainingMinutes: 480,
      });
      expect(balanceOf('familyCare')).toMatchObject({
        grantedMinutes: 3360,
        usedMinutes: 0,
        remainingMinutes: 480,
      });
    } finally {
      await client.exec(
        `delete from attendance_request where id = 'personal-leave';
         delete from attendance_leave_type where id in ('personal', 'family-care');`,
      );
    }
  });

  it.each([
    [
      '快速搜尋一律遮蔽',
      { quickFilterValue: 'amy', sortBy: 'year' },
      { quickFilterValue: { redacted: true }, sortBy: 'year', rowCount: 1 },
    ],
    [
      '篩選員工欄位時遮蔽篩選值',
      {
        filterField: 'employeeEmail',
        filterOperator: 'equals',
        filterValue: 'ben@example.com',
      },
      {
        filterField: 'employeeEmail',
        filterOperator: 'equals',
        filterValue: { redacted: true },
        rowCount: 2,
      },
    ],
    [
      '篩選其他欄位時照原樣記下',
      { filterField: 'year', filterOperator: '=', filterValue: '2026' },
      {
        filterField: 'year',
        filterOperator: '=',
        filterValue: '2026',
        rowCount: 3,
      },
    ],
  ] as const)(
    '把匯出者、篩選條件與筆數記進 attendance_audit（%s）',
    async (_, query, changes) => {
      await service.exportLeaveBalances(actor, query);

      expect(await db.select().from(schema.attendanceAudit)).toEqual([
        expect.objectContaining({
          organizationId: 'org',
          actorId: 'owner',
          action: 'leaveBalance.export',
          resourceId: 'org',
          changes,
        }),
      ]);
    },
  );

  it('符合的假別餘額超過上限時拒絕匯出，也不寫 attendance_audit', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('big', 'Big', 'big', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('big', 'Big', 'Big', 'big@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('big', 'big', 'big', '2000-01-01T00:00:00+08:00');
       insert into attendance_leave_type (id, organization_id, name, paid_percent, requires_balance) values
         ('big', 'big', 'Big', 100, true);
       insert into attendance_leave_balance (id, organization_id, employee_id, leave_type_id, year, granted_minutes)
         select 'big' || n, 'big', 'big', 'big', n, 60
         from generate_series(1, ${ATTENDANCE_LEAVE_BALANCE_EXPORT_MAX_ROWS + 1}) as n;`,
    );
    const big = { ...actor, organizationId: 'big' };

    await expect(service.exportLeaveBalances(big, {})).rejects.toMatchObject({
      response: { code: 'attendanceLeaveBalanceExportTooLarge' },
    });
    expect(
      await db
        .select()
        .from(schema.attendanceAudit)
        .where(eq(schema.attendanceAudit.organizationId, 'big')),
    ).toEqual([]);
  });
});
