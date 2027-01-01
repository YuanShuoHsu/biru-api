import { and, eq, inArray, isNotNull } from 'drizzle-orm';

import {
  attendanceLeaveCase,
  attendanceLeaveType,
  attendanceParentalChild,
  attendanceParentalReturn,
  attendanceRequest,
  type StatutoryLeaveKind,
} from '../db/schema/attendance.js';

import type { Transaction } from './attendance-audit.js';
import { badRequestError, conflictError } from './attendance-errors.js';
import { countedRequestStatuses } from './attendance-rules.js';
import {
  CHILD_LEAVE_KINDS,
  type ChildLeaveKind,
  fixedCalendarLeaveDays,
} from './leave-rules.js';
import type { ParentalRecord } from './parental-leave.js';

export async function matchParentalChild(
  tx: Transaction,
  organizationId: string,
  employeeId: string,
  childId: string | undefined,
  eventDate?: Date,
) {
  if (!childId) throw badRequestError('parentalChildRequired');
  const [child] = await tx
    .select()
    .from(attendanceParentalChild)
    .where(
      and(
        eq(attendanceParentalChild.id, childId),
        eq(attendanceParentalChild.organizationId, organizationId),
        eq(attendanceParentalChild.employeeId, employeeId),
      ),
    );
  if (
    !child ||
    (eventDate && child.birthDate.getTime() !== eventDate.getTime())
  )
    throw badRequestError('parentalChildMismatch');
  return child;
}

export async function loadChildLeaves(
  tx: Transaction,
  organizationId: string,
  employeeId: string,
) {
  const cases = await tx
    .select({
      id: attendanceLeaveCase.id,
      childId: attendanceLeaveCase.childId,
      eventDate: attendanceLeaveCase.eventDate,
    })
    .from(attendanceLeaveCase)
    .innerJoin(
      attendanceLeaveType,
      eq(attendanceLeaveType.id, attendanceLeaveCase.leaveTypeId),
    )
    .where(
      and(
        eq(attendanceLeaveCase.organizationId, organizationId),
        eq(attendanceLeaveCase.employeeId, employeeId),
        inArray(attendanceLeaveType.statutoryKind, CHILD_LEAVE_KINDS),
      ),
    );
  const requests = await tx
    .select({
      request: attendanceRequest,
      kind: attendanceLeaveType.statutoryKind,
    })
    .from(attendanceRequest)
    .innerJoin(
      attendanceLeaveType,
      eq(attendanceLeaveType.id, attendanceRequest.leaveTypeId),
    )
    .where(
      and(
        eq(attendanceRequest.organizationId, organizationId),
        eq(attendanceRequest.employeeId, employeeId),
        inArray(attendanceLeaveType.statutoryKind, CHILD_LEAVE_KINDS),
        inArray(attendanceRequest.status, countedRequestStatuses),
      ),
    );
  return {
    cases,
    records: requests.map(({ kind, request }): ParentalRecord => ({
      ...request,
      kind: kind as ChildLeaveKind,
      leaveCaseId: request.leaveCaseId!,
    })),
  };
}

export async function assertCaseNotReturned(
  tx: Transaction,
  kind: StatutoryLeaveKind,
  leaveCaseId: string,
) {
  if (fixedCalendarLeaveDays(kind) === null) return;
  const [returned] = await tx
    .select({ id: attendanceRequest.id })
    .from(attendanceRequest)
    .where(
      and(
        eq(attendanceRequest.leaveCaseId, leaveCaseId),
        isNotNull(attendanceRequest.originalEndsAt),
        inArray(attendanceRequest.status, countedRequestStatuses),
      ),
    )
    .limit(1);
  if (returned) throw conflictError('maternityLeaveEnded');
}

export async function assertNoParentalReturn(
  tx: Transaction,
  requestId: string,
) {
  const [pending] = await tx
    .select({ id: attendanceParentalReturn.id })
    .from(attendanceParentalReturn)
    .where(
      and(
        eq(attendanceParentalReturn.requestId, requestId),
        eq(attendanceParentalReturn.status, 'pending'),
      ),
    );
  if (pending) throw conflictError('parentalReturnPending');
}
