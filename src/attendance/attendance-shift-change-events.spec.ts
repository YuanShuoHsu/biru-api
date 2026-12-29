import type { PGlite } from '@electric-sql/pglite';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  ATTENDANCE_SHIFT_RESCHEDULED_EVENT,
  ATTENDANCE_SHIFTS_CANCELLED_EVENT,
  ATTENDANCE_SHIFTS_PUBLISHED_EVENT,
} from './attendance-notification.events.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const at = (time: string) => new Date(`2026-${time}:00+08:00`);

const period = (employeeId: string, start: string, end: string) => ({
  employeeId,
  startsAt: at(start),
  endsAt: at(end),
});

describe('AttendanceShiftsService 班表異動通知', () => {
  let client: PGlite;
  let service: AttendanceShiftsService;
  const emit = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceShiftsService(
      db as unknown as DrizzleDB,
      {
        emit,
      } as unknown as EventEmitter2,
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
         ('emp-ben', 'org', 'ben', '1990-01-01', '2026-01-01T00:00:00+08:00');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('03-09T12:00'));
    emit.mockReset();
    await client.exec(
      `truncate attendance_audit, attendance_shift cascade;
       insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind) values
         ('past', 'org', 'emp-amy', '2026-03-05T09:00:00+08:00', '2026-03-05T13:00:00+08:00', 'workday'),
         ('a', 'org', 'emp-amy', '2026-03-10T09:00:00+08:00', '2026-03-10T13:00:00+08:00', 'workday'),
         ('b', 'org', 'emp-amy', '2026-03-11T09:00:00+08:00', '2026-03-11T13:00:00+08:00', 'workday');`,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const dto = (start: string, end: string, employeeId = 'emp-amy') => ({
    employeeId,
    startsAt: at(start).toISOString(),
    endsAt: at(end).toISOString(),
    dayKind: 'workday' as const,
  });

  it('直接新增班次後通知，已結束的補登與試算不通知', async () => {
    await service.createShifts(
      actor,
      [dto('03-12T09:00', '03-12T13:00')],
      true,
    );
    expect(emit).not.toHaveBeenCalled();

    await service.createShifts(actor, [
      dto('03-04T09:00', '03-04T13:00'),
      dto('03-12T09:00', '03-12T13:00'),
    ]);

    expect(emit).toHaveBeenCalledExactlyOnceWith(
      ATTENDANCE_SHIFTS_PUBLISHED_EVENT,
      {
        organizationId: 'org',
        publisherUserId: 'owner',
        shifts: [{ employeeId: 'emp-amy', startsAt: at('03-12T09:00') }],
      },
    );
  });

  it('複製週排班合併成一次通知，回應不多出欄位', async () => {
    const result = await service.copyWeek(actor, {
      from: '2026-03-09',
      weeks: 1,
    });

    expect(Object.keys(result)).toEqual(['created', 'skipped']);
    expect(emit).toHaveBeenCalledExactlyOnceWith(
      ATTENDANCE_SHIFTS_PUBLISHED_EVENT,
      expect.objectContaining({
        shifts: [
          { employeeId: 'emp-amy', startsAt: at('03-17T09:00') },
          { employeeId: 'emp-amy', startsAt: at('03-18T09:00') },
        ],
      }),
    );
  });

  it('改時間時附上原本的時段，時間沒變就不通知', async () => {
    await service.updateShift(actor, 'a', dto('03-10T09:00', '03-10T13:00'));
    await service.updateShift(actor, 'a', {
      ...dto('03-10T10:00', '03-10T14:00'),
      dryRun: true,
    });
    expect(emit).not.toHaveBeenCalled();

    await service.updateShift(actor, 'a', dto('03-10T10:00', '03-10T14:00'));

    expect(emit).toHaveBeenCalledExactlyOnceWith(
      ATTENDANCE_SHIFT_RESCHEDULED_EVENT,
      {
        organizationId: 'org',
        rescheduledByUserId: 'owner',
        ...period('emp-amy', '03-10T10:00', '03-10T14:00'),
        previous: { startsAt: at('03-10T09:00'), endsAt: at('03-10T13:00') },
      },
    );
  });

  it('改排別人時通知原本的人已取消、接手的人有新班', async () => {
    await service.updateShift(
      actor,
      'a',
      dto('03-10T09:00', '03-10T13:00', 'emp-ben'),
    );

    expect(emit.mock.calls).toEqual([
      [
        ATTENDANCE_SHIFTS_CANCELLED_EVENT,
        expect.objectContaining({
          shifts: [period('emp-amy', '03-10T09:00', '03-10T13:00')],
        }),
      ],
      [
        ATTENDANCE_SHIFTS_PUBLISHED_EVENT,
        expect.objectContaining({
          shifts: [{ employeeId: 'emp-ben', startsAt: at('03-10T09:00') }],
        }),
      ],
    ]);
  });

  it('批次取消合併成一次通知，不含已結束的班', async () => {
    vi.setSystemTime(at('03-10T14:00'));
    await client.exec(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind) values
         ('c', 'org', 'emp-amy', '2026-03-12T09:00:00+08:00', '2026-03-12T13:00:00+08:00', 'workday')`,
    );

    await service.cancelShifts(actor, ['b', 'c']);

    expect(emit).toHaveBeenCalledExactlyOnceWith(
      ATTENDANCE_SHIFTS_CANCELLED_EVENT,
      {
        organizationId: 'org',
        cancelledByUserId: 'owner',
        shifts: [
          period('emp-amy', '03-11T09:00', '03-11T13:00'),
          period('emp-amy', '03-12T09:00', '03-12T13:00'),
        ],
      },
    );

    emit.mockReset();
    await service.cancelShift(actor, 'past', { reason: '補登錯誤' });
    await service.cancelShift(actor, 'b', {});
    expect(emit).not.toHaveBeenCalled();
  });

  it('復原取消的班後通知', async () => {
    await service.cancelShift(actor, 'a', {});
    emit.mockReset();

    await service.restoreShift(actor, 'a');
    await service.restoreShift(actor, 'a');

    expect(emit).toHaveBeenCalledExactlyOnceWith(
      ATTENDANCE_SHIFTS_PUBLISHED_EVENT,
      expect.objectContaining({
        shifts: [{ employeeId: 'emp-amy', startsAt: at('03-10T09:00') }],
      }),
    );
  });
});
