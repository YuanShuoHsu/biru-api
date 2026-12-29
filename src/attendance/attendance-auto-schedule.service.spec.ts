import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  AttendanceAutoScheduleService,
  isAvailableAt,
  staffShortfalls,
} from './attendance-auto-schedule.service.js';
import { AttendanceAvailabilityService } from './attendance-availability.service.js';
import { AttendanceShiftDraftsService } from './attendance-shift-drafts.service.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';
import { AttendanceStaffingService } from './attendance-staffing.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const WEEK = '2026-03-09';
const week = {
  from: '2026-03-09T00:00:00+08:00',
  to: '2026-03-16T00:00:00+08:00',
};
const at = (date: string, time: string) => `${date}T${time}:00+08:00`;
const dayOf = (index: number) =>
  platformDateString(new Date(new Date(week.from).getTime() + index * DAY_MS));

const EMPLOYEES = ['amy', 'ben', 'cat'];

describe('isAvailableAt', () => {
  const hourOf = (value: string) =>
    (new Date(value).getTime() + 8 * 3600_000) / 3600_000;
  const availability = {
    weekly: [
      { weekday: 1, startTime: '09:30', endTime: '12:00' },
      { weekday: 2, startTime: '18:00', endTime: '24:00' },
    ],
    exceptions: [
      { date: '2026-03-16', startTime: null, endTime: null },
      { date: '2026-03-18', startTime: '10:00', endTime: '12:00' },
    ],
  };

  it.each([
    ['2026-03-09', '09:00', false],
    ['2026-03-09', '10:00', true],
    ['2026-03-09', '12:00', false],
    ['2026-03-10', '23:00', true],
    ['2026-03-16', '10:00', false],
    ['2026-03-18', '11:00', true],
  ])('%s %s 整個小時都有空才算：%s', (date, time, expected) => {
    expect(isAvailableAt(availability, hourOf(at(date, time)))).toBe(expected);
  });
});

describe('staffShortfalls', () => {
  it('沒有指定團隊的班先補團隊以外的需求，剩下的才補團隊', () => {
    const startsAt = new Date(at('2026-03-09', '09:00'));
    const hour = (startsAt.getTime() + 8 * 3600_000) / 3600_000;
    const demand = {
      startsAt,
      forecastOrders: null,
      forecastSource: 'default' as const,
      ordersPerStaff: 6,
      capacitySource: 'default' as const,
      requiredStaff: 4,
      scheduledStaff: 0,
      teams: [
        { teamId: 'bar', teamName: '吧台', staff: 2, scheduledStaff: 0 },
        { teamId: 'kitchen', teamName: '廚房', staff: 1, scheduledStaff: 0 },
      ],
    };

    expect(
      staffShortfalls([demand], {
        total: new Map([[hour, 3]]),
        byTeam: new Map([[`bar:${hour}`, 1]]),
      }),
    ).toEqual([
      { teamId: 'bar', hour, missing: 0 },
      { teamId: 'kitchen', hour, missing: 1 },
      { teamId: null, hour, missing: 0 },
    ]);
  });
});

describe('AttendanceAutoScheduleService', () => {
  let client: PGlite;
  let service: AttendanceAutoScheduleService;
  let drafts: AttendanceShiftDraftsService;

  const rows = async <T>(query: string) => (await client.query<T>(query)).rows;
  const everyDay = (employee: string, startTime = '00:00', endTime = '24:00') =>
    client.exec(
      Array.from(
        { length: 7 },
        (_, weekday) =>
          `insert into attendance_availability (id, organization_id, employee_id, weekday, start_time, end_time)
           values ('${employee}-${weekday}', 'org', 'emp-${employee}', ${weekday}, '${startTime}', '${endTime}');`,
      ).join('\n'),
    );
  const schedule = (dryRun?: boolean) =>
    service.generate(actor, { week: WEEK, dryRun });
  const datesOf = (
    created: { employeeName: string; startsAt: Date }[],
    name: string,
  ) =>
    created
      .filter(({ employeeName }) => employeeName === name)
      .map(({ startsAt }) => platformDateString(startsAt));

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(db as never, { migrationsFolder: './drizzle' });
    service = new AttendanceAutoScheduleService(
      db,
      new AttendanceStaffingService(db),
      new AttendanceAvailabilityService(db, new EventEmitter2()),
    );
    drafts = new AttendanceShiftDraftsService(
      db,
      new AttendanceShiftsService(db, new EventEmitter2()),
      { emit: vi.fn() } as unknown as EventEmitter2,
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('org', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 09:00-17:00');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW'),
         ('cat', 'Cat', 'Cat', 'cat@example.com', 'zh-TW');
       insert into team (id, name, organization_id, created_at) values ('bar', '吧台', 'org', now());
       insert into statutory_holiday (date, name) values ('2026-01-01', '開國紀念日');`,
    );
  }, 60_000);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(at('2026-03-02', '10:00')));
    await client.exec(
      `delete from attendance_request; delete from attendance_open_shift; delete from attendance_shift; delete from attendance_shift_draft;
       delete from attendance_audit; delete from payroll_statement; delete from attendance_availability;
       delete from attendance_availability_exception; delete from team_member; delete from attendance_employee;
       delete from statutory_holiday where date <> '2026-01-01';
       ${EMPLOYEES.map(
         (name) =>
           `insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at)
              values ('emp-${name}', 'org', '${name}', '1990-01-01', '2026-01-01T00:00:00+08:00');
            insert into team_member (id, team_id, user_id) values ('tm-${name}', 'bar', '${name}');`,
       ).join('\n')}`,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await client.close();
  });

  it('只排填了可上班時段的人，每人一週最多五天，兩人平均分配，排出來的草稿可以直接發布', async () => {
    await everyDay('amy');
    await everyDay('ben');

    const { created, shortStaffed, withoutAvailability } = await schedule();

    expect(created).toHaveLength(7);
    expect(shortStaffed).toEqual([]);
    expect(withoutAvailability).toEqual([
      { employeeId: 'emp-cat', employeeName: 'Cat' },
    ]);
    expect(
      [datesOf(created, 'Amy').length, datesOf(created, 'Ben').length].sort(
        (a, b) => a - b,
      ),
    ).toEqual([3, 4]);
    expect(created[0]).toEqual({
      id: expect.any(String),
      employeeId: expect.any(String),
      employeeName: expect.any(String),
      teamId: 'bar',
      teamName: '吧台',
      startsAt: new Date(at(WEEK, '09:00')),
      endsAt: new Date(at(WEEK, '17:00')),
    });
    expect(
      await drafts.publishDrafts(actor, {
        ids: created.map(({ id }) => id!),
        dryRun: true,
      }),
    ).toHaveLength(7);
  });

  it('dryRun 只回傳結果，不寫入草稿和異動紀錄', async () => {
    await everyDay('amy');

    const { created, shortStaffed } = await schedule(true);

    expect(created).toHaveLength(5);
    expect(created[0]).not.toHaveProperty('id');
    expect(shortStaffed).toHaveLength(2);
    expect(await rows('select id from attendance_shift_draft')).toEqual([]);
    expect(await rows('select id from attendance_audit')).toEqual([]);
  });

  it('補不滿的時段建立缺人草稿；重排時換掉舊的缺人草稿，已有員工的草稿不動', async () => {
    await everyDay('amy');
    const first = await schedule();
    expect(first.shortStaffed).toHaveLength(2);

    await everyDay('ben');
    const second = await schedule();

    expect(datesOf(second.created, 'Ben')).toEqual(
      first.shortStaffed.map(({ startsAt }) => platformDateString(startsAt)),
    );
    expect(second.shortStaffed).toEqual([]);
    const listed = await drafts.drafts(actor, week);
    expect(listed).toHaveLength(7);
    expect(listed.map(({ id }) => id)).toEqual(
      expect.arrayContaining(first.created.map(({ id }) => id)),
    );
    expect(
      await rows(
        `select action, count(*)::int as count from attendance_audit group by action order by action`,
      ),
    ).toEqual([
      { action: 'shiftDraft.create', count: 9 },
      { action: 'shiftDraft.delete', count: 2 },
    ]);
  });

  it('缺人草稿列在清單，可以改時段，指派員工後當一般班次發布', async () => {
    const { shortStaffed } = await schedule();
    const [{ id }] = shortStaffed;

    expect((await drafts.drafts(actor, week))[0]).toMatchObject({
      id,
      employeeId: null,
      employeeName: null,
      teamName: '吧台',
    });
    await drafts.updateDraft(actor, id!, {
      startsAt: at(WEEK, '10:00'),
      endsAt: at(WEEK, '17:00'),
    });
    expect((await drafts.drafts(actor, week))[0]).toMatchObject({
      id,
      employeeId: null,
      startsAt: new Date(at(WEEK, '10:00')),
    });

    await drafts.updateDraft(actor, id!, {
      employeeId: 'emp-amy',
      startsAt: at(WEEK, '09:00'),
      endsAt: at(WEEK, '17:00'),
      dayKind: 'workday',
    });
    expect(
      await drafts.publishDrafts(actor, { ids: [id!], dryRun: true }),
    ).toHaveLength(1);
  });

  it('缺人草稿發布後開放認領，重排時不再當成缺人', async () => {
    const { shortStaffed } = await schedule();
    expect(
      await drafts.publishDrafts(actor, { ids: [shortStaffed[0].id!] }),
    ).toEqual([]);
    expect(
      await rows(
        'select shift_id, team_id, status, starts_at from attendance_open_shift',
      ),
    ).toEqual([
      {
        shift_id: null,
        team_id: 'bar',
        status: 'open',
        starts_at: shortStaffed[0].startsAt,
      },
    ]);

    const again = await schedule(true);
    expect(again.shortStaffed.map(({ startsAt }) => startsAt)).toEqual(
      shortStaffed.slice(1).map(({ startsAt }) => startsAt),
    );
  });

  it('已排的班次和草稿算進人力，不重複排同一天', async () => {
    await everyDay('amy');
    await everyDay('ben');
    await client.exec(
      `insert into attendance_shift (id, organization_id, employee_id, team_id, starts_at, ends_at)
         values ('shift', 'org', 'emp-cat', 'bar', '${at(dayOf(0), '09:00')}', '${at(dayOf(0), '17:00')}');
       insert into attendance_shift_draft (id, organization_id, employee_id, starts_at, ends_at)
         values ('draft', 'org', 'emp-cat', '${at(dayOf(1), '09:00')}', '${at(dayOf(1), '17:00')}');`,
    );

    const { created } = await schedule();

    expect(created).toHaveLength(5);
    expect(created.map(({ startsAt }) => platformDateString(startsAt))).toEqual(
      [2, 3, 4, 5, 6].map(dayOf),
    );
  });

  it('避開請假（含待審）、國定假日、固定例假日與休息日、已發薪月份', async () => {
    await everyDay('amy');
    await client.exec(
      `insert into statutory_holiday (date, name) values ('${dayOf(0)}', '補假');
       update attendance_employee set regular_leave_weekday = 0, rest_day_weekday = 6 where id = 'emp-amy';
       insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason) values
         ('leave', 'org', 'emp-amy', 'leave', 'pending', '${at(dayOf(1), '00:00')}', '${at(dayOf(2), '00:00')}', '有事');`,
    );

    expect(datesOf((await schedule(true)).created, 'Amy')).toEqual(
      [2, 3, 4].map(dayOf),
    );

    await client.exec(
      `insert into payroll_statement (id, organization_id, employee_id, employee_name, month, status, idempotency_key, snapshot, reason, created_by, paid_on) values
         ('paid', 'org', 'emp-amy', 'Amy', '2026-03', 'published', 'key', '{}', '', 'owner', '2026-04-05')`,
    );
    expect((await schedule(true)).created).toEqual([]);
  });

  it('外籍學生每週不超過 20 小時，育嬰減少工時的員工每日少排一小時', async () => {
    await everyDay('amy');
    await client.exec(
      `update attendance_employee set legal_status = 'foreignStudent',
         work_permits = '[{"from":"2026-01-01","to":"2026-12-31"}]' where id = 'emp-amy'`,
    );
    const { created } = await schedule(true);
    expect(created.length).toBeGreaterThan(0);
    expect(created.length).toBeLessThanOrEqual(5);
    const hours = created.reduce(
      (total, { startsAt, endsAt }) =>
        total + (endsAt.getTime() - startsAt.getTime()) / 3600_000,
      0,
    );
    expect(hours).toBeLessThanOrEqual(22);

    await client.exec(
      `update attendance_employee set legal_status = 'national', work_permits = '[]',
         childcare_reduction_periods = '[{"from":"2026-03-01","to":"2026-03-31"}]' where id = 'emp-amy'`,
    );
    const reduced = (await schedule(true)).created;
    expect(reduced).toHaveLength(5);
    expect(
      reduced.every(
        ({ startsAt, endsAt }) =>
          endsAt.getTime() - startsAt.getTime() <= 7 * 3600_000,
      ),
    ).toBe(true);
  });

  it('只在可上班時段內排；當天的例外蓋過每週時段', async () => {
    await everyDay('amy', '09:00', '13:00');
    await client.exec(
      `insert into attendance_availability_exception (id, organization_id, employee_id, date, start_time, end_time) values
         ('off', 'org', 'emp-amy', '${dayOf(0)}', null, null),
         ('late', 'org', 'emp-amy', '${dayOf(1)}', '13:00', '17:00')`,
    );

    const { created, shortStaffed } = await schedule(true);

    expect(created[0]).toMatchObject({
      startsAt: new Date(at(dayOf(1), '13:00')),
      endsAt: new Date(at(dayOf(1), '17:00')),
    });
    expect(created[1]).toMatchObject({
      startsAt: new Date(at(dayOf(2), '09:00')),
      endsAt: new Date(at(dayOf(2), '13:00')),
    });
    expect(shortStaffed[0]).toMatchObject({
      startsAt: new Date(at(dayOf(0), '09:00')),
      endsAt: new Date(at(dayOf(0), '17:00')),
    });
  });

  it('已經過去的時段不排', async () => {
    await everyDay('amy');
    vi.setSystemTime(new Date(at(dayOf(4), '10:30')));

    const { created, shortStaffed } = await schedule(true);

    expect(shortStaffed).toEqual([]);
    expect(created.map(({ startsAt }) => startsAt)).toEqual([
      new Date(at(dayOf(4), '11:00')),
      new Date(at(dayOf(5), '09:00')),
      new Date(at(dayOf(6), '09:00')),
    ]);
  });
});
