import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { and, asc, eq, gt, gte, inArray, isNull, ne, or } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { platformDateString } from '../common/constants/timezone.js';
import { notBanned } from '../common/utils/users.js';
import {
  attendanceAvailability,
  attendanceAvailabilityException,
  attendanceEmployee,
} from '../db/schema/attendance.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  auditChanges,
  lockEmployee,
  type Transaction,
  writeAudit,
} from './attendance-audit.js';
import { badRequestError, forbiddenError } from './attendance-errors.js';
import {
  AVAILABILITY_REQUESTED_EVENT,
  type AvailabilityRequestedEvent,
} from './attendance-notification.events.js';
import { groupBy } from './attendance-shifts.service.js';
import type {
  AttendanceAvailabilityQueryDto,
  SaveAttendanceAvailabilityDto,
} from './dto/attendance-availability.dto.js';
import { requireEmployee } from './employee-lookup.js';
import { employeeStatus } from './employee-status.js';

interface WeeklySlot {
  weekday: number;
  startTime: string;
  endTime: string;
}

interface ExceptionSlot {
  date: string;
  startTime: string | null;
  endTime: string | null;
}

export interface Availability {
  weekly: WeeklySlot[];
  exceptions: ExceptionSlot[];
}

const latestExceptionDate = (today: string) => {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  return date.toISOString().slice(0, 10);
};

const byStart = <T extends { startTime: string | null }>(a: T, b: T) =>
  (a.startTime ?? '').localeCompare(b.startTime ?? '');

const assertNoOverlap = (slots: { startTime: string; endTime: string }[]) => {
  const sorted = slots.toSorted(byStart);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i].startTime < sorted[i - 1].endTime)
      throw badRequestError('overlappingAvailability');
};

export const normalizeAvailability = (
  dto: SaveAttendanceAvailabilityDto,
  today: string,
): Availability => {
  const weekly = dto.weekly.map(({ weekday, startTime, endTime }) => ({
    weekday,
    startTime,
    endTime,
  }));
  const exceptions = dto.exceptions.map(({ date, startTime, endTime }) => ({
    date,
    startTime: startTime ?? null,
    endTime: endTime ?? null,
  }));

  if (
    [...weekly, ...exceptions].some(
      ({ startTime, endTime }) => startTime && endTime && endTime <= startTime,
    )
  )
    throw badRequestError('invalidInterval');

  const latest = latestExceptionDate(today);
  if (exceptions.some(({ date }) => date < today || date > latest))
    throw badRequestError('availabilityDateOutOfRange');

  for (const slots of groupBy(weekly, ({ weekday }) => weekday).values())
    assertNoOverlap(slots);
  for (const slots of groupBy(exceptions, ({ date }) => date).values()) {
    const timed = slots.filter(
      (slot): slot is { date: string; startTime: string; endTime: string } =>
        slot.startTime !== null && slot.endTime !== null,
    );
    if (timed.length !== slots.length && slots.length > 1)
      throw badRequestError('overlappingAvailability');
    assertNoOverlap(timed);
  }

  return {
    weekly: weekly.toSorted((a, b) => a.weekday - b.weekday || byStart(a, b)),
    exceptions: exceptions.toSorted(
      (a, b) => a.date.localeCompare(b.date) || byStart(a, b),
    ),
  };
};

@Injectable()
export class AttendanceAvailabilityService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private readonly events: EventEmitter2,
  ) {}

  async myAvailability(actor: AttendanceActor): Promise<Availability> {
    const employee = await requireEmployee(actor, this.db);
    const [availability] = await this.load(this.db, [employee.id]);
    return availability;
  }

  async availability(
    actor: AttendanceActor,
    query: AttendanceAvailabilityQueryDto,
  ) {
    const employees = await this.db
      .select({
        employeeId: attendanceEmployee.id,
        employeeName: user.name,
        employeeEmail: user.email,
      })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(
        and(
          eq(attendanceEmployee.organizationId, actor.organizationId),
          query.employeeId
            ? eq(attendanceEmployee.id, query.employeeId)
            : or(
                isNull(attendanceEmployee.terminatedAt),
                gt(attendanceEmployee.terminatedAt, new Date()),
              ),
        ),
      )
      .orderBy(asc(user.name), asc(attendanceEmployee.id));
    if (!employees.length) return [];

    const availability = await this.load(
      this.db,
      employees.map(({ employeeId }) => employeeId),
    );
    return employees.map((employee, index) => ({
      ...employee,
      ...availability[index],
    }));
  }

  async remind({ organizationId, userId }: AttendanceActor, ids: string[]) {
    const now = new Date();
    const employees = await this.db
      .select({ id: attendanceEmployee.id })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(
        and(
          eq(attendanceEmployee.organizationId, organizationId),
          inArray(attendanceEmployee.id, ids),
          ne(attendanceEmployee.userId, userId),
          or(
            isNull(attendanceEmployee.terminatedAt),
            gt(attendanceEmployee.terminatedAt, now),
          ),
          notBanned(now),
        ),
      );
    if (!employees.length) return [];

    const availability = await this.load(
      this.db,
      employees.map(({ id }) => id),
    );
    const reminded = employees.filter(
      (_, index) =>
        !availability[index].weekly.length &&
        !availability[index].exceptions.length,
    );
    if (reminded.length)
      this.events.emit(AVAILABILITY_REQUESTED_EVENT, {
        organizationId,
        employeeIds: reminded.map(({ id }) => id),
      } satisfies AvailabilityRequestedEvent);

    return reminded;
  }

  async saveMyAvailability(
    actor: AttendanceActor,
    dto: SaveAttendanceAvailabilityDto,
  ): Promise<Availability> {
    const today = platformDateString(new Date());
    const after = normalizeAvailability(dto, today);

    return this.db.transaction(async (tx) => {
      const employee = await requireEmployee(actor, tx);
      if (employeeStatus(employee) === 'terminated')
        throw forbiddenError('employeeNotEnabled');
      await lockEmployee(tx, actor.organizationId, employee.id);

      const [before] = await this.load(tx, [employee.id], today);
      if (isDeepStrictEqual(before, after)) return before;

      await tx
        .delete(attendanceAvailability)
        .where(eq(attendanceAvailability.employeeId, employee.id));
      await tx
        .delete(attendanceAvailabilityException)
        .where(
          and(
            eq(attendanceAvailabilityException.employeeId, employee.id),
            gte(attendanceAvailabilityException.date, today),
          ),
        );
      const owner = {
        organizationId: actor.organizationId,
        employeeId: employee.id,
      };
      if (after.weekly.length)
        await tx.insert(attendanceAvailability).values(
          after.weekly.map((slot) => ({
            id: randomUUID(),
            ...owner,
            ...slot,
          })),
        );
      if (after.exceptions.length)
        await tx.insert(attendanceAvailabilityException).values(
          after.exceptions.map((slot) => ({
            id: randomUUID(),
            ...owner,
            ...slot,
          })),
        );

      await writeAudit(
        tx,
        actor,
        'availability.update',
        employee.id,
        auditChanges({ ...before }, { ...after }),
      );
      return after;
    });
  }

  async load(
    db: DrizzleDB | Transaction,
    employeeIds: string[],
    today = platformDateString(new Date()),
  ): Promise<Availability[]> {
    const [weekly, exceptions] = await Promise.all([
      db
        .select({
          employeeId: attendanceAvailability.employeeId,
          weekday: attendanceAvailability.weekday,
          startTime: attendanceAvailability.startTime,
          endTime: attendanceAvailability.endTime,
        })
        .from(attendanceAvailability)
        .where(inArray(attendanceAvailability.employeeId, employeeIds))
        .orderBy(
          asc(attendanceAvailability.weekday),
          asc(attendanceAvailability.startTime),
        ),
      db
        .select({
          employeeId: attendanceAvailabilityException.employeeId,
          date: attendanceAvailabilityException.date,
          startTime: attendanceAvailabilityException.startTime,
          endTime: attendanceAvailabilityException.endTime,
        })
        .from(attendanceAvailabilityException)
        .where(
          and(
            inArray(attendanceAvailabilityException.employeeId, employeeIds),
            gte(attendanceAvailabilityException.date, today),
          ),
        )
        .orderBy(
          asc(attendanceAvailabilityException.date),
          asc(attendanceAvailabilityException.startTime),
        ),
    ]);
    const weeklyOf = groupBy(weekly, ({ employeeId }) => employeeId);
    const exceptionsOf = groupBy(exceptions, ({ employeeId }) => employeeId);
    return employeeIds.map((id) => ({
      weekly: (weeklyOf.get(id) ?? []).map(
        ({ weekday, startTime, endTime }) => ({ weekday, startTime, endTime }),
      ),
      exceptions: (exceptionsOf.get(id) ?? []).map(
        ({ date, startTime, endTime }) => ({ date, startTime, endTime }),
      ),
    }));
  }
}
