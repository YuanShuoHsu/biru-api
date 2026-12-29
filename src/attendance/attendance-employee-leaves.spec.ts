import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

describe('AttendanceLeavesService.employeeLeaves', () => {
  let client: PGlite;
  let service: AttendanceLeavesService;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00+08:00'));
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceLeavesService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW'),
         ('cat', 'Cat', 'Cat', 'cat@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, hired_at, terminated_at) values
         ('emp-amy', 'org', 'amy', '2025-01-01T00:00:00+08:00', null),
         ('emp-ben', 'org', 'ben', '2026-05-01T00:00:00+08:00', null),
         ('emp-cat', 'org', 'cat', '2025-01-01T00:00:00+08:00', '2026-02-01T00:00:00+08:00');
       insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent, requires_balance) values
         ('annual', 'org', '特休', 'annual', null, null),
         ('personal', 'org', '事假', 'personal', null, null),
         ('marriage', 'org', '婚假', 'marriage', null, null),
         ('birthday', 'org', 'Birthday', 'custom', 100, true);
       insert into attendance_leave_balance (id, organization_id, employee_id, leave_type_id, year, granted_minutes, used_minutes) values
         ('amy-2025', 'org', 'emp-amy', 'birthday', 2025, 480, 0),
         ('amy-2026', 'org', 'emp-amy', 'birthday', 2026, 480, 120);
       insert into attendance_leave_case (id, organization_id, employee_id, leave_type_id, reference, event_date, starts_at, ends_at, granted_minutes, paid_percent, reason, created_by) values
         ('wedding', 'org', 'emp-ben', 'marriage', 'w', '2026-05-20T00:00:00+08:00', '2026-05-20T00:00:00+08:00', '2026-08-20T00:00:00+08:00', 3840, 100, 'x', 'amy'),
         ('expired', 'org', 'emp-ben', 'marriage', 'e', '2026-05-02T00:00:00+08:00', '2026-05-02T00:00:00+08:00', '2026-05-31T00:00:00+08:00', 3840, 100, 'x', 'amy');`,
    );
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await client.close();
  });

  it('每位在職員工一列，只列今年的自訂假別和還沒過期的事件假', async () => {
    await expect(service.employeeLeaves(actor, {})).resolves.toEqual({
      data: [
        expect.objectContaining({
          annualEndsAt: new Date('2027-01-01T00:00:00+08:00'),
          annualRemainingMinutes: 7 * 480,
          customBalances: [
            {
              id: 'amy-2026',
              leaveTypeName: 'Birthday',
              leaveTypeStatutoryKind: 'custom',
              remainingMinutes: 360,
            },
          ],
          employeeName: 'Amy',
          id: 'emp-amy',
          leaveCases: [],
          sickRemainingMinutes: null,
        }),
        expect.objectContaining({
          annualEndsAt: null,
          annualRemainingMinutes: null,
          customBalances: [],
          id: 'emp-ben',
          leaveCases: [
            {
              calendarLeave: false,
              endsAt: new Date('2026-08-20T00:00:00+08:00'),
              id: 'wedding',
              leaveTypeName: '婚假',
              leaveTypeStatutoryKind: 'marriage',
              remainingMinutes: 3840,
            },
          ],
        }),
      ],
      total: 2,
    });
  });

  it('依特休剩餘時數排序，沒有特休的排最後', async () => {
    const { data } = await service.employeeLeaves(actor, {
      sortBy: 'annualRemainingMinutes',
      sortDirection: 'desc',
    });

    expect(data.map(({ id }) => id)).toEqual(['emp-amy', 'emp-ben']);
  });
});
