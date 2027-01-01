import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceShiftDraftsController } from './attendance-shift-drafts.controller.js';
import { AttendanceShiftDraftsService } from './attendance-shift-drafts.service.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};
const otherStore: AttendanceActor = { ...actor, organizationId: 'other' };

const shiftOf = (employeeId: string, startsAt: string, endsAt: string) => ({
  employeeId,
  startsAt: `${startsAt}:00+08:00`,
  endsAt: `${endsAt}:00+08:00`,
  dayKind: 'workday' as const,
});

const week = {
  from: '2026-03-08T00:00:00+08:00',
  to: '2026-03-15T00:00:00+08:00',
};

describe('AttendanceShiftDraftsController', () => {
  it.each([
    ['drafts', 'read'],
    ['createDrafts', 'create'],
    ['generateDrafts', 'create'],
    ['publishDrafts', 'create'],
    ['updateDraft', 'update'],
    ['deleteDrafts', 'update'],
  ])('%s 需要班表的 %s 權限', (method, action) => {
    const handler = Object.getOwnPropertyDescriptor(
      AttendanceShiftDraftsController.prototype,
      method,
    )?.value as object;

    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual({
      action: { shift: [action] },
      organizationParam: 'organizationSlug',
    });
  });
});

describe('AttendanceShiftDraftsService', () => {
  let client: PGlite;
  let service: AttendanceShiftDraftsService;
  const emit = vi.fn();

  const rows = async <T>(query: string) => (await client.query<T>(query)).rows;
  const audits = () =>
    rows<{ action: string; resource_id: string }>(
      'select action, resource_id from attendance_audit order by created_at, action',
    );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(db as never, { migrationsFolder: './drizzle' });
    service = new AttendanceShiftDraftsService(
      db,
      new AttendanceShiftsService(db, new EventEmitter2()),
      { emit } as unknown as EventEmitter2,
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', '碧露二店', 'biru-2', now(), 'TW', '桃園市', '中壢區', '中正路');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW'),
         ('cat', 'Cat', 'Cat', 'cat@example.com', 'zh-TW');
       insert into team (id, name, organization_id, created_at) values
         ('bar', '吧台', 'org', now()), ('other-bar', '吧台', 'other', now());
       insert into team_member (id, team_id, user_id) values ('m1', 'bar', 'amy');
       insert into statutory_holiday (date, name) values ('2026-01-01', '開國紀念日');
       insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at) values
         ('emp-amy', 'org', 'amy', '1990-01-01', '2026-01-01T00:00:00+08:00'),
         ('emp-ben', 'org', 'ben', '1990-01-01', '2026-01-01T00:00:00+08:00'),
         ('emp-cat', 'other', 'cat', '1990-01-01', '2026-01-01T00:00:00+08:00');`,
    );
  }, 60_000);

  beforeEach(async () => {
    emit.mockReset();
    await client.exec(
      'delete from attendance_shift; delete from attendance_shift_draft; delete from attendance_audit;',
    );
  });

  afterAll(async () => {
    await client.close();
  });

  it('草稿不建立班次，只列出自己門市在期間內的草稿', async () => {
    const [{ id }] = await service.createDrafts(actor, [
      {
        ...shiftOf('emp-amy', '2026-03-10T09:00', '2026-03-10T13:00'),
        teamId: 'bar',
      },
      shiftOf('emp-ben', '2026-03-20T09:00', '2026-03-20T13:00'),
    ]);
    await service.createDrafts(otherStore, [
      shiftOf('emp-cat', '2026-03-10T09:00', '2026-03-10T13:00'),
    ]);

    expect(await service.drafts(actor, week)).toEqual([
      expect.objectContaining({
        id,
        employeeName: 'Amy',
        teamName: '吧台',
        startsAt: new Date('2026-03-10T09:00:00+08:00'),
        dayKind: 'workday',
      }),
    ]);
    expect(await rows('select id from attendance_shift')).toEqual([]);
  });

  it('存草稿時不檢查排班規則，發布時才擋下並保留全部草稿', async () => {
    const created = await service.createDrafts(actor, [
      shiftOf('emp-amy', '2026-03-10T09:00', '2026-03-10T13:00'),
      shiftOf('emp-ben', '2026-03-10T09:00', '2026-03-10T13:00'),
      shiftOf('emp-ben', '2026-03-10T12:00', '2026-03-10T15:00'),
    ]);

    await expect(
      service.publishDrafts(actor, { ids: created.map(({ id }) => id) }),
    ).rejects.toMatchObject({
      response: {
        code: 'overlappingShift',
        message: 'Ben 2026-03-10: overlappingShift',
      },
    });

    expect(await service.drafts(actor, week)).toHaveLength(3);
    expect(await rows('select id from attendance_shift')).toEqual([]);
  });

  it('發布後建立班次、刪除草稿並留下異動紀錄，沒選到的草稿不受影響', async () => {
    const [amy, ben] = await service.createDrafts(actor, [
      {
        ...shiftOf('emp-amy', '2026-03-10T09:00', '2026-03-10T18:00'),
        teamId: 'bar',
      },
      shiftOf('emp-ben', '2026-03-11T09:00', '2026-03-11T13:00'),
    ]);

    const [shift] = await service.publishDrafts(actor, { ids: [amy.id] });

    expect(shift).toMatchObject({
      employeeId: 'emp-amy',
      teamId: 'bar',
      status: 'scheduled',
    });
    expect(shift.breaks).toHaveLength(2);
    expect((await service.drafts(actor, week)).map(({ id }) => id)).toEqual([
      ben.id,
    ]);
    expect((await audits()).slice(2)).toEqual(
      expect.arrayContaining([
        { action: 'shift.create', resource_id: shift.id },
        { action: 'shiftDraft.publish', resource_id: amy.id },
      ]),
    );
    expect(emit).toHaveBeenCalledExactlyOnceWith(
      'attendance.shifts.published',
      {
        organizationId: 'org',
        publisherUserId: 'owner',
        shifts: [
          {
            employeeId: 'emp-amy',
            startsAt: new Date('2026-03-10T09:00:00+08:00'),
          },
        ],
      },
    );
  });

  it('週中發布時，已經開始的缺人時段只刪草稿，不開空班也不通知', async () => {
    vi.useFakeTimers({
      now: new Date('2026-03-11T12:00:00+08:00'),
      toFake: ['Date'],
    });
    try {
      await client.exec(`
        insert into attendance_shift_draft (id, organization_id, team_id, starts_at, ends_at) values
          ('past', 'org', 'bar', '2026-03-10T09:00+08', '2026-03-10T13:00+08'),
          ('started', 'org', 'bar', '2026-03-11T09:00+08', '2026-03-11T17:00+08'),
          ('next', 'org', 'bar', '2026-03-12T09:00+08', '2026-03-12T13:00+08');
      `);

      await service.publishDrafts(actor, { ids: ['past', 'started', 'next'] });

      const startsAt = new Date('2026-03-12T09:00:00+08:00');
      expect(await rows('select starts_at from attendance_open_shift')).toEqual(
        [{ starts_at: startsAt }],
      );
      expect(emit).toHaveBeenCalledExactlyOnceWith(
        'attendance.openShifts.added',
        expect.objectContaining({
          shifts: [expect.objectContaining({ startsAt })],
        }),
      );
      expect(await service.drafts(actor, week)).toEqual([]);
    } finally {
      vi.useRealTimers();
      await client.exec('delete from attendance_open_shift');
    }
  });

  it('dryRun 只檢查，不建立班次也不刪草稿', async () => {
    const [{ id }] = await service.createDrafts(actor, [
      shiftOf('emp-amy', '2026-03-10T09:00', '2026-03-10T13:00'),
    ]);

    expect(
      await service.publishDrafts(actor, { ids: [id], dryRun: true }),
    ).toHaveLength(1);

    expect(emit).not.toHaveBeenCalled();
    expect(await service.drafts(actor, week)).toHaveLength(1);
    expect(await rows('select id from attendance_shift')).toEqual([]);
  });

  it('有草稿已被別人刪除、或屬於其他門市時不發布', async () => {
    const [mine] = await service.createDrafts(actor, [
      shiftOf('emp-amy', '2026-03-10T09:00', '2026-03-10T13:00'),
    ]);
    const [theirs] = await service.createDrafts(otherStore, [
      shiftOf('emp-cat', '2026-03-10T09:00', '2026-03-10T13:00'),
    ]);

    await expect(
      service.publishDrafts(actor, { ids: [mine.id, theirs.id] }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'shiftDraftsModified' },
    });
    await expect(
      service.deleteDrafts(actor, [theirs.id]),
    ).rejects.toMatchObject({ status: 404 });
    expect(await rows('select id from attendance_shift')).toEqual([]);
  });

  it('改時段時同員工同日沿用日別，換日或換人則清掉', async () => {
    const [{ id }] = await service.createDrafts(actor, [
      shiftOf('emp-amy', '2026-03-10T09:00', '2026-03-10T13:00'),
    ]);
    const dayKind = async () => (await service.drafts(actor, week))[0].dayKind;

    await service.updateDraft(actor, id, {
      startsAt: '2026-03-10T10:00:00+08:00',
      endsAt: '2026-03-10T14:00:00+08:00',
    });
    expect(await dayKind()).toBe('workday');

    await service.updateDraft(actor, id, {
      startsAt: '2026-03-11T10:00:00+08:00',
      endsAt: '2026-03-11T14:00:00+08:00',
    });
    expect(await dayKind()).toBeNull();
  });

  it('擋下其他門市的員工與團隊、過長的班', async () => {
    const draft = shiftOf('emp-amy', '2026-03-10T09:00', '2026-03-10T13:00');

    await expect(
      service.createDrafts(actor, [{ ...draft, employeeId: 'emp-cat' }]),
    ).rejects.toMatchObject({ response: { code: 'employeeNotEnabled' } });
    await expect(
      service.createDrafts(actor, [{ ...draft, teamId: 'other-bar' }]),
    ).rejects.toMatchObject({ response: { code: 'employeeNotInTeam' } });
    await expect(
      service.createDrafts(actor, [
        shiftOf('emp-amy', '2026-03-10T09:00', '2026-03-12T09:00'),
      ]),
    ).rejects.toMatchObject({ response: { code: 'shiftTooLong' } });
    expect(await rows('select id from attendance_shift_draft')).toEqual([]);
  });
});
