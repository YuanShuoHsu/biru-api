import type { PGlite } from '@electric-sql/pglite';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceParentalController } from './attendance-parental.controller.js';
import {
  ATTENDANCE_PARENTAL_RETURN_EXPORT_MAX_ROWS,
  AttendanceParentalService,
} from './attendance-parental.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const handler = (method: 'returnRequests' | 'exportReturnRequests') =>
  Object.getOwnPropertyDescriptor(
    AttendanceParentalController.prototype,
    method,
  )?.value as object;

describe('AttendanceParentalService.exportParentalReturns', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: AttendanceParentalService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceParentalService(
      db as unknown as DrizzleDB,
      {} as EventEmitter2,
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
         ('emp-amy', 'org', 'amy', '2025-01-01T00:00:00+08:00'),
         ('emp-ben', 'org', 'ben', '2025-01-01T00:00:00+08:00'),
         ('emp-other', 'other', 'amy', '2025-01-01T00:00:00+08:00');
       insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent, requires_balance) values
         ('parental', 'org', '育嬰留停', 'custom', 0, false),
         ('other-parental', 'other', '育嬰留停', 'custom', 0, false);
       insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason, leave_minutes, leave_type_id) values
         ('amy-leave', 'org', 'emp-amy', 'leave', 'approved', '2026-01-01T00:00:00+08:00', '2026-07-01T00:00:00+08:00', '育嬰', 0, 'parental'),
         ('ben-leave', 'org', 'emp-ben', 'leave', 'approved', '2026-02-01T00:00:00+08:00', '2026-08-01T00:00:00+08:00', '育嬰', 0, 'parental'),
         ('other-leave', 'other', 'emp-other', 'leave', 'approved', '2026-01-01T00:00:00+08:00', '2026-07-01T00:00:00+08:00', '育嬰', 0, 'other-parental');
       insert into attendance_parental_return (id, organization_id, employee_id, request_id, original_starts_at, original_ends_at, returns_at, status, reason, review_reason, reviewed_at, created_at) values
         ('amy-early', 'org', 'emp-amy', 'amy-leave', '2026-01-01T00:00:00+08:00', '2026-07-01T00:00:00+08:00', '2026-04-01T00:00:00+08:00', 'rejected', '托育', '人力已補', '2026-03-02T00:00:00+08:00', '2026-03-01T00:00:00+08:00'),
         ('amy-later', 'org', 'emp-amy', 'amy-leave', '2026-01-01T00:00:00+08:00', '2026-07-01T00:00:00+08:00', '2026-05-01T00:00:00+08:00', 'pending', '托育', null, null, '2026-03-10T00:00:00+08:00'),
         ('ben-early', 'org', 'emp-ben', 'ben-leave', '2026-02-01T00:00:00+08:00', '2026-08-01T00:00:00+08:00', '2026-06-01T00:00:00+08:00', 'approved', '家人協助', '同意', '2026-03-06T00:00:00+08:00', '2026-03-05T00:00:00+08:00'),
         ('other-early', 'other', 'emp-other', 'other-leave', '2026-01-01T00:00:00+08:00', '2026-07-01T00:00:00+08:00', '2026-04-01T00:00:00+08:00', 'pending', '托育', null, null, '2026-03-20T00:00:00+08:00');`,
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
      Reflect.getMetadata(ROLES_KEY, handler('exportReturnRequests')),
    ).toEqual(Reflect.getMetadata(ROLES_KEY, handler('returnRequests')));
  });

  it('輸出店內所有提前復職申請，不受列表分頁限制，順序與列表相同', async () => {
    const rows = await service.exportParentalReturns(actor, {});
    const { data } = await service.parentalReturns(actor, { limit: 1 }, false);

    expect(rows).toEqual([
      expect.objectContaining({
        id: 'amy-later',
        employeeName: 'Amy',
        employeeEmail: 'amy@example.com',
        status: 'pending',
        reviewReason: null,
      }),
      expect.objectContaining({
        id: 'ben-early',
        employeeName: 'Ben',
        employeeEmail: 'ben@example.com',
        returnsAt: new Date('2026-05-31T16:00:00Z'),
        originalStartsAt: new Date('2026-01-31T16:00:00Z'),
        originalEndsAt: new Date('2026-07-31T16:00:00Z'),
        status: 'approved',
        reason: '家人協助',
        reviewReason: '同意',
      }),
      expect.objectContaining({ id: 'amy-early' }),
    ]);
    expect(data).toEqual([rows[0]]);
  });

  it('套用與列表相同的篩選與排序', async () => {
    const query = {
      filterField: 'employeeName',
      filterOperator: 'equals',
      filterValue: 'Amy',
      sortBy: 'returnsAt',
      sortDirection: 'asc',
    } as const;

    const rows = await service.exportParentalReturns(actor, query);
    const { data } = await service.parentalReturns(actor, query, false);

    expect(rows.map(({ id }) => id)).toEqual(['amy-early', 'amy-later']);
    expect(data).toEqual(rows);
  });

  it.each([
    [
      '快速搜尋一律遮蔽',
      { quickFilterValue: 'amy', sortBy: 'returnsAt' },
      {
        quickFilterValue: { redacted: true },
        sortBy: 'returnsAt',
        rowCount: 2,
      },
    ],
    [
      '篩選字串欄位時遮蔽篩選值',
      {
        filterField: 'reason',
        filterOperator: 'contains',
        filterValue: '家人',
      },
      {
        filterField: 'reason',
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
        filterValue: 'pending',
      },
      {
        filterField: 'status',
        filterOperator: 'is',
        filterValue: 'pending',
        rowCount: 1,
      },
    ],
  ] as const)(
    '把匯出者、篩選條件與筆數記進 attendance_audit（%s）',
    async (_, query, changes) => {
      await service.exportParentalReturns(actor, query);

      expect(await db.select().from(schema.attendanceAudit)).toEqual([
        expect.objectContaining({
          organizationId: 'org',
          actorId: 'owner',
          action: 'parentalReturn.export',
          resourceId: 'org',
          changes,
        }),
      ]);
    },
  );

  it('符合的申請超過上限時拒絕匯出，也不寫 attendance_audit', async () => {
    await client.exec(
      `insert into attendance_parental_return (id, organization_id, employee_id, request_id, original_starts_at, original_ends_at, returns_at, status, reason)
         select 'bulk' || n, 'other', 'emp-other', 'other-leave', '2026-01-01T00:00:00+08:00', '2026-07-01T00:00:00+08:00', '2026-04-01T00:00:00+08:00', 'withdrawn', '托育'
         from generate_series(1, ${ATTENDANCE_PARENTAL_RETURN_EXPORT_MAX_ROWS}) as n;`,
    );
    const other = { ...actor, organizationId: 'other' };

    await expect(
      service.exportParentalReturns(other, {}),
    ).rejects.toMatchObject({
      response: { code: 'attendanceParentalReturnExportTooLarge' },
    });
    expect(
      await db
        .select()
        .from(schema.attendanceAudit)
        .where(eq(schema.attendanceAudit.organizationId, 'other')),
    ).toEqual([]);
  });
});
