import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { AttendanceActor } from '../attendance/attendance-actor.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  PAYROLL_STATEMENT_EXPORT_MAX_ROWS,
  PayrollService,
} from './payroll.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const snapshot = (gross: number, deduction: number) =>
  JSON.stringify({
    grossCents: String(gross),
    deductionCents: String(deduction),
    netCents: String(gross - deduction),
  });

describe('PayrollService.exportStatements', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PayrollService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PayrollService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
    );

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
       insert into payroll_statement (id, organization_id, employee_id, employee_name, month, status, snapshot, reason, idempotency_key, created_by, paid_on) values
         ('amy-01', 'org', 'emp-amy', 'Amy', '2026-01', 'published', '${snapshot(3000050, 500025)}', 'initial', 'amy-01', 'owner', '2026-02-05'),
         ('amy-02', 'org', 'emp-amy', 'Amy', '2026-02', 'draft', '${snapshot(3000000, 500000)}', 'initial', 'amy-02', 'owner', null),
         ('a-ben-01', 'org', 'emp-ben', 'Ben', '2026-01', 'reviewed', '${snapshot(2800000, 400000)}', 'initial', 'ben-01', 'owner', null),
         ('other-01', 'other', 'emp-other', 'Amy', '2026-01', 'draft', '${snapshot(1, 0)}', 'initial', 'other-01', 'owner', null);`,
    );
  }, 60_000);

  afterEach(async () => {
    await db.delete(schema.attendanceAudit);
  });

  afterAll(async () => {
    await client.close();
  });

  it('輸出店內所有符合的薪資單，不受列表分頁限制，順序與列表相同', async () => {
    const rows = await service.exportStatements(actor, {});
    const { data } = await service.list(actor, false, {});

    expect(rows).toEqual([
      {
        employeeName: 'Amy',
        employeeEmail: 'amy@example.com',
        month: '2026-02',
        paidOn: null,
        status: 'draft',
        grossCents: '3000000',
        deductionCents: '500000',
        netCents: '2500000',
      },
      expect.objectContaining({ employeeName: 'Amy', month: '2026-01' }),
      expect.objectContaining({ employeeName: 'Ben', month: '2026-01' }),
    ]);
    expect(
      rows.map(({ month, employeeName }) => [month, employeeName]),
    ).toEqual(data.map(({ month, employeeName }) => [month, employeeName]));
  });

  it('依員工排序時，同一位員工的月份由新到舊', async () => {
    const { data } = await service.list(actor, false, {
      sortBy: 'employeeName',
      sortDirection: 'asc',
    });

    expect(data.map(({ id }) => id)).toEqual(['amy-02', 'amy-01', 'a-ben-01']);
  });

  it('套用與列表相同的狀態篩選', async () => {
    const query = {
      filterField: 'status',
      filterOperator: 'is',
      filterValue: 'published',
    } as const;

    const rows = await service.exportStatements(actor, query);
    const { data } = await service.list(actor, false, query);

    expect(
      rows.map(({ employeeName, month }) => [employeeName, month]),
    ).toEqual([['Amy', '2026-01']]);
    expect(data.map(({ id }) => id)).toEqual(['amy-01']);
  });

  it.each([
    [
      '快速搜尋一律遮蔽',
      { quickFilterValue: 'amy', sortBy: 'month' },
      {
        quickFilterValue: { redacted: true },
        sortBy: 'month',
        rowCount: 2,
      },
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
        rowCount: 1,
      },
    ],
    [
      '篩選其他欄位時照原樣記下',
      { filterField: 'status', filterOperator: 'is', filterValue: 'draft' },
      {
        filterField: 'status',
        filterOperator: 'is',
        filterValue: 'draft',
        rowCount: 1,
      },
    ],
  ] as const)(
    '把匯出者、篩選條件與筆數記進 attendance_audit（%s）',
    async (_, query, changes) => {
      await service.exportStatements(actor, query);

      expect(await db.select().from(schema.attendanceAudit)).toEqual([
        expect.objectContaining({
          organizationId: 'org',
          actorId: 'owner',
          action: 'payroll.statements.export',
          resourceId: 'org',
          changes,
        }),
      ]);
    },
  );

  it('符合的薪資單超過上限時拒絕匯出，也不寫 attendance_audit', async () => {
    const employees = Math.ceil(PAYROLL_STATEMENT_EXPORT_MAX_ROWS / 100) + 1;
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('big', 'Big', 'big', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang)
         select 'big' || n, 'Big ' || n, 'Big', 'big' || n || '@example.com', 'zh-TW'
         from generate_series(1, ${employees}) as n;
       insert into attendance_employee (id, organization_id, user_id, hired_at)
         select 'big' || n, 'big', 'big' || n, '2000-01-01T00:00:00+08:00'
         from generate_series(1, ${employees}) as n;
       insert into payroll_statement (id, organization_id, employee_id, employee_name, month, status, snapshot, reason, idempotency_key, created_by)
         select 'big' || n || '-' || m, 'big', 'big' || n, 'Big ' || n,
                to_char(date '2000-01-01' + make_interval(months => m), 'YYYY-MM'),
                'draft', '{}', 'initial', 'big' || n || '-' || m, 'owner'
         from generate_series(1, ${employees}) as n, generate_series(0, 99) as m;`,
    );
    const big = { ...actor, organizationId: 'big' };

    await expect(service.exportStatements(big, {})).rejects.toMatchObject({
      response: { code: 'payrollExportTooLarge' },
    });
    expect(
      await db
        .select()
        .from(schema.attendanceAudit)
        .where(eq(schema.attendanceAudit.organizationId, 'big')),
    ).toEqual([]);
  });
});
