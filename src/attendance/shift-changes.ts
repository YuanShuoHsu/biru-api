import { and, eq, inArray, ne } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import {
  attendanceOpenShift,
  attendanceRequest,
  SHIFT_CHANGE_KINDS,
  type ShiftChangeKind,
} from '../db/schema/attendance.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  type Transaction,
  writeAudit,
  writeAudits,
} from './attendance-audit.js';
import { conflictError, notFoundError } from './attendance-errors.js';
import { pendingShiftChangeStatuses } from './attendance-rules.js';
import {
  type AttendanceShiftsService,
  findChangeableShift,
  type ShiftMove,
} from './attendance-shifts.service.js';

type AttendanceRequestRow = typeof attendanceRequest.$inferSelect;

type OpenShiftRow = typeof attendanceOpenShift.$inferSelect;

export const isShiftChange = (kind: string): kind is ShiftChangeKind =>
  SHIFT_CHANGE_KINDS.some((change) => change === kind);

export const openShiftFields = ({
  dayKind,
  endsAt,
  shiftId,
  startsAt,
  teamId,
}: Pick<
  OpenShiftRow,
  'dayKind' | 'endsAt' | 'shiftId' | 'startsAt' | 'teamId'
>) => ({ shiftId, teamId, startsAt, endsAt, dayKind });

export const createOpenShifts = async (
  tx: Transaction,
  actor: AttendanceActor,
  shifts: ReturnType<typeof openShiftFields>[],
) => {
  if (!shifts.length) return [];
  const rows = shifts.map((shift) => ({
    ...shift,
    id: randomUUID(),
    organizationId: actor.organizationId,
  }));
  await tx.insert(attendanceOpenShift).values(rows);
  await writeAudits(
    tx,
    actor,
    'openShift.create',
    rows.map(({ id, ...row }) => ({
      resourceId: id,
      changes: openShiftFields(row),
    })),
  );
  return rows;
};

export const findOpenShift = async (
  tx: Transaction,
  actor: AttendanceActor,
  id: string,
) => {
  const [open] = await tx
    .select()
    .from(attendanceOpenShift)
    .where(
      and(
        eq(attendanceOpenShift.id, id),
        eq(attendanceOpenShift.organizationId, actor.organizationId),
      ),
    );
  if (!open) throw notFoundError();
  if (open.status !== 'open') throw conflictError('openShiftClosed');
  return open;
};

export const swapMoves = ({
  counterpartEmployeeId,
  counterpartEndsAt,
  counterpartShiftId,
  counterpartStartsAt,
  employeeId,
  endsAt,
  shiftId,
  startsAt,
}: Pick<
  AttendanceRequestRow,
  | 'counterpartEmployeeId'
  | 'counterpartEndsAt'
  | 'counterpartShiftId'
  | 'counterpartStartsAt'
  | 'employeeId'
  | 'endsAt'
  | 'shiftId'
  | 'startsAt'
>): ShiftMove[] => [
  {
    shiftId: shiftId!,
    employeeId: counterpartEmployeeId!,
    from: { employeeId, startsAt, endsAt },
  },
  {
    shiftId: counterpartShiftId!,
    employeeId,
    from: {
      employeeId: counterpartEmployeeId!,
      startsAt: counterpartStartsAt!,
      endsAt: counterpartEndsAt!,
    },
  },
];

const findReleaseRequest = async (tx: Transaction, open: OpenShiftRow) => {
  if (!open.shiftId) return;
  const [release] = await tx
    .select()
    .from(attendanceRequest)
    .where(
      and(
        eq(attendanceRequest.openShiftId, open.id),
        eq(attendanceRequest.kind, 'release'),
      ),
    );
  return release;
};

export const takeOpenShift = async (
  tx: Transaction,
  actor: AttendanceActor,
  shifts: AttendanceShiftsService,
  open: OpenShiftRow,
  employeeId: string,
  dryRun = false,
) => {
  if (open.startsAt <= new Date()) throw conflictError('shiftStarted');
  if (!open.shiftId) {
    await shifts.createTakenShiftIn(
      tx,
      actor,
      {
        employeeId,
        teamId: open.teamId,
        startsAt: open.startsAt,
        endsAt: open.endsAt,
        dayKind: open.dayKind ?? 'workday',
      },
      dryRun,
    );
    return;
  }
  const release = await findReleaseRequest(tx, open);
  if (!release) throw conflictError('openShiftClosed');
  if (release.employeeId === employeeId) throw notFoundError();
  const moves = [
    {
      shiftId: open.shiftId,
      employeeId,
      from: {
        employeeId: release.employeeId,
        startsAt: open.startsAt,
        endsAt: open.endsAt,
      },
    },
  ];
  if (dryRun) await shifts.checkReassignmentIn(tx, actor, moves, employeeId);
  else await shifts.reassignShiftsIn(tx, actor, moves);
  return release;
};

// 沒有審核說明的駁回只會來自這裡：空班已由別人接手，或不再開放認領
const rejectOtherClaims = async (
  tx: Transaction,
  actor: AttendanceActor,
  openShiftId: string,
  approvedId?: string,
) => {
  const rejected = await tx
    .update(attendanceRequest)
    .set({
      status: 'rejected',
      reviewedBy: actor.userId,
      reviewedAt: new Date(),
    })
    .where(
      and(
        eq(attendanceRequest.openShiftId, openShiftId),
        eq(attendanceRequest.kind, 'claim'),
        inArray(attendanceRequest.status, pendingShiftChangeStatuses),
        approvedId ? ne(attendanceRequest.id, approvedId) : undefined,
      ),
    )
    .returning();
  await writeAudits(
    tx,
    actor,
    'request.review',
    rejected.map(({ id }) => ({
      resourceId: id,
      changes: { status: 'rejected' },
    })),
  );
  return rejected;
};

export const closeOpenShift = async (
  tx: Transaction,
  actor: AttendanceActor,
  id: string,
) => {
  const open = await findOpenShift(tx, actor, id);
  await tx
    .update(attendanceOpenShift)
    .set({ status: 'closed' })
    .where(eq(attendanceOpenShift.id, id));
  await writeAudit(tx, actor, 'openShift.close', id, openShiftFields(open));
  await tx
    .update(attendanceRequest)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(attendanceRequest.openShiftId, id),
        eq(attendanceRequest.kind, 'release'),
      ),
    );
  return rejectOtherClaims(tx, actor, id);
};

export const approveShiftChange = async (
  tx: Transaction,
  actor: AttendanceActor,
  shifts: AttendanceShiftsService,
  request: AttendanceRequestRow,
): Promise<{
  openShift?: Awaited<ReturnType<typeof createOpenShifts>>[number];
  rejected?: AttendanceRequestRow[];
  release?: AttendanceRequestRow;
}> => {
  if (request.kind === 'swap') {
    await shifts.reassignShiftsIn(tx, actor, swapMoves(request));
    return {};
  }
  if (request.kind === 'release') {
    const shift = await findChangeableShift(
      tx,
      actor,
      request.shiftId!,
      request,
    );
    await shifts.assertShiftReleasable(tx, shift);
    const [openShift] = await createOpenShifts(tx, actor, [
      {
        shiftId: shift.id,
        teamId: shift.teamId,
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
        dayKind: null,
      },
    ]);
    await tx
      .update(attendanceRequest)
      .set({ openShiftId: openShift.id })
      .where(eq(attendanceRequest.id, request.id));
    return { openShift };
  }
  const open = await findOpenShift(tx, actor, request.openShiftId!);
  const release = await takeOpenShift(
    tx,
    actor,
    shifts,
    open,
    request.employeeId,
  );
  await tx
    .update(attendanceOpenShift)
    .set({ status: 'filled' })
    .where(eq(attendanceOpenShift.id, open.id));
  await writeAudit(tx, actor, 'openShift.fill', open.id, {
    before: { status: 'open' },
    after: { status: 'filled', employeeId: request.employeeId },
  });
  return {
    release,
    rejected: await rejectOtherClaims(tx, actor, open.id, request.id),
  };
};
