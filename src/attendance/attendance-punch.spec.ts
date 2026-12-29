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
  userId: 'amy',
  role: 'member',
};
const STORE = { latitude: 25.0583, longitude: 121.2011 };
const STORE_IP = '203.0.113.1';

describe('AttendanceShiftsService.punch', () => {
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

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp', 'org', 'amy', '2026-01-01T00:00:00+08:00');
       insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips, grace_minutes) values
         ('org', ${STORE.latitude}, ${STORE.longitude}, 100, '{${STORE_IP}}', 5);`,
    );
  }, 60_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await client.exec('truncate attendance_event, attendance_shift cascade');
  });

  afterAll(async () => {
    await client.close();
  });

  const addShift = (
    id: string,
    startsAt: string,
    endsAt: string,
    breaks: schema.ShiftBreak[] = [],
  ) =>
    db.insert(schema.attendanceShift).values({
      id,
      organizationId: 'org',
      employeeId: 'emp',
      startsAt: new Date(startsAt),
      endsAt: new Date(endsAt),
      breaks,
    });

  const punchAt = (
    time: string,
    action: 'clockIn' | 'clockOut',
    {
      ip = STORE_IP,
      latitude = STORE.latitude,
      shiftId = 'shift',
    }: { ip?: string; latitude?: number; shiftId?: string } = {},
  ) => {
    vi.setSystemTime(new Date(time));

    return service.punch(
      actor,
      {
        shiftId,
        idempotencyKey: `${shiftId}-${action}-${time}`,
        action,
        latitude,
        longitude: STORE.longitude,
        accuracy: 10,
        locatedAt: new Date(time).toISOString(),
      },
      ip,
    );
  };

  const recordedEvents = () =>
    db
      .select()
      .from(schema.attendanceEvent)
      .orderBy(schema.attendanceEvent.occurredAt);

  const listedShift = async () => {
    const { data } = await service.shifts(actor, { limit: 10 }, true);
    expect(data).toHaveLength(1);

    return data[0];
  };

  it('在店內準時上班再下班，留下兩筆打卡並算出工時', async () => {
    await addShift(
      'shift',
      '2026-01-05T09:00:00+08:00',
      '2026-01-05T17:30:00+08:00',
      [
        {
          startsAt: '2026-01-05T13:00:00+08:00',
          endsAt: '2026-01-05T13:30:00+08:00',
        },
      ],
    );

    await punchAt('2026-01-05T09:00:00+08:00', 'clockIn');

    await expect(listedShift()).resolves.toMatchObject({
      state: 'working',
      availableActions: ['clockOut'],
      clockInAt: new Date('2026-01-05T09:00:00+08:00'),
      clockOutAt: null,
    });

    await punchAt('2026-01-05T17:30:00+08:00', 'clockOut', {
      ip: `::ffff:${STORE_IP}`,
    });

    await expect(listedShift()).resolves.toMatchObject({
      state: 'completed',
      availableActions: [],
      clockInAt: new Date('2026-01-05T09:00:00+08:00'),
      clockOutAt: new Date('2026-01-05T17:30:00+08:00'),
      late: false,
      early: false,
      absent: false,
      missingClockOut: false,
      workedSeconds: 8 * 3600,
      breakSeconds: 30 * 60,
    });
    const recorded = {
      organizationId: 'org',
      employeeId: 'emp',
      shiftId: 'shift',
      ...STORE,
      accuracy: 10,
      sourceIp: STORE_IP,
    };
    await expect(recordedEvents()).resolves.toMatchObject([
      {
        ...recorded,
        action: 'clockIn',
        occurredAt: new Date('2026-01-05T09:00:00+08:00'),
      },
      {
        ...recorded,
        action: 'clockOut',
        occurredAt: new Date('2026-01-05T17:30:00+08:00'),
      },
    ]);
  });

  it('跨日的班次在隔天凌晨下班，仍記在同一班', async () => {
    await addShift(
      'shift',
      '2026-01-05T20:00:00+08:00',
      '2026-01-06T00:00:00+08:00',
    );

    await punchAt('2026-01-05T19:58:00+08:00', 'clockIn');
    await punchAt('2026-01-06T00:03:00+08:00', 'clockOut');

    await expect(listedShift()).resolves.toMatchObject({
      state: 'completed',
      clockInAt: new Date('2026-01-05T19:58:00+08:00'),
      clockOutAt: new Date('2026-01-06T00:03:00+08:00'),
      late: false,
      early: false,
      workedSeconds: 4 * 3600 + 5 * 60,
    });
  });

  it.each([
    ['寬限時間內', '09:05:00', '16:55:00', false, false],
    ['晚到超過寬限', '09:05:01', '17:00:00', true, false],
    ['早退超過寬限', '09:00:00', '16:54:59', false, true],
  ])(
    '%s：%s 上班、%s 下班，遲到 %s、早退 %s',
    async (_name, clockIn, clockOut, late, early) => {
      await addShift(
        'shift',
        '2026-01-05T09:00:00+08:00',
        '2026-01-05T17:00:00+08:00',
      );

      await punchAt(`2026-01-05T${clockIn}+08:00`, 'clockIn');
      await punchAt(`2026-01-05T${clockOut}+08:00`, 'clockOut');

      await expect(listedShift()).resolves.toMatchObject({ late, early });
    },
  );

  it('不在店內或不是店內網路時不留下打卡，回到店內就能打', async () => {
    await addShift(
      'shift',
      '2026-01-05T09:00:00+08:00',
      '2026-01-05T17:00:00+08:00',
    );

    await expect(
      punchAt('2026-01-05T08:58:00+08:00', 'clockIn', {
        latitude: STORE.latitude + 0.001,
      }),
    ).rejects.toThrow('locationNotAllowed');
    await expect(
      punchAt('2026-01-05T08:59:00+08:00', 'clockIn', { ip: '203.0.113.2' }),
    ).rejects.toThrow('ipNotAllowed');
    await expect(recordedEvents()).resolves.toEqual([]);

    await punchAt('2026-01-05T09:00:00+08:00', 'clockIn');
    await expect(recordedEvents()).resolves.toHaveLength(1);
  });

  it('沒上班不能下班，上班或下班都不能打第二次', async () => {
    await addShift(
      'shift',
      '2026-01-05T09:00:00+08:00',
      '2026-01-05T17:00:00+08:00',
    );

    await expect(
      punchAt('2026-01-05T09:00:00+08:00', 'clockOut'),
    ).rejects.toThrow('invalidEventSequence');
    await punchAt('2026-01-05T09:01:00+08:00', 'clockIn');
    await expect(
      punchAt('2026-01-05T09:02:00+08:00', 'clockIn'),
    ).rejects.toThrow('invalidEventSequence');
    await punchAt('2026-01-05T17:00:00+08:00', 'clockOut');
    await expect(
      punchAt('2026-01-05T17:01:00+08:00', 'clockOut'),
    ).rejects.toThrow('invalidEventSequence');

    await expect(recordedEvents()).resolves.toMatchObject([
      { action: 'clockIn' },
      { action: 'clockOut' },
    ]);
  });

  it('前一班還沒下班時不能打下一班的上班卡', async () => {
    await addShift(
      'shift',
      '2026-01-05T09:00:00+08:00',
      '2026-01-05T12:00:00+08:00',
    );
    await addShift(
      'next',
      '2026-01-05T13:00:00+08:00',
      '2026-01-05T17:00:00+08:00',
    );

    await punchAt('2026-01-05T09:00:00+08:00', 'clockIn');
    await expect(
      punchAt('2026-01-05T13:00:00+08:00', 'clockIn', { shiftId: 'next' }),
    ).rejects.toThrow('activeShiftExists');
    await punchAt('2026-01-05T13:01:00+08:00', 'clockOut');
    await punchAt('2026-01-05T13:02:00+08:00', 'clockIn', { shiftId: 'next' });

    await expect(recordedEvents()).resolves.toMatchObject([
      { action: 'clockIn', shiftId: 'shift' },
      { action: 'clockOut', shiftId: 'shift' },
      { action: 'clockIn', shiftId: 'next' },
    ]);
  });

  it('下班時間過後不能打上班卡', async () => {
    await addShift(
      'shift',
      '2026-01-05T09:00:00+08:00',
      '2026-01-05T17:00:00+08:00',
    );

    await expect(
      punchAt('2026-01-05T17:00:01+08:00', 'clockIn'),
    ).rejects.toThrow('outsideShiftWindow');
    await expect(recordedEvents()).resolves.toEqual([]);
  });
});
