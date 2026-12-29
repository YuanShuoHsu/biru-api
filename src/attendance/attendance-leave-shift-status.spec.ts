import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import type { AttendanceLeavesService } from './attendance-leaves.service.js';
import { AttendanceRequestsService } from './attendance-requests.service.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const at = (time: string) => `2026-01-05T${time}:00+08:00`;

describe('請假當天的班次狀態', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: AttendanceShiftsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceShiftsService(
      db as unknown as DrizzleDB,
      new EventEmitter2(),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `truncate attendance_event, attendance_request, attendance_shift, attendance_employee, organization, "user" cascade;
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp', 'org', 'amy', '2026-01-01T00:00:00+08:00');
       insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind, breaks) values
         ('shift', 'org', 'emp', '${at('09:00')}', '${at('18:00')}', 'workday',
          '[{"startsAt":"${at('13:00')}","endsAt":"${at('14:00')}"}]');`,
    );
  });

  const addLeave = (from: string, to: string, status = 'approved') =>
    client.query(
      `insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason)
       values (gen_random_uuid(), 'org', 'emp', 'leave', $1, $2, $3, '看診')`,
      [status, at(from), at(to)],
    );

  const punch = (clockIn: string, clockOut: string) =>
    client.exec(
      `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key) values
         ('in', 'org', 'emp', 'shift', 'clockIn', '${at(clockIn)}', 0, 0, 0, '203.0.113.1', 'in'),
         ('out', 'org', 'emp', 'shift', 'clockOut', '${at(clockOut)}', 0, 0, 0, '203.0.113.1', 'out');`,
    );

  const status = async () => {
    const { data } = await service.shifts(actor, {}, false);
    const [{ absent, early, late }] = data;
    return { absent, early, late };
  };

  it.each([
    ['沒請假，晚到早走', null, ['10:00', '17:00'], { late: true, early: true }],
    [
      '上午請假，下午準時到',
      ['09:00', '13:00'],
      ['14:00', '18:00'],
      { late: false, early: false },
    ],
    [
      '上午請假，下午仍晚到',
      ['09:00', '13:00'],
      ['14:30', '18:00'],
      { late: true, early: false },
    ],
    [
      '下午請假，上午做完才走',
      ['14:00', '18:00'],
      ['09:00', '13:00'],
      { late: false, early: false },
    ],
    [
      '下午請假，上午仍早退',
      ['14:00', '18:00'],
      ['09:00', '12:00'],
      { late: false, early: true },
    ],
  ] as const)('%s', async (_, leave, [clockIn, clockOut], expected) => {
    if (leave) await addLeave(leave[0], leave[1]);
    await punch(clockIn, clockOut);

    expect(await status()).toEqual({ absent: false, ...expected });
  });

  it('撤假待審時假仍有效：班次不算缺勤，行事曆也還看得到', async () => {
    expect(await status()).toMatchObject({ absent: true });

    await addLeave('09:00', '18:00', 'cancellationPending');

    expect(await status()).toMatchObject({ absent: false });
    expect(
      await new AttendanceRequestsService(
        db as unknown as DrizzleDB,
        service,
        {} as AttendanceLeavesService,
        {} as EventEmitter2,
      ).calendarLeaves(actor, { from: at('00:00'), to: at('23:00') }),
    ).toEqual([expect.objectContaining({ status: 'cancellationPending' })]);
  });
});
