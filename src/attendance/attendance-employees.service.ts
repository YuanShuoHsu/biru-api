import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  gt,
  gte,
  ilike,
  inArray,
  lt,
  ne,
  notInArray,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { isAuthorized } from '../auth/permissions.js';
import {
  DAY_MS,
  platformDateString,
  platformMidnight,
  STORE_UTC_OFFSET,
} from '../common/constants/timezone.js';
import {
  buildFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import {
  ATTENDANCE_LEGAL_STATUSES,
  attendanceEmployee,
  attendanceHolidaySubstitute,
  attendanceLeaveCase,
  attendanceLeaveType,
  attendanceParentalChild,
  attendanceRequest,
  attendanceSettings,
  attendanceStoreTravel,
  attendanceShift,
  SHIFT_CHANGE_KINDS,
  statutoryHoliday,
  type AttendanceEmploymentType,
} from '../db/schema/attendance.js';
import { member } from '../db/schema/organizations.js';
import { payrollStatement } from '../db/schema/payroll.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { currentOccupationalIndustryRates } from '../payroll/payroll-rules.service.js';
import { legalStatusObligations } from '../payroll/taiwan-rules.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  assertPayrollUnlocked,
  auditChanges,
  exportAuditChanges,
  lockOrganization,
  redactAuditFields,
  writeAudit,
  type Transaction,
  type RestoredRecord,
} from './attendance-audit.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './attendance-errors.js';
import {
  ageOn,
  hasOverlappingOvertimeExtensions,
  INDIGENOUS_HOLIDAYS_PER_YEAR,
  intervalWithinPeriods,
  maternalNightWork,
  maternalProtectionPeriods,
  MINIMUM_WORKING_AGE,
  normalizeIpRange,
  NOTICE_TERMINATION_REASONS,
  restDayDesignationConflict,
  scheduledWorkIntervals,
  workPermitRequired,
} from './attendance-rules.js';
import {
  ATTENDANCE_EMPLOYEE_DATE_FILTER_FIELDS,
  ATTENDANCE_EMPLOYEE_ENUM_FILTER_FIELDS,
  ATTENDANCE_EMPLOYEE_STRING_FILTER_FIELDS,
  AttendanceEmployeeExportQueryDto,
  AttendanceEmployeePaginationQueryDto,
} from './dto/attendance-employee-pagination-query.dto.js';
import { SaveAttendanceEmployeeDto } from './dto/save-attendance-employee.dto.js';
import { SaveAttendanceSettingsDto } from './dto/save-attendance-settings.dto.js';
import {
  employmentType,
  employmentTypeSql,
  loadOneEmployeeHours,
  weeklyMinutesAt,
} from './employee-hours.js';
import { findEmployee } from './employee-lookup.js';
import {
  healthCheckExpiresOnSql,
  healthCheckOrderSql,
  healthCheckStatusSql,
  hygieneTrainingMissedYearsSql,
  hygieneTrainingOrderSql,
  hygieneTrainingStatusSql,
} from './food-hygiene-status.js';
import { holidayDatesAmong } from './holiday-substitutes.js';
import { assertNoAnnualLeaveOnDates } from './leave-ledger.js';
import { anniversary, CHILD_LEAVE_KINDS } from './leave-rules.js';
import { shiftStartDate } from './shift-queries.js';
import {
  employeeStatus,
  employeeStatusOrderSql,
  employeeStatusSql,
} from './employee-status.js';
import { selfReviewAllowance } from './review-separation.js';
import {
  workPermitDaysLeftSql,
  workPermitOrderSql,
  workPermitStatusSql,
} from './work-permit-status.js';
import type {
  AttendanceStoreTravelResponseDto,
  SaveAttendanceStoreTravelDto,
} from './dto/attendance-store-travel.dto.js';
import {
  loadSameEmployerSiblings,
  loadStoreTravelMinutes,
  storeTravelMinutes,
} from './sibling-stores.js';

export const ATTENDANCE_EMPLOYEE_EXPORT_MAX_ROWS = 10_000;

const EMPLOYEE_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  jobTitle: 'last',
  hiredAt: 'last',
  terminatedAt: 'last',
  employmentType: 'last',
  legalStatus: 'last',
  workPermitStatus: 'last',
  healthCheckStatus: 'last',
  hygieneTrainingStatus: 'last',
};

const EMPLOYEE_SORT_COLUMNS: Partial<Record<string, SQL>> = {
  status: employeeStatusOrderSql,
  workPermitStatus: workPermitOrderSql,
  healthCheckStatus: healthCheckOrderSql,
  hygieneTrainingStatus: hygieneTrainingOrderSql,
};

// 這兩個欄位對使用者是日期，存成非午夜的時刻會讓同一天的班次前後段套到不同工時
const platformDayStart = (value: string) =>
  new Date(platformMidnight(new Date(value).getTime()));

const currentEmploymentType = async (
  db: DrizzleDB | Transaction,
  employee: { id: string; hiredAt: Date },
) =>
  employmentType(
    weeklyMinutesAt(await loadOneEmployeeHours(db, employee), new Date()),
  );

// 刪除時仍以外鍵為準；這裡只決定是否顯示刪除按鈕
const employeeDeletableSql = sql<boolean>`${attendanceEmployee.id} IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM attendance_shift WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM attendance_request WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM attendance_leave_balance WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM attendance_leave_case WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM attendance_annual_leave_deferral WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM attendance_annual_leave_notice WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM attendance_parental_child WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM attendance_health_check WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM attendance_hygiene_training WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM payroll_terms WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM payroll_earning WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM payroll_tax_identity WHERE employee_id = ${attendanceEmployee.id}
  UNION ALL SELECT 1 FROM payroll_certificate_request WHERE employee_id = ${attendanceEmployee.id}
)`;

// 稽核紀錄保存 60 個月且員工刪除後仍在，這些個資只記有無、不記實際值
const SENSITIVE_AUDIT_FIELDS = new Set([
  'birthDate',
  'indigenousHolidays',
  'nursingPeriods',
  'pregnancyPeriods',
]);

const redactSensitive = (record: Record<string, unknown>) =>
  redactAuditFields(record, SENSITIVE_AUDIT_FIELDS);

const isForeignKeyViolation = (error: unknown): boolean =>
  (error as { code?: string } | null)?.code === '23503' ||
  (error instanceof Error &&
    !!error.cause &&
    isForeignKeyViolation(error.cause));

@Injectable()
export class AttendanceEmployeesService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  async context(actor: AttendanceActor) {
    const employee = await findEmployee(actor, this.db);
    return {
      employee: employee
        ? {
            ...employee,
            ...legalStatusObligations(employee.legalStatus),
            employmentType: await currentEmploymentType(this.db, employee),
            status: employeeStatus(employee),
          }
        : null,
      canManage: isAuthorized(actor.role, {
        attendanceRequest: ['read', 'update'],
        employee: ['create', 'read', 'update'],
        leaveBalance: ['create', 'update', 'read'],
        leaveCase: ['create', 'update', 'read'],
        parentalChild: ['create', 'read'],
        parentalReturn: ['read', 'update'],
        shift: ['create', 'update', 'read'],
      }),
      canManageSettings: isAuthorized(actor.role, {
        attendanceSetting: ['read', 'update'],
        leaveType: ['create', 'update'],
      }),
      canManagePayroll: isAuthorized(actor.role, {
        payrollTerm: ['create', 'update', 'read'],
        payslip: ['create', 'update', 'read'],
      }),
      selfReviewAllowed: await selfReviewAllowance(this.db, actor),
    };
  }

  legalStatusObligations() {
    return ATTENDANCE_LEGAL_STATUSES.map((legalStatus) => ({
      legalStatus,
      ...legalStatusObligations(legalStatus),
    }));
  }

  occupationalIndustries() {
    return currentOccupationalIndustryRates(this.db);
  }

  private listQuery(
    organizationScope: SQL,
    query: AttendanceEmployeePaginationQueryDto,
  ) {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
    } = query;
    const fieldMap: Record<string, Column | SQL> = {
      name: user.name,
      email: user.email,
      jobTitle: attendanceEmployee.jobTitle,
      hiredAt: attendanceEmployee.hiredAt,
      terminatedAt: attendanceEmployee.terminatedAt,
      status: employeeStatusSql,
      employmentType: employmentTypeSql,
      legalStatus: attendanceEmployee.legalStatus,
      workPermitStatus: workPermitStatusSql,
      healthCheckStatus: healthCheckStatusSql,
      hygieneTrainingStatus: hygieneTrainingStatusSql,
    };
    const where = and(
      organizationScope,
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            ATTENDANCE_EMPLOYEE_STRING_FILTER_FIELDS,
            ATTENDANCE_EMPLOYEE_DATE_FILTER_FIELDS,
            ATTENDANCE_EMPLOYEE_ENUM_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: ATTENDANCE_EMPLOYEE_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(user.name, `%${escapeLike(value)}%`),
          ilike(user.email, `%${escapeLike(value)}%`),
          ilike(attendanceEmployee.jobTitle, `%${escapeLike(value)}%`),
          ilike(
            localTimeText(attendanceEmployee.hiredAt),
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(attendanceEmployee.terminatedAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );
    const sortColumn =
      EMPLOYEE_SORT_COLUMNS[sortBy ?? ''] ??
      fieldMap[sortBy ?? ''] ??
      user.name;
    return {
      limit,
      offset,
      where,
      order: orderByDirection(
        sortColumn,
        sortDirection,
        EMPLOYEE_SORT_NULLS[sortBy ?? ''],
      ),
    };
  }

  async employees(
    actor: AttendanceActor,
    query: AttendanceEmployeePaginationQueryDto,
  ) {
    const { limit, offset, where, order } = this.listQuery(
      eq(attendanceEmployee.organizationId, actor.organizationId),
      query,
    );
    const [data, [{ total }]] = await Promise.all([
      this.db
        .select({
          id: attendanceEmployee.id,
          name: user.name,
          email: user.email,
          employmentType: sql<AttendanceEmploymentType>`${employmentTypeSql}`,
          legalStatus: attendanceEmployee.legalStatus,
          regularLeaveWeekday: attendanceEmployee.regularLeaveWeekday,
          hiredAt: attendanceEmployee.hiredAt,
          terminatedAt: attendanceEmployee.terminatedAt,
          status: employeeStatusSql,
          healthCheckStatus: healthCheckStatusSql,
          healthCheckExpiresOn: healthCheckExpiresOnSql,
          hygieneTrainingStatus: hygieneTrainingStatusSql,
        })
        .from(attendanceEmployee)
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(where)
        .orderBy(order, asc(attendanceEmployee.id))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(attendanceEmployee)
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(where),
    ]);
    return {
      data: data.map(({ legalStatus, ...row }) => {
        const { employmentInsuranceEligible, pensionApplicable } =
          legalStatusObligations(legalStatus);
        return { ...row, employmentInsuranceEligible, pensionApplicable };
      }),
      total,
    };
  }

  async exportMembers(
    actor: AttendanceActor,
    query: AttendanceEmployeeExportQueryDto,
  ) {
    const { where, order } = this.listQuery(
      eq(member.organizationId, actor.organizationId),
      query,
    );
    const rows = await this.db
      .select({
        id: member.id,
        name: user.name,
        email: user.email,
        jobTitle: attendanceEmployee.jobTitle,
        hiredAt: attendanceEmployee.hiredAt,
        terminatedAt: attendanceEmployee.terminatedAt,
        employmentType: employmentTypeSql,
        status: employeeStatusSql,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .leftJoin(
        attendanceEmployee,
        and(
          eq(attendanceEmployee.organizationId, member.organizationId),
          eq(attendanceEmployee.userId, member.userId),
        ),
      )
      .where(where)
      .orderBy(order, asc(member.id))
      .limit(ATTENDANCE_EMPLOYEE_EXPORT_MAX_ROWS + 1);
    if (rows.length > ATTENDANCE_EMPLOYEE_EXPORT_MAX_ROWS)
      throw badRequestError('attendanceEmployeeExportTooLarge', {
        max: ATTENDANCE_EMPLOYEE_EXPORT_MAX_ROWS.toLocaleString('en'),
      });

    await this.db.transaction((tx) =>
      writeAudit(
        tx,
        actor,
        'employee.export',
        actor.organizationId,
        exportAuditChanges(
          query,
          ATTENDANCE_EMPLOYEE_STRING_FILTER_FIELDS,
          rows.length,
        ),
      ),
    );

    return rows;
  }

  async members(
    actor: AttendanceActor,
    query: AttendanceEmployeePaginationQueryDto,
  ) {
    const { limit, offset, where, order } = this.listQuery(
      eq(member.organizationId, actor.organizationId),
      query,
    );
    const [data, [{ total }]] = await Promise.all([
      this.db
        .select({
          id: attendanceEmployee.id,
          userId: member.userId,
          name: user.name,
          email: user.email,
          joinedAt: member.createdAt,
          deletable: employeeDeletableSql,
          jobTitle: attendanceEmployee.jobTitle,
          employmentType: employmentTypeSql,
          legalStatus: attendanceEmployee.legalStatus,
          workPermits: attendanceEmployee.workPermits,
          hiredAt: attendanceEmployee.hiredAt,
          terminatedAt: attendanceEmployee.terminatedAt,
          status: employeeStatusSql,
          workPermitStatus: workPermitStatusSql,
          workPermitDaysLeft: workPermitDaysLeftSql,
          healthCheckStatus: healthCheckStatusSql,
          healthCheckExpiresOn: healthCheckExpiresOnSql,
          hygieneTrainingStatus: hygieneTrainingStatusSql,
          hygieneTrainingMissedYears: hygieneTrainingMissedYearsSql,
        })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .leftJoin(
          attendanceEmployee,
          and(
            eq(attendanceEmployee.organizationId, member.organizationId),
            eq(attendanceEmployee.userId, member.userId),
          ),
        )
        .where(where)
        .orderBy(order, asc(member.id))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .leftJoin(
          attendanceEmployee,
          and(
            eq(attendanceEmployee.organizationId, member.organizationId),
            eq(attendanceEmployee.userId, member.userId),
          ),
        )
        .where(where),
    ]);
    return {
      data: data.map(
        ({
          deletable,
          email,
          employmentType,
          healthCheckExpiresOn,
          healthCheckStatus,
          hiredAt,
          hygieneTrainingMissedYears,
          hygieneTrainingStatus,
          id,
          jobTitle,
          joinedAt,
          legalStatus,
          name,
          status,
          terminatedAt,
          userId,
          workPermitDaysLeft,
          workPermitStatus,
          workPermits,
        }) => ({
          deletable,
          email,
          healthCheckExpiresOn,
          healthCheckStatus,
          hygieneTrainingMissedYears,
          hygieneTrainingStatus,
          joinedAt,
          name,
          status,
          userId,
          workPermitDaysLeft,
          workPermitStatus,
          employee:
            id === null ||
            hiredAt === null ||
            employmentType === null ||
            legalStatus === null ||
            workPermits === null
              ? null
              : {
                  id,
                  jobTitle,
                  employmentType,
                  legalStatus,
                  workPermits,
                  ...legalStatusObligations(legalStatus),
                  hiredAt,
                  terminatedAt,
                },
        }),
      ),
      total,
    };
  }

  async employee(actor: AttendanceActor, id: string) {
    const [employee] = await this.db
      .select({
        ...getTableColumns(attendanceEmployee),
        name: user.name,
        email: user.email,
      })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(
        and(
          eq(attendanceEmployee.id, id),
          eq(attendanceEmployee.organizationId, actor.organizationId),
        ),
      );
    if (!employee) throw notFoundError();
    return {
      ...employee,
      ...legalStatusObligations(employee.legalStatus),
      employmentType: await currentEmploymentType(this.db, employee),
      status: employeeStatus(employee),
    };
  }

  async saveEmployee(
    actor: AttendanceActor,
    dto: SaveAttendanceEmployeeDto,
    restored?: RestoredRecord,
  ) {
    return (restored?.tx ?? this.db).transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [membership] = await tx
        .select({ email: user.email, name: user.name })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(
          and(
            eq(member.organizationId, actor.organizationId),
            eq(member.userId, dto.userId),
          ),
        );
      if (!membership) throw badRequestError('memberNotFound');
      const hiredAt = platformDayStart(dto.hiredAt);
      const terminatedAt = dto.terminatedAt
        ? platformDayStart(dto.terminatedAt)
        : null;
      if (terminatedAt && terminatedAt <= hiredAt)
        throw badRequestError('invalidInterval');
      if (
        ageOn(dto.birthDate, platformDateString(hiredAt)) < MINIMUM_WORKING_AGE
      )
        throw badRequestError('belowMinimumWorkingAge');
      if (
        [
          ...dto.studentVacations,
          ...dto.workPermits,
          ...dto.pregnancyPeriods,
          ...dto.nursingPeriods,
          ...dto.childcareReductionPeriods,
        ].some(({ from, to }) => from > to)
      )
        throw badRequestError('invalidInterval');
      if (dto.childcareReductionPeriods.length) {
        const children = await tx
          .select({ birthDate: attendanceParentalChild.birthDate })
          .from(attendanceParentalChild)
          .innerJoin(
            attendanceEmployee,
            eq(attendanceEmployee.id, attendanceParentalChild.employeeId),
          )
          .where(
            and(
              eq(attendanceEmployee.organizationId, actor.organizationId),
              eq(attendanceEmployee.userId, dto.userId),
            ),
          );
        if (
          dto.childcareReductionPeriods.some(
            ({ from, to }) =>
              from < platformDateString(hiredAt) ||
              !children.some(
                ({ birthDate }) =>
                  platformDateString(birthDate) <= from &&
                  to < platformDateString(anniversary(birthDate, 36)),
              ),
          )
        )
          throw badRequestError('childcareReductionInvalid');
      }
      const indigenousHolidays = [...new Set(dto.indigenousHolidays)].sort();
      const statutoryConflict = indigenousHolidays.length
        ? await tx
            .select({ date: statutoryHoliday.date })
            .from(statutoryHoliday)
            .where(inArray(statutoryHoliday.date, indigenousHolidays))
            .limit(1)
        : [];
      if (
        indigenousHolidays.length !== dto.indigenousHolidays.length ||
        statutoryConflict.length ||
        indigenousHolidays.some(
          (date) =>
            date < platformDateString(hiredAt) ||
            (terminatedAt && date >= platformDateString(terminatedAt)) ||
            indigenousHolidays.filter((other) =>
              other.startsWith(date.slice(0, 4)),
            ).length > INDIGENOUS_HOLIDAYS_PER_YEAR,
        )
      )
        throw badRequestError('indigenousHolidayInvalid');
      const restWeekdays = {
        regularLeaveWeekday: dto.regularLeaveWeekday ?? null,
        restDayWeekday: dto.restDayWeekday ?? null,
      };
      if (
        (restWeekdays.regularLeaveWeekday === null) !==
          (restWeekdays.restDayWeekday === null) ||
        (restWeekdays.regularLeaveWeekday !== null &&
          restWeekdays.regularLeaveWeekday === restWeekdays.restDayWeekday)
      )
        throw badRequestError('restDayDesignationConflict');
      if (!!terminatedAt !== !!dto.terminationReason)
        throw badRequestError('terminationReasonRequired');
      const terminationNoticedAt = dto.terminationNoticedAt
        ? platformDayStart(dto.terminationNoticedAt)
        : null;
      if (
        terminationNoticedAt &&
        (!terminatedAt ||
          !NOTICE_TERMINATION_REASONS.includes(dto.terminationReason!) ||
          terminationNoticedAt < hiredAt ||
          terminationNoticedAt > terminatedAt)
      )
        throw badRequestError('invalidInterval');
      const [current] = await tx
        .select()
        .from(attendanceEmployee)
        .where(
          and(
            eq(attendanceEmployee.organizationId, actor.organizationId),
            eq(attendanceEmployee.userId, dto.userId),
          ),
        );
      if (current) {
        const outsideWindow = (startsAt: Column, endsAt: Column) =>
          or(
            lt(startsAt, hiredAt),
            terminatedAt ? sql`${endsAt} > ${terminatedAt}` : undefined,
          );
        const [outsideShift] = await tx
          .select({ id: attendanceShift.id })
          .from(attendanceShift)
          .where(
            and(
              eq(attendanceShift.employeeId, current.id),
              ne(attendanceShift.status, 'cancelled'),
              outsideWindow(attendanceShift.startsAt, attendanceShift.endsAt),
            ),
          )
          .limit(1);
        const [outsideRequest] = await tx
          .select({ id: attendanceRequest.id })
          .from(attendanceRequest)
          .where(
            and(
              eq(attendanceRequest.employeeId, current.id),
              inArray(attendanceRequest.status, [
                'pending',
                'approved',
                'cancellationPending',
              ]),
              or(
                notInArray(attendanceRequest.kind, [...SHIFT_CHANGE_KINDS]),
                eq(attendanceRequest.status, 'pending'),
              ),
              outsideWindow(
                attendanceRequest.startsAt,
                attendanceRequest.endsAt,
              ),
            ),
          )
          .limit(1);
        const [outsideCase] = await tx
          .select({ id: attendanceLeaveCase.id })
          .from(attendanceLeaveCase)
          .innerJoin(
            attendanceLeaveType,
            eq(attendanceLeaveType.id, attendanceLeaveCase.leaveTypeId),
          )
          .where(
            and(
              eq(attendanceLeaveCase.employeeId, current.id),
              // 育兒的額度到子女滿 9 歲，不能因此擋住離職；離職後的申請上面已檢查
              or(
                lt(attendanceLeaveCase.startsAt, hiredAt),
                and(
                  notInArray(attendanceLeaveType.statutoryKind, [
                    ...CHILD_LEAVE_KINDS,
                  ]),
                  outsideWindow(
                    attendanceLeaveCase.startsAt,
                    attendanceLeaveCase.endsAt,
                  ),
                ),
              ),
            ),
          )
          .limit(1);
        if (outsideShift) throw conflictError('employmentWindowConflict');
        if (outsideRequest || outsideCase)
          throw conflictError('employmentWindowRequestConflict');
        if (
          terminatedAt &&
          (dto.terminationReason === 'layoff' ||
            dto.terminationReason === 'reorganization')
        ) {
          const [protectedCase] = await tx
            .select({ id: attendanceLeaveCase.id })
            .from(attendanceLeaveCase)
            .innerJoin(
              attendanceLeaveType,
              eq(attendanceLeaveType.id, attendanceLeaveCase.leaveTypeId),
            )
            .where(
              and(
                eq(attendanceLeaveCase.employeeId, current.id),
                inArray(attendanceLeaveType.statutoryKind, [
                  'maternity',
                  'miscarriage28',
                  'miscarriage7',
                  'miscarriage5',
                  'occupationalInjury',
                ]),
                lt(attendanceLeaveCase.startsAt, terminatedAt),
                gt(attendanceLeaveCase.endsAt, terminatedAt),
              ),
            )
            .limit(1);
          if (protectedCase) throw conflictError('terminationProtected');
        }
        if (restWeekdays.regularLeaveWeekday !== null) {
          const upcoming = await tx
            .select({
              startsAt: attendanceShift.startsAt,
              dayKind: attendanceShift.dayKind,
            })
            .from(attendanceShift)
            .where(
              and(
                eq(attendanceShift.employeeId, current.id),
                ne(attendanceShift.status, 'cancelled'),
                gt(attendanceShift.endsAt, new Date()),
              ),
            );
          if (
            upcoming.some(
              (shift) =>
                shift.dayKind !== 'holiday' &&
                restDayDesignationConflict(
                  restWeekdays,
                  platformDateString(shift.startsAt),
                  shift.dayKind,
                ),
            )
          )
            throw conflictError('restDayDesignationConflict');
        }
        const protectedPeriods = maternalProtectionPeriods(dto);
        if (protectedPeriods.length) {
          const nightShifts = await tx
            .select()
            .from(attendanceShift)
            .where(
              and(
                eq(attendanceShift.employeeId, current.id),
                ne(attendanceShift.status, 'cancelled'),
                gt(attendanceShift.endsAt, new Date()),
              ),
            );
          if (
            nightShifts.some(
              (shift) =>
                maternalNightWork(
                  scheduledWorkIntervals(shift),
                  protectedPeriods,
                ) &&
                !maternalNightWork(
                  scheduledWorkIntervals(shift),
                  maternalProtectionPeriods(current),
                ),
            )
          )
            throw conflictError('maternalNightWork');
        }
        if (workPermitRequired(dto.legalStatus)) {
          const upcoming = await tx
            .select({
              startsAt: attendanceShift.startsAt,
              endsAt: attendanceShift.endsAt,
            })
            .from(attendanceShift)
            .where(
              and(
                eq(attendanceShift.employeeId, current.id),
                ne(attendanceShift.status, 'cancelled'),
                gt(attendanceShift.endsAt, new Date()),
              ),
            );
          const permitted = (
            employee: Pick<typeof dto, 'legalStatus' | 'workPermits'>,
            shift: (typeof upcoming)[number],
          ) =>
            !workPermitRequired(employee.legalStatus) ||
            intervalWithinPeriods(
              employee.workPermits,
              shift.startsAt,
              shift.endsAt,
            );
          if (
            upcoming.some(
              (shift) => permitted(current, shift) && !permitted(dto, shift),
            )
          )
            throw conflictError('workPermitRequired');
        }
        const addedHolidays = indigenousHolidays.filter(
          (date) => !current.indigenousHolidays.includes(date),
        );
        const removedHolidays = current.indigenousHolidays.filter(
          (date) => !indigenousHolidays.includes(date),
        );
        const stillHolidays = removedHolidays.length
          ? await holidayDatesAmong(
              tx,
              { id: current.id, indigenousHolidays },
              removedHolidays,
            )
          : new Set<string>();
        const revertedDates = removedHolidays.filter(
          (date) => !stillHolidays.has(date),
        );
        const changedHolidays = [...addedHolidays, ...removedHolidays];
        const flippedDates = new Set(
          changedHolidays.length
            ? (
                await tx
                  .select({ date: shiftStartDate })
                  .from(attendanceShift)
                  .where(
                    and(
                      eq(attendanceShift.employeeId, current.id),
                      ne(attendanceShift.status, 'cancelled'),
                      or(
                        and(
                          eq(attendanceShift.dayKind, 'workday'),
                          inArray(shiftStartDate, addedHolidays),
                        ),
                        and(
                          eq(attendanceShift.dayKind, 'holiday'),
                          inArray(shiftStartDate, revertedDates),
                        ),
                      ),
                    ),
                  )
              ).map(({ date }) => date)
            : [],
        );
        for (const date of changedHolidays) {
          const dayStart = new Date(`${date}T00:00:00${STORE_UTC_OFFSET}`);
          await assertPayrollUnlocked(
            tx,
            actor.organizationId,
            current.id,
            dayStart,
            flippedDates.has(date)
              ? undefined
              : new Date(dayStart.getTime() + DAY_MS),
          );
        }
        if (removedHolidays.length) {
          const [substituted] = await tx
            .select({ id: attendanceHolidaySubstitute.id })
            .from(attendanceHolidaySubstitute)
            .where(
              and(
                eq(attendanceHolidaySubstitute.employeeId, current.id),
                inArray(
                  attendanceHolidaySubstitute.holidayDate,
                  removedHolidays,
                ),
              ),
            )
            .limit(1);
          if (substituted) throw conflictError('indigenousHolidayInUse');
        }
        if (addedHolidays.length) {
          await assertNoAnnualLeaveOnDates(tx, current.id, addedHolidays);
          await tx
            .update(attendanceShift)
            .set({ dayKind: 'holiday' })
            .where(
              and(
                eq(attendanceShift.employeeId, current.id),
                eq(attendanceShift.dayKind, 'workday'),
                inArray(shiftStartDate, addedHolidays),
              ),
            );
        }
        if (revertedDates.length)
          await tx
            .update(attendanceShift)
            .set({ dayKind: 'workday' })
            .where(
              and(
                eq(attendanceShift.employeeId, current.id),
                eq(attendanceShift.dayKind, 'holiday'),
                inArray(shiftStartDate, revertedDates),
              ),
            );
        for (const [before, after] of [
          [current.hiredAt, hiredAt],
          [current.terminatedAt, terminatedAt],
        ]) {
          if (before?.getTime() === after?.getTime()) continue;
          const dates = [before, after].filter((date) => date !== null);
          await assertPayrollUnlocked(
            tx,
            actor.organizationId,
            current.id,
            new Date(Math.min(...dates.map((date) => date.getTime()))),
          );
        }
      }
      const values = {
        organizationId: actor.organizationId,
        userId: dto.userId,
        jobTitle: dto.jobTitle?.trim() || null,
        birthDate: dto.birthDate,
        taiwanStaySince:
          dto.legalStatus === 'national' ? null : (dto.taiwanStaySince ?? null),
        legalStatus: dto.legalStatus,
        studentVacations:
          dto.legalStatus === 'foreignStudent' ? dto.studentVacations : [],
        workPermits: workPermitRequired(dto.legalStatus) ? dto.workPermits : [],
        pregnancyPeriods: dto.pregnancyPeriods,
        nursingPeriods: dto.nursingPeriods,
        childcareReductionPeriods: dto.childcareReductionPeriods,
        indigenousHolidays,
        ...restWeekdays,
        hiredAt,
        terminatedAt,
        terminationReason: dto.terminationReason ?? null,
        terminationNoticedAt,
      };
      const [row] = await tx
        .insert(attendanceEmployee)
        .values({ id: restored?.id ?? randomUUID(), ...values })
        .onConflictDoUpdate({
          target: [
            attendanceEmployee.organizationId,
            attendanceEmployee.userId,
          ],
          set: values,
        })
        .returning();
      const changes = current ? auditChanges(current, values) : undefined;
      await writeAudit(
        tx,
        actor,
        current
          ? 'employee.update'
          : restored
            ? 'employee.restore'
            : 'employee.create',
        row.id,
        changes
          ? {
              before: redactSensitive(changes.before),
              after: redactSensitive(changes.after),
            }
          : redactSensitive(values),
      );
      await restored?.finalize(tx);
      return {
        ...row,
        ...legalStatusObligations(row.legalStatus),
        name: membership.name,
        email: membership.email,
        employmentType: await currentEmploymentType(tx, row),
        status: employeeStatus(row),
      };
    });
  }

  async deleteEmployee(actor: AttendanceActor, id: string) {
    await this.deleteEmployees(actor, [id]);
    return { id };
  }

  async deleteEmployees(actor: AttendanceActor, ids: string[]) {
    try {
      await this.db.transaction(async (tx) => {
        await lockOrganization(tx, actor.organizationId);
        for (const id of ids) {
          await startDeletedRecordBatch(tx);
          const [row] = await tx
            .select({
              id: attendanceEmployee.id,
              userId: attendanceEmployee.userId,
            })
            .from(attendanceEmployee)
            .where(
              and(
                eq(attendanceEmployee.id, id),
                eq(attendanceEmployee.organizationId, actor.organizationId),
              ),
            );
          if (!row) throw notFoundError();
          await writeAudit(tx, actor, 'employee.delete', id, {
            userId: row.userId,
          });
          await tx
            .delete(attendanceEmployee)
            .where(eq(attendanceEmployee.id, id));
        }
      });
    } catch (error) {
      // 有任何出勤或薪資紀錄就已是僱傭事實，只能以離職日結束，不可刪除
      if (isForeignKeyViolation(error)) throw conflictError('employeeInUse');
      throw error;
    }
  }

  async settings(actor: AttendanceActor) {
    const [row] = await this.db
      .select()
      .from(attendanceSettings)
      .where(eq(attendanceSettings.organizationId, actor.organizationId));
    if (!row) throw notFoundError();
    return row;
  }

  async saveSettings(
    actor: AttendanceActor,
    { expectedUpdatedAt, ...dto }: SaveAttendanceSettingsDto,
  ) {
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      if (hasOverlappingOvertimeExtensions(dto.overtimeExtensionPeriods))
        throw badRequestError('overlappingOvertimeExtensions');
      const overtimeAgreedFrom = dto.overtimeAgreedFrom ?? null;
      if (
        dto.overtimeExtensionPeriods.some(
          (period) =>
            overtimeAgreedFrom === null ||
            period < overtimeAgreedFrom.slice(0, 7),
        )
      )
        throw badRequestError('overtimeAgreementRequired');
      const [current] = await tx
        .select()
        .from(attendanceSettings)
        .where(eq(attendanceSettings.organizationId, actor.organizationId));
      if (
        expectedUpdatedAt !== undefined &&
        current?.updatedAt.getTime() !==
          (expectedUpdatedAt === null
            ? undefined
            : Date.parse(expectedUpdatedAt))
      )
        throw conflictError('attendanceSettingsModified');
      const voluntaryLaborInsuranceFrom =
        dto.voluntaryLaborInsuranceFrom ?? null;
      const changedFrom = [
        [
          current?.voluntaryLaborInsuranceFrom ?? null,
          voluntaryLaborInsuranceFrom,
        ],
        [
          current?.overtimeAgreedFrom?.slice(0, 7) ?? null,
          overtimeAgreedFrom?.slice(0, 7) ?? null,
        ],
      ]
        .filter(([previous, next]) => previous !== next)
        .flat()
        .filter((month) => month !== null)
        .sort()[0];
      if (changedFrom) {
        const [published] = await tx
          .select({ id: payrollStatement.id })
          .from(payrollStatement)
          .where(
            and(
              eq(payrollStatement.organizationId, actor.organizationId),
              eq(payrollStatement.status, 'published'),
              gte(payrollStatement.month, changedFrom),
            ),
          )
          .limit(1);
        if (published) throw conflictError('payrollLocked');
      }
      if (
        dto.occupationalIndustryCode &&
        !(await currentOccupationalIndustryRates(tx)).some(
          ({ code }) => code === dto.occupationalIndustryCode,
        )
      )
        throw badRequestError('occupationalIndustryInvalid');
      const values = {
        ...dto,
        allowedIps: dto.allowedIps.map(normalizeIpRange),
        laborInsuranceUnitCode: dto.laborInsuranceUnitCode ?? null,
        occupationalIndustryCode: dto.occupationalIndustryCode ?? null,
        occupationalExperienceRateMicros:
          dto.occupationalExperienceRateMicros ?? null,
        voluntaryLaborInsuranceFrom,
        overtimeAgreedFrom,
        payday: dto.payday ?? null,
        overtimeExtensionPeriods: [
          ...new Set(dto.overtimeExtensionPeriods),
        ].sort(),
        updatedAt: new Date(),
      };
      const [row] = await tx
        .insert(attendanceSettings)
        .values({ organizationId: actor.organizationId, ...values })
        .onConflictDoUpdate({
          target: attendanceSettings.organizationId,
          set: values,
        })
        .returning();
      await writeAudit(
        tx,
        actor,
        'settings.update',
        actor.organizationId,
        current ? auditChanges(current, values) : values,
      );
      return row;
    });
  }

  storeTravels(actor: AttendanceActor) {
    return this.loadStoreTravels(this.db, actor);
  }

  private async loadStoreTravels(
    db: Pick<DrizzleDB, 'select'>,
    { organizationId }: AttendanceActor,
  ): Promise<AttendanceStoreTravelResponseDto[]> {
    const employees = await db
      .select({ id: attendanceEmployee.id })
      .from(attendanceEmployee)
      .where(eq(attendanceEmployee.organizationId, organizationId));
    if (!employees.length) return [];
    const siblings = await loadSameEmployerSiblings(
      db,
      employees.map(({ id }) => id),
    );
    const stores = new Map(
      siblings.map((sibling) => [
        sibling.organizationId,
        sibling.organizationName,
      ]),
    );
    const travelMinutes = await loadStoreTravelMinutes(db, [
      organizationId,
      ...stores.keys(),
    ]);
    return [...stores]
      .map(([id, name]) => ({
        organizationId: id,
        organizationName: name,
        minutes: storeTravelMinutes(travelMinutes, organizationId, id),
      }))
      .sort((a, b) => a.organizationName.localeCompare(b.organizationName));
  }

  async saveStoreTravel(
    actor: AttendanceActor,
    dto: SaveAttendanceStoreTravelDto,
  ): Promise<AttendanceStoreTravelResponseDto> {
    return this.db.transaction(async (tx) => {
      const current = (await this.loadStoreTravels(tx, actor)).find(
        ({ organizationId }) => organizationId === dto.organizationId,
      );
      if (!current) throw notFoundError('storeTravelNotFound');
      if (current.minutes === dto.minutes) return current;
      const [organizationId, otherOrganizationId] = [
        actor.organizationId,
        dto.organizationId,
      ].sort();
      await tx
        .insert(attendanceStoreTravel)
        .values({ organizationId, otherOrganizationId, minutes: dto.minutes })
        .onConflictDoUpdate({
          target: [
            attendanceStoreTravel.organizationId,
            attendanceStoreTravel.otherOrganizationId,
          ],
          set: { minutes: dto.minutes, updatedAt: new Date() },
        });
      for (const [organization, other] of [
        [actor.organizationId, dto.organizationId],
        [dto.organizationId, actor.organizationId],
      ])
        await writeAudit(
          tx,
          { ...actor, organizationId: organization },
          'settings.update',
          organization,
          {
            before: { storeTravelMinutes: { [other]: current.minutes } },
            after: { storeTravelMinutes: { [other]: dto.minutes } },
          },
        );
      return { ...current, minutes: dto.minutes };
    });
  }
}
