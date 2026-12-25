import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { DAY_MS } from '../common/constants/timezone.js';
import {
  attendanceEmployee,
  attendanceOpenShift,
  attendanceRequest,
  attendanceShift,
} from '../db/schema/attendance.js';
import { team, teamMember } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  lockOrganization,
  type Transaction,
  writeAudit,
} from './attendance-audit.js';
import { conflictError, notFoundError } from './attendance-errors.js';
import {
  ATTENDANCE_REQUEST_REVIEWED_EVENT,
  ATTENDANCE_REQUEST_SUBMITTED_EVENT,
  type AttendanceRequestReviewedEvent,
  type AttendanceRequestSubmittedEvent,
  SHIFT_SWAP_REQUESTED_EVENT,
  type ShiftSwapRequestedEvent,
} from './attendance-notification.events.js';
import { pendingShiftChangeStatuses } from './attendance-rules.js';
import {
  assertCalendarRange,
  assertNoPendingShiftChange,
  AttendanceShiftsService,
  findChangeableShift,
} from './attendance-shifts.service.js';
import type { AttendanceShiftRangeQueryDto } from './dto/attendance-shift-range-query.dto.js';
import type {
  ReleaseAttendanceShiftDto,
  ReviewShiftSwapDto,
  SwapAttendanceShiftDto,
} from './dto/shift-change.dto.js';
import { requireActiveEmployee } from './employee-lookup.js';
import {
  closeOpenShift,
  findOpenShift,
  swapMoves,
  takeOpenShift,
} from './shift-changes.js';

const SWAP_RANGE_MS = 14 * DAY_MS;

type AttendanceRequestRow = typeof attendanceRequest.$inferSelect;

@Injectable()
export class AttendanceShiftChangesService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private readonly shifts: AttendanceShiftsService,
    private readonly events: EventEmitter2,
  ) {}

  async swapCandidates(actor: AttendanceActor, shiftId: string) {
    const employee = await requireActiveEmployee(actor, this.db);
    const now = new Date();
    const [own] = await this.db
      .select()
      .from(attendanceShift)
      .where(
        and(
          eq(attendanceShift.id, shiftId),
          eq(attendanceShift.organizationId, actor.organizationId),
          eq(attendanceShift.employeeId, employee.id),
          ne(attendanceShift.status, 'cancelled'),
        ),
      );
    if (!own) throw notFoundError();
    const ownTeams = await this.teamIdsOf(actor);
    return this.db
      .select({
        id: attendanceShift.id,
        employeeName: user.name,
        teamName: team.name,
        startsAt: attendanceShift.startsAt,
        endsAt: attendanceShift.endsAt,
      })
      .from(attendanceShift)
      .innerJoin(
        attendanceEmployee,
        eq(attendanceEmployee.id, attendanceShift.employeeId),
      )
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .leftJoin(team, eq(team.id, attendanceShift.teamId))
      .where(
        and(
          eq(attendanceShift.organizationId, actor.organizationId),
          ne(attendanceShift.employeeId, employee.id),
          ne(attendanceShift.status, 'cancelled'),
          gt(attendanceShift.startsAt, now),
          gte(
            attendanceShift.startsAt,
            new Date(own.startsAt.getTime() - SWAP_RANGE_MS),
          ),
          lt(
            attendanceShift.startsAt,
            new Date(own.startsAt.getTime() + SWAP_RANGE_MS),
          ),
          or(
            isNull(attendanceShift.teamId),
            ownTeams.length
              ? inArray(attendanceShift.teamId, ownTeams)
              : undefined,
          ),
          own.teamId
            ? sql`EXISTS (SELECT 1 FROM ${teamMember} peer
                WHERE peer.team_id = ${own.teamId}
                  AND peer.user_id = ${attendanceEmployee.userId})`
            : undefined,
        ),
      )
      .orderBy(asc(attendanceShift.startsAt), asc(user.name));
  }

  async claimableShifts(actor: AttendanceActor) {
    const employee = await requireActiveEmployee(actor, this.db);
    const teams = await this.teamIdsOf(actor);
    return this.db
      .select({
        id: attendanceOpenShift.id,
        teamName: team.name,
        startsAt: attendanceOpenShift.startsAt,
        endsAt: attendanceOpenShift.endsAt,
        claimId: attendanceRequest.id,
      })
      .from(attendanceOpenShift)
      .leftJoin(team, eq(team.id, attendanceOpenShift.teamId))
      .leftJoin(
        attendanceShift,
        eq(attendanceShift.id, attendanceOpenShift.shiftId),
      )
      .leftJoin(
        attendanceRequest,
        and(
          eq(attendanceRequest.openShiftId, attendanceOpenShift.id),
          eq(attendanceRequest.kind, 'claim'),
          eq(attendanceRequest.status, 'pending'),
          eq(attendanceRequest.employeeId, employee.id),
        ),
      )
      .where(
        and(
          eq(attendanceOpenShift.organizationId, actor.organizationId),
          eq(attendanceOpenShift.status, 'open'),
          gt(attendanceOpenShift.startsAt, new Date()),
          or(
            isNull(attendanceOpenShift.teamId),
            teams.length
              ? inArray(attendanceOpenShift.teamId, teams)
              : undefined,
          ),
          or(
            isNull(attendanceShift.id),
            ne(attendanceShift.employeeId, employee.id),
          ),
        ),
      )
      .orderBy(asc(attendanceOpenShift.startsAt), asc(attendanceOpenShift.id));
  }

  async openShifts(
    actor: AttendanceActor,
    { from, to }: AttendanceShiftRangeQueryDto,
  ) {
    assertCalendarRange({ from, to });
    return this.db
      .select({
        id: attendanceOpenShift.id,
        teamId: attendanceOpenShift.teamId,
        teamName: team.name,
        releasedByName: user.name,
        startsAt: attendanceOpenShift.startsAt,
        endsAt: attendanceOpenShift.endsAt,
        claims: count(attendanceRequest.id),
      })
      .from(attendanceOpenShift)
      .leftJoin(team, eq(team.id, attendanceOpenShift.teamId))
      .leftJoin(
        attendanceShift,
        eq(attendanceShift.id, attendanceOpenShift.shiftId),
      )
      .leftJoin(
        attendanceEmployee,
        eq(attendanceEmployee.id, attendanceShift.employeeId),
      )
      .leftJoin(user, eq(user.id, attendanceEmployee.userId))
      .leftJoin(
        attendanceRequest,
        and(
          eq(attendanceRequest.openShiftId, attendanceOpenShift.id),
          eq(attendanceRequest.kind, 'claim'),
          eq(attendanceRequest.status, 'pending'),
        ),
      )
      .where(
        and(
          eq(attendanceOpenShift.organizationId, actor.organizationId),
          eq(attendanceOpenShift.status, 'open'),
          gt(attendanceOpenShift.startsAt, new Date()),
          gt(attendanceOpenShift.endsAt, new Date(from)),
          lt(attendanceOpenShift.startsAt, new Date(to)),
        ),
      )
      .groupBy(attendanceOpenShift.id, team.name, user.name)
      .orderBy(asc(attendanceOpenShift.startsAt), asc(attendanceOpenShift.id));
  }

  async close(actor: AttendanceActor, id: string) {
    const rejected = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      return closeOpenShift(tx, actor, id);
    });
    for (const claim of rejected) this.notifyRejected(actor, claim);
    return { id };
  }

  async release(
    actor: AttendanceActor,
    { reason, shiftId }: ReleaseAttendanceShiftDto,
  ) {
    const request = await this.db.transaction(async (tx) => {
      const { employee, shift } = await this.lockOwnShift(tx, actor, shiftId);
      await this.shifts.assertShiftReleasable(tx, shift);
      return this.insertRequest(tx, actor, {
        employeeId: employee.id,
        kind: 'release',
        shiftId,
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
        reason,
      });
    });
    this.notifySubmitted(request);
    return { id: request.id };
  }

  async swap(
    actor: AttendanceActor,
    { counterpartShiftId, reason, shiftId }: SwapAttendanceShiftDto,
  ) {
    const request = await this.db.transaction(async (tx) => {
      const { employee, shift } = await this.lockOwnShift(tx, actor, shiftId);
      const counterpart = await findChangeableShift(
        tx,
        actor,
        counterpartShiftId,
      );
      if (counterpart.employeeId === employee.id) throw notFoundError();
      await assertNoPendingShiftChange(tx, counterpart);
      const swap = {
        employeeId: employee.id,
        shiftId,
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
        counterpartEmployeeId: counterpart.employeeId,
        counterpartShiftId,
        counterpartStartsAt: counterpart.startsAt,
        counterpartEndsAt: counterpart.endsAt,
      };
      await this.shifts.checkReassignmentIn(
        tx,
        actor,
        swapMoves(swap),
        employee.id,
      );
      return this.insertRequest(tx, actor, {
        ...swap,
        kind: 'swap',
        status: 'counterpartPending',
        reason,
      });
    });
    this.events.emit(SHIFT_SWAP_REQUESTED_EVENT, {
      organizationId: actor.organizationId,
      requesterEmployeeId: request.employeeId,
      offered: { startsAt: request.startsAt, endsAt: request.endsAt },
      employeeId: request.counterpartEmployeeId!,
      startsAt: request.counterpartStartsAt!,
      endsAt: request.counterpartEndsAt!,
      reason,
    } satisfies ShiftSwapRequestedEvent);
    return { id: request.id };
  }

  async reviewSwap(
    actor: AttendanceActor,
    id: string,
    { status }: ReviewShiftSwapDto,
  ) {
    const request = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const employee = await requireActiveEmployee(actor, tx);
      const [swap] = await tx
        .select()
        .from(attendanceRequest)
        .where(
          and(
            eq(attendanceRequest.id, id),
            eq(attendanceRequest.organizationId, actor.organizationId),
            eq(attendanceRequest.kind, 'swap'),
            eq(attendanceRequest.counterpartEmployeeId, employee.id),
          ),
        );
      if (!swap) throw notFoundError();
      if (swap.status !== 'counterpartPending')
        throw conflictError('requestAlreadyReviewed');
      if (status === 'approved')
        await this.shifts.checkReassignmentIn(
          tx,
          actor,
          swapMoves(swap),
          employee.id,
        );
      const now = new Date();
      const [updated] = await tx
        .update(attendanceRequest)
        .set(
          status === 'approved'
            ? { status: 'pending', counterpartAgreedAt: now }
            : { status, reviewedAt: now, reviewedBy: actor.userId },
        )
        .where(eq(attendanceRequest.id, id))
        .returning();
      await writeAudit(tx, actor, 'request.counterpartReview', id, { status });
      return updated;
    });
    if (status === 'approved') this.notifySubmitted(request);
    else this.notifyRejected(actor, request);
    return { id };
  }

  async claim(actor: AttendanceActor, openShiftId: string) {
    const request = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const employee = await requireActiveEmployee(actor, tx);
      const open = await findOpenShift(tx, actor, openShiftId);
      const [pending] = await tx
        .select({ id: attendanceRequest.id })
        .from(attendanceRequest)
        .where(
          and(
            eq(attendanceRequest.openShiftId, openShiftId),
            eq(attendanceRequest.kind, 'claim'),
            eq(attendanceRequest.employeeId, employee.id),
            inArray(attendanceRequest.status, pendingShiftChangeStatuses),
          ),
        )
        .limit(1);
      if (pending) throw conflictError('pendingRequestExists');
      await takeOpenShift(tx, actor, this.shifts, open, employee.id, true);
      return this.insertRequest(tx, actor, {
        employeeId: employee.id,
        kind: 'claim',
        openShiftId,
        startsAt: open.startsAt,
        endsAt: open.endsAt,
        reason: '',
      });
    });
    this.notifySubmitted(request);
    return { id: request.id };
  }

  private async teamIdsOf({ organizationId, userId }: AttendanceActor) {
    return (
      await this.db
        .select({ teamId: teamMember.teamId })
        .from(teamMember)
        .innerJoin(team, eq(team.id, teamMember.teamId))
        .where(
          and(
            eq(team.organizationId, organizationId),
            eq(teamMember.userId, userId),
          ),
        )
    ).map(({ teamId }) => teamId);
  }

  private async lockOwnShift(
    tx: Transaction,
    actor: AttendanceActor,
    shiftId: string,
  ) {
    await lockOrganization(tx, actor.organizationId);
    const employee = await requireActiveEmployee(actor, tx);
    const shift = await findChangeableShift(tx, actor, shiftId);
    if (shift.employeeId !== employee.id) throw notFoundError();
    await assertNoPendingShiftChange(tx, shift);
    return { employee, shift };
  }

  private async insertRequest(
    tx: Transaction,
    actor: AttendanceActor,
    value: Omit<typeof attendanceRequest.$inferInsert, 'id' | 'organizationId'>,
  ) {
    const [row] = await tx
      .insert(attendanceRequest)
      .values({
        ...value,
        id: randomUUID(),
        organizationId: actor.organizationId,
      })
      .returning();
    await writeAudit(tx, actor, 'request.create', row.id, { kind: row.kind });
    return row;
  }

  private notifySubmitted(request: AttendanceRequestRow) {
    this.events.emit(ATTENDANCE_REQUEST_SUBMITTED_EVENT, {
      organizationId: request.organizationId,
      employeeId: request.employeeId,
      kind: request.kind,
      startsAt: request.startsAt,
      endsAt: request.endsAt,
    } satisfies AttendanceRequestSubmittedEvent);
  }

  private notifyRejected(
    actor: AttendanceActor,
    request: AttendanceRequestRow,
  ) {
    this.events.emit(ATTENDANCE_REQUEST_REVIEWED_EVENT, {
      organizationId: request.organizationId,
      employeeId: request.employeeId,
      kind: request.kind,
      startsAt: request.startsAt,
      endsAt: request.endsAt,
      reviewerUserId: actor.userId,
      status: 'rejected',
      reason: '',
    } satisfies AttendanceRequestReviewedEvent);
  }
}
