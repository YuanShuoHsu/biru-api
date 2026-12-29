import type { PGlite } from '@electric-sql/pglite';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceAvailabilityController } from './attendance-availability.controller.js';
import {
  AttendanceAvailabilityService,
  normalizeAvailability,
} from './attendance-availability.service.js';
import { AVAILABILITY_REQUESTED_EVENT } from './attendance-notification.events.js';

const amy: AttendanceActor = {
  organizationId: 'org',
  userId: 'amy',
  role: 'member',
};
const owner: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const codeOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { response?: { code?: string } }).response?.code;
  }
};

const handler = (
  method:
    | 'myAvailability'
    | 'saveMyAvailability'
    | 'availability'
    | 'remindAvailability',
) =>
  Object.getOwnPropertyDescriptor(
    AttendanceAvailabilityController.prototype,
    method,
  )?.value as object;

describe('AttendanceAvailabilityController', () => {
  it('自己的時段只要是店內成員，全店列表要有班表讀取權限', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler('myAvailability'))).toEqual({
      organizationParam: 'organizationSlug',
    });
    expect(
      Reflect.getMetadata(ROLES_KEY, handler('saveMyAvailability')),
    ).toEqual({ organizationParam: 'organizationSlug' });
    expect(Reflect.getMetadata(ROLES_KEY, handler('availability'))).toEqual({
      action: { shift: ['read'] },
      organizationParam: 'organizationSlug',
    });
    expect(
      Reflect.getMetadata(ROLES_KEY, handler('remindAvailability')),
    ).toEqual({
      action: { shift: ['create'] },
      organizationParam: 'organizationSlug',
    });
  });
});

describe('normalizeAvailability', () => {
  const today = '2026-12-16';

  it('依星期、日期與開始時間排序', () => {
    expect(
      normalizeAvailability(
        {
          weekly: [
            { weekday: 3, startTime: '14:00', endTime: '24:00' },
            { weekday: 1, startTime: '09:00', endTime: '12:00' },
            { weekday: 3, startTime: '08:00', endTime: '12:00' },
          ],
          exceptions: [
            { date: '2026-12-20', startTime: '13:00', endTime: '15:00' },
            { date: '2026-12-18' },
            { date: '2026-12-20', startTime: '09:00', endTime: '11:00' },
          ],
        },
        today,
      ),
    ).toEqual({
      weekly: [
        { weekday: 1, startTime: '09:00', endTime: '12:00' },
        { weekday: 3, startTime: '08:00', endTime: '12:00' },
        { weekday: 3, startTime: '14:00', endTime: '24:00' },
      ],
      exceptions: [
        { date: '2026-12-18', startTime: null, endTime: null },
        { date: '2026-12-20', startTime: '09:00', endTime: '11:00' },
        { date: '2026-12-20', startTime: '13:00', endTime: '15:00' },
      ],
    });
  });

  it('結束不晚於開始時拒絕', () => {
    expect(
      codeOf(() =>
        normalizeAvailability(
          {
            weekly: [{ weekday: 1, startTime: '12:00', endTime: '12:00' }],
            exceptions: [],
          },
          today,
        ),
      ),
    ).toBe('invalidInterval');
    expect(
      codeOf(() =>
        normalizeAvailability(
          {
            weekly: [],
            exceptions: [{ date: today, startTime: '18:00', endTime: '09:00' }],
          },
          today,
        ),
      ),
    ).toBe('invalidInterval');
  });

  it('同一天的時段重疊，或整天不可上班又填時段時拒絕，相接的時段可以', () => {
    expect(
      codeOf(() =>
        normalizeAvailability(
          {
            weekly: [
              { weekday: 2, startTime: '09:00', endTime: '13:00' },
              { weekday: 2, startTime: '12:00', endTime: '15:00' },
            ],
            exceptions: [],
          },
          today,
        ),
      ),
    ).toBe('overlappingAvailability');
    expect(
      codeOf(() =>
        normalizeAvailability(
          {
            weekly: [],
            exceptions: [
              { date: today },
              { date: today, startTime: '09:00', endTime: '12:00' },
            ],
          },
          today,
        ),
      ),
    ).toBe('overlappingAvailability');
    expect(
      codeOf(() =>
        normalizeAvailability(
          {
            weekly: [
              { weekday: 2, startTime: '09:00', endTime: '13:00' },
              { weekday: 2, startTime: '13:00', endTime: '15:00' },
              { weekday: 4, startTime: '10:00', endTime: '13:00' },
            ],
            exceptions: [],
          },
          today,
        ),
      ),
    ).toBeUndefined();
  });

  it('例外日期只接受今天起一年內', () => {
    for (const date of ['2026-12-15', '2027-12-17'])
      expect(
        codeOf(() =>
          normalizeAvailability({ weekly: [], exceptions: [{ date }] }, today),
        ),
      ).toBe('availabilityDateOutOfRange');
    for (const date of [today, '2027-12-16'])
      expect(
        codeOf(() =>
          normalizeAvailability({ weekly: [], exceptions: [{ date }] }, today),
        ),
      ).toBeUndefined();
  });
});

describe('AttendanceAvailabilityService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: AttendanceAvailabilityService;
  const emit = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceAvailabilityService(
      db as unknown as DrizzleDB,
      { emit } as unknown as EventEmitter2,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW'),
         ('cat', 'Cat', 'Cat', 'cat@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, hired_at, terminated_at) values
         ('emp-amy', 'org', 'amy', '2026-01-01T00:00:00+08:00', null),
         ('emp-ben', 'org', 'ben', '2026-01-01T00:00:00+08:00', null),
         ('emp-cat', 'org', 'cat', '2026-01-01T00:00:00+08:00', '2026-12-01T00:00:00+08:00'),
         ('emp-amy-other', 'other', 'amy', '2026-01-01T00:00:00+08:00', null);`,
    );
  }, 60_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T10:00:00+08:00'));
  });

  afterEach(async () => {
    vi.useRealTimers();
    emit.mockReset();
    await db.delete(schema.attendanceAvailability);
    await db.delete(schema.attendanceAvailabilityException);
    await db.delete(schema.attendanceAudit);
    await db.delete(schema.deletedRecord);
  });

  afterAll(async () => {
    await client.close();
  });

  const weekly = [{ weekday: 1, startTime: '09:00', endTime: '17:00' }];
  const exceptions = [
    { date: '2026-12-24', startTime: null, endTime: null },
    { date: '2026-12-31', startTime: '09:00', endTime: '12:00' },
  ];

  it('只寫入呼叫者在該門市的員工列，並寫一筆帶前後內容的異動紀錄', async () => {
    const saved = await service.saveMyAvailability(amy, {
      weekly,
      exceptions: [
        { date: '2026-12-31', startTime: '09:00', endTime: '12:00' },
        { date: '2026-12-24' },
      ],
    });

    expect(saved).toEqual({ weekly, exceptions });
    expect(await service.myAvailability(amy)).toEqual({ weekly, exceptions });
    const rows = await db.select().from(schema.attendanceAvailability);
    expect(rows).toEqual([
      expect.objectContaining({ organizationId: 'org', employeeId: 'emp-amy' }),
    ]);
    expect(await db.select().from(schema.attendanceAudit)).toEqual([
      expect.objectContaining({
        organizationId: 'org',
        actorId: 'amy',
        action: 'availability.update',
        resourceId: 'emp-amy',
        changes: {
          before: { weekly: [], exceptions: [] },
          after: { weekly, exceptions },
        },
      }),
    ]);
  });

  it('整組取代每週時段與今天起的例外，今天以前的例外保留；內容沒變時不寫入', async () => {
    await client.exec(
      `insert into attendance_availability_exception (id, organization_id, employee_id, date) values
         ('past', 'org', 'emp-amy', '2026-12-01');`,
    );
    await service.saveMyAvailability(amy, {
      weekly,
      exceptions: [
        { date: '2026-12-24' },
        { date: '2026-12-31', startTime: '09:00', endTime: '12:00' },
      ],
    });
    await service.saveMyAvailability(amy, {
      weekly: [{ weekday: 5, startTime: '13:00', endTime: '24:00' }],
      exceptions: [],
    });

    expect(await service.myAvailability(amy)).toEqual({
      weekly: [{ weekday: 5, startTime: '13:00', endTime: '24:00' }],
      exceptions: [],
    });
    expect(
      (await db.select().from(schema.attendanceAvailabilityException)).map(
        ({ id }) => id,
      ),
    ).toEqual(['past']);
    const audits = await db.select().from(schema.attendanceAudit);
    expect(audits).toHaveLength(2);

    await service.saveMyAvailability(amy, {
      weekly: [{ weekday: 5, startTime: '13:00', endTime: '24:00' }],
      exceptions: [],
    });
    expect(await db.select().from(schema.attendanceAudit)).toHaveLength(2);
  });

  it('GET 的回應原樣送回時視為沒有變更', async () => {
    await service.saveMyAvailability(amy, { weekly, exceptions });

    expect(
      await service.saveMyAvailability(amy, await service.myAvailability(amy)),
    ).toEqual({ weekly, exceptions });
    expect(await db.select().from(schema.attendanceAudit)).toHaveLength(1);
  });

  it('刪掉的時段會留存到 deleted_record', async () => {
    await service.saveMyAvailability(amy, { weekly, exceptions: [] });
    await service.saveMyAvailability(amy, { weekly: [], exceptions: [] });

    expect(
      (await db.select().from(schema.deletedRecord)).map(
        ({ tableName }) => tableName,
      ),
    ).toEqual(['attendance_availability']);
  });

  it('已離職或沒有員工資料的成員不能設定', async () => {
    await expect(
      service.saveMyAvailability(
        { ...amy, userId: 'cat' },
        { weekly, exceptions: [] },
      ),
    ).rejects.toMatchObject({ response: { code: 'employeeNotEnabled' } });
    await expect(
      service.saveMyAvailability(owner, { weekly, exceptions: [] }),
    ).rejects.toMatchObject({ response: { code: 'employeeNotEnabled' } });
    expect(await db.select().from(schema.attendanceAvailability)).toEqual([]);
  });

  it('全店列表列出未離職員工，可依員工篩選，只含今天起的例外', async () => {
    await service.saveMyAvailability(amy, {
      weekly,
      exceptions: [
        { date: '2026-12-24' },
        { date: '2026-12-31', startTime: '09:00', endTime: '12:00' },
      ],
    });
    await service.saveMyAvailability(
      { ...amy, organizationId: 'other' },
      {
        weekly: [{ weekday: 0, startTime: '10:00', endTime: '11:00' }],
        exceptions: [],
      },
    );
    await client.exec(
      `insert into attendance_availability_exception (id, organization_id, employee_id, date) values
         ('past', 'org', 'emp-amy', '2026-12-01');`,
    );

    expect(await service.availability(owner, {})).toEqual([
      {
        employeeId: 'emp-amy',
        employeeName: 'Amy',
        employeeEmail: 'amy@example.com',
        weekly,
        exceptions,
      },
      {
        employeeId: 'emp-ben',
        employeeName: 'Ben',
        employeeEmail: 'ben@example.com',
        weekly: [],
        exceptions: [],
      },
    ]);
    expect(
      await service.availability(owner, { employeeId: 'emp-cat' }),
    ).toEqual([expect.objectContaining({ employeeId: 'emp-cat' })]);
    expect(
      await service.availability(owner, { employeeId: 'emp-amy-other' }),
    ).toEqual([]);
  });

  it('只提醒在職且什麼時段都沒填的員工', async () => {
    const ids = ['emp-amy', 'emp-ben', 'emp-cat', 'emp-amy-other'];

    expect(await service.remind(owner, ids)).toEqual(
      expect.arrayContaining([{ id: 'emp-amy' }, { id: 'emp-ben' }]),
    );
    expect(emit).toHaveBeenCalledExactlyOnceWith(AVAILABILITY_REQUESTED_EVENT, {
      organizationId: 'org',
      employeeIds: expect.toSatisfy(
        (sent: string[]) => sent.toSorted().join() === 'emp-amy,emp-ben',
      ),
    });

    emit.mockReset();
    await service.saveMyAvailability(amy, {
      weekly: [],
      exceptions: [{ date: '2026-12-24' }],
    });
    expect(await service.remind({ ...owner, userId: 'ben' }, ids)).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });
});
