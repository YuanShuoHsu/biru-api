import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import { AttendanceParentalService } from './attendance-parental.service.js';
import { AttendanceRequestsService } from './attendance-requests.service.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';
import type { ReviewAttendanceRequestDto } from './dto/review-attendance-request.dto.js';

const amy: AttendanceActor = {
  organizationId: 'org',
  userId: 'amy',
  role: 'member',
};
const bob: AttendanceActor = { ...amy, userId: 'bob' };
const owner: AttendanceActor = { ...amy, role: 'owner', userId: 'owner' };

const DAY_MINUTES = 8 * 60;

const at = (date: string, time: string) => `${date}T${time}:00+08:00`;

const march = (day: number) => `2026-03-${String(day).padStart(2, '0')}`;

const failsWith = (code: string) => ({ response: { code } });

describe('請假、加班與補打卡從申請到核准（PGlite）', () => {
  let client: PGlite;
  let service: AttendanceRequestsService;
  let shifts: AttendanceShiftsService;
  let parental: AttendanceParentalService;
  let leaves: AttendanceLeavesService;
  const events = new EventEmitter2();

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(db as never, { migrationsFolder: './drizzle' });
    shifts = new AttendanceShiftsService(db, new EventEmitter2());
    parental = new AttendanceParentalService(db, new EventEmitter2());
    leaves = new AttendanceLeavesService(db);
    service = new AttendanceRequestsService(db, shifts, leaves, events);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-04-01T00:00:00+08:00'));
    await client.exec(`
      truncate organization, "user", statutory_holiday cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email, lang) values
        ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
        ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
        ('bob', 'Bob', 'Bob', 'bob@example.com', 'zh-TW');
      insert into member (id, organization_id, user_id, role, created_at) values
        ('m-owner', 'org', 'owner', 'owner', now()),
        ('m-amy', 'org', 'amy', 'member', now()),
        ('m-bob', 'org', 'bob', 'member', now());
      insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips, overtime_agreed_from)
      values ('org', 25, 121, 100, '{}', '2026-01-01');
      insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at) values
        ('amy', 'org', 'amy', '1990-01-01', '2025-01-01T00:00:00+08:00'),
        ('bob', 'org', 'bob', '1990-01-01', '2025-01-01T00:00:00+08:00');
      insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent, requires_balance) values
        ('annual', 'org', '特休', 'annual', null, null),
        ('personal', 'org', '事假', 'personal', null, null),
        ('sick', 'org', '病假', 'sick', null, null),
        ('hospitalSick', 'org', '住院病假', 'hospitalSick', null, null),
        ('menstrual', 'org', '生理假', 'menstrual', null, null),
        ('marriage', 'org', '婚假', 'marriage', null, null),
        ('parental', 'org', '育嬰留職停薪', 'parental', null, null),
        ('birthday', 'org', '生日假', 'custom', 100, true);
      insert into attendance_leave_balance (id, organization_id, employee_id, leave_type_id, year, granted_minutes)
      values ('birthday-2026', 'org', 'amy', 'birthday', 2026, ${DAY_MINUTES});
    `);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const addPunches = async (
    date: string,
    clocked: string[],
    employeeId = 'amy',
  ) => {
    const id = `${employeeId}-${date}`;
    for (const [index, time] of clocked.entries())
      await client.query(
        `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, received_at, latitude, longitude, accuracy, source_ip, idempotency_key)
         values ($1, 'org', $2, $3, $4, $5, $5, 25, 121, 5, '203.0.113.1', $1)`,
        [
          `${id}-${index}`,
          employeeId,
          id,
          index ? 'clockOut' : 'clockIn',
          at(date, time),
        ],
      );
  };

  const addShift = async (
    date: string,
    {
      clocked,
      dayKind = 'workday',
      employeeId = 'amy',
    }: {
      clocked?: [string, string];
      dayKind?: string;
      employeeId?: string;
    } = {},
  ) => {
    const id = `${employeeId}-${date}`;
    await client.query(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind)
       values ($1, 'org', $2, $3, $4, $5)`,
      [id, employeeId, at(date, '09:00'), at(date, '17:00'), dayKind],
    );
    if (clocked) await addPunches(date, clocked, employeeId);

    return id;
  };

  const askLeave = (
    leaveTypeId: string,
    date: string,
    actor = amy,
    [startsAt, endsAt]: [string, string] = ['09:00', '17:00'],
  ) =>
    service.createRequest(actor, {
      endsAt: at(date, endsAt),
      kind: 'leave',
      leaveTypeId,
      reason: '家裡有事',
      startsAt: at(date, startsAt),
    });

  const approve = (id: string, dto: Partial<ReviewAttendanceRequestDto> = {}) =>
    service.review(owner, id, { status: 'approved', ...dto });

  const reject = (id: string) =>
    service.review(owner, id, { reason: '當天人手不足', status: 'rejected' });

  const askOvertime = (
    date: string,
    [startsAt, endsAt]: [string, string] = ['17:00', '19:00'],
  ) =>
    service.createRequest(amy, {
      endsAt: at(date, endsAt),
      kind: 'overtime',
      reason: '收店',
      shiftId: `amy-${date}`,
      startsAt: at(date, startsAt),
    });

  const birthdayUsed = async () =>
    (
      await client.query<{ used_minutes: number }>(
        `select used_minutes from attendance_leave_balance where id = 'birthday-2026'`,
      )
    ).rows[0].used_minutes;

  describe('請假', () => {
    it('核准後記下班內時數和給薪比例，同一段時間不能再請', async () => {
      await addShift(march(2));
      const { id, status } = await askLeave('annual', march(2));
      expect(status).toBe('pending');

      await expect(askLeave('personal', march(2))).rejects.toMatchObject(
        failsWith('overlappingLeave'),
      );
      await expect(approve(id)).resolves.toMatchObject({
        leaveMinutes: DAY_MINUTES,
        paidPercent: 100,
        reviewedBy: 'owner',
        status: 'approved',
      });
      await expect(approve(id)).rejects.toMatchObject(
        failsWith('requestAlreadyReviewed'),
      );
    });

    it('沒排班的時間不能請假', async () => {
      await expect(askLeave('annual', march(3))).rejects.toMatchObject(
        failsWith('leaveOutsideShift'),
      );
    });

    it('試算回傳會扣的時數，不建立申請', async () => {
      await addShift(march(2));
      await addShift(march(3));
      const estimate = (
        leaveTypeId: string,
        startsAt: string,
        endsAt: string,
      ) => service.estimateLeave(amy, { endsAt, leaveTypeId, startsAt });

      await expect(
        estimate('annual', at(march(2), '00:00'), at(march(3), '00:00')),
      ).resolves.toEqual({ calendarLeave: false, minutes: DAY_MINUTES });
      await expect(
        estimate('annual', at(march(2), '00:00'), at(march(4), '00:00')),
      ).resolves.toEqual({ calendarLeave: false, minutes: DAY_MINUTES * 2 });
      await expect(
        estimate('annual', at(march(2), '09:00'), at(march(2), '11:00')),
      ).resolves.toEqual({ calendarLeave: false, minutes: 120 });
      await expect(
        estimate('annual', at(march(4), '00:00'), at(march(5), '00:00')),
      ).rejects.toMatchObject(failsWith('leaveOutsideShift'));
      await expect(
        client.query('select id from attendance_request'),
      ).resolves.toMatchObject({ rows: [] });
    });

    it('休息日與國定假日的班不能請特休，但可以請病假', async () => {
      await addShift(march(6));
      await addShift(march(7), { dayKind: 'restDay' });
      await expect(askLeave('annual', march(7))).rejects.toMatchObject(
        failsWith('annualLeaveOnDayOff'),
      );
      await expect(
        service.createRequest(amy, {
          endsAt: at(march(7), '17:00'),
          kind: 'leave',
          leaveTypeId: 'annual',
          reason: '家裡有事',
          startsAt: at(march(6), '09:00'),
        }),
      ).rejects.toMatchObject(failsWith('annualLeaveOnDayOff'));

      const { id } = await askLeave('sick', march(7));
      await expect(approve(id)).resolves.toMatchObject({
        leaveMinutes: DAY_MINUTES,
        paidPercent: 50,
      });
    });

    it('已核准特休的班不能再指定為國定假日的補假日', async () => {
      await client.exec(
        `insert into statutory_holiday (date, name) values ('2026-03-08', '測試假日');
         update attendance_employee set regular_leave_weekday = 0, rest_day_weekday = 6 where id = 'amy';`,
      );
      const shiftId = await addShift(march(9));
      const { id } = await askLeave('annual', march(9));
      await approve(id);
      const substitute = () =>
        leaves.createHolidaySubstitute(owner, {
          employeeId: 'amy',
          holidayDate: march(8),
          shiftId,
        });
      await expect(substitute()).rejects.toMatchObject(
        failsWith('annualLeaveOnDayOff'),
      );

      await service.withdraw(amy, id);
      await approve(id);
      await expect(substitute()).resolves.toHaveProperty('id');

      await client.query(
        `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind)
         values ('evening', 'org', 'amy', $1, $2, 'holiday')`,
        [at(march(9), '18:00'), at(march(9), '20:00')],
      );
      await client.exec(
        `update attendance_shift set status = 'cancelled' where id = '${shiftId}';
         update attendance_shift set day_kind = 'workday' where id = 'evening';`,
      );
      const evening = await askLeave('annual', march(9), amy, [
        '18:00',
        '20:00',
      ]);
      await approve(evening.id);
      await expect(shifts.restoreShift(owner, shiftId)).rejects.toMatchObject(
        failsWith('annualLeaveOnDayOff'),
      );
    });

    it('滿一年有 7 天特休，第 8 天不能核准', async () => {
      const ids: string[] = [];
      for (const day of [2, 3, 4, 5, 6, 9, 10, 11]) {
        await addShift(march(day));
        ids.push((await askLeave('annual', march(day))).id);
      }
      for (const id of ids.slice(0, 7)) await approve(id);

      await expect(approve(ids[7])).rejects.toMatchObject(
        failsWith('insufficientLeaveBalance'),
      );
    });

    it('自訂假核准時扣額度，用完不能再核准；撤假核准後把額度還回去', async () => {
      await addShift(march(2));
      await addShift(march(3));
      const first = await askLeave('birthday', march(2));
      const second = await askLeave('birthday', march(3));
      expect(await birthdayUsed()).toBe(0);
      await approve(first.id);
      expect(await birthdayUsed()).toBe(DAY_MINUTES);
      await expect(approve(second.id)).rejects.toMatchObject(
        failsWith('insufficientLeaveBalance'),
      );

      await service.withdraw(amy, first.id);
      await expect(reject(first.id)).resolves.toMatchObject({
        status: 'approved',
      });
      expect(await birthdayUsed()).toBe(DAY_MINUTES);

      await service.withdraw(amy, first.id);
      await expect(approve(first.id)).resolves.toMatchObject({
        status: 'cancelled',
      });
      expect(await birthdayUsed()).toBe(0);
      await expect(approve(second.id)).resolves.toMatchObject({
        status: 'approved',
      });
    });

    it('還沒審核的申請可以直接撤回，別人的不能動', async () => {
      await addShift(march(2));
      const { id } = await askLeave('annual', march(2));
      await expect(service.withdraw(bob, id)).rejects.toMatchObject(
        failsWith('notFound'),
      );
      await service.withdraw(amy, id);

      await expect(approve(id)).rejects.toMatchObject(
        failsWith('requestAlreadyReviewed'),
      );
      await expect(askLeave('personal', march(2))).resolves.toMatchObject({
        status: 'pending',
      });
    });

    it('病假給半薪；住院病假要先查驗證明才能核准', async () => {
      await addShift(march(2));
      await addShift(march(4));
      const sick = await askLeave('sick', march(2));
      await expect(approve(sick.id)).resolves.toMatchObject({
        leaveMinutes: DAY_MINUTES,
        paidPercent: 50,
      });

      const hospital = await askLeave('hospitalSick', march(4));
      await expect(approve(hospital.id)).rejects.toMatchObject(
        failsWith('medicalCertificateRequired'),
      );
      await expect(
        approve(hospital.id, { medicalCertified: true }),
      ).resolves.toMatchObject({ status: 'approved' });
    });

    it('生理假每月只有一天', async () => {
      await addShift(march(2));
      await addShift(march(20));
      await approve((await askLeave('menstrual', march(2))).id);
      const { id } = await askLeave('menstrual', march(20));

      await expect(approve(id)).rejects.toMatchObject(
        failsWith('menstrualDayLimit'),
      );
    });

    it('婚假核准時一起核給這次的天數', async () => {
      await addShift(march(2));
      const { id } = await askLeave('marriage', march(2));
      await expect(approve(id)).rejects.toMatchObject(
        failsWith('leaveCaseGrantRequired'),
      );

      const approved = await approve(id, {
        leaveCase: {
          endsAt: at('2026-05-28', '00:00'),
          eventDate: at('2026-02-28', '00:00'),
          reference: '結婚登記',
          startsAt: at('2026-02-28', '00:00'),
        },
      });
      expect(approved).toMatchObject({
        leaveMinutes: DAY_MINUTES,
        paidPercent: 100,
      });
      const { rows } = await client.query(
        `select granted_minutes, employee_id from attendance_leave_case where id = $1`,
        [approved.leaveCaseId],
      );
      expect(rows).toEqual([
        { employee_id: 'amy', granted_minutes: 8 * DAY_MINUTES },
      ]);
    });

    it('產假的給薪比例更正後，已核准的請假一起更新', async () => {
      const leaveCase = {
        employeeId: 'amy',
        endsAt: at('2026-04-27', '00:00'),
        eventDate: at('2026-03-02', '00:00'),
        leaveTypeId: 'maternity',
        reason: '生產',
        reference: '出生證明',
        startsAt: at('2026-03-02', '00:00'),
      };
      await client.exec(`
        insert into attendance_leave_type (id, organization_id, name, statutory_kind) values ('maternity', 'org', '產假', 'maternity');
        insert into payroll_terms (id, organization_id, employee_id, effective_from, version, terms)
        values ('terms', 'org', 'amy', '2025-01-01', 1, '{"salaryType":"monthly","salaryCents":"3000000","allowanceCents":"0"}');
        update attendance_employee set hired_at = '2025-12-01T00:00:00+08:00' where id = 'amy';
      `);
      const { id, paidPercent } = await leaves.createLeaveCase(
        owner,
        leaveCase,
      );
      expect(paidPercent).toBe(50);
      await client.query(
        `insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason, leave_type_id, leave_case_id, leave_minutes, paid_percent)
         values ('maternity-leave', 'org', 'amy', 'leave', 'approved', $1, $2, '生產', 'maternity', $3, $4, 50)`,
        [leaveCase.startsAt, leaveCase.endsAt, id, 56 * 1440],
      );

      await client.exec(
        `update attendance_employee set hired_at = '2025-01-01T00:00:00+08:00' where id = 'amy'`,
      );
      await leaves.updateLeaveCase(owner, id, leaveCase);

      const { rows } = await client.query(
        `select paid_percent from attendance_request where id = 'maternity-leave'`,
      );
      expect(rows).toEqual([{ paid_percent: 100 }]);
    });

    it('10/1 後仍在請假期間的婚假重新儲存後改為 14 天，8 天已請完的不補', async () => {
      const leaveCase = {
        employeeId: 'amy',
        endsAt: at('2026-11-20', '00:00'),
        eventDate: at('2026-08-20', '00:00'),
        extensionAgreed: false,
        leaveTypeId: 'marriage',
        reason: '結婚',
        reference: '結婚登記',
        startsAt: at('2026-08-20', '00:00'),
      };
      const { id } = await leaves.createLeaveCase(owner, leaveCase);
      await client.query(
        `update attendance_leave_case set granted_minutes = $2 where id = $1`,
        [id, 8 * DAY_MINUTES],
      );
      await client.query(
        `insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason, leave_type_id, leave_case_id, leave_minutes)
         values ('used', 'org', 'amy', 'leave', 'approved', $1, $2, '結婚', 'marriage', $3, $4)`,
        [
          at('2026-09-01', '09:00'),
          at('2026-09-10', '17:00'),
          id,
          7 * DAY_MINUTES,
        ],
      );
      await client.exec(
        `insert into payroll_statement (id, organization_id, employee_id, employee_name, month, idempotency_key, status, snapshot, reason, created_by, paid_on)
         values ('september', 'org', 'amy', 'Amy', '2026-09', 'september', 'published', '{}', '', 'owner', '2026-10-05')`,
      );
      await expect(
        leaves.updateLeaveCase(owner, id, leaveCase),
      ).resolves.toMatchObject({ grantedMinutes: 14 * DAY_MINUTES });

      await client.query(
        `update attendance_leave_case set granted_minutes = $2 where id = $1`,
        [id, 8 * DAY_MINUTES],
      );
      await client.query(
        `update attendance_request set leave_minutes = $1 where id = 'used'`,
        [8 * DAY_MINUTES],
      );
      await expect(
        leaves.updateLeaveCase(owner, id, leaveCase),
      ).resolves.toMatchObject({ grantedMinutes: 8 * DAY_MINUTES });
    });

    it('婚假要在結婚後 3 個月內請完，雇主同意後放寬到 1 年', async () => {
      const leaveCase = {
        employeeId: 'amy',
        endsAt: at('2027-10-15', '00:00'),
        eventDate: at('2026-10-15', '00:00'),
        leaveTypeId: 'marriage',
        reason: '結婚',
        reference: '結婚登記',
        startsAt: at('2026-10-15', '00:00'),
      };
      await expect(
        leaves.createLeaveCase(owner, leaveCase),
      ).rejects.toMatchObject(failsWith('invalidLeaveCase'));
      await expect(
        leaves.createLeaveCase(owner, { ...leaveCase, extensionAgreed: true }),
      ).resolves.toMatchObject({ grantedMinutes: 14 * DAY_MINUTES });
    });

    it('員工只看得到自己的申請', async () => {
      await addShift(march(2));
      await addShift(march(2), { employeeId: 'bob' });
      const mine = await askLeave('annual', march(2));
      await askLeave('annual', march(2), bob);

      const { data, total } = await service.requests(amy, {}, true);
      expect(total).toBe(1);
      expect(data[0]).toMatchObject({ id: mine.id, leaveTypeName: '特休' });
    });
  });

  describe('加班', () => {
    it('緊接班後的加班可以申請並核准，同一班不能重複申請', async () => {
      await addShift(march(2));
      const { id } = await askOvertime(march(2));
      await expect(askOvertime(march(2))).rejects.toMatchObject(
        failsWith('pendingRequestExists'),
      );

      await expect(approve(id)).resolves.toMatchObject({
        kind: 'overtime',
        status: 'approved',
      });
    });

    it('和班次沒有接在一起、或一天超過 12 小時的加班不能申請', async () => {
      await addShift(march(2));
      await expect(
        askOvertime(march(2), ['18:00', '19:00']),
      ).rejects.toMatchObject(failsWith('invalidInterval'));
      await expect(
        askOvertime(march(2), ['17:00', '22:00']),
      ).rejects.toMatchObject(failsWith('dailyHoursExceeded'));
    });

    it('當月加班滿 46 小時後不能再申請', async () => {
      const days = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 16, 17];
      for (const day of days) await addShift(march(day));
      for (const day of days.slice(0, 11))
        await approve((await askOvertime(march(day), ['17:00', '21:00'])).id);

      await expect(
        askOvertime(march(17), ['17:00', '20:00']),
      ).rejects.toMatchObject(failsWith('monthlyOvertimeExceeded'));
      await expect(
        askOvertime(march(17), ['17:00', '19:00']),
      ).resolves.toMatchObject({ status: 'pending' });
    });

    it('例假出勤要填事由、報備和至少 24 小時的補假', async () => {
      await addShift(march(8), { dayKind: 'regularLeave' });
      const { id } = await askOvertime(march(8), ['09:00', '17:00']);
      const emergency = {
        cause: 'disaster' as const,
        makeupEndsAt: at(march(10), '00:00'),
        makeupStartsAt: at(march(9), '00:00'),
        reportedAt: at(march(8), '10:00'),
      };

      await expect(approve(id)).rejects.toMatchObject(
        failsWith('emergencyDetailsRequired'),
      );
      await expect(
        approve(id, {
          emergency: { ...emergency, makeupEndsAt: at(march(9), '23:00') },
        }),
      ).rejects.toMatchObject(failsWith('invalidEmergencyDetails'));
      await approve(id, { emergency });

      const { rows } = await client.query(
        `select status, emergency from attendance_request where id = $1`,
        [id],
      );
      expect(rows).toEqual([{ emergency, status: 'approved' }]);
    });

    it('一次核准多班的排班外時數', async () => {
      const ids = [
        await addShift(march(2), { clocked: ['09:00', '18:00'] }),
        await addShift(march(3), { clocked: ['08:00', '17:00'] }),
        await addShift(march(4), { clocked: ['09:00', '17:00'] }),
      ];

      await expect(
        service.reviewExtraWorkBatch(owner, { ids, status: 'approved' }),
      ).resolves.toMatchObject({
        skipped: [{ id: ids[2], reason: 'invalidInterval' }],
        succeeded: ids.slice(0, 2),
      });
      const { rows } = await client.query(
        `select shift_id, status, extract(epoch from (ends_at - starts_at))::int / 60 as minutes
         from attendance_request order by shift_id`,
      );
      expect(rows).toEqual(
        ids
          .slice(0, 2)
          .map((shift_id) => ({ minutes: 60, shift_id, status: 'approved' })),
      );
    });
  });

  describe('取消已核准的加班', () => {
    beforeEach(() =>
      client.exec(
        `insert into statutory_holiday (date, name) values ('2026-01-01', '開國紀念日')`,
      ),
    );

    const approvedOvertime = async () => {
      vi.setSystemTime(new Date(at(march(2), '08:30')));
      await addShift(march(2));
      const { id } = await askOvertime(march(2));
      await approve(id);
      return id;
    };
    const statusOf = async (id: string) =>
      (
        await client.query<{ status: string }>(
          `select status from attendance_request where id = $1`,
          [id],
        )
      ).rows[0].status;

    it('開始前可以申請取消，主管核准後班次就能取消', async () => {
      const id = await approvedOvertime();
      await expect(
        shifts.cancelShift(owner, `amy-${march(2)}`, { reason: '提早打烊' }),
      ).rejects.toMatchObject(failsWith('shiftHasRecords'));
      await service.withdraw(amy, id);
      expect(await statusOf(id)).toBe('cancellationPending');

      await expect(approve(id)).resolves.toMatchObject({
        reviewedBy: 'owner',
        status: 'cancelled',
      });
      await expect(approve(id)).rejects.toMatchObject(
        failsWith('requestAlreadyReviewed'),
      );
      const { rows } = await client.query(
        `select changes from attendance_audit where resource_id = $1 and action = 'overtime.cancelReview'`,
        [id],
      );
      expect(rows).toEqual([{ changes: { reason: '', status: 'cancelled' } }]);
      await expect(
        shifts.cancelShift(owner, `amy-${march(2)}`, { reason: '提早打烊' }),
      ).resolves.toBeDefined();
    });

    it('待審期間仍佔用工時上限，駁回後維持原本的加班', async () => {
      const id = await approvedOvertime();
      await service.withdraw(amy, id);
      await expect(
        askOvertime(march(2), ['17:00', '21:30']),
      ).rejects.toMatchObject(failsWith('dailyHoursExceeded'));
      await expect(reject(id)).resolves.toMatchObject({ status: 'approved' });
    });

    it('加班開始後不能申請取消，待審的只能駁回', async () => {
      const id = await approvedOvertime();
      vi.setSystemTime(new Date(at(march(2), '17:00')));
      await expect(service.withdraw(amy, id)).rejects.toMatchObject(
        failsWith('overtimeStarted'),
      );

      vi.setSystemTime(new Date(at(march(2), '16:00')));
      await service.withdraw(amy, id);
      vi.setSystemTime(new Date(at(march(2), '17:30')));
      await expect(approve(id)).rejects.toMatchObject(
        failsWith('overtimeStarted'),
      );
      await expect(reject(id)).resolves.toMatchObject({ status: 'approved' });
    });

    it('班前的加班在上班打卡後不能取消', async () => {
      vi.setSystemTime(new Date(at(march(2), '06:00')));
      await addShift(march(2));
      const { id } = await askOvertime(march(2), ['07:00', '09:00']);
      await approve(id);
      vi.setSystemTime(new Date(at(march(2), '06:50')));
      await addPunches(march(2), ['06:50']);

      await expect(service.withdraw(amy, id)).rejects.toMatchObject(
        failsWith('overtimeStarted'),
      );
    });

    it('核准取消後釋出工時上限，並以加班取消通知', async () => {
      const id = await approvedOvertime();
      const beforeShift = () => askOvertime(march(2), ['06:00', '09:00']);
      await expect(beforeShift()).rejects.toMatchObject(
        failsWith('dailyHoursExceeded'),
      );
      const emit = vi.spyOn(events, 'emit');
      await service.withdraw(amy, id);
      await approve(id);
      expect(emit.mock.calls).toEqual([
        [
          'attendance.request.submitted',
          expect.objectContaining({ kind: 'overtimeCancellation' }),
        ],
        [
          'attendance.request.reviewed',
          expect.objectContaining({
            kind: 'overtimeCancellation',
            status: 'approved',
          }),
        ],
      ]);
      await expect(beforeShift()).resolves.toMatchObject({ status: 'pending' });
    });

    it('待審時已做的加班不會變成另一筆未核准的時數', async () => {
      const id = await approvedOvertime();
      await service.withdraw(amy, id);
      vi.setSystemTime(new Date(at(march(3), '09:00')));
      await addPunches(march(2), ['09:00', '19:00']);

      const [shift] = (await shifts.shifts(owner, {}, false)).data;
      expect(shift.unreviewedOvertime).toEqual([]);
      await expect(
        service.reviewExtraWork(owner, `amy-${march(2)}`, {
          endsAt: at(march(2), '19:00'),
          startsAt: at(march(2), '17:00'),
          status: 'approved',
        }),
      ).rejects.toMatchObject(failsWith('pendingRequestExists'));
    });

    it('待審時例假加班的補休時段仍不能排班', async () => {
      vi.setSystemTime(new Date(at(march(1), '00:00')));
      const shiftId = await addShift(march(8), { dayKind: 'regularLeave' });
      const id = 'emergency';
      await client.query(
        `insert into attendance_request (id, organization_id, employee_id, shift_id, kind, status, starts_at, ends_at, reason, emergency)
         values ($1, 'org', 'amy', $2, 'overtime', 'approved', '${at(march(8), '09:00')}', '${at(march(8), '17:00')}', '搶修', $3)`,
        [
          id,
          shiftId,
          JSON.stringify({
            makeupEndsAt: at(march(10), '00:00'),
            makeupStartsAt: at(march(9), '00:00'),
          }),
        ],
      );
      await service.withdraw(amy, id);

      const makeupDay = () =>
        shifts.createShifts(owner, [
          {
            dayKind: 'workday',
            employeeId: 'amy',
            endsAt: at(march(9), '17:00'),
            startsAt: at(march(9), '09:00'),
          },
        ]);
      await expect(makeupDay()).rejects.toMatchObject(
        failsWith('reservedMakeupRest'),
      );
      await approve(id);
      await expect(makeupDay()).resolves.toBeDefined();
    });
  });

  describe('主管提出撤銷已核准的加班', () => {
    const reason = '客人取消包場';

    beforeEach(async () => {
      await client.exec(
        `insert into statutory_holiday (date, name) values ('2026-01-01', '開國紀念日');
         insert into "user" (id, name, first_name, email, lang) values ('admin', 'Admin', 'Admin', 'admin@example.com', 'zh-TW');
         insert into member (id, organization_id, user_id, role, created_at) values ('m-admin', 'org', 'admin', 'admin', now());
         insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at) values ('owner', 'org', 'owner', '1990-01-01', '2025-01-01T00:00:00+08:00');`,
      );
      vi.setSystemTime(new Date(at(march(2), '08:30')));
    });

    const approvedOvertime = async () => {
      await addShift(march(2));
      const { id } = await askOvertime(march(2));
      await approve(id);
      return id;
    };
    const requestOf = async (id: string) =>
      (await service.requests(owner, {}, false)).data.find(
        (request) => request.id === id,
      );

    it('員工同意後才撤銷，釋出工時上限，班次也能取消', async () => {
      const id = await approvedOvertime();
      const emit = vi.spyOn(events, 'emit');
      await service.requestOvertimeRevocation(owner, id, { reason });
      expect(await requestOf(id)).toMatchObject({
        revocationReason: reason,
        revocationRequestedBy: 'owner',
        revocationStatus: 'pending',
        status: 'approved',
      });
      const beforeShift = () => askOvertime(march(2), ['06:00', '09:00']);
      await expect(beforeShift()).rejects.toMatchObject(
        failsWith('dailyHoursExceeded'),
      );

      await service.reviewOvertimeRevocation(amy, id, { status: 'approved' });
      expect(await requestOf(id)).toMatchObject({
        revocationStatus: 'approved',
        status: 'cancelled',
      });
      expect(emit.mock.calls).toEqual([
        [
          'attendance.overtimeRevocation.requested',
          expect.objectContaining({
            employeeId: 'amy',
            reason,
            requesterUserId: 'owner',
          }),
        ],
        [
          'attendance.overtimeRevocation.reviewed',
          expect.objectContaining({
            requesterUserId: 'owner',
            status: 'approved',
          }),
        ],
      ]);
      const { rows } = await client.query(
        `select action, actor_id, changes from attendance_audit where resource_id = $1 and action like 'overtime.%' order by created_at`,
        [id],
      );
      expect(rows).toEqual([
        {
          action: 'overtime.revocationRequest',
          actor_id: 'owner',
          changes: { revocationReason: reason },
        },
        {
          action: 'overtime.revocationReview',
          actor_id: 'amy',
          changes: { revocationStatus: 'approved' },
        },
      ]);
      const { id: retry } = await beforeShift();
      await service.withdraw(amy, retry);
      await expect(
        shifts.cancelShift(owner, `amy-${march(2)}`, { reason }),
      ).resolves.toBeDefined();
    });

    it('員工不同意就維持原本的加班，主管可以再提一次', async () => {
      const id = await approvedOvertime();
      await service.requestOvertimeRevocation(owner, id, { reason });
      await expect(
        service.requestOvertimeRevocation(owner, id, { reason }),
      ).rejects.toMatchObject(failsWith('overtimeRevocationPending'));

      await service.reviewOvertimeRevocation(amy, id, { status: 'rejected' });
      expect(await requestOf(id)).toMatchObject({
        revocationStatus: 'rejected',
        status: 'approved',
      });
      await expect(
        service.reviewOvertimeRevocation(amy, id, { status: 'approved' }),
      ).rejects.toMatchObject(failsWith('requestAlreadyReviewed'));

      await service.requestOvertimeRevocation(owner, id, { reason });
      expect(await requestOf(id)).toMatchObject({
        revocationStatus: 'pending',
      });
    });

    it('等員工回覆時，員工要先回覆才能自己申請取消', async () => {
      const id = await approvedOvertime();
      await service.requestOvertimeRevocation(owner, id, { reason });
      await expect(service.withdraw(amy, id)).rejects.toMatchObject(
        failsWith('overtimeRevocationPending'),
      );
    });

    it('加班開始後不能提出，沒回覆的也不能再同意', async () => {
      const id = await approvedOvertime();
      vi.setSystemTime(new Date(at(march(2), '17:00')));
      await expect(
        service.requestOvertimeRevocation(owner, id, { reason }),
      ).rejects.toMatchObject(failsWith('overtimeStarted'));

      vi.setSystemTime(new Date(at(march(2), '16:00')));
      await service.requestOvertimeRevocation(owner, id, { reason });
      vi.setSystemTime(new Date(at(march(2), '17:30')));
      await expect(
        service.reviewOvertimeRevocation(amy, id, { status: 'approved' }),
      ).rejects.toMatchObject(failsWith('overtimeStarted'));
      expect(await requestOf(id)).toMatchObject({ status: 'approved' });
    });

    it('只有本人能回覆，主管不能對自己的加班提出', async () => {
      const id = await approvedOvertime();
      await expect(
        service.requestOvertimeRevocation({ ...amy, role: 'admin' }, id, {
          reason,
        }),
      ).rejects.toMatchObject(failsWith('cannotReviewSelf'));
      await service.requestOvertimeRevocation(owner, id, { reason });
      for (const other of [bob, owner])
        await expect(
          service.reviewOvertimeRevocation(other, id, { status: 'approved' }),
        ).rejects.toMatchObject(failsWith('notFound'));
    });

    it('還沒核准的加班與已核准的請假不能提出', async () => {
      await addShift(march(2));
      const { id } = await askOvertime(march(2));
      await expect(
        service.requestOvertimeRevocation(owner, id, { reason }),
      ).rejects.toMatchObject(failsWith('requestAlreadyReviewed'));

      await addShift(march(3));
      const leave = await askLeave('personal', march(3));
      await approve(leave.id);
      await expect(
        service.requestOvertimeRevocation(owner, leave.id, { reason }),
      ).rejects.toMatchObject(failsWith('notFound'));
    });
  });

  describe('工時上限只算實際會上的時數', () => {
    const afternoonLeave = (date: string) =>
      askLeave('personal', date, amy, ['13:00', '17:00']);

    const requestStatus = async (id: string) =>
      (
        await client.query<{ status: string }>(
          `select status from attendance_request where id = $1`,
          [id],
        )
      ).rows[0].status;

    const workMonthlyLimit = async () => {
      const days = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 16];
      for (const day of days) {
        await addShift(march(day));
        await approve((await askOvertime(march(day), ['17:00', '21:00'])).id);
      }
      await addShift(march(17));
    };

    it('加班的每日上限扣掉已核准的請假，待審的不扣', async () => {
      await addShift(march(2));
      const leave = await afternoonLeave(march(2));
      await expect(
        askOvertime(march(2), ['17:00', '22:00']),
      ).rejects.toMatchObject(failsWith('dailyHoursExceeded'));

      await approve(leave.id);
      await expect(
        askOvertime(march(2), ['17:00', '22:00']),
      ).resolves.toMatchObject({ status: 'pending' });
    });

    it('加班的每月上限扣掉已核准的請假，待審的不扣', async () => {
      await workMonthlyLimit();
      const leave = await afternoonLeave(march(17));
      await expect(
        askOvertime(march(17), ['17:00', '21:00']),
      ).rejects.toMatchObject(failsWith('monthlyOvertimeExceeded'));

      await approve(leave.id);
      await expect(
        askOvertime(march(17), ['17:00', '21:00']),
      ).resolves.toMatchObject({ status: 'pending' });
    });

    it('排班的每日上限只扣該員工已核准的請假，待審的不扣', async () => {
      await client.exec(
        `insert into statutory_holiday (date, name) values ('2026-01-01', '開國紀念日')`,
      );
      await addShift(march(2));
      await addShift(march(2), { employeeId: 'bob' });
      const evening = (employeeId: string) =>
        shifts.createShifts(owner, [
          {
            dayKind: 'workday',
            employeeId,
            endsAt: at(march(2), '22:30'),
            startsAt: at(march(2), '17:30'),
          },
        ]);
      const leave = await afternoonLeave(march(2));
      await expect(evening('amy')).rejects.toMatchObject(
        failsWith('scheduledDailyHoursExceeded'),
      );

      await approve(leave.id);
      await expect(evening('bob')).rejects.toMatchObject(
        failsWith('scheduledDailyHoursExceeded'),
      );
      await expect(evening('amy')).resolves.toBeDefined();
    });

    it('排班的每月上限扣掉已核准的請假', async () => {
      await client.exec(
        `insert into statutory_holiday (date, name) values ('2026-01-01', '開國紀念日')`,
      );
      await workMonthlyLimit();
      const evening = () =>
        shifts.createShifts(owner, [
          {
            dayKind: 'workday',
            employeeId: 'amy',
            endsAt: at(march(17), '21:00'),
            startsAt: at(march(17), '17:30'),
          },
        ]);
      await expect(evening()).rejects.toMatchObject(
        failsWith('monthlyOvertimeExceeded'),
      );

      await approve((await afternoonLeave(march(17))).id);
      await expect(evening()).resolves.toBeDefined();
    });

    it('已結束的班沒做到的加班不佔每月上限，漏打下班卡或補打卡待審時照排定時間計算', async () => {
      await workMonthlyLimit();
      const ask = () => askOvertime(march(17), ['17:00', '21:00']);
      await addPunches(march(16), ['08:55']);
      await expect(ask()).rejects.toMatchObject(
        failsWith('monthlyOvertimeExceeded'),
      );

      const correction = await service.createRequest(amy, {
        correctedEvents: [
          { action: 'clockIn', occurredAt: at(march(16), '08:55') },
          { action: 'clockOut', occurredAt: at(march(16), '18:00') },
        ],
        endsAt: at(march(16), '18:00'),
        kind: 'correction',
        reason: '忘記打下班卡',
        shiftId: `amy-${march(16)}`,
        startsAt: at(march(16), '08:55'),
      });
      await expect(ask()).rejects.toMatchObject(
        failsWith('monthlyOvertimeExceeded'),
      );

      await approve(correction.id);
      await expect(ask()).resolves.toMatchObject({ status: 'pending' });
    });

    it('還沒結束的班照排定時間計算每月上限', async () => {
      await workMonthlyLimit();
      await addPunches(march(16), ['09:00', '12:00']);
      vi.setSystemTime(new Date(at(march(16), '12:30')));
      await expect(
        askOvertime(march(17), ['17:00', '21:00']),
      ).rejects.toMatchObject(failsWith('monthlyOvertimeExceeded'));
    });

    it('實際工時只計已申請的加班，班外多打的時數不算', async () => {
      await workMonthlyLimit();
      await addPunches(march(16), ['07:00', '21:00']);
      await expect(
        askOvertime(march(17), ['17:00', '20:00']),
      ).rejects.toMatchObject(failsWith('monthlyOvertimeExceeded'));
      await expect(
        askOvertime(march(17), ['17:00', '19:00']),
      ).resolves.toMatchObject({ status: 'pending' });
    });

    it('已打下班卡的班再申請加班，申請的時段仍全額計入每日與每月上限', async () => {
      await workMonthlyLimit();
      await addPunches(march(17), ['09:00', '17:00']);
      await expect(
        askOvertime(march(17), ['17:00', '23:00']),
      ).rejects.toMatchObject(failsWith('dailyHoursExceeded'));
      await expect(
        askOvertime(march(17), ['17:00', '20:00']),
      ).rejects.toMatchObject(failsWith('monthlyOvertimeExceeded'));
    });

    it('休息日早退只計實際工時，不佔滿每月上限', async () => {
      await workMonthlyLimit();
      await client.exec(
        `delete from attendance_request where shift_id in ('amy-${march(16)}', 'amy-${march(13)}')`,
      );
      await addShift(march(14), { dayKind: 'restDay' });
      const ask = () => askOvertime(march(17), ['17:00', '21:00']);
      await expect(ask()).rejects.toMatchObject(
        failsWith('monthlyOvertimeExceeded'),
      );

      await addPunches(march(14), ['09:00', '12:00']);
      await expect(ask()).resolves.toMatchObject({ status: 'pending' });
    });

    it('同一天早退的班照實際工時計算排班的每日上限', async () => {
      await client.exec(
        `insert into statutory_holiday (date, name) values ('2026-01-01', '開國紀念日')`,
      );
      await addShift(march(2));
      const evening = () =>
        shifts.createShifts(owner, [
          {
            dayKind: 'workday',
            employeeId: 'amy',
            endsAt: at(march(2), '22:30'),
            startsAt: at(march(2), '17:30'),
          },
        ]);
      await expect(evening()).rejects.toMatchObject(
        failsWith('scheduledDailyHoursExceeded'),
      );

      await addPunches(march(2), ['09:00', '13:00']);
      await expect(evening()).resolves.toBeDefined();
    });

    it('撤假後當日超過 12 小時就不能核准撤假，仍可駁回', async () => {
      vi.setSystemTime(new Date(at(march(1), '00:00')));
      await addShift(march(2));
      const leave = await afternoonLeave(march(2));
      await approve(leave.id);
      await approve((await askOvertime(march(2), ['17:00', '22:00'])).id);
      await service.withdraw(amy, leave.id);

      await expect(approve(leave.id)).rejects.toMatchObject(
        failsWith('scheduledDailyHoursExceeded'),
      );
      expect(await requestStatus(leave.id)).toBe('cancellationPending');
      await expect(reject(leave.id)).resolves.toMatchObject({
        status: 'approved',
      });
    });

    it('撤假後超過當月加班上限就不能核准撤假', async () => {
      vi.setSystemTime(new Date(at(march(1), '00:00')));
      await workMonthlyLimit();
      const leave = await afternoonLeave(march(17));
      await approve(leave.id);
      await approve((await askOvertime(march(17), ['17:00', '21:00'])).id);
      await service.withdraw(amy, leave.id);

      await expect(approve(leave.id)).rejects.toMatchObject(
        failsWith('monthlyOvertimeExceeded'),
      );
      expect(await requestStatus(leave.id)).toBe('cancellationPending');
    });

    it('已開始的班撤假會超過 12 小時，仍可核准撤假', async () => {
      await addShift(march(2));
      const leave = await afternoonLeave(march(2));
      await approve(leave.id);
      await approve((await askOvertime(march(2), ['17:00', '22:00'])).id);
      await service.withdraw(amy, leave.id);

      vi.setSystemTime(new Date(at(march(2), '09:30')));
      await expect(approve(leave.id)).resolves.toMatchObject({
        status: 'cancelled',
      });
    });

    it('同一筆假跨到還沒開始的班時，已開始的班加回的時數不算進這次的增加', async () => {
      vi.setSystemTime(new Date(at(march(1), '00:00')));
      await addShift(march(2));
      await addShift(march(3));
      const leave = await service.createRequest(amy, {
        endsAt: at(march(3), '17:00'),
        kind: 'leave',
        leaveTypeId: 'personal',
        reason: '家裡有事',
        startsAt: at(march(2), '13:00'),
      });
      await approve(leave.id);
      await approve((await askOvertime(march(2), ['17:00', '22:00'])).id);
      await service.withdraw(amy, leave.id);

      vi.setSystemTime(new Date(at(march(2), '09:30')));
      await expect(approve(leave.id)).resolves.toMatchObject({
        status: 'cancelled',
      });
    });

    it.each([
      [
        '當月加班已超過上限',
        'monthlyOvertimeExceeded',
        `update attendance_request set ends_at = ends_at + interval '3 hours' where kind = 'overtime' and starts_at < '2026-03-17'`,
      ],
      [
        '當月有加班早於同意日',
        'overtimeAgreementRequired',
        `update attendance_settings set overtime_agreed_from = '2026-03-20'`,
      ],
    ])(
      '%s，撤假沒有增加加班就可以核准，有增加就擋下',
      async (_, code, exceed) => {
        vi.setSystemTime(new Date(at(march(1), '00:00')));
        await workMonthlyLimit();
        await addShift(march(18));
        const idle = await afternoonLeave(march(17));
        const busy = await afternoonLeave(march(18));
        await approve(idle.id);
        await approve(busy.id);
        await approve((await askOvertime(march(18), ['17:00', '20:00'])).id);
        await client.exec(exceed);
        await service.withdraw(amy, idle.id);
        await service.withdraw(amy, busy.id);

        await expect(approve(idle.id)).resolves.toMatchObject({
          status: 'cancelled',
        });
        await expect(approve(busy.id)).rejects.toMatchObject(failsWith(code));
      },
    );

    it('跨日班只有隔天的時段請假，撤假後超過 12 小時仍擋下', async () => {
      vi.setSystemTime(new Date(at(march(1), '00:00')));
      const shiftId = await addShift(march(2));
      await client.query(
        `update attendance_shift set starts_at = $2, ends_at = $3 where id = $1`,
        [shiftId, at(march(2), '22:00'), at(march(3), '06:00')],
      );
      const leave = await askLeave('personal', march(3), amy, [
        '01:00',
        '06:00',
      ]);
      await approve(leave.id);
      await approve(
        (
          await service.createRequest(amy, {
            endsAt: at(march(2), '22:00'),
            kind: 'overtime',
            reason: '備料',
            shiftId,
            startsAt: at(march(2), '17:00'),
          })
        ).id,
      );
      await service.withdraw(amy, leave.id);

      await expect(approve(leave.id)).rejects.toMatchObject(
        failsWith('scheduledDailyHoursExceeded'),
      );
    });

    it('同一班重疊的加班只算一次', async () => {
      await addShift(march(2));
      await approve((await askOvertime(march(2), ['17:00', '18:00'])).id);

      await expect(
        askOvertime(march(2), ['17:00', '21:30']),
      ).rejects.toMatchObject(failsWith('dailyHoursExceeded'));
      await expect(
        askOvertime(march(2), ['17:00', '21:00']),
      ).resolves.toMatchObject({ status: 'pending' });
    });

    it('育嬰提前復職後當日超過 12 小時就不能核准', async () => {
      vi.setSystemTime(new Date(at(march(1), '00:00')));
      const shiftId = await addShift(march(10));
      await client.query(
        `insert into attendance_request (id, organization_id, employee_id, shift_id, leave_type_id, kind, status, starts_at, ends_at, reason) values
           ('overtime', 'org', 'amy', $1, null, 'overtime', 'approved', '${at(march(10), '17:00')}', '${at(march(10), '22:00')}', '收店'),
           ('leave', 'org', 'amy', null, 'parental', 'leave', 'approved', '${at(march(1), '00:00')}', '${at(march(31), '00:00')}', '育嬰')`,
        [shiftId],
      );
      const reviewReturn = async (day: number) => {
        const id = `return-${day}`;
        await client.query(
          `insert into attendance_parental_return (id, organization_id, employee_id, request_id, original_starts_at, original_ends_at, returns_at, reason)
           values ($1, 'org', 'amy', 'leave', '${at(march(1), '00:00')}', '${at(march(31), '00:00')}', $2, '提前復職')`,
          [id, at(march(day), '00:00')],
        );
        return parental.reviewParentalReturn(owner, id, { status: 'approved' });
      };

      await expect(reviewReturn(9)).rejects.toMatchObject(
        failsWith('scheduledDailyHoursExceeded'),
      );
      await client.exec(`delete from attendance_parental_return`);
      await expect(reviewReturn(11)).resolves.toMatchObject({
        status: 'approved',
      });
    });
  });

  it('核准補打卡後，班次改用補登的時間', async () => {
    const shiftId = await addShift(march(2), { clocked: ['09:00', '12:00'] });
    const shiftOf = async () => (await shifts.shifts(owner, {}, false)).data[0];
    const before = await shiftOf();

    const { id } = await service.createRequest(amy, {
      correctedEvents: [
        { action: 'clockIn', occurredAt: at(march(2), '09:00') },
        { action: 'clockOut', occurredAt: at(march(2), '17:00') },
      ],
      endsAt: at(march(2), '17:00'),
      kind: 'correction',
      reason: '按錯下班',
      shiftId,
      startsAt: at(march(2), '09:00'),
    });
    expect((await shiftOf()).workedSeconds).toBe(before.workedSeconds);
    await approve(id);

    expect(before.workedSeconds).toBe(3 * 3600);
    expect((await shiftOf()).workedSeconds).toBe(8 * 3600);
  });
});
