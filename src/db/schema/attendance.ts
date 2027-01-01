import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { organization, team } from './organizations.js';
import { user } from './users.js';

export const ATTENDANCE_DAY_KINDS = [
  'workday',
  'restDay',
  'regularLeave',
  'holiday',
] as const;

export type AttendanceDayKind = (typeof ATTENDANCE_DAY_KINDS)[number];

export const ATTENDANCE_SCHEDULED_DAY_KINDS = [
  'workday',
  'restDay',
  'regularLeave',
] as const;

export type AttendanceScheduledDayKind =
  (typeof ATTENDANCE_SCHEDULED_DAY_KINDS)[number];

export const ATTENDANCE_EMPLOYEE_STATUSES = [
  'unconfigured',
  'upcoming',
  'active',
  'terminated',
] as const;

export type AttendanceEmployeeStatus =
  (typeof ATTENDANCE_EMPLOYEE_STATUSES)[number];

export const ATTENDANCE_WORK_PERMIT_STATUSES = [
  'valid',
  'expiring',
  'invalid',
] as const;

export type AttendanceWorkPermitStatus =
  (typeof ATTENDANCE_WORK_PERMIT_STATUSES)[number];

export const FOOD_HYGIENE_STATUSES = ['valid', 'expiring', 'invalid'] as const;

export type FoodHygieneStatus = (typeof FOOD_HYGIENE_STATUSES)[number];

export interface HygieneTrainingMissedYear {
  from: string;
  to: string;
  minutes: number;
}

export const HYGIENE_TRAINING_CATEGORIES = ['newHire', 'annual'] as const;

export type HygieneTrainingCategory =
  (typeof HYGIENE_TRAINING_CATEGORIES)[number];

export const ATTENDANCE_EMPLOYMENT_TYPES = ['fullTime', 'partTime'] as const;

export type AttendanceEmploymentType =
  (typeof ATTENDANCE_EMPLOYMENT_TYPES)[number];

export const ATTENDANCE_LEGAL_STATUSES = [
  'national',
  'spouse',
  'formerSpouse',
  'permanentResident',
  'foreignStudent',
  'otherForeigner',
] as const;

export type AttendanceLegalStatus = (typeof ATTENDANCE_LEGAL_STATUSES)[number];

export const ATTENDANCE_TERMINATION_REASONS = [
  'resignation',
  'dismissalForCause',
  'layoff',
  'forceMajeure',
  'employerBreach',
  'reorganization',
  'fixedTermExpiry',
  'mutualAgreement',
  'retirement',
  'death',
] as const;

export type AttendanceTerminationReason =
  (typeof ATTENDANCE_TERMINATION_REASONS)[number];

export const ATTENDANCE_EVENT_ACTIONS = [
  'clockIn',
  'breakStart',
  'breakEnd',
  'clockOut',
] as const;

export type AttendanceEventAction = (typeof ATTENDANCE_EVENT_ACTIONS)[number];

export interface DatePeriod {
  from: string;
  to: string;
}

export interface ShiftBreak {
  startsAt: string;
  endsAt: string;
}

export const STATUTORY_LEAVE_KINDS = [
  'custom',
  'annual',
  'personal',
  'familyCare',
  'sick',
  'hospitalSick',
  'pregnancyRest',
  'parental',
  'childcare',
  'menstrual',
  'marriage',
  'funeral8',
  'funeral6',
  'funeral3',
  'prenatal',
  'paternity',
  'maternity',
  'miscarriage28',
  'miscarriage7',
  'miscarriage5',
  'official',
  'occupationalInjury',
  'jobSearch',
] as const;

export type StatutoryLeaveKind = (typeof STATUTORY_LEAVE_KINDS)[number];

export const attendanceAction = pgEnum(
  'attendance_action',
  ATTENDANCE_EVENT_ACTIONS,
);
// 換班、讓出班次、認領空班：只改由誰上班，不影響工時或薪資的計算
export const SHIFT_CHANGE_KINDS = ['swap', 'release', 'claim'] as const;

export type ShiftChangeKind = (typeof SHIFT_CHANGE_KINDS)[number];

export const attendanceRequestKind = pgEnum('attendance_request_kind', [
  'correction',
  'leave',
  'overtime',
  ...SHIFT_CHANGE_KINDS,
]);
export const attendanceRequestStatus = pgEnum('attendance_request_status', [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'cancellationPending',
  'cancelled',
  'counterpartPending',
]);

export const OVERTIME_REVOCATION_STATUSES = [
  'pending',
  'approved',
  'rejected',
] as const;

export type OvertimeRevocationStatus =
  (typeof OVERTIME_REVOCATION_STATUSES)[number];

export const attendanceEmployee = pgTable(
  'attendance_employee',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    jobTitle: text('job_title'),
    birthDate: text('birth_date'),
    taiwanStaySince: text('taiwan_stay_since'),
    legalStatus: text('legal_status')
      .$type<AttendanceLegalStatus>()
      .notNull()
      .default('national'),
    studentVacations: jsonb('student_vacations')
      .notNull()
      .$type<DatePeriod[]>()
      .default([]),
    workPermits: jsonb('work_permits')
      .notNull()
      .$type<DatePeriod[]>()
      .default([]),
    pregnancyPeriods: jsonb('pregnancy_periods')
      .notNull()
      .$type<DatePeriod[]>()
      .default([]),
    nursingPeriods: jsonb('nursing_periods')
      .notNull()
      .$type<DatePeriod[]>()
      .default([]),
    childcareReductionPeriods: jsonb('childcare_reduction_periods')
      .notNull()
      .$type<DatePeriod[]>()
      .default([]),
    indigenousHolidays: jsonb('indigenous_holidays')
      .notNull()
      .$type<string[]>()
      .default([]),
    regularLeaveWeekday: integer('regular_leave_weekday'),
    restDayWeekday: integer('rest_day_weekday'),
    hiredAt: timestamp('hired_at', { withTimezone: true }).notNull(),
    terminatedAt: timestamp('terminated_at', { withTimezone: true }),
    terminationReason:
      text('termination_reason').$type<AttendanceTerminationReason>(),
    terminationNoticedAt: timestamp('termination_noticed_at', {
      withTimezone: true,
    }),
    // 同意以電子方式簽署就食名單的時間；員工可隨時撤回
    // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=J0080037&flno=5
    mealSignatureAgreedAt: timestamp('meal_signature_agreed_at', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_employee_org_user_uidx').on(
      t.organizationId,
      t.userId,
    ),
    check(
      'attendance_employee_rest_weekdays',
      sql`(${t.regularLeaveWeekday} IS NULL) = (${t.restDayWeekday} IS NULL) AND (${t.regularLeaveWeekday} IS NULL OR ${t.regularLeaveWeekday} BETWEEN 0 AND 6 AND ${t.restDayWeekday} BETWEEN 0 AND 6 AND ${t.regularLeaveWeekday} <> ${t.restDayWeekday})`,
    ),
    check(
      'attendance_employee_termination',
      sql`(${t.terminationReason} IS NULL OR ${t.terminatedAt} IS NOT NULL) AND (${t.terminationNoticedAt} IS NULL OR ${t.terminatedAt} IS NOT NULL AND ${t.terminationNoticedAt} <= ${t.terminatedAt})`,
    ),
  ],
).enableRLS();

export const statutoryHoliday = pgTable('statutory_holiday', {
  date: text('date').primaryKey(),
  name: text('name').notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
}).enableRLS();

export const attendanceSettings = pgTable(
  'attendance_settings',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    radiusMeters: integer('radius_meters').notNull(),
    allowedIps: text('allowed_ips').array().notNull(),
    graceMinutes: integer('grace_minutes').notNull().default(0),
    laborInsuranceUnitCode: text('labor_insurance_unit_code'),
    occupationalIndustryCode: text('occupational_industry_code'),
    occupationalExperienceRateMicros: integer(
      'occupational_experience_rate_micros',
    ),
    overtimeExtensionPeriods: text('overtime_extension_periods')
      .array()
      .notNull()
      .default(sql`'{}'`),
    voluntaryLaborInsuranceFrom: text('voluntary_labor_insurance_from'),
    overtimeAgreedFrom: text('overtime_agreed_from'),
    payday: integer('payday'),
    paydayNextMonth: boolean('payday_next_month').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('attendance_radius_positive', sql`${t.radiusMeters} > 0`),
    check(
      'attendance_settings_payday',
      sql`${t.payday} IS NULL OR ${t.payday} BETWEEN 1 AND 31`,
    ),
  ],
).enableRLS();

// 同一雇主的兩間門市之間必要的交通時間，兩間共用一列
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=19
export const attendanceStoreTravel = pgTable(
  'attendance_store_travel',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    otherOrganizationId: text('other_organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    minutes: integer('minutes').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'attendance_store_travel_pk',
      columns: [t.organizationId, t.otherOrganizationId],
    }),
    index('attendance_store_travel_other_idx').on(t.otherOrganizationId),
    check(
      'attendance_store_travel_order',
      sql`${t.organizationId} COLLATE "C" < ${t.otherOrganizationId} COLLATE "C"`,
    ),
    check(
      'attendance_store_travel_minutes',
      sql`${t.minutes} BETWEEN 0 AND 240`,
    ),
  ],
).enableRLS();

export const attendanceShiftType = pgTable(
  'attendance_shift_type',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_shift_type_name_uidx').on(t.organizationId, t.name),
    check(
      'attendance_shift_type_times',
      sql`${t.startTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.endTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.startTime} <> ${t.endTime}`,
    ),
  ],
).enableRLS();

export const attendanceShift = pgTable(
  'attendance_shift',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    teamId: text('team_id').references(() => team.id, { onDelete: 'set null' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    paidBreak: boolean('paid_break').notNull().default(false),
    breaks: jsonb('breaks').notNull().$type<ShiftBreak[]>().default([]),
    dayKind: text('day_kind')
      .$type<AttendanceDayKind>()
      .notNull()
      .default('workday'),
    status: text('status')
      .$type<'scheduled' | 'cancelled'>()
      .notNull()
      .default('scheduled'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    missingClockOutRemindedAt: timestamp('missing_clock_out_reminded_at', {
      withTimezone: true,
    }),
  },
  (t) => [
    index('attendance_shift_org_start_idx').on(t.organizationId, t.startsAt),
    index('attendance_shift_employee_start_idx').on(t.employeeId, t.startsAt),
    index('attendance_shift_ends_at_idx').on(t.endsAt),
    check('attendance_shift_interval', sql`${t.endsAt} > ${t.startsAt}`),
  ],
).enableRLS();

// employee_id 為 null 表示這個時段還缺人（#735 自動排班補不滿時寫入）
export const attendanceShiftDraft = pgTable(
  'attendance_shift_draft',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id').references(() => attendanceEmployee.id, {
      onDelete: 'cascade',
    }),
    teamId: text('team_id').references(() => team.id, { onDelete: 'set null' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    dayKind: text('day_kind').$type<AttendanceScheduledDayKind>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('attendance_shift_draft_org_start_idx').on(
      t.organizationId,
      t.startsAt,
    ),
    index('attendance_shift_draft_employee_idx').on(t.employeeId),
    check('attendance_shift_draft_interval', sql`${t.endsAt} > ${t.startsAt}`),
  ],
).enableRLS();

export const OPEN_SHIFT_STATUSES = ['open', 'filled', 'closed'] as const;

export type OpenShiftStatus = (typeof OPEN_SHIFT_STATUSES)[number];

// 可認領的空班。shift_id 為 null 是發布時缺人的時段；有值是員工讓出的班，
// 有人認領並核准前，那個班仍由原本的員工負責（#735）
export const attendanceOpenShift = pgTable(
  'attendance_open_shift',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    shiftId: text('shift_id').references(() => attendanceShift.id),
    teamId: text('team_id').references(() => team.id, { onDelete: 'set null' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    dayKind: text('day_kind').$type<AttendanceScheduledDayKind>(),
    status: text('status').$type<OpenShiftStatus>().notNull().default('open'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('attendance_open_shift_org_start_idx').on(
      t.organizationId,
      t.startsAt,
    ),
    uniqueIndex('attendance_open_shift_shift_uidx')
      .on(t.shiftId)
      .where(sql`${t.status} = 'open'`),
    check('attendance_open_shift_interval', sql`${t.endsAt} > ${t.startsAt}`),
    check(
      'attendance_open_shift_status',
      sql`${t.status} IN ('open', 'filled', 'closed')`,
    ),
  ],
).enableRLS();

export const attendanceEvent = pgTable(
  'attendance_event',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    shiftId: text('shift_id')
      .notNull()
      .references(() => attendanceShift.id),
    action: attendanceAction('action').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    accuracy: doublePrecision('accuracy').notNull(),
    sourceIp: text('source_ip').notNull(),
    paidBreak: boolean('paid_break').notNull().default(false),
    idempotencyKey: text('idempotency_key').notNull(),
  },
  (t) => [
    uniqueIndex('attendance_event_retry_uidx').on(
      t.organizationId,
      t.employeeId,
      t.idempotencyKey,
    ),
    index('attendance_event_shift_idx').on(t.shiftId, t.occurredAt),
    index('attendance_event_employee_idx').on(t.employeeId, t.occurredAt),
  ],
).enableRLS();

export interface CorrectedEvent {
  action: AttendanceEventAction;
  occurredAt: string;
  paidBreak?: boolean;
}

export interface EmergencyWork {
  cause: 'disaster' | 'incident' | 'unexpected';
  reportedAt: string;
  makeupStartsAt: string;
  makeupEndsAt: string;
}

export const attendanceRequest = pgTable(
  'attendance_request',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    shiftId: text('shift_id').references(() => attendanceShift.id),
    kind: attendanceRequestKind('kind').notNull(),
    status: attendanceRequestStatus('status').notNull().default('pending'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    reason: text('reason').notNull(),
    leaveMinutes: integer('leave_minutes'),
    paidPercent: integer('paid_percent'),
    leaveTypeId: text('leave_type_id').references(() => attendanceLeaveType.id),
    originalEndsAt: timestamp('original_ends_at', { withTimezone: true }),
    leaveCaseId: text('leave_case_id').references(() => attendanceLeaveCase.id),
    correctedEvents: jsonb('corrected_events').$type<CorrectedEvent[]>(),
    reviewedBy: text('reviewed_by'),
    reviewReason: text('review_reason'),
    emergency: jsonb('emergency').$type<EmergencyWork>(),
    revocationStatus:
      text('revocation_status').$type<OvertimeRevocationStatus>(),
    revocationReason: text('revocation_reason'),
    revocationRequestedBy: text('revocation_requested_by'),
    counterpartEmployeeId: text('counterpart_employee_id').references(
      () => attendanceEmployee.id,
    ),
    counterpartShiftId: text('counterpart_shift_id').references(
      () => attendanceShift.id,
    ),
    counterpartStartsAt: timestamp('counterpart_starts_at', {
      withTimezone: true,
    }),
    counterpartEndsAt: timestamp('counterpart_ends_at', { withTimezone: true }),
    counterpartAgreedAt: timestamp('counterpart_agreed_at', {
      withTimezone: true,
    }),
    openShiftId: text('open_shift_id').references(() => attendanceOpenShift.id),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('attendance_request_org_idx').on(t.organizationId, t.createdAt),
    index('attendance_request_employee_start_idx').on(t.employeeId, t.startsAt),
    index('attendance_request_shift_idx').on(t.shiftId, t.reviewedAt),
    index('attendance_request_leave_case_idx').on(t.leaveCaseId),
    index('attendance_request_counterpart_idx').on(t.counterpartEmployeeId),
    index('attendance_request_counterpart_shift_idx').on(t.counterpartShiftId),
    index('attendance_request_open_shift_idx').on(t.openShiftId),
    check('attendance_request_interval', sql`${t.endsAt} > ${t.startsAt}`),
    check(
      'attendance_request_revocation',
      sql`${t.revocationStatus} IS NULL AND ${t.revocationReason} IS NULL AND ${t.revocationRequestedBy} IS NULL OR ${t.kind} = 'overtime' AND ${t.revocationStatus} IS NOT NULL AND ${t.revocationStatus} IN ('pending', 'approved', 'rejected') AND ${t.revocationReason} IS NOT NULL AND ${t.revocationRequestedBy} IS NOT NULL`,
    ),
    check(
      'attendance_request_counterpart',
      sql`num_nonnulls(${t.counterpartEmployeeId}, ${t.counterpartShiftId}, ${t.counterpartStartsAt}, ${t.counterpartEndsAt}) IN (0, 4)`,
    ),
  ],
).enableRLS();

export const attendanceAudit = pgTable(
  'attendance_audit',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // 刻意不設外鍵：記錄的是當時的操作者，帳號刪除後保留原 id，帳號還原時自動接回
    actorId: text('actor_id'),
    action: text('action').notNull(),
    resourceId: text('resource_id').notNull(),
    changes: jsonb('changes').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('attendance_audit_org_idx').on(t.organizationId, t.createdAt),
    index('attendance_audit_org_resource_idx').on(
      t.organizationId,
      t.resourceId,
      t.createdAt,
    ),
    index('attendance_audit_created_idx').on(t.createdAt),
    index('attendance_audit_actor_idx').on(t.actorId),
  ],
).enableRLS();

export const attendanceLeaveType = pgTable(
  'attendance_leave_type',
  {
    id: text('id').primaryKey(),
    statutoryKind: text('statutory_kind')
      .$type<StatutoryLeaveKind>()
      .notNull()
      .default('custom'),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    paidPercent: integer('paid_percent'),
    requiresBalance: boolean('requires_balance'),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_leave_type_statutory_uidx')
      .on(t.organizationId, t.statutoryKind)
      .where(sql`${t.statutoryKind} <> 'custom'`),
    check(
      'attendance_leave_type_custom_rules',
      sql`(${t.statutoryKind} = 'custom') = (${t.paidPercent} IS NOT NULL AND ${t.requiresBalance} IS NOT NULL)`,
    ),
  ],
).enableRLS();

export const attendanceLeaveBalance = pgTable(
  'attendance_leave_balance',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    leaveTypeId: text('leave_type_id')
      .notNull()
      .references(() => attendanceLeaveType.id),
    year: integer('year').notNull(),
    grantedMinutes: integer('granted_minutes').notNull(),
    usedMinutes: integer('used_minutes').notNull().default(0),
  },
  (t) => [
    uniqueIndex('attendance_leave_balance_uidx').on(
      t.employeeId,
      t.leaveTypeId,
      t.year,
    ),
    check(
      'attendance_leave_balance_nonnegative',
      sql`${t.usedMinutes} >= 0 AND ${t.grantedMinutes} >= ${t.usedMinutes}`,
    ),
  ],
).enableRLS();

export const attendanceAnnualLeaveDeferral = pgTable(
  'attendance_annual_leave_deferral',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    reason: text('reason').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_annual_leave_deferral_period_uidx').on(
      t.employeeId,
      t.periodStart,
    ),
  ],
).enableRLS();

export const attendanceAnnualLeaveNotice = pgTable(
  'attendance_annual_leave_notice',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    grantedMinutes: integer('granted_minutes').notNull(),
    notifiedAt: timestamp('notified_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_annual_leave_notice_period_uidx').on(
      t.employeeId,
      t.periodStart,
    ),
  ],
).enableRLS();

export const attendanceHolidaySubstitute = pgTable(
  'attendance_holiday_substitute',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    holidayDate: text('holiday_date').notNull(),
    shiftId: text('shift_id')
      .notNull()
      .references(() => attendanceShift.id),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_holiday_substitute_shift_uidx').on(t.shiftId),
    uniqueIndex('attendance_holiday_substitute_holiday_uidx').on(
      t.employeeId,
      t.holidayDate,
    ),
  ],
).enableRLS();

export const attendanceLeaveCase = pgTable(
  'attendance_leave_case',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    leaveTypeId: text('leave_type_id')
      .notNull()
      .references(() => attendanceLeaveType.id),
    reference: text('reference'),
    childId: text('child_id').references(() => attendanceParentalChild.id),
    dailyPayCents: text('daily_pay_cents'),
    eventDate: timestamp('event_date', { withTimezone: true }).notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    grantedMinutes: integer('granted_minutes').notNull(),
    paidPercent: integer('paid_percent').notNull(),
    reason: text('reason').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_leave_case_reference_uidx').on(
      t.employeeId,
      t.leaveTypeId,
      t.reference,
    ),
    index('attendance_leave_case_employee_idx').on(
      t.organizationId,
      t.employeeId,
    ),
    check('attendance_leave_case_interval', sql`${t.endsAt} > ${t.startsAt}`),
    check(
      'attendance_leave_case_amount',
      sql`${t.grantedMinutes} > 0 AND ${t.paidPercent} BETWEEN 0 AND 100`,
    ),
  ],
).enableRLS();

export const attendanceParentalChild = pgTable(
  'attendance_parental_child',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    reference: text('reference').notNull(),
    label: text('label').notNull(),
    birthDate: timestamp('birth_date', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_parental_child_reference_uidx').on(
      t.organizationId,
      t.employeeId,
      t.reference,
    ),
  ],
).enableRLS();

export const attendanceParentalReturn = pgTable(
  'attendance_parental_return',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id),
    requestId: text('request_id')
      .notNull()
      .references(() => attendanceRequest.id),
    originalStartsAt: timestamp('original_starts_at', {
      withTimezone: true,
    }).notNull(),
    originalEndsAt: timestamp('original_ends_at', {
      withTimezone: true,
    }).notNull(),
    returnsAt: timestamp('returns_at', { withTimezone: true }).notNull(),
    status: text('status')
      .$type<'pending' | 'approved' | 'rejected' | 'withdrawn'>()
      .notNull()
      .default('pending'),
    reason: text('reason').notNull(),
    reviewedBy: text('reviewed_by'),
    reviewReason: text('review_reason'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('attendance_parental_return_org_idx').on(
      t.organizationId,
      t.createdAt,
    ),
    uniqueIndex('attendance_parental_return_pending_uidx')
      .on(t.requestId)
      .where(sql`${t.status} = 'pending'`),
    check(
      'attendance_parental_return_interval',
      sql`${t.originalStartsAt} < ${t.returnsAt} AND ${t.returnsAt} < ${t.originalEndsAt}`,
    ),
    check(
      'attendance_parental_return_status',
      sql`${t.status} IN ('pending', 'approved', 'rejected', 'withdrawn')`,
    ),
  ],
).enableRLS();

export const attendanceAvailability = pgTable(
  'attendance_availability',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id, { onDelete: 'cascade' }),
    weekday: integer('weekday').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('attendance_availability_employee_idx').on(t.employeeId, t.weekday),
    index('attendance_availability_org_idx').on(t.organizationId),
    check(
      'attendance_availability_slot',
      sql`${t.weekday} BETWEEN 0 AND 6 AND ${t.startTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.endTime} ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' AND ${t.endTime} > ${t.startTime}`,
    ),
  ],
).enableRLS();

export const attendanceAvailabilityException = pgTable(
  'attendance_availability_exception',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    startTime: text('start_time'),
    endTime: text('end_time'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('attendance_availability_exception_employee_idx').on(
      t.employeeId,
      t.date,
    ),
    index('attendance_availability_exception_org_idx').on(t.organizationId),
    check(
      'attendance_availability_exception_slot',
      sql`${t.date} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND (${t.startTime} IS NULL AND ${t.endTime} IS NULL OR ${t.startTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.endTime} ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' AND ${t.endTime} > ${t.startTime})`,
    ),
  ],
).enableRLS();

// 健康檢查是特種個資（個資法 §6）：只記醫療機構檢查合格的日期，不記項目、結果與報告
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=I0050021&flno=6
export const attendanceHealthCheck = pgTable(
  'attendance_health_check',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id, { onDelete: 'restrict' }),
    checkedOn: text('checked_on').notNull(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_health_check_employee_uidx')
      .on(t.employeeId, t.checkedOn)
      .where(sql`${t.voidedAt} IS NULL`),
    index('attendance_health_check_org_idx').on(t.organizationId),
    check(
      'attendance_health_check_date',
      sql`${t.checkedOn} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
    ),
  ],
).enableRLS();

export const attendanceHygieneTraining = pgTable(
  'attendance_hygiene_training',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id, { onDelete: 'restrict' }),
    trainedOn: text('trained_on').notNull(),
    minutes: integer('minutes').notNull(),
    category: text('category').$type<HygieneTrainingCategory>().notNull(),
    course: text('course').notNull(),
    provider: text('provider').notNull(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('attendance_hygiene_training_employee_idx').on(
      t.employeeId,
      t.trainedOn,
    ),
    index('attendance_hygiene_training_org_idx').on(t.organizationId),
    check(
      'attendance_hygiene_training_date',
      sql`${t.trainedOn} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
    ),
    check(
      'attendance_hygiene_training_minutes',
      sql`${t.minutes} > 0 AND ${t.minutes} % 30 = 0`,
    ),
    check(
      'attendance_hygiene_training_category',
      sql`${t.category} IN ('newHire', 'annual')`,
    ),
  ],
).enableRLS();
