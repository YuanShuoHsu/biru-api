import type { AttendanceEmploymentType } from '../db/schema/attendance.js';

export const STAFF_DISCOUNT_RATE = 0.85;

const SINGLE_DRINK_MAX_SECONDS = 4 * 3600;
const OVERTIME_MEAL_MIN_SECONDS = 2 * 3600;

export interface StaffBenefitsInput {
  employmentType: AttendanceEmploymentType;
  scheduledSeconds: number;
  clockedIn: boolean;
  overtimeSeconds: number;
  overtimeStarted: boolean;
}

export function staffBenefits({
  employmentType,
  scheduledSeconds,
  clockedIn,
  overtimeSeconds,
  overtimeStarted,
}: StaffBenefitsInput) {
  const scheduled = scheduledSeconds > 0;
  const fullTime = employmentType === 'fullTime';
  const drinks = !scheduled
    ? 0
    : scheduledSeconds <= SINGLE_DRINK_MAX_SECONDS
      ? 1
      : 2;
  const shiftMeals = fullTime && scheduled ? 1 : 0;
  const overtimeMeals =
    shiftMeals && overtimeSeconds >= OVERTIME_MEAL_MIN_SECONDS ? 1 : 0;

  return {
    employmentType,
    drinks: { count: drinks, available: clockedIn ? drinks : 0 },
    meals: {
      count: shiftMeals + overtimeMeals,
      available:
        (clockedIn ? shiftMeals : 0) + (overtimeStarted ? overtimeMeals : 0),
    },
    discountRate: scheduled ? STAFF_DISCOUNT_RATE : null,
  };
}
