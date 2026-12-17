import { Inject, Injectable } from '@nestjs/common';

import { and, eq, gte, inArray, lt, ne } from 'drizzle-orm';

import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import {
  attendanceEvent,
  attendanceRequest,
  attendanceShift,
} from '../db/schema/attendance.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  countedRequestStatuses,
  scheduledWorkSeconds,
} from './attendance-rules.js';
import {
  employmentType,
  loadOneEmployeeHours,
  weeklyMinutesAt,
} from './employee-hours.js';
import { requireActiveEmployee } from './employee-lookup.js';
import { staffBenefits } from './staff-benefits.js';

@Injectable()
export class StaffBenefitsService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  async today(actor: AttendanceActor) {
    const employee = await requireActiveEmployee(actor, this.db);
    const now = new Date();
    const dayStart = new Date(platformMidnight(now.getTime()));
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);

    const [hours, shifts, overtime] = await Promise.all([
      loadOneEmployeeHours(this.db, employee),
      this.db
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
      this.db
        .select({
          startsAt: attendanceRequest.startsAt,
          endsAt: attendanceRequest.endsAt,
        })
        .from(attendanceRequest)
        .where(
          and(
            eq(attendanceRequest.employeeId, employee.id),
            eq(attendanceRequest.kind, 'overtime'),
            inArray(attendanceRequest.status, countedRequestStatuses),
            gte(attendanceRequest.startsAt, dayStart),
            lt(attendanceRequest.startsAt, dayEnd),
          ),
        ),
    ]);

    const [clockIn] = shifts.length
      ? await this.db
          .select({ id: attendanceEvent.id })
          .from(attendanceEvent)
          .where(
            and(
              inArray(
                attendanceEvent.shiftId,
                shifts.map((shift) => shift.id),
              ),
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
}
