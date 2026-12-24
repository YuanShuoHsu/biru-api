export const ATTENDANCE_REQUEST_SUBMITTED_EVENT =
  'attendance.request.submitted';

export const ATTENDANCE_REQUEST_REVIEWED_EVENT = 'attendance.request.reviewed';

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

export interface AttendanceShiftsPublishedEvent {
  organizationId: string;
  publisherUserId: string;
  shifts: { employeeId: string; startsAt: Date }[];
}
