import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { AttendanceActor } from '../attendance/attendance-actor.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { PayrollTermsDto } from './dto/payroll-terms.dto.js';
import { statutoryDailyPayCents } from './leave-pay.js';
import { PayrollEarningsService } from './payroll-earnings.service.js';
import { PayrollRulesService } from './payroll-rules.service.js';
import { PayrollService } from './payroll.service.js';
import { normalHoursWageCents } from './severance.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

// 月薪 48,000 元的平日時薪剛好 200 元
const MONTHLY = 4_800_000;

const at = (date: string, time: string) => `${date}T${time}:00+08:00`;

describe('薪資單從試算到發布（PGlite）', () => {
  let client: PGlite;
  let service: PayrollService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const drizzleDB = db as unknown as DrizzleDB;
    service = new PayrollService(
      drizzleDB,
      new PayrollRulesService(drizzleDB),
      new PayrollEarningsService(drizzleDB),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, "user", statutory_holiday cascade;
      update payroll_rule_set set checked_at = now();
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email) values
        ('owner', 'Owner', 'Owner', 'owner@example.com');
      insert into statutory_holiday (date, name) values ('2026-03-10', '測試假日');
      insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips, payday, payday_next_month, occupational_experience_rate_micros, overtime_agreed_from, voluntary_labor_insurance_from)
      values ('org', 25, 121, 100, '{}', 5, true, 1200, '2026-01-01', '2026-01');
      insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent) values
        ('annual', 'org', '特休', 'annual', null),
        ('personal', 'org', '事假', 'personal', null),
        ('sick', 'org', '病假', 'sick', null);
      insert into payroll_earning_type (id, organization_id, name, category) values
        ('commission', 'org', '業績獎金', 'wage'),
        ('festival', 'org', '年終獎金', 'bonus');
    `);
  });

  const hire = async (
    id: string,
    hiredAt = '2026-01-01',
    terms: Partial<PayrollTermsDto> = {},
  ) => {
    await client.query(
      `insert into "user" (id, name, first_name, email) values ($1, $1, $1, $1 || '@example.com')`,
      [id],
    );
    await client.query(
      `insert into attendance_employee (id, organization_id, user_id, hired_at, birth_date)
       values ($1, 'org', $1, $2, '1990-01-01')`,
      [id, at(hiredAt, '00:00')],
    );
    await saveTerms(id, terms);
  };

  const saveTerms = (
    employeeId: string,
    terms: Partial<PayrollTermsDto> = {},
  ) =>
    service.saveTerms(actor, {
      allowanceCents: '0',
      effectiveFrom: '2026-01-01',
      employeeId,
      insurance: {
        employerPercent: 6,
        healthDependents: 0,
        taxMethod: 'resident5',
        voluntaryHealthInsurance: false,
        voluntaryPercent: 0,
        withholdingDependents: 0,
      },
      otherDeductionCents: '0',
      salaryCents: String(MONTHLY),
      salaryType: 'monthly',
      ...terms,
    });

  const work = async (
    employeeId: string,
    date: string,
    {
      clocked = ['09:00', '17:00'],
      dayKind = 'workday',
      scheduled = ['09:00', '17:00'],
    }: {
      clocked?: [string, string] | null;
      dayKind?: string;
      scheduled?: [string, string];
    } = {},
  ) => {
    const shiftId = `${employeeId}-${date}`;
    await client.query(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind)
       values ($1, 'org', $2, $3, $4, $5)`,
      [
        shiftId,
        employeeId,
        at(date, scheduled[0]),
        at(date, scheduled[1]),
        dayKind,
      ],
    );
    for (const [index, action] of ['clockIn', 'clockOut'].entries())
      if (clocked)
        await client.query(
          `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key)
           values ($1, 'org', $2, $3, $4, $5, 25, 121, 5, '127.0.0.1', $1)`,
          [
            `${shiftId}-${action}`,
            employeeId,
            shiftId,
            action,
            at(date, clocked[index]),
          ],
        );

    return shiftId;
  };

  const approve = (
    employeeId: string,
    shiftId: string,
    kind: 'leave' | 'overtime',
    [startsAt, endsAt]: [string, string],
    leaveTypeId: string | null = null,
  ) =>
    client.query(
      `insert into attendance_request (id, organization_id, employee_id, shift_id, kind, status, starts_at, ends_at, reason, leave_type_id, leave_minutes)
       values ($2 || '-request', 'org', $1, $2, $3, 'approved', $4, $5, '測試', $6, $7)`,
      [
        employeeId,
        shiftId,
        kind,
        startsAt,
        endsAt,
        leaveTypeId,
        leaveTypeId && (Date.parse(endsAt) - Date.parse(startsAt)) / 60_000,
      ],
    );

  const draft = (
    employeeId: string,
    month: string,
    earnings?: { amountCents: string; earningTypeId: string }[],
  ) =>
    service.draft(actor, {
      earnings,
      employeeId,
      idempotencyKey: crypto.randomUUID(),
      month,
    });

  const publish = async (employeeId: string, month: string) => {
    const { id } = await draft(employeeId, month);
    await service.transition(actor, id, 'reviewed');

    return service.transition(actor, id, 'published');
  };

  // 只留有金額的項目，單位換成元
  const amountsOf = ({ snapshot }: Awaited<ReturnType<typeof draft>>) => {
    expect(snapshot).toMatchObject({ blockers: [], violations: [] });

    return {
      ...Object.fromEntries(
        snapshot.lines
          .filter(({ amountCents }) => amountCents !== '0')
          .map(({ amountCents, code }) => [code, Number(amountCents) / 100]),
      ),
      net: Number(snapshot.netCents) / 100,
    };
  };

  it('平日加班、休息日與國定假日出勤都照法定倍數加給，並扣勞健保和所得稅', async () => {
    await hire('amy');
    const overtime = await work('amy', '2026-03-02', {
      clocked: ['09:00', '19:00'],
    });
    await approve('amy', overtime, 'overtime', [
      at('2026-03-02', '17:00'),
      at('2026-03-02', '19:00'),
    ]);
    await work('amy', '2026-03-07', {
      clocked: ['09:00', '13:00'],
      dayKind: 'restDay',
      scheduled: ['09:00', '13:00'],
    });
    await work('amy', '2026-03-10', { dayKind: 'holiday' });

    expect(amountsOf(await draft('amy', '2026-03'))).toEqual({
      basePay: 48000,
      // 平日 2 小時 ×4/3，休息日前 2 小時 ×4/3、後 2 小時 ×5/3
      overtimePay: 1733.33,
      holidayPay: 1600,
      // 投保級距 45,800 元 ×12.5% ×20%
      laborInsurance: 1145,
      // 投保級距 48,200 元 ×5.17% ×30%
      healthInsurance: 748,
      withholding: 2400,
      roundingAdjustment: 0.67,
      net: 47041,
    });
  });

  it('業績獎金算進加班時薪，年終獎金另外扣稅和補充保費', async () => {
    await hire('amy');
    const shiftId = await work('amy', '2026-03-02', {
      clocked: ['09:00', '19:00'],
    });
    await approve('amy', shiftId, 'overtime', [
      at('2026-03-02', '17:00'),
      at('2026-03-02', '19:00'),
    ]);

    expect(
      amountsOf(
        await draft('amy', '2026-03', [
          { amountCents: '480000', earningTypeId: 'commission' },
          { amountCents: '20000000', earningTypeId: 'festival' },
        ]),
      ),
    ).toMatchObject({
      otherWage: 4800,
      bonus: 200000,
      // 時薪變成 (48,000 + 4,800) ÷ 240 = 220 元
      overtimePay: 586.67,
      // 超過投保金額 4 倍（192,800 元）的 7,200 元 ×2.11%
      healthSupplement: 152,
      // (48,000 + 4,800) ×5%，加上 200,000 ×5%
      withholding: 12640,
    });
  });

  it('同一年已發過的獎金會累計到補充保費', async () => {
    await hire('amy');
    await work('amy', '2026-03-02');
    const { id } = await draft('amy', '2026-03', [
      { amountCents: '18500000', earningTypeId: 'festival' },
    ]);
    await service.transition(actor, id, 'reviewed');
    await service.transition(actor, id, 'published');
    await work('amy', '2026-04-01');

    expect(
      amountsOf(
        await draft('amy', '2026-04', [
          { amountCents: '1000000', earningTypeId: 'festival' },
        ]),
      ),
      // 累計 195,000 元，超過 192,800 元的 2,200 元 ×2.11%
    ).toMatchObject({ bonus: 10000, healthSupplement: 46 });
  });

  it('事假不給薪、病假半薪、遲到按時數扣，全勤獎金依比例扣', async () => {
    await hire('amy', '2026-01-01', {
      attendanceBonusCents: '240000',
      mealAllowanceCents: '300000',
      salaryCents: '4260000',
    });
    const personal = await work('amy', '2026-03-03', { clocked: null });
    await approve(
      'amy',
      personal,
      'leave',
      [at('2026-03-03', '09:00'), at('2026-03-03', '17:00')],
      'personal',
    );
    const sick = await work('amy', '2026-03-05', { clocked: null });
    await approve(
      'amy',
      sick,
      'leave',
      [at('2026-03-05', '09:00'), at('2026-03-05', '17:00')],
      'sick',
    );
    await work('amy', '2026-03-06', { clocked: ['11:00', '17:00'] });

    expect(amountsOf(await draft('amy', '2026-03'))).toEqual({
      basePay: 42600,
      // 缺 18 小時：2,400 ×(240 − 18)/240
      attendanceBonus: 2220,
      mealAllowance: 3000,
      // 事假 8 小時全扣，病假 8 小時扣一半
      leaveDeduction: 2400,
      absenceDeduction: 400,
      laborInsurance: 1145,
      healthInsurance: 748,
      // 伙食費 3,000 元內免稅
      withholding: 2101,
      net: 41026,
    });
  });

  it('請假的班排在國定假日或休息日時，月薪的本薪照給', async () => {
    await hire('amy');
    await work('amy', '2026-03-02');
    for (const [date, dayKind, leaveTypeId] of [
      ['2026-03-07', 'restDay', 'personal'],
      ['2026-03-10', 'holiday', 'personal'],
      ['2026-03-14', 'restDay', 'sick'],
    ]) {
      const shiftId = await work('amy', date, { clocked: null, dayKind });
      await approve(
        'amy',
        shiftId,
        'leave',
        [at(date, '09:00'), at(date, '17:00')],
        leaveTypeId,
      );
    }

    const amounts = amountsOf(await draft('amy', '2026-03'));
    expect(amounts).toMatchObject({ basePay: 48000 });
    expect(amounts).not.toHaveProperty('leaveDeduction');
  });

  it('休息日上班中途請病假，請假時段的加成工資給一半', async () => {
    await hire('amy', '2026-01-01', { salaryCents: '3600000' });
    await work('amy', '2026-03-02');
    const shiftId = await work('amy', '2026-03-07', {
      clocked: ['09:00', '14:00'],
      dayKind: 'restDay',
    });
    await approve(
      'amy',
      shiftId,
      'leave',
      [at('2026-03-07', '14:00'), at('2026-03-07', '17:00')],
      'sick',
    );

    // 勞動部指引的算例，時薪 150 元
    expect(amountsOf(await draft('amy', '2026-03'))).toMatchObject({
      basePay: 36000,
      // 2 小時 ×4/3 + 3 小時 ×5/3
      overtimePay: 1150,
      // 3 小時 ×5/3 ×1/2
      dayOffSickPay: 375,
    });
  });

  it('國定假日的班整天請病假，加倍的那一份給一半；事假不給', async () => {
    await hire('amy');
    await work('amy', '2026-03-02');
    const shiftId = await work('amy', '2026-03-10', {
      clocked: null,
      dayKind: 'holiday',
    });
    const leave: [string, string] = [
      at('2026-03-10', '09:00'),
      at('2026-03-10', '17:00'),
    ];
    await approve('amy', shiftId, 'leave', leave, 'sick');
    expect(amountsOf(await draft('amy', '2026-03'))).toMatchObject({
      basePay: 48000,
      dayOffSickPay: 800,
    });

    await client.exec(
      `update attendance_request set leave_type_id = 'personal'`,
    );
    expect(amountsOf(await draft('amy', '2026-03'))).not.toHaveProperty(
      'dayOffSickPay',
    );
  });

  it('國定假日的短班整天請病假，月薪仍以一日工資的一半計；超過 8 小時的部分照加班倍數', async () => {
    await hire('amy');
    await work('amy', '2026-03-02');
    const short = await work('amy', '2026-03-10', {
      clocked: null,
      dayKind: 'holiday',
      scheduled: ['09:00', '13:00'],
    });
    await approve(
      'amy',
      short,
      'leave',
      [at('2026-03-10', '09:00'), at('2026-03-10', '13:00')],
      'sick',
    );
    expect(amountsOf(await draft('amy', '2026-03'))).toMatchObject({
      dayOffSickPay: 800,
    });

    await client.exec(`
      update attendance_shift set ends_at = '2026-03-10T18:00:00+08:00' where day_kind = 'holiday';
      update attendance_request set ends_at = '2026-03-10T18:00:00+08:00';
    `);
    // 一日工資 1,600 元加第 9 小時 200 元 ×4/3，合計的一半
    expect(amountsOf(await draft('amy', '2026-03'))).toMatchObject({
      dayOffSickPay: 933.33,
    });
  });

  it('時薪人員在國定假日的班請病假，本薪之外只加一半', async () => {
    await hire('amy', '2026-01-01', {
      salaryCents: '20000',
      salaryType: 'hourly',
    });
    await work('amy', '2026-03-02');
    const shiftId = await work('amy', '2026-03-10', {
      clocked: null,
      dayKind: 'holiday',
    });
    await approve(
      'amy',
      shiftId,
      'leave',
      [at('2026-03-10', '09:00'), at('2026-03-10', '17:00')],
      'sick',
    );
    const { snapshot } = await draft('amy', '2026-03');
    const cents = (code: string) =>
      snapshot.lines.find((line) => line.code === code)?.amountCents;
    expect([cents('basePay'), cents('dayOffSickPay')]).toEqual([
      '320000',
      '80000',
    ]);
  });

  it('病假核准時的給薪比例優於法令，就照該比例給薪', async () => {
    await hire('amy');
    const shiftId = await work('amy', '2026-03-05', { clocked: null });
    await approve(
      'amy',
      shiftId,
      'leave',
      [at('2026-03-05', '09:00'), at('2026-03-05', '17:00')],
      'sick',
    );
    await client.exec(`update attendance_request set paid_percent = 80`);

    // 日薪 1,600 元 ×20%
    expect(amountsOf(await draft('amy', '2026-03'))).toMatchObject({
      leaveDeduction: 320,
    });
  });

  it('育兒減少的工時不給薪，但不影響全勤獎金', async () => {
    await hire('amy', '2026-01-01', {
      attendanceBonusCents: '240000',
      salaryCents: '4560000',
    });
    await client.exec(
      `update attendance_employee set childcare_reduction_periods = '[{"from":"2026-03-01","to":"2026-03-31"}]'`,
    );
    await work('amy', '2026-03-02', { clocked: ['09:00', '16:00'] });

    expect(amountsOf(await draft('amy', '2026-03'))).toMatchObject({
      attendanceBonus: 2400,
      childcareReductionDeduction: 200,
    });
  });

  it('一次試算全店，跳過已覆核和沒有班的人，重新試算會更新原本的草稿', async () => {
    for (const id of ['amy', 'bob', 'carol']) await hire(id);
    await work('amy', '2026-03-02');
    await work('bob', '2026-03-02');
    const reviewed = await draft('amy', '2026-03');
    await service.transition(actor, reviewed.id, 'reviewed');
    const stale = await draft('bob', '2026-03');
    await saveTerms('bob', { salaryCents: '6000000' });

    await expect(
      service.draftBatch(actor, { month: '2026-03' }),
    ).resolves.toMatchObject({
      skipped: [
        { id: 'amy', reason: 'payrollReviewed' },
        { id: 'carol', reason: 'noShifts' },
      ],
      succeeded: ['bob'],
    });

    const { rows } = await client.query<{
      base: string;
      employee_id: string;
      id: string;
      status: string;
    }>(
      `select id, employee_id, status, snapshot->'lines'->0->>'amountCents' as base
       from payroll_statement order by employee_id`,
    );
    expect(rows).toEqual([
      {
        base: '4800000',
        employee_id: 'amy',
        id: reviewed.id,
        status: 'reviewed',
      },
      { base: '6000000', employee_id: 'bob', id: stale.id, status: 'draft' },
    ]);
  });

  it('特休年度結束時，沒休完的特休換成工資', async () => {
    await hire('amy', '2025-03-16');
    await work('amy', '2026-03-02');

    // 滿半年給的 3 天到 2026-03-16 到期，24 小時 ×200 元
    expect(amountsOf(await draft('amy', '2026-03'))).toMatchObject({
      annualLeavePay: 4800,
    });
  });

  it('資遣時依平均工資和年資算資遣費，預告不足的天數補工資', async () => {
    await hire('amy', '2026-01-01', { monthlyProration: 'thirtyDays' });
    for (const month of ['2026-01', '2026-02', '2026-03']) {
      await work('amy', `${month}-02`);
      await publish('amy', month);
    }
    await work('amy', '2026-04-01');
    await client.query(
      `update attendance_employee set terminated_at = $1, termination_noticed_at = $2, termination_reason = 'layoff'`,
      [at('2026-04-16', '00:00'), at('2026-04-13', '00:00')],
    );

    expect(amountsOf(await draft('amy', '2026-04'))).toMatchObject({
      basePay: 24000,
      // 3 個月 15 天：(3×365 + 15×12) ÷ 8,760 × 30 天 × 日平均工資 1,600 元
      severancePay: 6986,
      // 滿 3 個月要在 10 天前預告，只提前 3 天，補 7 天
      noticePay: 11200,
    });
  });

  // https://bola.gov.taipei/News_Content.aspx?n=FDEDF5DCB0A26A46&sms=87415A8B9CE81B16&s=4E87D99F601FEDA9
  it.each(['事假', '缺勤'])(
    '%s的日數計入平均工資，工資只算實際領到的',
    async (kind) => {
      await hire('amy', '2026-01-01', { monthlyProration: 'thirtyDays' });
      for (const month of ['2026-01', '2026-02']) {
        await work('amy', `${month}-02`);
        await publish('amy', month);
      }
      const shiftId = await work('amy', '2026-03-12', {
        clocked: kind === '事假' ? null : ['09:00', '13:00'],
      });
      if (kind === '事假')
        await approve(
          'amy',
          shiftId,
          'leave',
          [at('2026-03-12', '09:00'), at('2026-03-12', '17:00')],
          'personal',
        );
      await publish('amy', '2026-03');
      await work('amy', '2026-04-01');
      await client.query(
        `update attendance_employee set terminated_at = $1, termination_noticed_at = $2, termination_reason = 'layoff'`,
        [at('2026-04-16', '00:00'), at('2026-04-13', '00:00')],
      );

      // 105 天共領 168,000 元，再扣事假 1,600 元或缺勤 4 小時 800 元
      expect(amountsOf(await draft('amy', '2026-04'))).toMatchObject({
        severancePay: kind === '事假' ? 6919 : 6953,
      });
    },
  );

  it.each([
    ['sick', '2026-03-13', '2026-03-17'],
    ['sick', '2026-03-13', '2026-03-14'],
    ['familyCare', '2026-03-13', '2026-03-17'],
  ])(
    '%s 從 %s 請到 %s，平均工資只扣有班的日子，不因中間的週末變高',
    async (leaveType, from, to) => {
      await hire('amy', '2026-01-01', { monthlyProration: 'thirtyDays' });
      for (const month of ['2026-01', '2026-02']) {
        await work('amy', `${month}-02`);
        await publish('amy', month);
      }
      await client.query(
        `insert into attendance_leave_type (id, organization_id, name, statutory_kind) values ('familyCare', 'org', '家庭照顧假', 'familyCare') on conflict do nothing`,
      );
      await work('amy', '2026-03-02');
      for (const day of ['13', '16'])
        await work('amy', `2026-03-${day}`, {
          clocked: `2026-03-${day}` < to ? null : ['09:00', '17:00'],
        });
      await client.query(
        `insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason, leave_type_id, leave_minutes)
         values ('leave', 'org', 'amy', 'leave', 'approved', $1, $2, '測試', $3, $4)`,
        [
          at(from, '00:00'),
          at(to, '00:00'),
          leaveType,
          to === '2026-03-17' ? 960 : 480,
        ],
      );
      await publish('amy', '2026-03');
      await work('amy', '2026-04-01');
      await client.query(
        `update attendance_employee set terminated_at = $1, termination_noticed_at = $2, termination_reason = 'layoff'`,
        [at('2026-04-16', '00:00'), at('2026-04-13', '00:00')],
      );

      // 每天都是 1,600 元，和沒請假時相同
      expect(amountsOf(await draft('amy', '2026-04'))).toMatchObject({
        severancePay: 6986,
      });
    },
  );

  it.each([
    ['病假', 'sick'],
    ['家庭照顧假', 'familyCare'],
  ])('請半天%s時，平均工資只扣半天', async (name, leaveType) => {
    await hire('amy', '2026-01-01', { monthlyProration: 'thirtyDays' });
    for (const month of ['2026-01', '2026-02']) {
      await work('amy', `${month}-02`);
      await publish('amy', month);
    }
    await client.query(
      `insert into attendance_leave_type (id, organization_id, name, statutory_kind) values ('familyCare', 'org', '家庭照顧假', 'familyCare') on conflict do nothing`,
    );
    const shiftId = await work('amy', '2026-03-12', {
      clocked: ['09:00', '13:00'],
    });
    await approve(
      'amy',
      shiftId,
      'leave',
      [at('2026-03-12', '13:00'), at('2026-03-12', '17:00')],
      leaveType,
    );
    await publish('amy', '2026-03');
    await work('amy', '2026-04-01');
    await client.query(
      `update attendance_employee set terminated_at = $1, termination_noticed_at = $2, termination_reason = 'layoff'`,
      [at('2026-04-16', '00:00'), at('2026-04-13', '00:00')],
    );

    // 每天都是 1,600 元，和沒請假時相同
    expect(amountsOf(await draft('amy', '2026-04'))).toMatchObject({
      severancePay: 6986,
    });
  });

  it.each([
    ['期間外的事假', '2026-01-05', 'personal', 48129],
    ['有業績獎金時，期間外的事假', '2026-01-05', 'personal', 48954],
    ['期間內的事假', '2026-01-19', 'personal', 47862],
    ['期間外的缺勤', '2026-01-05', null, 48129],
  ] as const)(
    '平均工資期間從月中起算時，%s只影響它所在的日子',
    async (name, date, leaveType, severancePay) => {
      await hire('amy', '2024-07-16', { monthlyProration: 'thirtyDays' });
      for (let month = 1; month <= 6; month++) {
        const first = `2026-0${month}-02`;
        await work('amy', first);
        if (month === 1) {
          const shiftId = await work('amy', date, {
            clocked: leaveType ? null : ['09:00', '13:00'],
          });
          if (leaveType)
            await approve(
              'amy',
              shiftId,
              'leave',
              [at(date, '09:00'), at(date, '17:00')],
              leaveType,
            );
        }
        const { id } = await draft(
          'amy',
          `2026-0${month}`,
          month === 1 && name.startsWith('有業績獎金')
            ? [{ amountCents: '960000', earningTypeId: 'commission' }]
            : [],
        );
        await service.transition(actor, id, 'reviewed');
        await service.transition(actor, id, 'published');
      }
      await work('amy', '2026-07-01');
      await client.query(
        `update attendance_employee set terminated_at = $1, termination_noticed_at = $2, termination_reason = 'layoff'`,
        [at('2026-07-16', '00:00'), at('2026-06-01', '00:00')],
      );

      const { snapshot } = await draft('amy', '2026-07');
      expect(
        Number(
          snapshot.lines.find(({ code }) => code === 'severancePay')
            ?.amountCents,
        ) / 100,
      ).toBe(severancePay);
    },
  );

  it('超過全年 30 日、不給薪的病假，不會從平均工資再扣一次', async () => {
    await hire('amy', '2026-01-01', { monthlyProration: 'thirtyDays' });
    const weekdays = (month: string, from: number, to: number) =>
      Array.from(
        { length: to - from + 1 },
        (_, index) => `${month}-${String(from + index).padStart(2, '0')}`,
      ).filter((date) => new Date(date).getUTCDay() % 6 !== 0);
    for (const [month, from, to] of [
      ['2026-01', 5, 30],
      ['2026-02', 2, 13],
      ['2026-03', 16, 17],
    ] as const) {
      await work('amy', `${month}-${month === '2026-02' ? '23' : '02'}`);
      for (const date of weekdays(month, from, to)) {
        const shiftId = await work('amy', date, { clocked: null });
        await approve(
          'amy',
          shiftId,
          'leave',
          [at(date, '09:00'), at(date, '17:00')],
          'sick',
        );
      }
      await client.exec(
        `update attendance_request set paid_percent = 50 where leave_type_id = 'sick'`,
      );
      await publish('amy', month);
    }
    await work('amy', '2026-04-01');
    await client.query(
      `update attendance_employee set terminated_at = $1, termination_noticed_at = $2, termination_reason = 'layoff'`,
      [at('2026-04-16', '00:00'), at('2026-04-13', '00:00')],
    );

    expect(amountsOf(await draft('amy', '2026-04'))).toMatchObject({
      severancePay: 6986,
    });
  });

  it.each([
    ['月薪，平日全薪', 'monthly', 'workday', 100, [['09:00', '17:00']]],
    ['月薪，平日半薪', 'monthly', 'workday', 50, [['09:00', '17:00']]],
    ['月薪，休息日半薪', 'monthly', 'restDay', 50, [['09:00', '17:00']]],
    ['月薪，國定假日半薪', 'monthly', 'holiday', 50, [['09:00', '17:00']]],
    [
      '月薪，國定假日兩頭班',
      'monthly',
      'holiday',
      50,
      [
        ['09:00', '13:00'],
        ['17:00', '21:00'],
      ],
    ],
    ['時薪，平日全薪', 'hourly', 'workday', 100, [['09:00', '17:00']]],
    ['時薪，平日半薪', 'hourly', 'workday', 50, [['09:00', '17:00']]],
    ['時薪，休息日半薪', 'hourly', 'restDay', 50, [['09:00', '17:00']]],
    ['時薪，國定假日十小時', 'hourly', 'holiday', 50, [['09:00', '19:00']]],
  ] as const)(
    '%s的病假那天，日數和工資都不計入平均工資',
    async (_, salaryType, dayKind, paidPercent, shifts) => {
      await hire('amy', '2026-01-01', {
        monthlyProration: 'thirtyDays',
        ...(salaryType === 'hourly' && { salaryCents: '20000', salaryType }),
      });
      for (const month of ['2026-01', '2026-02']) {
        await work('amy', `${month}-02`);
        await publish('amy', month);
      }
      await work('amy', '2026-03-02');
      for (const [index, [from, to]] of shifts.entries()) {
        await client.query(
          `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind)
           values ($1, 'org', 'amy', $2, $3, $4)`,
          [
            `sick-${index}`,
            at('2026-03-10', from),
            at('2026-03-10', to),
            dayKind,
          ],
        );
        await approve(
          'amy',
          `sick-${index}`,
          'leave',
          [at('2026-03-10', from), at('2026-03-10', to)],
          'sick',
        );
      }
      if (dayKind !== 'holiday')
        await client.exec(`delete from statutory_holiday`);
      await client.exec(
        `insert into statutory_holiday (date, name) values ('2026-10-10', '國慶日')`,
      );
      await client.query(`update attendance_request set paid_percent = $1`, [
        paidPercent,
      ]);
      await publish('amy', '2026-03');
      await work('amy', '2026-04-01');
      await client.query(
        `update attendance_employee set terminated_at = $1, termination_noticed_at = $2, termination_reason = 'layoff'`,
        [at('2026-04-16', '00:00'), at('2026-04-13', '00:00')],
      );

      expect(amountsOf(await draft('amy', '2026-04'))).toMatchObject({
        // 時薪：四天各 1,600 元 ×60% 為日平均工資
        severancePay: salaryType === 'monthly' ? 6986 : 4191,
      });
    },
  );

  const miscarriage = async (from: string, to: string, status?: string) => {
    const interval = [at(from, '00:00'), at(to, '00:00')];
    await client.exec(
      `insert into attendance_leave_type (id, organization_id, name, statutory_kind) values ('miscarriage', 'org', '流產假', 'miscarriage28')`,
    );
    await client.query(
      `insert into attendance_leave_case (id, organization_id, employee_id, leave_type_id, reference, event_date, starts_at, ends_at, granted_minutes, paid_percent, daily_pay_cents, reason, created_by)
       values ('case', 'org', 'amy', 'miscarriage', '證明', $1, $1, $2, 40320, 100, '160000', '流產', 'owner')`,
      interval,
    );
    if (status)
      await client.query(
        `insert into attendance_request (id, organization_id, employee_id, kind, status, starts_at, ends_at, reason, leave_type_id, leave_case_id, leave_minutes, paid_percent)
         values ('case', 'org', 'amy', 'leave', $3, $1, $2, '流產', 'miscarriage', 'case', 40320, 100)`,
        [...interval, status],
      );
  };

  const commission = (amountCents: string) => [
    { amountCents, earningTypeId: 'commission' },
  ];

  const dailyPay = async (
    startsOn: string,
    kind: schema.StatutoryLeaveKind = 'maternity',
    eventOn = startsOn,
  ) => {
    const db = drizzle(client, { schema });
    const [employee] = await db.select().from(schema.attendanceEmployee);

    return Number(
      await db.transaction((tx) =>
        statutoryDailyPayCents(tx as never, employee, kind, {
          eventDate: new Date(at(eventOn, '00:00')),
          startsAt: new Date(at(startsOn, '00:00')),
        }),
      ),
    );
  };

  // https://www.mol.gov.tw/1607/28690/2282/2284/2294/7269/
  it.each([
    // 獎金都在 1 月，181 天共領 306,000 元
    ['沒請假', null, 169061],
    // 事假 5 天，日數照算，工資扣 8,000 元
    ['請事假', 'personal', 164641],
    // 病假 5 天，176 天共領 298,000 元：扣半薪 4,000 元，領到的 4,000 元本薪不計
    ['請病假', 'sick', 169318],
    // 1 到 5 月共 151 天、258,000 元
    ['6 月還沒發布', null, 170861],
    // 流產假 28 天依 1 月工資 66,000 ÷ 30 給 61,600 元，共領 322,800 元
    ['3 月請過流產假', 'miscarriage', 178343],
  ] as const)(
    '產假日薪的平均工資：%s時與資遣費用同一個算法',
    async (name, leaveType, expected) => {
      await hire('amy', '2024-07-16', { monthlyProration: 'thirtyDays' });
      const months = name === '6 月還沒發布' ? 5 : 6;
      if (leaveType === 'miscarriage')
        await miscarriage('2026-03-01', '2026-03-29', 'approved');
      for (let month = 1; month <= months; month++) {
        await work('amy', `2026-0${month}-${month === 3 ? '30' : '02'}`);
        if (month === 5 && leaveType && leaveType !== 'miscarriage')
          for (const day of ['11', '12', '13', '14', '15']) {
            const shiftId = await work('amy', `2026-05-${day}`, {
              clocked: null,
            });
            await approve(
              'amy',
              shiftId,
              'leave',
              [at(`2026-05-${day}`, '09:00'), at(`2026-05-${day}`, '17:00')],
              leaveType,
            );
          }
        const { id } = await draft(
          'amy',
          `2026-0${month}`,
          month === 1 ? commission('1800000') : [],
        );
        await service.transition(actor, id, 'reviewed');
        await service.transition(actor, id, 'published');
      }

      expect(await dailyPay('2026-07-10')).toBe(expected);
    },
  );

  // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=31
  it.each([
    // (48,000 + 20,000) ÷ 30
    ['6 月薪水已經發了，含業績獎金', '2026-07-10', 226667],
    // 5 月工資 ÷ 30 是 1,600 元，低於平均工資 308,000 ÷ 181
    ['6 月薪水還沒到發薪日，改看 5 月', '2026-07-03', 170166],
  ] as const)('產假日薪的最近一個月工資：%s', async (_, startsOn, expected) => {
    await hire('amy', '2024-07-16', { monthlyProration: 'thirtyDays' });
    for (let month = 1; month <= 6; month++) {
      await work('amy', `2026-0${month}-02`);
      const { id } = await draft(
        'amy',
        `2026-0${month}`,
        month === 6 ? commission('2000000') : [],
      );
      await service.transition(actor, id, 'reviewed');
      await service.transition(actor, id, 'published');
    }

    expect(await dailyPay(startsOn)).toBe(expected);
  });

  it('產假日薪的最近一個月工資不含加班費與國定假日加給，也不扣事假', async () => {
    await hire('amy', '2024-07-16', { monthlyProration: 'thirtyDays' });
    await work('amy', '2026-03-10', { dayKind: 'holiday' });
    const shiftId = await work('amy', '2026-03-12', {
      clocked: ['09:00', '19:00'],
    });
    await approve('amy', shiftId, 'overtime', [
      at('2026-03-12', '17:00'),
      at('2026-03-12', '19:00'),
    ]);
    const leaveShiftId = await work('amy', '2026-03-13', { clocked: null });
    await approve(
      'amy',
      leaveShiftId,
      'leave',
      [at('2026-03-13', '09:00'), at('2026-03-13', '17:00')],
      'personal',
    );
    const { snapshot } = await publish('amy', '2026-03');

    expect(Number(snapshot.grossCents)).toBeGreaterThan(MONTHLY + 200_000);
    expect(normalHoursWageCents(snapshot)).toBe(BigInt(MONTHLY));
  });

  it('最近一個月請過流產假時，改看更早的月份', async () => {
    await hire('amy', '2024-07-16', { monthlyProration: 'thirtyDays' });
    await miscarriage('2026-06-01', '2026-06-29', 'approved');
    for (const month of ['2026-05', '2026-06']) {
      await work('amy', `${month}-30`);
      const { id } = await draft(
        'amy',
        month,
        month === '2026-05' ? commission('2000000') : [],
      );
      await service.transition(actor, id, 'reviewed');
      await service.transition(actor, id, 'published');
    }

    expect(await dailyPay('2026-07-10')).toBe(226667);
  });

  it('先建好的假，發薪或調薪後會更新日薪；已發薪的假不變', async () => {
    const savedDailyPay = async () =>
      (
        await client.query<{ daily_pay_cents: string }>(
          `select daily_pay_cents from attendance_leave_case`,
        )
      ).rows[0].daily_pay_cents;
    await hire('amy', '2024-07-16', { monthlyProration: 'thirtyDays' });
    await miscarriage('2026-07-10', '2026-08-07');
    await work('amy', '2026-06-01');
    const { id } = await draft('amy', '2026-06', commission('2000000'));
    await service.transition(actor, id, 'reviewed');
    expect(await savedDailyPay()).toBe('160000');
    await service.transition(actor, id, 'published');
    expect(await savedDailyPay()).toBe('226667');

    await saveTerms('amy', {
      effectiveFrom: '2026-07-01',
      insurance: {
        employerPercent: 6,
        healthDependents: 0,
        taxMethod: 'resident5',
        voluntaryHealthInsurance: true,
        voluntaryPercent: 0,
        withholdingDependents: 0,
      },
      monthlyProration: 'thirtyDays',
      salaryCents: '7500000',
    });
    expect(await savedDailyPay()).toBe('250000');

    await work('amy', '2026-07-01');
    await publish('amy', '2026-07');
    await saveTerms('amy', {
      effectiveFrom: '2026-08-01',
      salaryCents: '9000000',
    });
    expect(await savedDailyPay()).toBe('250000');
  });

  // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=31
  it('公傷病假看事故前最近一個月的工資，產假看請假前；事故後調薪跟著調整', async () => {
    await hire('amy', '2024-07-16', { monthlyProration: 'thirtyDays' });
    for (const month of ['2026-04', '2026-05', '2026-06']) {
      await work('amy', `${month}-02`);
      const { id } = await draft(
        'amy',
        month,
        month === '2026-05' ? commission('600000') : [],
      );
      await service.transition(actor, id, 'reviewed');
      await service.transition(actor, id, 'published');
    }

    // 6/10 事故、7/10 開始請假：5 月工資 54,000 ÷ 30
    expect(
      await dailyPay('2026-07-10', 'occupationalInjury', '2026-06-10'),
    ).toBe(180000);
    // 91 天共領 150,000 元
    expect(await dailyPay('2026-07-10', 'maternity', '2026-06-10')).toBe(
      164835,
    );

    await saveTerms('amy', {
      effectiveFrom: '2026-07-01',
      monthlyProration: 'thirtyDays',
      salaryCents: '6000000',
    });
    expect(
      await dailyPay('2026-07-10', 'occupationalInjury', '2026-06-10'),
    ).toBe(220000);
  });

  // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=2
  it.each(['maternity', 'occupationalInjury'] as const)(
    '時薪員工請 %s，日薪含固定津貼 ÷ 30',
    async (kind) => {
      await hire('amy', '2026-07-01', {
        allowanceCents: '300000',
        effectiveFrom: '2026-07-01',
        mealAllowanceCents: '60000',
        salaryCents: '20000',
        salaryType: 'hourly',
      });
      await work('amy', '2026-07-09');

      // 200 元 × 8 小時 + 3,600 元 ÷ 30
      expect(await dailyPay('2026-07-10', kind)).toBe(172000);
    },
  );

  it('時薪員工沒有請假前的平日班時，不以固定津貼當成日薪', async () => {
    await hire('amy', '2026-07-01', {
      allowanceCents: '300000',
      effectiveFrom: '2026-07-01',
      salaryCents: '20000',
      salaryType: 'hourly',
    });

    expect(await dailyPay('2026-07-10')).toBe(0);
  });

  it('同一天排兩段班時，時薪員工的日薪加總當天時數，最多 8 小時', async () => {
    await hire('amy', '2026-07-01', {
      effectiveFrom: '2026-07-01',
      salaryCents: '20000',
      salaryType: 'hourly',
    });
    await work('amy', '2026-07-08', { scheduled: ['09:00', '12:00'] });
    for (const [id, from, to] of [
      ['early', '09:00', '12:00'],
      ['late', '16:00', '20:00'],
    ])
      await client.query(
        `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind)
         values ($1, 'org', 'amy', $2, $3, 'workday')`,
        [id, at('2026-07-09', from), at('2026-07-09', to)],
      );

    expect(await dailyPay('2026-07-10')).toBe(140000);

    await client.query(
      `update attendance_shift set ends_at = $1 where id = 'late'`,
      [at('2026-07-09', '22:00')],
    );
    expect(await dailyPay('2026-07-10')).toBe(160000);
  });

  // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=31
  it('事故後改排短班再請公傷病假，時薪員工的日薪看事故前的班', async () => {
    await hire('amy', '2026-07-01', {
      effectiveFrom: '2026-07-01',
      salaryCents: '20000',
      salaryType: 'hourly',
    });
    await work('amy', '2026-07-09');
    await work('amy', '2026-07-14', { scheduled: ['09:00', '13:00'] });

    expect(
      await dailyPay('2026-07-16', 'occupationalInjury', '2026-07-10'),
    ).toBe(160000);
    expect(await dailyPay('2026-07-16', 'maternity', '2026-07-10')).toBe(80000);
    // 受傷前沒有班時看受傷後的第一個班
    expect(
      await dailyPay('2026-07-16', 'occupationalInjury', '2026-07-05'),
    ).toBe(160000);
    // 到職第一天就受傷，看當天的班
    expect(
      await dailyPay('2026-07-16', 'occupationalInjury', '2026-07-09'),
    ).toBe(160000);
  });

  it('事故後月薪改時薪再請公傷病假，仍看事故前含獎金的那個月', async () => {
    await hire('amy', '2024-07-16', { monthlyProration: 'thirtyDays' });
    await work('amy', '2026-05-04');
    const { id } = await draft('amy', '2026-05', commission('600000'));
    await service.transition(actor, id, 'reviewed');
    await service.transition(actor, id, 'published');
    await saveTerms('amy', {
      effectiveFrom: '2026-07-01',
      salaryCents: '20000',
      salaryType: 'hourly',
    });

    expect(
      await dailyPay('2026-07-10', 'occupationalInjury', '2026-06-20'),
    ).toBe(180000);
  });

  it('事故後調低薪資再請公傷病假，日薪不低於事故前的約定薪資', async () => {
    await hire('amy', '2026-07-01', { effectiveFrom: '2026-07-01' });
    await saveTerms('amy', {
      effectiveFrom: '2026-08-01',
      salaryCents: '4500000',
    });

    expect(
      await dailyPay('2026-08-10', 'occupationalInjury', '2026-07-20'),
    ).toBe(160000);
    expect(await dailyPay('2026-08-10', 'maternity', '2026-07-20')).toBe(
      150000,
    );
  });
});
