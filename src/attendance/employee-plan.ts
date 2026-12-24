import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import type {
  AttendanceDayKind,
  attendanceEmployee,
  ShiftBreak,
} from '../db/schema/attendance.js';

import type { AttendanceErrorCode } from './attendance-errors.js';
import {
  ADULT_WORKING_AGE,
  ageOn,
  agreedWorkdates,
  childLaborViolation,
  exceedsConsecutiveWorkdays,
  exceedsStudentWeeklyLimit,
  hasShortRestBetweenShifts,
  lacksWeeklyRest,
  type ScheduledShift,
  scheduledWorkSeconds,
  weekStartOfDate,
} from './attendance-rules.js';
import {
  type loadPlannedOvertimeInputs,
  overtimeLimitViolation,
  plannedWorkDays,
} from './overtime-limit.js';

export interface PlanShift extends ScheduledShift {
  id: string;
  breaks: ShiftBreak[];
  paidBreak: boolean;
  dayKind: AttendanceDayKind;
}

interface EmployeePlan {
  employee: Pick<
    typeof attendanceEmployee.$inferSelect,
    'birthDate' | 'legalStatus' | 'studentVacations'
  >;
  scheduled: PlanShift[];
  existing: PlanShift[];
  agreedHolidays: string[];
  overtime: Awaited<ReturnType<typeof loadPlannedOvertimeInputs>>;
}

export interface EmployeePlanViolation {
  code: AttendanceErrorCode;
  period?: string;
}

const weekOf = ({ startsAt }: ScheduledShift) =>
  weekStartOfDate(platformDateString(startsAt));

const isoDate = (time: number) => new Date(time).toISOString().slice(0, 10);

export const scheduledMonthsOf = (shifts: ScheduledShift[]) =>
  new Set(
    shifts.map(({ startsAt }) => platformDateString(startsAt).slice(0, 7)),
  );

export const employeePlanViolation = ({
  employee,
  scheduled,
  existing,
  agreedHolidays,
  overtime,
}: EmployeePlan): EmployeePlanViolation | null => {
  const scheduledWeeks = new Set(scheduled.map(weekOf));
  const nearby = [...existing, ...scheduled];
  const sameWeeks = nearby.filter((shift) => scheduledWeeks.has(weekOf(shift)));
  const firstWeek = (violates: (shifts: PlanShift[]) => boolean) => {
    const monday = [...scheduledWeeks]
      .sort((a, b) => a - b)
      .find((week) =>
        violates(sameWeeks.filter((shift) => weekOf(shift) === week)),
      );
    return monday === undefined
      ? undefined
      : [monday, monday + 6 * DAY_MS].map(isoDate).join('–');
  };

  const restlessWeek = firstWeek(lacksWeeklyRest);
  if (restlessWeek) return { code: 'weeklyRestRequired', period: restlessWeek };

  const workdates = agreedWorkdates(nearby, agreedHolidays);
  const seventhDay = [
    ...new Set(scheduled.map(({ startsAt }) => platformDateString(startsAt))),
  ]
    .sort()
    .find((day) =>
      exceedsConsecutiveWorkdays(workdates, (date) => date === day),
    );
  if (seventhDay)
    return { code: 'consecutiveWorkdaysExceeded', period: seventhDay };

  const tightShift = scheduled.find((candidate) =>
    hasShortRestBetweenShifts(nearby, (shift) => shift === candidate),
  );
  if (tightShift)
    return {
      code: 'shiftRestTooShort',
      period: platformDateString(tightShift.startsAt),
    };

  const months = scheduledMonthsOf(scheduled);
  const plannedDays = plannedWorkDays(
    [...overtime.shifts, ...scheduled],
    overtime.overtime,
    overtime.leaves,
  );
  const overtimeViolation = overtimeLimitViolation(
    plannedDays,
    overtime.limits,
    months,
  );
  if (overtimeViolation)
    return {
      code: overtimeViolation,
      period: [...months]
        .sort()
        .find(
          (month) =>
            overtimeLimitViolation(plannedDays, overtime.limits, [month]) ===
            overtimeViolation,
        ),
    };

  const { birthDate } = employee;
  if (
    birthDate &&
    scheduled.some(
      ({ startsAt }) =>
        ageOn(birthDate, platformDateString(startsAt)) < ADULT_WORKING_AGE,
    )
  ) {
    const violation = childLaborViolation(sameWeeks);
    if (violation)
      return {
        code: violation,
        period: firstWeek(
          (shifts) => childLaborViolation(shifts) === violation,
        ),
      };
  }

  if (employee.legalStatus === 'foreignStudent') {
    const period = firstWeek((shifts) =>
      exceedsStudentWeeklyLimit(
        shifts.map((shift) => ({
          date: platformDateString(shift.startsAt),
          seconds: scheduledWorkSeconds(shift),
        })),
        employee.studentVacations,
      ),
    );
    if (period) return { code: 'studentWeeklyHoursExceeded', period };
  }

  return null;
};
