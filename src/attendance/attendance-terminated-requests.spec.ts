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
  userId: 'amy',
  role: 'member',
};

const at = (time: string) => `2026-01-05T${time}:00+08:00`;

describe('離職員工的申請', () => {
  let client: PGlite;
  let service: AttendanceRequestsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceRequestsService(
      db as unknown as DrizzleDB,
      new AttendanceShiftsService(
        db as unknown as DrizzleDB,
        new EventEmitter2(),
      ),
      {} as AttendanceLeavesService,
      new EventEmitter2(),
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at, terminated_at) values
         ('emp', 'org', 'amy', '1990-01-01', '2026-01-01T00:00:00+08:00', '2026-01-06T00:00:00+08:00');
       insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind) values
         ('shift', 'org', 'emp', '${at('09:00')}', '${at('13:00')}', 'workday');`,
    );
  }, 60_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-07T00:00:00+08:00'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await client.close();
  });

  it('可以替最後一班補打卡', async () => {
    await expect(
      service.createRequest(actor, {
        correctedEvents: [
          { action: 'clockIn', occurredAt: at('09:00') },
          { action: 'clockOut', occurredAt: at('13:00') },
        ],
        endsAt: at('13:00'),
        kind: 'correction',
        reason: '忘記打下班卡',
        shiftId: 'shift',
        startsAt: at('09:00'),
      }),
    ).resolves.toMatchObject({ kind: 'correction', status: 'pending' });
  });

  it.each(['leave', 'overtime'] as const)('不能申請 %s', async (kind) => {
    await expect(
      service.createRequest(actor, {
        endsAt: at('14:00'),
        kind,
        reason: '補申請',
        shiftId: 'shift',
        startsAt: at('13:00'),
      }),
    ).rejects.toMatchObject({ response: { code: 'employeeNotEnabled' } });
  });
});
