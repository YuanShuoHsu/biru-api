import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { DAY_MS } from '../common/constants/timezone.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceShiftsController } from './attendance-shifts.controller.js';
import { AttendanceStaffingService } from './attendance-staffing.service.js';

const actorOf = (organizationId: string): AttendanceActor => ({
  organizationId,
  userId: 'owner',
  role: 'owner',
});

const MONDAY_NINE = new Date('2026-12-21T09:00:00+08:00').getTime();
const MINUTE_MS = 60 * 1000;

describe('AttendanceShiftsController.staffingForecast', () => {
  it('要有班表讀取權限', () => {
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        Object.getOwnPropertyDescriptor(
          AttendanceShiftsController.prototype,
          'staffingForecast',
        )?.value as object,
      ),
    ).toEqual({
      action: { shift: ['read'] },
      organizationParam: 'organizationSlug',
    });
  });
});

describe('AttendanceStaffingService', () => {
  let client: PGlite;
  let service: AttendanceStaffingService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceStaffingService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 09:00-12:00'),
         ('fresh', 'Fresh', 'fresh', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 09:00-12:00');
       insert into "user" (id, name, first_name, email, lang) values
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW'),
         ('dan', 'Dan', 'Dan', 'dan@example.com', 'zh-TW'),
         ('cat', 'Cat', 'Cat', 'cat@example.com', 'zh-TW'),
         ('eve', 'Eve', 'Eve', 'eve@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, hired_at, terminated_at) values
         ('emp-amy', 'org', 'amy', '2026-01-01T00:00:00+08:00', null),
         ('emp-ben', 'org', 'ben', '2026-01-01T00:00:00+08:00', null),
         ('emp-dan', 'org', 'dan', '2026-01-01T00:00:00+08:00', null),
         ('emp-cat', 'org', 'cat', '2026-01-01T00:00:00+08:00', null),
         ('emp-eve', 'org', 'eve', '2026-01-01T00:00:00+08:00', '2026-12-01T00:00:00+08:00');
       insert into team (id, name, organization_id, created_at) values
         ('bar', 'Bar', 'org', now()),
         ('kitchen', 'Kitchen', 'org', now()),
         ('empty', 'Empty', 'org', now());
       insert into team_member (id, team_id, user_id) values
         ('tm-amy', 'bar', 'amy'),
         ('tm-ben', 'bar', 'ben'),
         ('tm-dan', 'bar', 'dan'),
         ('tm-cat', 'kitchen', 'cat'),
         ('tm-eve', 'kitchen', 'eve');`,
    );

    for (let week = 1; week <= 8; week++) {
      const start = MONDAY_NINE - week * 7 * DAY_MS;
      for (const [employee, teamId, status] of [
        ['amy', 'bar', 'scheduled'],
        ['ben', 'bar', 'scheduled'],
        ['dan', 'bar', 'scheduled'],
        ['cat', 'kitchen', 'cancelled'],
      ])
        await client.query(
          `insert into attendance_shift (id, organization_id, employee_id, team_id, starts_at, ends_at, status)
           values ($1, 'org', $2, $3, $4, $5, $6)`,
          [
            `shift-${employee}-${week}`,
            `emp-${employee}`,
            teamId,
            new Date(start).toISOString(),
            new Date(start + 120 * MINUTE_MS).toISOString(),
            status,
          ],
        );
      for (let index = 0; index <= 18; index++)
        await client.query(
          `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, ready_at, order_date)
           values ($1, '{"name":"客人"}', 'counter', '1', $2, 'Cash', 'org', 100, $3, $3::timestamp - interval '5 minutes')`,
          [
            `order-${week}-${index}`,
            index === 18 ? 'OrderCancelled' : 'OrderDelivered',
            new Date(start + index * 3 * MINUTE_MS).toISOString(),
          ],
        );
    }

    const TUESDAY_NINE = MONDAY_NINE + DAY_MS - 7 * DAY_MS;
    const THURSDAY_NINE = MONDAY_NINE + 3 * DAY_MS - 14 * DAY_MS;
    const samples = [
      ...[20, 20, 20, 20, 10, 10, 10, 10].map((orders, week) => ({
        start: TUESDAY_NINE - week * 7 * DAY_MS,
        orders,
      })),
      ...[20, 20, 20, 10, 10, 10, 10, 20].map((orders, week) => ({
        start: THURSDAY_NINE - week * 7 * DAY_MS,
        orders,
      })),
    ];
    for (const [sample, { start, orders }] of samples.entries()) {
      for (const employee of ['amy', 'ben'])
        await client.query(
          `insert into attendance_shift (id, organization_id, employee_id, team_id, starts_at, ends_at)
           values ($1, 'org', $2, 'bar', $3, $4)`,
          [
            `sample-shift-${employee}-${sample}`,
            `emp-${employee}`,
            new Date(start).toISOString(),
            new Date(start + 60 * MINUTE_MS).toISOString(),
          ],
        );
      for (let index = 0; index < orders; index++)
        await client.query(
          `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, ready_at, order_date)
           values ($1, '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', 'org', 100, $2, $2::timestamp - interval '5 minutes')`,
          [
            `sample-order-${sample}-${index}`,
            new Date(start + index * MINUTE_MS).toISOString(),
          ],
        );
    }

    const BEFORE_WINDOW = new Date('2026-10-19T09:00:00+08:00').getTime();
    for (const employee of ['amy', 'ben', 'dan'])
      await client.query(
        `insert into attendance_shift (id, organization_id, employee_id, team_id, starts_at, ends_at)
         values ($1, 'org', $2, 'bar', $3, $4)`,
        [
          `old-shift-${employee}`,
          `emp-${employee}`,
          new Date(BEFORE_WINDOW).toISOString(),
          new Date(BEFORE_WINDOW + 60 * MINUTE_MS).toISOString(),
        ],
      );
    for (const [id, readyAt] of [
      ...Array.from({ length: 50 }, (_, index) => [
        `old-order-${index}`,
        BEFORE_WINDOW + index * 1000,
      ]),
      ['unstaffed-order', new Date('2026-12-16T08:00:00+08:00').getTime()],
    ] as const)
      await client.query(
        `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, ready_at, order_date)
         values ($1, '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', 'org', 100, $2, $2::timestamp - interval '5 minutes')`,
        [id, new Date(readyAt).toISOString()],
      );
  }, 60_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T10:00:00+08:00'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await client.close();
  });

  it('依近 8 週同時段的出餐單量，與近 8 週忙碌時每人每小時的出餐量（不含 8 週前與沒人在班的出餐），列出每天每個營業小時的人數', async () => {
    const { days } = await service.forecast(actorOf('org'), {
      week: '2026-12-21',
    });

    expect(days.map(({ date }) => date)).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
    ]);
    expect(days.every(({ hours }) => hours.length === 3)).toBe(true);
    const [nine, ten] = days[0].hours;
    expect(nine).toEqual({
      startsAt: new Date(MONDAY_NINE),
      forecastOrders: 18,
      forecastSource: 'store',
      ordersPerStaff: 11.8,
      capacitySource: 'store',
      requiredStaff: 2,
      scheduledStaff: 0,
      teams: [
        { teamId: 'bar', teamName: 'Bar', staff: 1, scheduledStaff: 0 },
        { teamId: 'empty', teamName: 'Empty', staff: 0, scheduledStaff: 0 },
        {
          teamId: 'kitchen',
          teamName: 'Kitchen',
          staff: 1,
          scheduledStaff: 0,
        },
      ],
    });
    expect(ten).toMatchObject({
      startsAt: new Date(MONDAY_NINE + 60 * MINUTE_MS),
      forecastOrders: 0,
      forecastSource: 'store',
      capacitySource: 'store',
      requiredStaff: 2,
    });
  });

  it('近 8 週的班扣掉已核准的請假，請假的人不算進每人每小時的出餐量，其他門市借用的全品牌產能也一樣', async () => {
    for (let week = 1; week <= 8; week++) {
      const start = MONDAY_NINE - week * 7 * DAY_MS;
      await client.query(
        `insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason)
         values ($1, 'org', 'emp-dan', 'leave', 'approved', $2, $3, '')`,
        [
          `past-leave-${week}`,
          new Date(start).toISOString(),
          new Date(start + 120 * MINUTE_MS).toISOString(),
        ],
      );
    }

    try {
      const { days } = await service.forecast(actorOf('org'), {
        week: '2026-12-21',
      });

      expect(days[0].hours[0]).toMatchObject({
        forecastOrders: 18,
        ordersPerStaff: 15.4,
      });
      const fresh = await service.forecast(actorOf('fresh'), {
        week: '2026-12-21',
      });
      expect(fresh.days[0].hours[0]).toMatchObject({
        capacitySource: 'brand',
        ordersPerStaff: 15.4,
      });
    } finally {
      await client.exec(
        `delete from attendance_request where id like 'past-leave-%'`,
      );
    }
  });

  it('前一天付款的預約單，每人每小時的出餐量從開始製作起算', async () => {
    await client.exec(
      `update "order" set fire_at = order_date, fired_at = order_date, payment_date = order_date - interval '1 day'`,
    );

    try {
      const { days } = await service.forecast(actorOf('org'), {
        week: '2026-12-21',
      });

      expect(days[0].hours[0]).toMatchObject({ ordersPerStaff: 11.8 });
    } finally {
      await client.exec(
        `update "order" set fire_at = null, fired_at = null, payment_date = null`,
      );
    }
  });

  it('新店沒有資料時改用全品牌的單量與產能，全品牌也沒有單量時只排最低人數', async () => {
    const { days } = await service.forecast(actorOf('fresh'), {
      week: '2026-12-21',
    });

    expect(days[0].hours[0]).toEqual({
      startsAt: new Date(MONDAY_NINE),
      forecastOrders: 18,
      forecastSource: 'brand',
      ordersPerStaff: 11.8,
      capacitySource: 'brand',
      requiredStaff: 2,
      scheduledStaff: 0,
      teams: [],
    });
    expect(days[4].hours[0]).toMatchObject({
      forecastOrders: null,
      forecastSource: 'default',
      capacitySource: 'brand',
      requiredStaff: 0,
    });
  });

  it('預測未來的週時，跨過跳週切點的小時也取到最近一週與最舊一週的樣本', async () => {
    const { days } = await service.forecast(actorOf('org'), {
      week: '2026-12-21',
    });

    expect(days[1].hours[0]).toMatchObject({
      startsAt: new Date(MONDAY_NINE + DAY_MS),
      forecastOrders: 15,
      forecastSource: 'store',
    });
    expect(days[3].hours[0]).toMatchObject({
      startsAt: new Date(MONDAY_NINE + 3 * DAY_MS),
      forecastOrders: 15,
      forecastSource: 'store',
    });
  });

  it('已排人數只算本店這一週未取消的班，扣掉休息與已核准的請假並依團隊分開，沒有團隊的班只計入總數', async () => {
    const insert = (
      id: string,
      {
        organizationId = 'org',
        employeeId = 'emp-amy',
        teamId = 'bar' as string | null,
        minutes = [0, 60],
        breaks = [] as { startsAt: string; endsAt: string }[],
        status = 'scheduled',
      },
    ) =>
      client.query(
        `insert into attendance_shift (id, organization_id, employee_id, team_id, starts_at, ends_at, breaks, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          `week-${id}`,
          organizationId,
          employeeId,
          teamId,
          new Date(MONDAY_NINE + minutes[0] * MINUTE_MS).toISOString(),
          new Date(MONDAY_NINE + minutes[1] * MINUTE_MS).toISOString(),
          JSON.stringify(breaks),
          status,
        ],
      );
    await client.exec(
      `insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp-fresh', 'fresh', 'amy', '2026-01-01T00:00:00+08:00')`,
    );
    await insert('amy', {
      minutes: [0, 120],
      breaks: [
        {
          startsAt: new Date(MONDAY_NINE + 60 * MINUTE_MS).toISOString(),
          endsAt: new Date(MONDAY_NINE + 90 * MINUTE_MS).toISOString(),
        },
      ],
    });
    await insert('ben', { employeeId: 'emp-ben', teamId: null });
    await insert('cat', {
      employeeId: 'emp-cat',
      teamId: 'kitchen',
      status: 'cancelled',
    });
    await insert('fresh', {
      organizationId: 'fresh',
      employeeId: 'emp-fresh',
      teamId: null,
    });

    for (const [id, employeeId, status] of [
      ['approved', 'emp-amy', 'approved'],
      ['pending', 'emp-ben', 'pending'],
    ])
      await client.query(
        `insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason)
         values ($1, 'org', $2, 'leave', $3, $4, $5, '')`,
        [
          `week-${id}`,
          employeeId,
          status,
          new Date(MONDAY_NINE - 60 * MINUTE_MS).toISOString(),
          new Date(MONDAY_NINE + 30 * MINUTE_MS).toISOString(),
        ],
      );

    try {
      const { days } = await service.forecast(actorOf('org'), {
        week: '2026-12-21',
      });
      const scheduledOf = ({
        scheduledStaff,
        teams,
      }: (typeof days)[number]['hours'][number]) => ({
        scheduledStaff,
        teams: teams.map((supply) => [supply.teamName, supply.scheduledStaff]),
      });

      expect(days[0].hours.map(scheduledOf)).toEqual([
        {
          scheduledStaff: 1.5,
          teams: [
            ['Bar', 0.5],
            ['Empty', 0],
            ['Kitchen', 0],
          ],
        },
        {
          scheduledStaff: 0.5,
          teams: [
            ['Bar', 0.5],
            ['Empty', 0],
            ['Kitchen', 0],
          ],
        },
        {
          scheduledStaff: 0,
          teams: [
            ['Bar', 0],
            ['Empty', 0],
            ['Kitchen', 0],
          ],
        },
      ]);
    } finally {
      await client.exec(
        `delete from attendance_request where id like 'week-%';
         delete from attendance_shift where id like 'week-%';
         delete from attendance_employee where id = 'emp-fresh'`,
      );
    }
  });
});
