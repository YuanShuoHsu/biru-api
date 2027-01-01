import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { and, asc, eq, inArray, lt, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { platformDateString } from '../common/constants/timezone.js';
import {
  attendanceEmployee,
  attendanceShiftDraft,
} from '../db/schema/attendance.js';
import { team } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  auditChanges,
  lockOrganization,
  type Transaction,
  writeAudit,
  writeAudits,
} from './attendance-audit.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './attendance-errors.js';
import {
  ATTENDANCE_SHIFTS_PUBLISHED_EVENT,
  type AttendanceShiftsPublishedEvent,
  OPEN_SHIFTS_ADDED_EVENT,
  type OpenShiftsAddedEvent,
} from './attendance-notification.events.js';
import { MAX_SHIFT_MS } from './attendance-rules.js';
import {
  assertCalendarRange,
  AttendanceShiftsService,
} from './attendance-shifts.service.js';
import type {
  PublishAttendanceShiftDraftsDto,
  UpdateAttendanceShiftDraftDto,
} from './dto/attendance-shift-draft.dto.js';
import type { AttendanceShiftRangeQueryDto } from './dto/attendance-shift-range-query.dto.js';
import type { CreateAttendanceShiftDto } from './dto/create-attendance-shifts.dto.js';
import { createOpenShifts, openShiftFields } from './shift-changes.js';
import { parseInterval } from './shift-intervals.js';

export const draftFields = ({
  employeeId,
  teamId,
  startsAt,
  endsAt,
  dayKind,
}: Pick<
  typeof attendanceShiftDraft.$inferSelect,
  'dayKind' | 'employeeId' | 'endsAt' | 'startsAt' | 'teamId'
>) => ({ employeeId, teamId, startsAt, endsAt, dayKind });

type DraftInput = Omit<CreateAttendanceShiftDto, 'employeeId'> & {
  employeeId: string | null;
};

@Injectable()
export class AttendanceShiftDraftsService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private readonly attendanceShiftsService: AttendanceShiftsService,
    private readonly events: EventEmitter2,
  ) {}

  async drafts(
    actor: AttendanceActor,
    { from, to }: AttendanceShiftRangeQueryDto,
  ) {
    assertCalendarRange({ from, to });
    return this.db
      .select({
        id: attendanceShiftDraft.id,
        employeeId: attendanceShiftDraft.employeeId,
        employeeName: user.name,
        employeeEmail: user.email,
        teamId: attendanceShiftDraft.teamId,
        teamName: team.name,
        startsAt: attendanceShiftDraft.startsAt,
        endsAt: attendanceShiftDraft.endsAt,
        dayKind: attendanceShiftDraft.dayKind,
        createdAt: attendanceShiftDraft.createdAt,
      })
      .from(attendanceShiftDraft)
      .leftJoin(
        attendanceEmployee,
        eq(attendanceEmployee.id, attendanceShiftDraft.employeeId),
      )
      .leftJoin(user, eq(user.id, attendanceEmployee.userId))
      .leftJoin(team, eq(team.id, attendanceShiftDraft.teamId))
      .where(
        and(
          eq(attendanceShiftDraft.organizationId, actor.organizationId),
          sql`${attendanceShiftDraft.endsAt} > ${new Date(from)}`,
          lt(attendanceShiftDraft.startsAt, new Date(to)),
        ),
      )
      .orderBy(
        asc(attendanceShiftDraft.startsAt),
        asc(attendanceShiftDraft.id),
      );
  }

  async createDrafts(actor: AttendanceActor, dtos: CreateAttendanceShiftDto[]) {
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const values = await this.prepare(tx, actor, dtos);
      const rows = values.map((value) => ({ id: randomUUID(), ...value }));
      await tx
        .insert(attendanceShiftDraft)
        .values(
          rows.map((row) => ({ ...row, organizationId: actor.organizationId })),
        );
      await writeAudits(
        tx,
        actor,
        'shiftDraft.create',
        rows.map(({ id, ...changes }) => ({ resourceId: id, changes })),
      );
      return rows.map(({ id }) => ({ id }));
    });
  }

  async updateDraft(
    actor: AttendanceActor,
    id: string,
    { employeeId, teamId, dayKind, ...interval }: UpdateAttendanceShiftDraftDto,
  ) {
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [draft] = await this.lockDrafts(tx, actor, [id]);
      if (!draft) throw notFoundError();
      const nextEmployeeId = employeeId ?? draft.employeeId;
      const keepsDayKind =
        nextEmployeeId === draft.employeeId &&
        platformDateString(new Date(interval.startsAt)) ===
          platformDateString(draft.startsAt);
      const [after] = await this.prepare(tx, actor, [
        {
          ...interval,
          employeeId: nextEmployeeId,
          teamId: teamId === undefined ? draft.teamId : teamId,
          dayKind:
            dayKind ??
            (keepsDayKind ? (draft.dayKind ?? undefined) : undefined),
        },
      ]);
      await tx
        .update(attendanceShiftDraft)
        .set(after)
        .where(eq(attendanceShiftDraft.id, id));
      await writeAudit(
        tx,
        actor,
        'shiftDraft.update',
        id,
        auditChanges(draftFields(draft), after),
      );
      return { id };
    });
  }

  async deleteDrafts(actor: AttendanceActor, ids: string[]) {
    await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const drafts = await this.lockDrafts(tx, actor, ids);
      if (drafts.length !== ids.length) throw notFoundError();
      await startDeletedRecordBatch(tx);
      await tx
        .delete(attendanceShiftDraft)
        .where(inArray(attendanceShiftDraft.id, ids));
      await writeAudits(
        tx,
        actor,
        'shiftDraft.delete',
        drafts.map((draft) => ({
          resourceId: draft.id,
          changes: draftFields(draft),
        })),
      );
    });
  }

  async publishDrafts(
    actor: AttendanceActor,
    { ids, dryRun = false }: PublishAttendanceShiftDraftsDto,
  ) {
    const { shifts, openShifts } = await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const drafts = await this.lockDrafts(tx, actor, ids);
      if (drafts.length !== ids.length)
        throw conflictError('shiftDraftsModified');
      const dtos = drafts.flatMap(
        ({
          employeeId,
          teamId,
          startsAt,
          endsAt,
          dayKind,
        }): CreateAttendanceShiftDto[] =>
          employeeId
            ? [
                {
                  employeeId,
                  teamId,
                  startsAt: startsAt.toISOString(),
                  endsAt: endsAt.toISOString(),
                  dayKind: dayKind ?? undefined,
                },
              ]
            : [],
      );
      const shifts = dtos.length
        ? await this.attendanceShiftsService.createShiftsIn(
            tx,
            actor,
            dtos,
            dryRun,
          )
        : [];
      if (dryRun) return { shifts, openShifts: [] };
      // 已經開始的時段沒有人能認領，只刪掉草稿，不開空班也不通知
      const now = new Date();
      const openShifts = await createOpenShifts(
        tx,
        actor,
        drafts
          .filter(({ employeeId, startsAt }) => !employeeId && startsAt > now)
          .map((draft) => openShiftFields({ ...draft, shiftId: null })),
      );
      await tx
        .delete(attendanceShiftDraft)
        .where(inArray(attendanceShiftDraft.id, ids));
      await writeAudits(
        tx,
        actor,
        'shiftDraft.publish',
        drafts.map((draft) => ({
          resourceId: draft.id,
          changes: draftFields(draft),
        })),
      );
      return { shifts, openShifts };
    });
    if (!dryRun && shifts.length)
      this.events.emit(ATTENDANCE_SHIFTS_PUBLISHED_EVENT, {
        organizationId: actor.organizationId,
        publisherUserId: actor.userId,
        shifts: shifts.map(({ employeeId, startsAt }) => ({
          employeeId,
          startsAt,
        })),
      } satisfies AttendanceShiftsPublishedEvent);
    if (openShifts.length)
      this.events.emit(OPEN_SHIFTS_ADDED_EVENT, {
        organizationId: actor.organizationId,
        addedByUserId: actor.userId,
        shifts: openShifts,
      } satisfies OpenShiftsAddedEvent);
    return shifts;
  }

  private lockDrafts(tx: Transaction, actor: AttendanceActor, ids: string[]) {
    return tx
      .select()
      .from(attendanceShiftDraft)
      .where(
        and(
          eq(attendanceShiftDraft.organizationId, actor.organizationId),
          inArray(attendanceShiftDraft.id, ids),
        ),
      )
      .orderBy(asc(attendanceShiftDraft.startsAt), asc(attendanceShiftDraft.id))
      .for('update');
  }

  // 排班規則留到發布時檢查，草稿可以先排出暫時不合規的班再調整
  private async prepare(
    tx: Transaction,
    actor: AttendanceActor,
    dtos: DraftInput[],
  ) {
    const employeeIds = [
      ...new Set(dtos.flatMap(({ employeeId }) => employeeId ?? [])),
    ];
    const employees = await tx
      .select({ id: attendanceEmployee.id })
      .from(attendanceEmployee)
      .where(
        and(
          eq(attendanceEmployee.organizationId, actor.organizationId),
          inArray(attendanceEmployee.id, employeeIds),
        ),
      );
    if (employees.length !== employeeIds.length)
      throw badRequestError('employeeNotEnabled');
    const teamIds = [...new Set(dtos.flatMap(({ teamId }) => teamId ?? []))];
    const teams = teamIds.length
      ? await tx
          .select({ id: team.id })
          .from(team)
          .where(
            and(
              eq(team.organizationId, actor.organizationId),
              inArray(team.id, teamIds),
            ),
          )
      : [];
    if (teams.length !== teamIds.length)
      throw badRequestError('employeeNotInTeam');
    return dtos.map(({ dayKind, employeeId, endsAt, startsAt, teamId }) => {
      const interval = parseInterval(startsAt, endsAt);
      if (
        interval.endsAt.getTime() - interval.startsAt.getTime() >
        MAX_SHIFT_MS
      )
        throw badRequestError('shiftTooLong');
      return {
        employeeId,
        teamId: teamId ?? null,
        ...interval,
        dayKind: dayKind ?? null,
      };
    });
  }
}
