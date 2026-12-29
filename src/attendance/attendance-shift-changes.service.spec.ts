import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import {
  ATTENDANCE_REQUEST_REVIEWED_EVENT,
  ATTENDANCE_REQUEST_SUBMITTED_EVENT,
  OPEN_SHIFTS_ADDED_EVENT,
  SHIFT_RELEASE_FILLED_EVENT,
  SHIFT_SWAP_REQUESTED_EVENT,
} from './attendance-notification.events.js';
import { AttendanceRequestsService } from './attendance-requests.service.js';
import { AttendanceShiftChangesService } from './attendance-shift-changes.service.js';
import { AttendanceShiftDraftsService } from './attendance-shift-drafts.service.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';

const actorOf = (userId: string, role = 'member'): AttendanceActor => ({
  organizationId: 'org',
  userId,
  role,
});
const [amy, bob, cat, dan] = ['amy', 'bob', 'cat', 'dan'].map((userId) =>
  actorOf(userId),
);
const owner = actorOf('owner', 'owner');

// 2026-03-02 是星期一；週六、週日是固定的休息日與例假
const MON = '2026-03-02';
const TUE = '2026-03-03';
const WED = '2026-03-04';
const SAT = '2026-03-07';

const uuid = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const SHIFTS = {
  amyMon: uuid(1),
  bobTue: uuid(2),
  amyWed: uuid(3),
  bobMon: uuid(4),
};

const approve = { status: 'approved' } as const;
const reject = { status: 'rejected', reason: '人手不足' } as const;

const failsWith = (code: string) => ({ response: { code } });

describe('換班、讓班與認領（PGlite）', () => {
  let client: PGlite;
  let requests: AttendanceRequestsService;
  let shifts: AttendanceShiftsService;
  let drafts: AttendanceShiftDraftsService;
  let service: AttendanceShiftChangesService;
  const emit = vi.fn();

  const rows = async <T>(query: string) => (await client.query<T>(query)).rows;
  const ownerOf = async (shiftId: string) =>
    (
      await rows<{ employee_id: string }>(
        `select employee_id from attendance_shift where id = '${shiftId}'`,
      )
    )[0].employee_id;
  const statusOf = async (id: string) =>
    (
      await rows<{ status: string }>(
        `select status from attendance_request where id = '${id}'`,
      )
    )[0].status;
  const emitted = (event: string) =>
    emit.mock.calls
      .filter(([name]) => name === event)
      .map(([, payload]) => payload as Record<string, unknown>);

  const addShift = (
    id: string,
    employeeId: string,
    date: string,
    { from = '09:00', team = 'bar', to = '17:00' } = {},
  ) =>
    client.query(
      `insert into attendance_shift (id, organization_id, employee_id, team_id, starts_at, ends_at)
       values ($1, 'org', $2, $3, $4, $5)`,
      [
        id,
        employeeId,
        team,
        `${date}T${from}:00+08:00`,
        `${date}T${to}:00+08:00`,
      ],
    );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(db as never, { migrationsFolder: './drizzle' });
    const events = { emit } as unknown as EventEmitter2;
    shifts = new AttendanceShiftsService(db, new EventEmitter2());
    requests = new AttendanceRequestsService(
      db,
      shifts,
      new AttendanceLeavesService(db),
      events,
    );
    drafts = new AttendanceShiftDraftsService(db, shifts, events);
    service = new AttendanceShiftChangesService(db, shifts, events);
  }, 60_000);

  afterAll(() => client.close());

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T00:00:00+08:00'));
    emit.mockClear();
    await client.exec(`
      truncate organization, "user", statutory_holiday cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      values ('org', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into statutory_holiday (date, name) values ('2026-01-01', '元旦');
      insert into "user" (id, name, first_name, email, lang) values
        ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
        ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
        ('bob', 'Bob', 'Bob', 'bob@example.com', 'zh-TW'),
        ('cat', 'Cat', 'Cat', 'cat@example.com', 'zh-TW'),
        ('dan', 'Dan', 'Dan', 'dan@example.com', 'zh-TW');
      insert into member (id, organization_id, user_id, role, created_at) values
        ('m-owner', 'org', 'owner', 'owner', now()),
        ('m-amy', 'org', 'amy', 'member', now()),
        ('m-bob', 'org', 'bob', 'member', now()),
        ('m-cat', 'org', 'cat', 'member', now()),
        ('m-dan', 'org', 'dan', 'member', now());
      insert into team (id, name, organization_id, created_at) values
        ('bar', '吧台', 'org', now()), ('kitchen', '廚房', 'org', now());
      insert into team_member (id, team_id, user_id, created_at) values
        ('t-amy', 'bar', 'amy', now()), ('t-bob', 'bar', 'bob', now()),
        ('t-cat', 'bar', 'cat', now()), ('t-dan', 'kitchen', 'dan', now());
      insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips, overtime_agreed_from)
      values ('org', 25, 121, 100, '{}', '2026-01-01');
      insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at, rest_day_weekday, regular_leave_weekday) values
        ('amy', 'org', 'amy', '1990-01-01', '2025-01-01T00:00:00+08:00', 6, 0),
        ('bob', 'org', 'bob', '1990-01-01', '2025-01-01T00:00:00+08:00', 6, 0),
        ('cat', 'org', 'cat', '1990-01-01', '2025-01-01T00:00:00+08:00', 6, 0),
        ('dan', 'org', 'dan', '1990-01-01', '2025-01-01T00:00:00+08:00', 6, 0);
    `);
    await addShift(SHIFTS.amyMon, 'amy', MON);
    await addShift(SHIFTS.bobTue, 'bob', TUE);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const askSwap = () =>
    service.swap(amy, {
      shiftId: SHIFTS.amyMon,
      counterpartShiftId: SHIFTS.bobTue,
      reason: '看診',
    });
  const releaseMonday = async () => {
    const { id } = await service.release(amy, {
      shiftId: SHIFTS.amyMon,
      reason: '家裡有事',
    });
    await requests.review(owner, id, approve);
    const [open] = await service.claimableShifts(bob);
    return { requestId: id, openShiftId: open.id };
  };

  describe('換班', () => {
    it('對方同意、主管核准後才互換，並通知雙方', async () => {
      const { id } = await askSwap();

      expect(emitted(SHIFT_SWAP_REQUESTED_EVENT)).toMatchObject([
        { employeeId: 'bob', requesterEmployeeId: 'amy', reason: '看診' },
      ]);
      expect(emitted(ATTENDANCE_REQUEST_SUBMITTED_EVENT)).toEqual([]);
      await expect(requests.review(owner, id, approve)).rejects.toMatchObject(
        failsWith('swapCounterpartPending'),
      );

      await service.reviewSwap(bob, id, approve);
      expect(await statusOf(id)).toBe('pending');
      expect(emitted(ATTENDANCE_REQUEST_SUBMITTED_EVENT)).toMatchObject([
        { employeeId: 'amy', kind: 'swap' },
      ]);
      expect(await ownerOf(SHIFTS.amyMon)).toBe('amy');

      await requests.review(owner, id, approve);
      expect(await ownerOf(SHIFTS.amyMon)).toBe('bob');
      expect(await ownerOf(SHIFTS.bobTue)).toBe('amy');
      expect(
        emitted(ATTENDANCE_REQUEST_REVIEWED_EVENT).map(
          ({ employeeId, startsAt, status }) => [employeeId, startsAt, status],
        ),
      ).toEqual([
        ['amy', new Date(`${MON}T09:00:00+08:00`), 'approved'],
        ['bob', new Date(`${TUE}T09:00:00+08:00`), 'approved'],
      ]);
    });

    it('兩邊的申請單都看得到這筆換班', async () => {
      const { id } = await askSwap();

      const [mine, theirs, others] = await Promise.all(
        [amy, bob, cat].map(
          async (actor) => (await requests.requests(actor, {}, true)).data,
        ),
      );
      expect(mine).toMatchObject([
        { id, counterpartEmployeeName: 'Bob', isCounterpart: false },
      ]);
      expect(theirs).toMatchObject([
        { id, employeeName: 'Amy', isCounterpart: true },
      ]);
      expect(others).toEqual([]);
    });

    it('換班的當事人只有在店裡沒有其他人能審時才能自己審', async () => {
      const promote = (userIds: string[]) =>
        client.query(
          `update member set role = 'admin' where user_id = any($1)`,
          [userIds],
        );
      const reviewability = async (actor: AttendanceActor) => {
        const [request] = (await requests.requests(actor, {}, false)).data;
        const { requests: pending } = await requests.reviewCounts(actor);
        return [request.reviewable, pending];
      };
      const managers = [amy, bob].map((actor) => ({ ...actor, role: 'admin' }));
      const { id } = await askSwap();
      await service.reviewSwap(bob, id, approve);
      await promote(['amy', 'bob']);

      expect(await reviewability(owner)).toEqual([true, 1]);
      for (const manager of managers) {
        expect(await reviewability(manager)).toEqual([false, 0]);
        await expect(
          requests.review(manager, id, approve),
        ).rejects.toMatchObject(failsWith('cannotReviewSelf'));
      }

      await client.query(`delete from member where user_id = 'owner'`);
      for (const manager of managers)
        expect(await reviewability(manager)).toEqual([true, 1]);
      await requests.review(managers[1], id, approve);
      expect(await ownerOf(SHIFTS.amyMon)).toBe('bob');
    });

    it('對方不同意就結束，只有對方能回覆', async () => {
      const { id } = await askSwap();
      await expect(service.reviewSwap(cat, id, approve)).rejects.toMatchObject(
        failsWith('notFound'),
      );

      await service.reviewSwap(bob, id, { status: 'rejected' });
      expect(await statusOf(id)).toBe('rejected');
      expect(emitted(ATTENDANCE_REQUEST_REVIEWED_EVENT)).toMatchObject([
        { employeeId: 'amy', reviewerUserId: 'bob', status: 'rejected' },
      ]);
      await expect(service.reviewSwap(bob, id, approve)).rejects.toMatchObject(
        failsWith('requestAlreadyReviewed'),
      );
    });

    it('核准前任一方都能撤回', async () => {
      const first = await askSwap();
      await requests.withdraw(amy, first.id);
      expect(await statusOf(first.id)).toBe('withdrawn');

      const second = await askSwap();
      await service.reviewSwap(bob, second.id, approve);
      await requests.withdraw(bob, second.id);
      expect(await statusOf(second.id)).toBe('withdrawn');
      expect(await ownerOf(SHIFTS.amyMon)).toBe('amy');
    });

    it('還沒處理完時主管不能改班，也不能重複申請', async () => {
      const { id } = await askSwap();
      await expect(askSwap()).rejects.toMatchObject(
        failsWith('shiftChangePending'),
      );
      for (const shiftId of [SHIFTS.amyMon, SHIFTS.bobTue])
        await expect(
          shifts.cancelShift(owner, shiftId, {}),
        ).rejects.toMatchObject(failsWith('shiftChangePending'));

      await requests.review(owner, id, reject);
      await shifts.cancelShift(owner, SHIFTS.bobTue, {});
    });

    it('換完會違反排班規則就擋下，但不把對方的原因告訴申請人', async () => {
      await client.query(
        `update attendance_employee set nursing_periods =
           '[{"from":"2026-02-01","to":"2026-06-01"}]'::jsonb
         where id = 'bob'`,
      );
      await addShift(SHIFTS.amyWed, 'amy', WED, { from: '16:00', to: '23:30' });

      const { id } = await service.swap(amy, {
        shiftId: SHIFTS.amyWed,
        counterpartShiftId: SHIFTS.bobTue,
        reason: '看診',
      });
      await expect(service.reviewSwap(bob, id, approve)).rejects.toMatchObject(
        failsWith('maternalNightWork'),
      );
    });

    it('不能換到自己的休息日，也不能換到已開始或重疊的班', async () => {
      const saturday = uuid(9);
      await addShift(saturday, 'cat', SAT);
      await expect(
        service.swap(amy, {
          shiftId: SHIFTS.amyMon,
          counterpartShiftId: saturday,
          reason: '看診',
        }),
      ).rejects.toMatchObject(failsWith('dayOffShiftNotAllowed'));

      await addShift(SHIFTS.amyWed, 'amy', TUE, { from: '08:00', to: '12:00' });
      await expect(askSwap()).rejects.toMatchObject(
        failsWith('overlappingShift'),
      );

      vi.setSystemTime(new Date(`${MON}T10:00:00+08:00`));
      await expect(askSwap()).rejects.toMatchObject(failsWith('shiftStarted'));
    });

    it('同一天的班可以互換', async () => {
      await addShift(SHIFTS.bobMon, 'bob', MON, { from: '13:00', to: '21:00' });
      const { id } = await service.swap(amy, {
        shiftId: SHIFTS.amyMon,
        counterpartShiftId: SHIFTS.bobMon,
        reason: '看診',
      });
      await service.reviewSwap(bob, id, approve);
      await requests.review(owner, id, approve);
      expect(await ownerOf(SHIFTS.amyMon)).toBe('bob');
      expect(await ownerOf(SHIFTS.bobMon)).toBe('amy');
    });

    it('只列出雙方團隊都相符、還沒開始的同事班次', async () => {
      await addShift(uuid(10), 'dan', TUE, { team: 'kitchen' });
      await addShift(uuid(11), 'cat', '2026-03-30');

      expect(await service.swapCandidates(amy, SHIFTS.amyMon)).toMatchObject([
        { id: SHIFTS.bobTue, employeeName: 'Bob', teamName: '吧台' },
      ]);
      await expect(
        service.swapCandidates(bob, SHIFTS.amyMon),
      ).rejects.toMatchObject(failsWith('notFound'));
    });
  });

  describe('讓班與認領', () => {
    it('讓班核准後仍由原本的人負責，認領核准後才換人，沒選上的一併結束', async () => {
      const { openShiftId } = await releaseMonday();
      expect(await ownerOf(SHIFTS.amyMon)).toBe('amy');
      expect(emitted(OPEN_SHIFTS_ADDED_EVENT)).toMatchObject([
        { shifts: [{ releasedByEmployeeId: 'amy', teamId: 'bar' }] },
      ]);

      const bobClaim = await service.claim(bob, openShiftId);
      const catClaim = await service.claim(cat, openShiftId);
      expect(await service.claimableShifts(bob)).toMatchObject([
        { id: openShiftId, claimId: bobClaim.id },
      ]);
      expect(
        await service.openShifts(owner, {
          from: `${MON}T00:00:00+08:00`,
          to: `${SAT}T00:00:00+08:00`,
        }),
      ).toMatchObject([{ claims: 2, releasedByName: 'Amy' }]);

      await requests.review(owner, catClaim.id, approve);
      expect(await ownerOf(SHIFTS.amyMon)).toBe('cat');
      expect(await statusOf(bobClaim.id)).toBe('rejected');
      expect(emitted(SHIFT_RELEASE_FILLED_EVENT)).toMatchObject([
        { employeeId: 'amy', claimantEmployeeId: 'cat' },
      ]);
      expect((await requests.requests(amy, {}, true)).data).toMatchObject([
        { kind: 'release', openShiftStatus: 'filled', status: 'approved' },
      ]);
      expect(await service.claimableShifts(bob)).toEqual([]);
      await expect(service.claim(bob, openShiftId)).rejects.toMatchObject(
        failsWith('openShiftClosed'),
      );
    });

    it('讓出的人和其他團隊的人看不到、也不能認領這個空班', async () => {
      const { openShiftId } = await releaseMonday();
      expect(await service.claimableShifts(amy)).toEqual([]);
      expect(await service.claimableShifts(dan)).toEqual([]);
      await expect(service.claim(amy, openShiftId)).rejects.toMatchObject(
        failsWith('notFound'),
      );
      await expect(service.claim(dan, openShiftId)).rejects.toMatchObject(
        failsWith('employeeNotInTeam'),
      );
    });

    it('還沒人接手前可以收回，收回後主管能再調整這個班', async () => {
      const { openShiftId, requestId } = await releaseMonday();
      const claim = await service.claim(bob, openShiftId);
      await expect(
        shifts.cancelShift(owner, SHIFTS.amyMon, {}),
      ).rejects.toMatchObject(failsWith('shiftChangePending'));

      await requests.withdraw(amy, requestId);
      expect(await statusOf(requestId)).toBe('cancelled');
      expect(await statusOf(claim.id)).toBe('rejected');
      await shifts.cancelShift(owner, SHIFTS.amyMon, {});
    });

    it('有人接手後不能再收回', async () => {
      const { openShiftId, requestId } = await releaseMonday();
      const claim = await service.claim(bob, openShiftId);
      await requests.review(owner, claim.id, approve);
      await expect(requests.withdraw(amy, requestId)).rejects.toMatchObject(
        failsWith('openShiftClosed'),
      );
    });

    it('主管關閉空班後，讓班申請一併取消', async () => {
      const { openShiftId, requestId } = await releaseMonday();
      await service.close(owner, openShiftId);
      expect(await statusOf(requestId)).toBe('cancelled');
      expect(await service.claimableShifts(bob)).toEqual([]);
    });

    it('發布時缺人的草稿改成空班，認領核准後建立新的班', async () => {
      await client.exec(`
        insert into attendance_shift_draft (id, organization_id, employee_id, team_id, starts_at, ends_at)
        values ('gap', 'org', null, 'bar', '${WED}T09:00:00+08:00', '${WED}T13:00:00+08:00')`);
      expect(await drafts.publishDrafts(owner, { ids: ['gap'] })).toEqual([]);
      expect(await rows('select id from attendance_shift_draft')).toEqual([]);

      const [open] = await service.claimableShifts(bob);
      const claim = await service.claim(bob, open.id);
      expect(
        await rows(`select id from attendance_shift where employee_id = 'bob'`),
      ).toHaveLength(1);
      await requests.review(owner, claim.id, approve);
      expect(
        await rows(
          `select day_kind, team_id from attendance_shift
           where employee_id = 'bob' and starts_at = '${WED}T09:00:00+08:00'`,
        ),
      ).toEqual([{ day_kind: 'workday', team_id: 'bar' }]);
    });
  });
});
