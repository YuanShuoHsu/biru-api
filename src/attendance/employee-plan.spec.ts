import type { attendanceEmployee } from '../db/schema/attendance.js';

import { employeePlanViolation, type PlanShift } from './employee-plan.js';

const shift = (
  date: string,
  startTime: string,
  endTime: string,
  dayKind: PlanShift['dayKind'] = 'workday',
): PlanShift => ({
  id: `${date}T${startTime}`,
  startsAt: new Date(`${date}T${startTime}:00+08:00`),
  endsAt: new Date(`${date}T${endTime}:00+08:00`),
  breaks: [],
  paidBreak: false,
  dayKind,
});

const employee: Pick<
  typeof attendanceEmployee.$inferSelect,
  'birthDate' | 'legalStatus' | 'studentVacations'
> = { birthDate: '1990-01-01', legalStatus: 'national', studentVacations: [] };

const violationOf = (
  scheduled: PlanShift[],
  {
    existing = [],
    agreedHolidays = [],
    ...profile
  }: Partial<typeof employee> & {
    existing?: PlanShift[];
    agreedHolidays?: string[];
  } = {},
) =>
  employeePlanViolation({
    employee: { ...employee, ...profile },
    scheduled,
    existing,
    agreedHolidays,
    overtime: {
      limits: { agreedFrom: null, periods: [] },
      shifts: existing,
      overtime: [],
      leaves: [],
      travelMinutes: new Map(),
    },
  });

const days = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) =>
    shift(`2026-03-${String(from + index).padStart(2, '0')}`, '09:00', '13:00'),
  );

describe('employeePlanViolation', () => {
  it('一週五天、間隔足夠時沒有違規', () => {
    expect(violationOf(days(9, 5))).toBeNull();
  });

  it('既有班加上新班超過一週五天時，回報違規的那一週', () => {
    expect(violationOf(days(14, 1), { existing: days(9, 5) })).toEqual({
      code: 'weeklyRestRequired',
      period: '2026-03-09–2026-03-15',
    });
  });

  it('連續出勤超過六天時回報其中最早的新班', () => {
    expect(violationOf(days(16, 2), { existing: days(11, 5) })).toEqual({
      code: 'consecutiveWorkdaysExceeded',
      period: '2026-03-16',
    });
  });

  it('跨日班次間隔不到 11 小時', () => {
    expect(
      violationOf([shift('2026-03-11', '08:00', '12:00')], {
        existing: [shift('2026-03-10', '18:00', '22:00')],
      }),
    ).toEqual({ code: 'shiftRestTooShort', period: '2026-03-11' });
  });

  it('沒有加班協議時，超過八小時的班回報月份', () => {
    expect(violationOf([shift('2026-03-10', '09:00', '18:00')])).toEqual({
      code: 'overtimeAgreementRequired',
      period: '2026-03',
    });
  });

  it('未滿 16 歲不得在晚上八點後工作', () => {
    expect(
      violationOf([shift('2026-03-10', '17:00', '21:00')], {
        birthDate: '2011-01-01',
      }),
    ).toEqual({
      code: 'childLaborNightWork',
      period: '2026-03-09–2026-03-15',
    });
  });

  it('外籍學生每週超過 20 小時，寒暑假除外', () => {
    const scheduled = [9, 10, 11].map((day) =>
      shift(`2026-03-${String(day).padStart(2, '0')}`, '09:00', '16:00'),
    );
    expect(violationOf(scheduled, { legalStatus: 'foreignStudent' })).toEqual({
      code: 'studentWeeklyHoursExceeded',
      period: '2026-03-09–2026-03-15',
    });
    expect(
      violationOf(scheduled, {
        legalStatus: 'foreignStudent',
        studentVacations: [{ from: '2026-03-01', to: '2026-03-31' }],
      }),
    ).toBeNull();
  });
});
