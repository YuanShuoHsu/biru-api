import { and, eq, gte, inArray, lt, ne } from 'drizzle-orm';

import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import {
  attendanceEvent,
  attendanceRequest,
  attendanceShift,
} from '../db/schema/attendance.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  countedRequestStatuses,
  scheduledWorkSeconds,
} from './attendance-rules.js';
import {
  employmentType,
  loadOneEmployeeHours,
  weeklyMinutesAt,
} from './employee-hours.js';
import { staffBenefits } from './staff-benefits.js';

export async function staffBenefitsToday(
  db: DrizzleDB,
  employee: Parameters<typeof loadOneEmployeeHours>[1],
) {
  const now = new Date();
  const dayStart = new Date(platformMidnight(now.getTime()));
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);

  const [hours, shifts] = await Promise.all([
    loadOneEmployeeHours(db, employee),
    db
      .select({
        id: attendanceShift.id,
        startsAt: attendanceShift.startsAt,
        endsAt: attendanceShift.endsAt,
        paidBreak: attendanceShift.paidBreak,
        breaks: attendanceShift.breaks,
      })
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.employeeId, employee.id),
          ne(attendanceShift.status, 'cancelled'),
          eq(attendanceShift.dayKind, 'workday'),
          gte(attendanceShift.startsAt, dayStart),
          lt(attendanceShift.startsAt, dayEnd),
        ),
      ),
  ]);
  const shiftIds = shifts.map((shift) => shift.id);

  const overtime = shiftIds.length
    ? await db
        .select({
          startsAt: attendanceRequest.startsAt,
          endsAt: attendanceRequest.endsAt,
        })
        .from(attendanceRequest)
        .where(
          and(
            inArray(attendanceRequest.shiftId, shiftIds),
            eq(attendanceRequest.kind, 'overtime'),
            inArray(attendanceRequest.status, countedRequestStatuses),
          ),
        )
    : [];

  const [clockIn] = shifts.length
    ? await db
        .select({ id: attendanceEvent.id })
        .from(attendanceEvent)
        .where(
          and(
            inArray(attendanceEvent.shiftId, shiftIds),
            eq(attendanceEvent.action, 'clockIn'),
          ),
        )
        .limit(1)
    : [];

  return staffBenefits({
    employmentType: employmentType(weeklyMinutesAt(hours, now)),
    scheduledSeconds: shifts.reduce(
      (sum, shift) => sum + scheduledWorkSeconds(shift),
      0,
    ),
    clockedIn: Boolean(clockIn),
    overtimeSeconds: overtime.reduce(
      (sum, request) =>
        sum + (request.endsAt.getTime() - request.startsAt.getTime()) / 1000,
      0,
    ),
    overtimeStarted: overtime.some(
      (request) => request.startsAt.getTime() <= now.getTime(),
    ),
  });
}
