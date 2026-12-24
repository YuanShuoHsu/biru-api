export const ATTENDANCE_REQUEST_SUBMITTED_EVENT =
  'attendance.request.submitted';

export const ATTENDANCE_REQUEST_REVIEWED_EVENT = 'attendance.request.reviewed';

export const OVERTIME_REVOCATION_REQUESTED_EVENT =
  'attendance.overtimeRevocation.requested';

export const OVERTIME_REVOCATION_REVIEWED_EVENT =
  'attendance.overtimeRevocation.reviewed';

export const ATTENDANCE_SHIFTS_PUBLISHED_EVENT = 'attendance.shifts.published';

export type AttendanceNotificationKind =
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

export interface AttendanceShiftsPublishedEvent {
  organizationId: string;
  publisherUserId: string;
  shifts: { employeeId: string; startsAt: Date }[];
}
