import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeavesController } from './attendance-leaves.controller.js';
import {
  ATTENDANCE_HOLIDAY_SUBSTITUTE_EXPORT_MAX_ROWS,
  AttendanceLeavesService,
} from './attendance-leaves.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const handler = (method: 'holidaySubstitutes' | 'exportHolidaySubstitutes') =>
  Object.getOwnPropertyDescriptor(AttendanceLeavesController.prototype, method)
    ?.value as object;

describe('AttendanceLeavesService.exportHolidaySubstitutes', () => {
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
       insert into attendance_employee (id, organization_id, user_id, hired_at, regular_leave_weekday, rest_day_weekday) values
         ('emp-amy', 'org', 'amy', '2025-01-01T00:00:00+08:00', 0, 6),
         ('emp-ben', 'org', 'ben', '2025-01-01T00:00:00+08:00', 0, 6),
         ('emp-other', 'other', 'amy', '2025-01-01T00:00:00+08:00', 0, 6);
       insert into statutory_holiday (date, name) values
         ('2026-01-01', '開國紀念日'),
         ('2026-02-28', '和平紀念日'),
         ('2026-10-10', '國慶日');
       insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind) values
         ('amy-jan', 'org', 'emp-amy', '2026-01-05T09:00:00+08:00', '2026-01-05T17:00:00+08:00', 'workday'),
         ('amy-mar', 'org', 'emp-amy', '2026-03-02T09:00:00+08:00', '2026-03-02T17:00:00+08:00', 'workday');
       insert into attendance_holiday_substitute (id, organization_id, employee_id, holiday_date, shift_id, created_by) values
         ('amy-new-year', 'org', 'emp-amy', '2026-01-01', 'amy-jan', 'owner'),
         ('amy-peace', 'org', 'emp-amy', '2026-02-28', 'amy-mar', 'owner');`,
    );
  }, 60_000);

  afterEach(async () => {
    await db.delete(schema.attendanceAudit);
  });

  afterAll(async () => {
    await client.close();
  });

  it('與列表要求相同的權限', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, handler('exportHolidaySubstitutes')),
    ).toEqual(Reflect.getMetadata(ROLES_KEY, handler('holidaySubstitutes')));
  });

  it('輸出店內所有應補假，不受列表分頁限制，順序與列表相同', async () => {
    const rows = await service.exportHolidaySubstitutes(actor, { year: 2026 });
    const { data } = await service.holidaySubstitutes(actor, {
      year: 2026,
      limit: 1,
    });

    expect(rows).toEqual([
      expect.objectContaining({
        id: 'emp-amy:2026-01-01',
        employeeName: 'Amy',
        employeeEmail: 'amy@example.com',
        holidayDate: '2026-01-01',
        holidayName: '開國紀念日',
        owed: false,
        substituteId: 'amy-new-year',
        substituteStartsAt: new Date('2026-01-05T01:00:00Z'),
      }),
      expect.objectContaining({
        id: 'emp-amy:2026-02-28',
        owed: true,
        substituteId: 'amy-peace',
      }),
      expect.objectContaining({
        id: 'emp-ben:2026-02-28',
        owed: true,
        substituteId: null,
        substituteStartsAt: null,
      }),
      expect.objectContaining({ id: 'emp-amy:2026-10-10' }),
      expect.objectContaining({ id: 'emp-ben:2026-10-10' }),
    ]);
    expect(data).toEqual([rows[0]]);
  });

  it('套用與列表相同的篩選與排序', async () => {
    const query = {
      year: 2026,
      filterField: 'holidayName',
      filterOperator: 'equals',
      filterValue: '和平紀念日',
      sortBy: 'employeeName',
      sortDirection: 'desc',
    } as const;

    const rows = await service.exportHolidaySubstitutes(actor, query);
    const { data } = await service.holidaySubstitutes(actor, query);

    expect(rows.map(({ id }) => id)).toEqual([
      'emp-ben:2026-02-28',
      'emp-amy:2026-02-28',
    ]);
    expect(data).toEqual(rows);
  });

  it.each([
    [
      '快速搜尋一律遮蔽',
      { year: 2026, quickFilterValue: 'amy', sortBy: 'holidayDate' },
      {
        year: 2026,
        quickFilterValue: { redacted: true },
        sortBy: 'holidayDate',
        rowCount: 3,
      },
    ],
    [
      '篩選員工欄位時遮蔽篩選值',
      {
        year: 2026,
        filterField: 'employeeEmail',
        filterOperator: 'equals',
        filterValue: 'ben@example.com',
      },
      {
        year: 2026,
        filterField: 'employeeEmail',
        filterOperator: 'equals',
        filterValue: { redacted: true },
        rowCount: 2,
      },
    ],
    [
      '篩選其他欄位時照原樣記下',
      {
        year: 2026,
        filterField: 'substituteStartsAt',
        filterOperator: 'after',
        filterValue: '2026-02-01',
      },
      {
        year: 2026,
        filterField: 'substituteStartsAt',
        filterOperator: 'after',
        filterValue: '2026-02-01',
        rowCount: 1,
      },
    ],
  ] as const)(
    '把匯出者、篩選條件與筆數記進 attendance_audit（%s）',
    async (_, query, changes) => {
      await service.exportHolidaySubstitutes(actor, query);

      expect(await db.select().from(schema.attendanceAudit)).toEqual([
        expect.objectContaining({
          organizationId: 'org',
          actorId: 'owner',
          action: 'holidaySubstitute.export',
          resourceId: 'org',
          changes,
        }),
      ]);
    },
  );

  it('符合的應補假超過上限時拒絕匯出，也不寫 attendance_audit', async () => {
    const weekendHolidays = 104;
    const employees = Math.ceil(
      (ATTENDANCE_HOLIDAY_SUBSTITUTE_EXPORT_MAX_ROWS + 1) / weekendHolidays,
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('big', 'Big', 'big', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang)
         select 'big' || n, 'Big', 'Big', 'big' || n || '@example.com', 'zh-TW'
         from generate_series(1, ${employees}) as n;
       insert into attendance_employee (id, organization_id, user_id, hired_at, regular_leave_weekday, rest_day_weekday)
         select 'big' || n, 'big', 'big' || n, '2025-01-01T00:00:00+08:00', 0, 6
         from generate_series(1, ${employees}) as n;
       insert into statutory_holiday (date, name)
         select to_char(day, 'YYYY-MM-DD'), '假日'
         from generate_series('2027-01-01'::date, '2027-12-31'::date, interval '1 day') as day
         where extract(dow from day) in (0, 6);`,
    );
    const big = { ...actor, organizationId: 'big' };

    await expect(
      service.exportHolidaySubstitutes(big, { year: 2027 }),
    ).rejects.toMatchObject({
      response: { code: 'attendanceHolidaySubstituteExportTooLarge' },
    });
    expect(
      await db
        .select()
        .from(schema.attendanceAudit)
        .where(eq(schema.attendanceAudit.organizationId, 'big')),
    ).toEqual([]);
  });
});
