import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const shiftOf = (employeeId: string, startsAt: string, endsAt: string) => ({
  employeeId,
  startsAt: `${startsAt}:00+08:00`,
  endsAt: `${endsAt}:00+08:00`,
  dayKind: 'workday' as const,
});

describe('AttendanceShiftsService.createShifts 整批排班失敗', () => {
  let client: PGlite;
  let service: AttendanceShiftsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceShiftsService(
      db as unknown as DrizzleDB,
      new EventEmitter2(),
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW');
       insert into statutory_holiday (date, name) values ('2026-01-01', '開國紀念日');
       insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at) values
         ('emp-amy', 'org', 'amy', '1990-01-01', '2026-01-01T00:00:00+08:00'),
         ('emp-ben', 'org', 'ben', '1990-01-01', '2026-01-01T00:00:00+08:00');
       insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind) values
         ('booked', 'org', 'emp-ben', '2026-03-11T09:00:00+08:00', '2026-03-11T13:00:00+08:00', 'workday');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const overlapping = shiftOf(
    'emp-ben',
    '2026-03-11T10:00',
    '2026-03-11T14:00',
  );

  it('說明是哪位員工的哪一天，並保留錯誤碼與狀態碼，整批都不寫入', async () => {
    await expect(
      service.createShifts(actor, [
        shiftOf('emp-amy', '2026-03-11T10:00', '2026-03-11T14:00'),
        overlapping,
      ]),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'overlappingShift',
        message: 'Ben 2026-03-11: overlappingShift',
      },
    });

    expect(
      (await client.query('select id from attendance_shift')).rows,
    ).toEqual([{ id: 'booked' }]);
  });

  it('跨班次的檢查說明是哪位員工的哪一天', async () => {
    await expect(
      service.createShifts(actor, [
        shiftOf('emp-ben', '2026-03-17T10:00', '2026-03-17T14:00'),
        shiftOf('emp-amy', '2026-03-17T14:00', '2026-03-17T22:00'),
        shiftOf('emp-amy', '2026-03-18T06:00', '2026-03-18T10:00'),
      ]),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: 'shiftRestTooShort',
        message: 'Amy 2026-03-17: shiftRestTooShort',
      },
    });
  });

  it('只排一班時維持原本的訊息', async () => {
    await expect(
      service.createShifts(actor, [overlapping]),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'overlappingShift', message: 'overlappingShift' },
    });
  });

  it('每週的檢查說明是哪位員工的哪一週', async () => {
    await expect(
      service.createShifts(
        actor,
        ['23', '24', '25', '26', '27', '28'].map((day) =>
          shiftOf('emp-amy', `2026-03-${day}T10:00`, `2026-03-${day}T14:00`),
        ),
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: 'weeklyRestRequired',
        message: 'Amy 2026-03-23–2026-03-29: weeklyRestRequired',
      },
    });
  });

  it('複製整週時說明是哪位員工的哪一天，整批都不寫入', async () => {
    await client.exec(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind) values
         ('early', 'org', 'emp-amy', '2026-03-11T06:00:00+08:00', '2026-03-11T10:00:00+08:00', 'workday'),
         ('late', 'org', 'emp-amy', '2026-03-17T14:00:00+08:00', '2026-03-17T22:00:00+08:00', 'workday')`,
    );

    await expect(
      service.copyWeek(actor, { from: '2026-03-09', weeks: 1 }),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: 'shiftRestTooShort',
        message: 'Amy 2026-03-18: shiftRestTooShort',
      },
    });

    expect(
      (await client.query('select id from attendance_shift order by id')).rows,
    ).toEqual([{ id: 'booked' }, { id: 'early' }, { id: 'late' }]);
  });
});
