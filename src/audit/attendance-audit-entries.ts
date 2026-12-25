import { isDeepStrictEqual } from 'node:util';

import { sql, type SQL } from 'drizzle-orm';

import {
  ATTENDANCE_AUDIT_ACTIONS,
  type AttendanceAuditResource,
} from '../attendance/attendance-audit.js';
import { isAuthorized } from '../auth/permissions.js';

import type {
  AuditLogAction,
  AuditLogChanges,
} from './dto/audit-log-response.dto.js';

// 出勤與薪資紀錄另需該資料的讀取權限；null 表示有異動紀錄權限即可（假別任何成員都看得到）
const READ_PERMISSIONS: Record<
  AttendanceAuditResource,
  Record<string, string[]> | null
> = {
  attendanceAvailability: { shift: ['read'] },
  attendanceRequest: { attendanceRequest: ['read'] },
  attendanceSetting: { attendanceSetting: ['read'] },
  earningType: { payrollTerm: ['read'] },
  employee: { employee: ['read'] },
  healthCheck: { employee: ['read'] },
  holidaySubstitute: { shift: ['read'] },
  hygieneTraining: { employee: ['read'] },
  leaveBalance: { leaveBalance: ['read'] },
  leaveCase: { leaveCase: ['read'] },
  leaveDeferral: { leaveBalance: ['read'] },
  leaveType: null,
  openShift: { shift: ['read'] },
  parentalChild: { parentalChild: ['read'] },
  parentalReturn: { parentalReturn: ['read'] },
  payrollTerm: { payrollTerm: ['read'] },
  payslip: { payslip: ['read'] },
  shift: { shift: ['read'] },
  shiftDraft: { shift: ['read'] },
  shiftType: { shift: ['read'] },
  taxIdentity: { payrollTerm: ['read'] },
  withholdingCertificate: { payrollTerm: ['read'], payslip: ['read'] },
  withholdingUnit: { payrollTerm: ['read'] },
};

const EMPLOYEE_TABLES: Partial<Record<AttendanceAuditResource, string>> = {
  attendanceRequest: 'attendance_request',
  healthCheck: 'attendance_health_check',
  holidaySubstitute: 'attendance_holiday_substitute',
  hygieneTraining: 'attendance_hygiene_training',
  leaveBalance: 'attendance_leave_balance',
  leaveCase: 'attendance_leave_case',
  leaveDeferral: 'attendance_annual_leave_deferral',
  parentalChild: 'attendance_parental_child',
  parentalReturn: 'attendance_parental_return',
  payrollTerm: 'payroll_terms',
  payslip: 'payroll_statement',
  shift: 'attendance_shift',
  shiftDraft: 'attendance_shift_draft',
};

const EMPLOYEE_RESOURCES: AttendanceAuditResource[] = [
  'attendanceAvailability',
  'employee',
  'taxIdentity',
  'withholdingCertificate',
];

const NAMED_RESOURCES: Partial<Record<AttendanceAuditResource, SQL>> = {
  earningType: sql`SELECT id, name FROM payroll_earning_type`,
  leaveType: sql`SELECT id, name FROM attendance_leave_type`,
  shiftType: sql`SELECT id, name FROM attendance_shift_type`,
  withholdingUnit: sql`SELECT organization_id AS id, name FROM payroll_withholding_unit`,
};

const HIDDEN_FIELDS = new Set([
  'idempotencyKey',
  'organizationId',
  'requestId',
  'shiftId',
  'updatedAt',
]);

export const LABELED_FIELDS = {
  childId: sql`SELECT id, reference AS label FROM attendance_parental_child`,
  employeeId: sql`SELECT e.id, u.name AS label FROM attendance_employee e JOIN "user" u ON u.id = e.user_id`,
  leaveTypeId: sql`SELECT id, name AS label FROM attendance_leave_type`,
  teamId: sql`SELECT id, name AS label FROM team`,
  userId: sql`SELECT id, name AS label FROM "user"`,
} satisfies Record<string, SQL>;

export type LabeledField = keyof typeof LABELED_FIELDS;

export const isLabeledField = (field: string): field is LabeledField =>
  field in LABELED_FIELDS;

export const readableAttendanceActions = (role?: string) =>
  Object.entries(ATTENDANCE_AUDIT_ACTIONS).filter(([, { resource }]) => {
    const permission = READ_PERMISSIONS[resource];
    return !role || !permission || isAuthorized(role, permission);
  });

export const attendanceEmployeeId = (resource: SQL, resourceId: SQL) => sql`
  CASE
    WHEN ${resource} IN (${sql.join(
      EMPLOYEE_RESOURCES.map((value) => sql`${value}`),
      sql`, `,
    )}) THEN ${resourceId}
    ${sql.join(
      Object.entries(EMPLOYEE_TABLES).map(
        ([value, table]) =>
          sql`WHEN ${resource} = ${value} THEN (SELECT employee_id FROM ${sql.identifier(table)} WHERE id = ${resourceId})`,
      ),
      sql` `,
    )}
  END`;

export const attendanceResourceName = (resource: SQL, resourceId: SQL) => sql`
  CASE
    ${sql.join(
      Object.entries(NAMED_RESOURCES).map(
        ([value, source]) =>
          sql`WHEN ${resource} = ${value} THEN (SELECT source.name FROM (${source}) source WHERE source.id = ${resourceId})`,
      ),
      sql` `,
    )}
  END`;

const isChangeSql = (value: SQL) =>
  sql`CASE WHEN jsonb_typeof(${value}) = 'object' THEN ${value} ?& ARRAY['before', 'after'] AND ${value} - 'before' - 'after' = '{}'::jsonb ELSE false END`;

const latestSql = (before: SQL, after: SQL) =>
  sql`COALESCE(NULLIF(${after}, 'null'::jsonb), ${before})`;

export const attendanceChangeName = (changes: SQL) => {
  const before = sql`(${changes} -> 'before')`;
  const after = sql`(${changes} -> 'after')`;
  const name = sql`(${changes} -> 'name')`;
  return sql`(
    SELECT source.name #>> '{}' FROM (SELECT CASE
      WHEN ${isChangeSql(changes)} AND jsonb_typeof(${before}) = 'object' AND jsonb_typeof(${after}) = 'object' THEN
        CASE WHEN ${before} -> 'name' IS DISTINCT FROM ${after} -> 'name' THEN ${latestSql(sql`${before} -> 'name'`, sql`${after} -> 'name'`)} END
      WHEN ${isChangeSql(name)} THEN ${latestSql(sql`${name} -> 'before'`, sql`${name} -> 'after'`)}
      ELSE ${name}
    END AS name) source
    WHERE jsonb_typeof(source.name) = 'string'
  )`;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isChange = (
  value: unknown,
): value is { before: unknown; after: unknown } =>
  isRecord(value) &&
  Object.keys(value).length === 2 &&
  'before' in value &&
  'after' in value;

export const toAuditLogChanges = (
  action: AuditLogAction,
  payload: Record<string, unknown>,
): AuditLogChanges => {
  if (
    isChange(payload) &&
    isRecord(payload.before) &&
    isRecord(payload.after)
  ) {
    const { before, after } = payload;
    return Object.fromEntries(
      [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter(
          (field) =>
            !HIDDEN_FIELDS.has(field) &&
            !isDeepStrictEqual(before[field], after[field]),
        )
        .map((field) => [
          field,
          { before: before[field] ?? null, after: after[field] ?? null },
        ]),
    );
  }

  return Object.fromEntries(
    Object.entries(payload)
      .filter(([field]) => !HIDDEN_FIELDS.has(field))
      .map(([field, value]) => [
        field,
        isChange(value)
          ? value
          : action === 'delete'
            ? { before: value }
            : { after: value },
      ]),
  );
};
