import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceEmployeesController } from './attendance-employees.controller.js';
import {
  ATTENDANCE_EMPLOYEE_EXPORT_MAX_ROWS,
  AttendanceEmployeesService,
} from './attendance-employees.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const handler = (method: 'members' | 'exportMembers') =>
  Object.getOwnPropertyDescriptor(
    AttendanceEmployeesController.prototype,
    method,
  )?.value as object;

describe('AttendanceEmployeesService.exportMembers', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: AttendanceEmployeesService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceEmployeesService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW'),
         ('cara', 'Cara', 'Cara', 'cara@example.com', 'zh-TW'),
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW');
       insert into member (id, organization_id, user_id, role, created_at) values
         ('member-amy', 'org', 'amy', 'member', '2025-01-01T00:00:00Z'),
         ('member-ben', 'org', 'ben', 'member', '2024-03-01T00:00:00Z'),
         ('member-cara', 'org', 'cara', 'member', '2025-01-01T00:00:00Z'),
         ('member-owner', 'org', 'owner', 'owner', '2024-01-01T00:00:00Z'),
         ('member-other', 'other', 'amy', 'member', '2025-01-01T00:00:00Z');
       insert into attendance_employee (id, organization_id, user_id, job_title, hired_at, terminated_at) values
         ('emp-amy', 'org', 'amy', '咖啡師', '2025-01-01T00:00:00+08:00', null),
         ('emp-ben', 'org', 'ben', '店長', '2024-03-01T00:00:00+08:00', '2025-06-30T00:00:00+08:00'),
         ('emp-cara', 'org', 'cara', null, '2099-01-01T00:00:00+08:00', null),
         ('emp-other', 'other', 'amy', '咖啡師', '2025-01-01T00:00:00+08:00', null);`,
    );
  }, 60_000);

  afterEach(async () => {
    await db.delete(schema.attendanceAudit);
  });

  afterAll(async () => {
    await client.close();
  });

  it('與列表要求相同的權限', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler('exportMembers'))).toEqual(
      Reflect.getMetadata(ROLES_KEY, handler('members')),
    );
  });

  it('輸出店內所有成員（含未建立員工資料的成員），不受列表分頁限制，順序與列表相同', async () => {
    const rows = await service.exportMembers(actor, {});
    const { data } = await service.members(actor, { limit: 1 });

    expect(rows).toEqual([
      {
        id: 'member-amy',
        name: 'Amy',
        email: 'amy@example.com',
        jobTitle: '咖啡師',
        hiredAt: new Date('2024-12-31T16:00:00Z'),
        terminatedAt: null,
        employmentType: 'fullTime',
        status: 'active',
      },
      {
        id: 'member-ben',
        name: 'Ben',
        email: 'ben@example.com',
        jobTitle: '店長',
        hiredAt: new Date('2024-02-29T16:00:00Z'),
        terminatedAt: new Date('2025-06-29T16:00:00Z'),
        employmentType: 'fullTime',
        status: 'terminated',
      },
      expect.objectContaining({ id: 'member-cara', status: 'upcoming' }),
      {
        id: 'member-owner',
        name: 'Owner',
        email: 'owner@example.com',
        jobTitle: null,
        hiredAt: null,
        terminatedAt: null,
        employmentType: null,
        status: 'unconfigured',
      },
    ]);
    expect(data.map(({ name }) => name)).toEqual([rows[0].name]);
  });

  it('套用與列表相同的篩選與排序', async () => {
    const query = {
      filterField: 'status',
      filterOperator: 'isAnyOf',
      filterValue: 'unconfigured,upcoming',
      sortBy: 'name',
      sortDirection: 'desc',
    } as const;

    const rows = await service.exportMembers(actor, query);
    const { data } = await service.members(actor, query);

    expect(rows.map(({ id }) => id)).toEqual(['member-owner', 'member-cara']);
    expect(data.map(({ name }) => name)).toEqual(rows.map(({ name }) => name));
  });

  it.each([
    [
      '快速搜尋一律遮蔽',
      { quickFilterValue: 'amy', sortBy: 'hiredAt' },
      {
        quickFilterValue: { redacted: true },
        sortBy: 'hiredAt',
        rowCount: 1,
      },
    ],
    [
      '篩選字串欄位時遮蔽篩選值',
      {
        filterField: 'email',
        filterOperator: 'contains',
        filterValue: 'ben@',
      },
      {
        filterField: 'email',
        filterOperator: 'contains',
        filterValue: { redacted: true },
        rowCount: 1,
      },
    ],
    [
      '篩選其他欄位時照原樣記下',
      {
        filterField: 'status',
        filterOperator: 'is',
        filterValue: 'terminated',
      },
      {
        filterField: 'status',
        filterOperator: 'is',
        filterValue: 'terminated',
        rowCount: 1,
      },
    ],
  ] as const)(
    '把匯出者、篩選條件與筆數記進 attendance_audit（%s）',
    async (_, query, changes) => {
      await service.exportMembers(actor, query);

      expect(await db.select().from(schema.attendanceAudit)).toEqual([
        expect.objectContaining({
          organizationId: 'org',
          actorId: 'owner',
          action: 'employee.export',
          resourceId: 'org',
          changes,
        }),
      ]);
    },
  );

  it('符合的成員超過上限時拒絕匯出，也不寫 attendance_audit', async () => {
    await client.exec(
      `insert into "user" (id, name, first_name, email, lang)
         select 'bulk' || n, 'Bulk ' || n, 'Bulk', 'bulk' || n || '@example.com', 'zh-TW'
         from generate_series(1, ${ATTENDANCE_EMPLOYEE_EXPORT_MAX_ROWS}) as n;
       insert into member (id, organization_id, user_id, role, created_at)
         select 'member-bulk' || n, 'other', 'bulk' || n, 'member', now()
         from generate_series(1, ${ATTENDANCE_EMPLOYEE_EXPORT_MAX_ROWS}) as n;`,
    );
    const other = { ...actor, organizationId: 'other' };

    await expect(service.exportMembers(other, {})).rejects.toMatchObject({
      response: { code: 'attendanceEmployeeExportTooLarge' },
    });
    expect(
      await db
        .select()
        .from(schema.attendanceAudit)
        .where(eq(schema.attendanceAudit.organizationId, 'other')),
    ).toEqual([]);
  });
});
