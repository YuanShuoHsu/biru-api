import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  ATTENDANCE_ANNUAL_LEAVE_NOTICE_EXPORT_MAX_ROWS,
  AttendanceLeavesService,
} from './attendance-leaves.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

describe('AttendanceLeavesService.exportAnnualLeaveNotices', () => {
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
         ('emp-amy', 'org', 'amy', '2024-01-01T00:00:00+08:00'),
         ('emp-ben', 'org', 'ben', '2025-01-01T00:00:00+08:00'),
         ('emp-other', 'other', 'amy', '2024-01-01T00:00:00+08:00');
       insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent, requires_balance) values
         ('annual', 'org', '特休', 'annual', null, null),
         ('other-annual', 'other', '特休', 'annual', null, null);`,
    );
  }, 60_000);

  afterEach(async () => {
    await db.delete(schema.attendanceAudit);
  });

  afterAll(async () => {
    await client.close();
  });

  it('只輸出店內所有特休年度，不受列表分頁限制，順序與列表相同', async () => {
    const rows = await service.exportAnnualLeaveNotices(actor, {});
    const { data, total } = await service.annualLeaveNotices(
      actor,
      { limit: 1 },
      false,
    );

    expect(rows).toHaveLength(total);
    expect(rows.length).toBeGreaterThan(1);
    expect(new Set(rows.map(({ employeeId }) => employeeId))).toEqual(
      new Set(['emp-amy', 'emp-ben']),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        employeeName: 'Amy',
        employeeEmail: 'amy@example.com',
        periodStart: new Date('2024-07-01T00:00:00+08:00'),
      }),
    );
    expect(data).toEqual([rows[0]]);
  });

  it('套用與列表相同的篩選與排序', async () => {
    const query = {
      filterField: 'employeeName',
      filterOperator: 'equals',
      filterValue: 'Ben',
      sortBy: 'periodStart',
      sortDirection: 'asc',
    } as const;

    const rows = await service.exportAnnualLeaveNotices(actor, query);
    const { data } = await service.annualLeaveNotices(actor, query, false);

    expect(rows.map(({ periodStart }) => periodStart)).toEqual(
      [...rows.map(({ periodStart }) => periodStart)].sort(
        (first, second) => first.getTime() - second.getTime(),
      ),
    );
    expect(rows.every(({ employeeId }) => employeeId === 'emp-ben')).toBe(true);
    expect(data).toEqual(rows);
  });

  it.each([
    [
      '快速搜尋一律遮蔽',
      { quickFilterValue: 'amy', sortBy: 'periodStart' },
      { quickFilterValue: { redacted: true }, sortBy: 'periodStart' },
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
      },
    ],
    [
      '篩選其他欄位時照原樣記下',
      { filterField: 'grantedMinutes', filterOperator: '>', filterValue: '0' },
      { filterField: 'grantedMinutes', filterOperator: '>', filterValue: '0' },
    ],
  ] as const)(
    '把匯出者、篩選條件與筆數記進 attendance_audit（%s）',
    async (_, query, changes) => {
      const { total } = await service.annualLeaveNotices(actor, query, false);

      await service.exportAnnualLeaveNotices(actor, query);

      expect(await db.select().from(schema.attendanceAudit)).toEqual([
        expect.objectContaining({
          organizationId: 'org',
          actorId: 'owner',
          action: 'annualLeaveNotice.export',
          resourceId: 'org',
          changes: { ...changes, rowCount: total },
        }),
      ]);
    },
  );

  it('符合的特休年度超過上限時拒絕匯出，也不寫 attendance_audit', async () => {
    const employees = Math.ceil(
      (ATTENDANCE_ANNUAL_LEAVE_NOTICE_EXPORT_MAX_ROWS + 1) / 20,
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('big', 'Big', 'big', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang)
         select 'big' || n, 'Big ' || n, 'Big', 'big' || n || '@example.com', 'zh-TW'
         from generate_series(1, ${employees}) as n;
       insert into attendance_employee (id, organization_id, user_id, hired_at)
         select 'big' || n, 'big', 'big' || n, '2000-01-01T00:00:00+08:00'
         from generate_series(1, ${employees}) as n;
       insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent, requires_balance) values
         ('big', 'big', '特休', 'annual', null, null);`,
    );
    const big = { ...actor, organizationId: 'big' };

    await expect(
      service.exportAnnualLeaveNotices(big, {}),
    ).rejects.toMatchObject({
      response: { code: 'attendanceAnnualLeaveNoticeExportTooLarge' },
    });
    expect(
      await db
        .select()
        .from(schema.attendanceAudit)
        .where(eq(schema.attendanceAudit.organizationId, 'big')),
    ).toEqual([]);
  });
});
