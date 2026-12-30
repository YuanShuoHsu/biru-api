import type { ShiftChangeKind } from '../db/schema/attendance.js';

export const ATTENDANCE_REQUEST_SUBMITTED_EVENT =
  'attendance.request.submitted';

export const ATTENDANCE_REQUEST_REVIEWED_EVENT = 'attendance.request.reviewed';

export const OVERTIME_REVOCATION_REQUESTED_EVENT =
  'attendance.overtimeRevocation.requested';

export const OVERTIME_REVOCATION_REVIEWED_EVENT =
  'attendance.overtimeRevocation.reviewed';

export const ATTENDANCE_SHIFTS_PUBLISHED_EVENT = 'attendance.shifts.published';

export const ATTENDANCE_SHIFTS_CANCELLED_EVENT = 'attendance.shifts.cancelled';

export const ATTENDANCE_SHIFT_RESCHEDULED_EVENT =
  'attendance.shift.rescheduled';

export const SHIFT_SWAP_REQUESTED_EVENT = 'attendance.shiftSwap.requested';

export const SHIFT_RELEASE_FILLED_EVENT = 'attendance.shiftRelease.filled';

export const OPEN_SHIFTS_ADDED_EVENT = 'attendance.openShifts.added';

export const AVAILABILITY_REQUESTED_EVENT = 'attendance.availability.requested';

export type AttendanceNotificationKind =
  | ShiftChangeKind
  | 'leave'
  | 'correction'
  | 'overtime'
  | 'cancellation'
  | 'overtimeCancellation'
  | 'extraWork'
  | 'parentalReturn';

interface AttendanceNotificationSubject {
  organizationId: string;
  employeeId: string;
  kind: AttendanceNotificationKind;
  startsAt: Date;
  endsAt: Date;
}

export interface AttendanceRequestSubmittedEvent extends AttendanceNotificationSubject {
  kind: Exclude<AttendanceNotificationKind, 'extraWork'>;
}

export interface AttendanceRequestReviewedEvent extends AttendanceNotificationSubject {
  reviewerUserId: string;
  status: 'approved' | 'rejected';
  reason: string;
}

interface OvertimeRevocationSubject extends Omit<
  AttendanceNotificationSubject,
  'kind'
> {
  requesterUserId: string;
}

export interface OvertimeRevocationRequestedEvent extends OvertimeRevocationSubject {
  reason: string;
}

export interface OvertimeRevocationReviewedEvent extends OvertimeRevocationSubject {
  status: 'approved' | 'rejected';
}

export interface ShiftSwapRequestedEvent extends Omit<
  AttendanceNotificationSubject,
  'kind'
> {
  requesterEmployeeId: string;
  offered: { startsAt: Date; endsAt: Date };
  reason: string;
}

export interface ShiftReleaseFilledEvent extends Omit<
  AttendanceNotificationSubject,
  'kind'
> {
  claimantEmployeeId: string;
}

export interface OpenShiftsAddedEvent {
  organizationId: string;
  addedByUserId: string;
  shifts: {
    releasedByEmployeeId?: string;
    startsAt: Date;
    teamId: string | null;
  }[];
}

export interface AvailabilityRequestedEvent {
  organizationId: string;
  employeeIds: string[];
}

export interface AttendanceShiftsPublishedEvent {
  organizationId: string;
  publisherUserId: string;
  shifts: { employeeId: string; startsAt: Date }[];
}

export interface AttendanceShiftsCancelledEvent {
  organizationId: string;
  cancelledByUserId: string;
  shifts: { employeeId: string; startsAt: Date; endsAt: Date }[];
}

export interface AttendanceShiftRescheduledEvent extends Omit<
  AttendanceNotificationSubject,
  'kind'
> {
  rescheduledByUserId: string;
  previous: { startsAt: Date; endsAt: Date };
}
