import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceEmployeesService } from './attendance-employees.service.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import { AttendanceParentalService } from './attendance-parental.service.js';
import { AttendanceRequestsService } from './attendance-requests.service.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';

const owner: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};
const amy: AttendanceActor = { ...owner, role: 'member', userId: 'amy' };

const on = (date: string) => `${date}T00:00:00+08:00`;

const failsWith = (code: string) => ({ response: { code } });

describe('2027 年產假、陪產假、育兒留停和育兒假（PGlite）', () => {
  let client: PGlite;
  let requests: AttendanceRequestsService;
  let parental: AttendanceParentalService;
  let leaves: AttendanceLeavesService;
  let employees: AttendanceEmployeesService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(db as never, { migrationsFolder: './drizzle' });
    parental = new AttendanceParentalService(db, new EventEmitter2());
    leaves = new AttendanceLeavesService(db);
    employees = new AttendanceEmployeesService(db);
    requests = new AttendanceRequestsService(
      db,
      new AttendanceShiftsService(db, new EventEmitter2()),
      leaves,
      new EventEmitter2(),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(on('2027-01-02')));
    await client.exec(`
      truncate organization, "user", statutory_holiday cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email, lang) values
        ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
        ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');
      insert into member (id, organization_id, user_id, role, created_at) values
        ('m-owner', 'org', 'owner', 'owner', now()),
        ('m-amy', 'org', 'amy', 'member', now());
      insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips)
      values ('org', 25, 121, 100, '{}');
      insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at) values
        ('amy', 'org', 'amy', '1990-01-01', '2025-01-01T00:00:00+08:00');
      insert into payroll_terms (id, organization_id, employee_id, effective_from, version, terms)
      values ('terms', 'org', 'amy', '2025-01-01', 1, '{"salaryType":"monthly","salaryCents":"3000000","allowanceCents":"0"}');
      insert into attendance_leave_type (id, organization_id, name, statutory_kind) values
        ('parental', 'org', '育兒留職停薪', 'parental'),
        ('childcare', 'org', '育兒假', 'childcare'),
        ('paternity', 'org', '陪產檢及陪產假', 'paternity'),
        ('maternity', 'org', '產假', 'maternity');
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const addShift = (date: string, dayKind = 'workday') =>
    client.query(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind)
       values ($1, 'org', 'amy', $2, $3, $4)`,
      [date, `${date}T09:00:00+08:00`, `${date}T15:00:00+08:00`, dayKind],
    );

  const ask = (
    leaveTypeId: string,
    leaveCaseId: string,
    startsOn: string,
    endsOn: string,
  ) =>
    requests.createRequest(amy, {
      kind: 'leave',
      leaveTypeId,
      leaveCaseId,
      reason: '照顧子女',
      startsAt: on(startsOn),
      endsAt: on(endsOn),
    });

  const approve = (id: string) =>
    requests.review(owner, id, { status: 'approved' });

  const publish = (month: string) =>
    client.query(
      `insert into payroll_statement (id, organization_id, employee_id, employee_name, month, idempotency_key, status, snapshot, reason, created_by, paid_on)
       values ($1, 'org', 'amy', 'Amy', $1, $1, 'published', '{}', '', 'owner', '2027-01-05')`,
      [month],
    );

  const dayMinutes = (days: number) => days * 1440;

  describe('產假', () => {
    const maternity = (startsOn: string) => ({
      employeeId: 'amy',
      eventDate: on(startsOn),
      leaveTypeId: 'maternity',
      reason: '分娩',
      reference: '出生證明',
      startsAt: on(startsOn),
    });

    it('2027 年分娩給 14 週全薪，8 週後可以提前恢復上班，之後不能再請', async () => {
      const leaveCase = await leaves.createLeaveCase(
        owner,
        maternity('2027-01-01'),
      );
      expect(leaveCase).toMatchObject({
        endsAt: new Date(on('2027-04-09')),
        grantedMinutes: dayMinutes(98),
        paidPercent: 100,
      });
      const { id } = await ask(
        'maternity',
        leaveCase.id,
        '2027-01-01',
        '2027-04-09',
      );
      await approve(id);

      const { data } = await requests.requests(amy, {}, true);
      expect(data[0]).toMatchObject({
        earliestReturnsAt: new Date(on('2027-02-26')),
      });
      await expect(
        parental.createParentalReturn(amy, id, {
          reason: '想早點回來',
          returnsAt: on('2027-02-25'),
        }),
      ).rejects.toMatchObject(failsWith('maternityReturnTooEarly'));
      const change = await parental.createParentalReturn(amy, id, {
        reason: '想早點回來',
        returnsAt: on('2027-03-01'),
      });
      await parental.reviewParentalReturn(owner, change.id, {
        status: 'approved',
      });
      await expect(
        ask('maternity', leaveCase.id, '2027-03-10', '2027-03-20'),
      ).rejects.toMatchObject(failsWith('maternityLeaveEnded'));
    });

    it('跨年還在 8 週內的產假重新儲存後改為 14 週，已發布的 12 月薪資不受影響', async () => {
      vi.setSystemTime(new Date(on('2026-12-02')));
      const { id } = await leaves.createLeaveCase(
        owner,
        maternity('2026-12-01'),
      );
      await client.query(
        `update attendance_leave_case set ends_at = $2, granted_minutes = $3, daily_pay_cents = '123456' where id = $1`,
        [id, on('2027-01-26'), dayMinutes(56)],
      );
      const first = await ask('maternity', id, '2026-12-01', '2027-01-26');
      await approve(first.id);
      await publish('2026-12');

      vi.setSystemTime(new Date(on('2027-01-10')));
      await expect(
        leaves.updateLeaveCase(owner, id, maternity('2026-12-01')),
      ).resolves.toMatchObject({
        dailyPayCents: '123456',
        endsAt: new Date(on('2027-03-09')),
        grantedMinutes: dayMinutes(98),
      });
      const rest = await ask('maternity', id, '2027-01-26', '2027-03-09');
      await expect(approve(rest.id)).resolves.toMatchObject({
        leaveMinutes: dayMinutes(42),
        paidPercent: 100,
        status: 'approved',
      });
    });

    it('年底前已滿 8 週的產假維持原天數', async () => {
      await expect(
        leaves.createLeaveCase(owner, maternity('2026-11-06')),
      ).resolves.toMatchObject({ grantedMinutes: dayMinutes(56) });
    });
  });

  it('陪產假補到 14 天，年底前 7 天已請完的不補', async () => {
    const dto = {
      employeeId: 'amy',
      endsAt: on('2027-02-15'),
      eventDate: on('2026-12-20'),
      leaveTypeId: 'paternity',
      reason: '配偶分娩',
      reference: '出生證明',
      startsAt: on('2026-12-10'),
    };
    const { id, grantedMinutes } = await leaves.createLeaveCase(owner, dto);
    expect(grantedMinutes).toBe(14 * 480);
    await client.query(
      `update attendance_leave_case set granted_minutes = $2 where id = $1`,
      [id, 7 * 480],
    );
    await client.query(
      `insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason, leave_type_id, leave_case_id, leave_minutes)
       values ('used', 'org', 'amy', 'leave', 'approved', $1, $2, '陪產', 'paternity', $3, $4)`,
      [on('2026-12-20'), on('2026-12-30'), id, 6 * 480],
    );
    await publish('2026-12');
    await expect(leaves.updateLeaveCase(owner, id, dto)).resolves.toMatchObject(
      { grantedMinutes: 14 * 480 },
    );

    await client.query(
      `update attendance_leave_case set granted_minutes = $2 where id = $1`,
      [id, 7 * 480],
    );
    await client.query(
      `update attendance_request set leave_minutes = $1 where id = 'used'`,
      [7 * 480],
    );
    await expect(leaves.updateLeaveCase(owner, id, dto)).resolves.toMatchObject(
      { grantedMinutes: 7 * 480 },
    );
  });

  describe('育兒', () => {
    const addChild = (birthDate: string) =>
      parental.createParentalChild(owner, {
        birthDate: on(birthDate),
        employeeId: 'amy',
        label: '大寶',
        reference: '戶籍謄本',
      });

    const grant = (
      leaveTypeId: string,
      childId: string,
      startsOn: string,
      endsOn?: string,
    ) =>
      leaves.createLeaveCase(owner, {
        childId,
        employeeId: 'amy',
        endsAt: endsOn && on(endsOn),
        leaveTypeId,
        reason: '照顧子女',
        startsAt: on(startsOn),
      });

    it('育兒假一天一天請，休假日不扣，預設不給薪，額度到子女滿 9 歲', async () => {
      const child = await addChild('2022-05-01');
      const leaveCase = await grant('childcare', child.id, '2027-01-01');
      expect(leaveCase).toMatchObject({
        endsAt: new Date(on('2031-05-01')),
        grantedMinutes: 60 * 480,
        paidPercent: 0,
      });
      await addShift('2027-01-08');
      await addShift('2027-01-11');
      const { id } = await ask(
        'childcare',
        leaveCase.id,
        '2027-01-08',
        '2027-01-12',
      );
      await expect(approve(id)).resolves.toMatchObject({
        leaveMinutes: 2 * 480,
        paidPercent: 0,
      });
      await addShift('2027-01-15');
      await expect(
        requests.createRequest(amy, {
          endsAt: '2027-01-15T12:00:00+08:00',
          kind: 'leave',
          leaveCaseId: leaveCase.id,
          leaveTypeId: 'childcare',
          reason: '照顧子女',
          startsAt: '2027-01-15T09:00:00+08:00',
        }),
      ).rejects.toMatchObject(failsWith('childcareLeaveInterval'));
      await expect(
        ask('childcare', leaveCase.id, '2027-01-20', '2027-01-21'),
      ).rejects.toMatchObject(failsWith('leaveOutsideShift'));
    });

    it('育兒假額度還沒到期，不擋員工離職', async () => {
      const child = await addChild('2022-05-01');
      await grant('childcare', child.id, '2027-01-01');
      await expect(
        employees.saveEmployee(owner, {
          userId: 'amy',
          birthDate: '1990-01-01',
          legalStatus: 'national',
          studentVacations: [],
          workPermits: [],
          pregnancyPeriods: [],
          nursingPeriods: [],
          childcareReductionPeriods: [],
          indigenousHolidays: [],
          hiredAt: on('2025-01-01'),
          terminatedAt: on('2027-02-01'),
          terminationReason: 'resignation',
        }),
      ).resolves.toMatchObject({ terminatedAt: new Date(on('2027-02-01')) });
    });

    it('更正子女生日後，育兒假的額度期間跟著改', async () => {
      const child = await addChild('2022-05-01');
      const { id } = await grant('childcare', child.id, '2027-01-01');
      await parental.updateParentalChild(owner, child.id, {
        birthDate: on('2022-04-01'),
        label: '大寶',
        reference: '戶籍謄本',
      });
      const { rows } = await client.query<{ ends_at: Date }>(
        `select ends_at from attendance_leave_case where id = $1`,
        [id],
      );
      expect(rows[0].ends_at).toEqual(new Date(on('2031-04-01')));
    });

    it('2027 年起留停可以請到滿 9 歲，每次至少 30 天', async () => {
      const child = await addChild('2022-05-01');
      const leaveCase = await grant(
        'parental',
        child.id,
        '2027-01-10',
        '2028-01-10',
      );
      await expect(
        ask('parental', leaveCase.id, '2027-01-10', '2027-01-20'),
      ).rejects.toMatchObject(failsWith('parentalPeriodTooShort'));
      const { id } = await ask(
        'parental',
        leaveCase.id,
        '2027-01-10',
        '2027-02-09',
      );
      await expect(approve(id)).resolves.toMatchObject({ status: 'approved' });
      await expect(
        grant('parental', child.id, '2031-01-01', '2031-05-02'),
      ).rejects.toMatchObject(failsWith('invalidParentalInterval'));
    });
  });
});
