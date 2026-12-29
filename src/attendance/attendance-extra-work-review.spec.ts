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

describe('AttendanceRequestsService.reviewExtraWork', () => {
  let client: PGlite;
  let service: AttendanceRequestsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(db as never, { migrationsFolder: './drizzle' });
    service = new AttendanceRequestsService(
      db,
      new AttendanceShiftsService(db, new EventEmitter2()),
      {} as AttendanceLeavesService,
      new EventEmitter2(),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `truncate attendance_audit, attendance_event, attendance_request, attendance_shift, attendance_employee, attendance_settings, member, organization, "user" cascade;
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');
       insert into member (id, organization_id, user_id, role, created_at) values
         ('m-owner', 'org', 'owner', 'owner', now()),
         ('m-amy', 'org', 'amy', 'member', now());
       insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips, overtime_agreed_from) values
         ('org', 0, 0, 100, '{}', '2026-01-01');
       insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at) values
         ('emp', 'org', 'amy', '1990-01-01', '2026-01-01T00:00:00+08:00');
       insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind, breaks) values
         ('shift', 'org', 'emp', '${at('09:00')}', '${at('18:00')}', 'workday',
          '[{"startsAt":"${at('13:00')}","endsAt":"${at('14:00')}"}]');`,
    );
  });

  const punch = (clockIn: string, clockOut: string) =>
    client.exec(
      `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key) values
         ('in', 'org', 'emp', 'shift', 'clockIn', '${at(clockIn)}', 0, 0, 0, '203.0.113.1', 'in'),
         ('out', 'org', 'emp', 'shift', 'clockOut', '${at(clockOut)}', 0, 0, 0, '203.0.113.1', 'out');`,
    );

  const addOvertime = (from: string, to: string, status = 'approved') =>
    client.query(
      `insert into attendance_request (id, organization_id, employee_id, shift_id, kind, status, starts_at, ends_at, reason)
       values (gen_random_uuid(), 'org', 'emp', 'shift', 'overtime', $1, $2, $3, '收店')`,
      [status, at(from), at(to)],
    );

  const approve = (from: string, to: string) =>
    service.reviewExtraWork(actor, 'shift', {
      endsAt: at(to),
      startsAt: at(from),
      status: 'approved',
    });

  type Range = [from: string, to: string];

  it.each<[string, Range, Range, Range]>([
    ['下班後', ['18:00', '19:00'], ['09:00', '19:30'], ['19:00', '19:30']],
    ['上班前', ['08:00', '09:00'], ['07:45', '18:00'], ['07:45', '08:00']],
  ])(
    '%s已核准的加班又多做一段時，多出來的時數可以核准',
    async (_, approved, punched, extra) => {
      await addOvertime(...approved);
      await punch(...punched);

      await expect(approve(...extra)).resolves.toMatchObject({
        kind: 'overtime',
        status: 'approved',
      });
    },
  );

  it('休息日已核准整班出勤又多做時，12 小時上限不重複計入班內時數', async () => {
    await client.exec(`update attendance_shift set day_kind = 'restDay'`);
    await addOvertime('09:00', '18:00');
    await punch('09:00', '19:00');

    await expect(approve('18:00', '19:00')).resolves.toMatchObject({
      status: 'approved',
    });
  });

  it('同一天還有另一班時，兩班合計超過 12 小時就拒絕', async () => {
    await client.exec(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind) values
         ('late', 'org', 'emp', '${at('19:30')}', '${at('23:00')}', 'workday');`,
    );
    await punch('09:00', '19:00');

    await expect(approve('18:00', '19:00')).rejects.toMatchObject({
      response: { code: 'dailyHoursExceeded' },
    });
  });

  it('接在不核准的時數後面仍不能核准', async () => {
    await addOvertime('18:00', '19:00', 'rejected');
    await punch('09:00', '19:30');

    await expect(approve('19:00', '19:30')).rejects.toMatchObject({
      response: { code: 'invalidInterval' },
    });
  });

  it('多出來的時數與班次、已核准的加班合計超過 12 小時時拒絕', async () => {
    await addOvertime('18:00', '21:30');
    await punch('09:00', '22:30');

    await expect(approve('21:30', '22:30')).rejects.toMatchObject({
      response: { code: 'dailyHoursExceeded' },
    });
  });
});
