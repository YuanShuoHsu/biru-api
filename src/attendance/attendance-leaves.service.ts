import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  gt,
  ilike,
  inArray,
  ne,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import {
  DAY_MS,
  platformDateString,
  toPlatformTime,
} from '../common/constants/timezone.js';
import {
  buildFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import { orderByDirection } from '../common/utils/data-grid-sort.js';
import { pageInMemory } from '../common/utils/memory-paging.js';
import {
  STATUTORY_LEAVE_KINDS,
  attendanceAnnualLeaveDeferral,
  attendanceAnnualLeaveNotice,
  attendanceEmployee,
  attendanceHolidaySubstitute,
  attendanceLeaveBalance,
  attendanceLeaveCase,
  attendanceLeaveType,
  attendanceRequest,
  attendanceShift,
  type StatutoryLeaveKind,
} from '../db/schema/attendance.js';
import { payrollStatement } from '../db/schema/payroll.js';
import { user } from '../db/schema/users.js';
import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { statutoryDailyPayCents } from '../payroll/leave-pay.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  assertPayrollUnlocked,
  hasPublishedPayroll,
  auditChanges,
  exportAuditChanges,
  lockOrganization,
  writeAudit,
  type RestoredRecord,
  type Transaction,
} from './attendance-audit.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './attendance-errors.js';
import { countedRequestStatuses } from './attendance-rules.js';
import {
  ATTENDANCE_EMPLOYEE_LEAVE_DATE_FILTER_FIELDS,
  ATTENDANCE_EMPLOYEE_LEAVE_NUMBER_FILTER_FIELDS,
  ATTENDANCE_EMPLOYEE_LEAVE_STRING_FILTER_FIELDS,
  AttendanceEmployeeLeavePaginationQueryDto,
} from './dto/attendance-employee-leave.dto.js';
import {
  ATTENDANCE_HOLIDAY_SUBSTITUTE_DATE_FILTER_FIELDS,
  ATTENDANCE_HOLIDAY_SUBSTITUTE_STRING_FILTER_FIELDS,
  AttendanceHolidaySubstituteExportQueryDto,
  AttendanceHolidaySubstitutePaginationQueryDto,
  CreateAttendanceHolidaySubstituteDto,
} from './dto/attendance-holiday-substitute.dto.js';
import {
  ATTENDANCE_LEAVE_BALANCE_DATE_FILTER_FIELDS,
  ATTENDANCE_LEAVE_BALANCE_ENUM_FILTER_FIELDS,
  ATTENDANCE_LEAVE_BALANCE_NUMBER_FILTER_FIELDS,
  ATTENDANCE_LEAVE_BALANCE_STRING_FILTER_FIELDS,
  AttendanceLeaveBalanceExportQueryDto,
  AttendanceLeaveBalancePaginationQueryDto,
} from './dto/attendance-leave-balance-pagination-query.dto.js';
import {
  ATTENDANCE_LEAVE_CASE_DATE_FILTER_FIELDS,
  ATTENDANCE_LEAVE_CASE_ENUM_FILTER_FIELDS,
  ATTENDANCE_LEAVE_CASE_NUMBER_FILTER_FIELDS,
  ATTENDANCE_LEAVE_CASE_STRING_FILTER_FIELDS,
  AttendanceLeaveCaseExportQueryDto,
  AttendanceLeaveCasePaginationQueryDto,
} from './dto/attendance-leave-case-pagination-query.dto.js';
import {
  ATTENDANCE_LEAVE_TYPE_BOOLEAN_FILTER_FIELDS,
  ATTENDANCE_LEAVE_TYPE_ENUM_FILTER_FIELDS,
  ATTENDANCE_LEAVE_TYPE_NUMBER_FILTER_FIELDS,
  ATTENDANCE_LEAVE_TYPE_STRING_FILTER_FIELDS,
  AttendanceLeaveTypePaginationQueryDto,
} from './dto/attendance-leave-type-pagination-query.dto.js';
import {
  ATTENDANCE_ANNUAL_LEAVE_NOTICE_DATE_FILTER_FIELDS,
  ATTENDANCE_ANNUAL_LEAVE_NOTICE_ENUM_FILTER_FIELDS,
  ATTENDANCE_ANNUAL_LEAVE_NOTICE_NUMBER_FILTER_FIELDS,
  ATTENDANCE_ANNUAL_LEAVE_NOTICE_STRING_FILTER_FIELDS,
  AttendanceAnnualLeaveNoticeExportQueryDto,
  AttendanceAnnualLeaveNoticePaginationQueryDto,
} from './dto/attendance-annual-leave-notice-pagination-query.dto.js';
import { CreateAttendanceAnnualLeaveDeferralDto } from './dto/create-attendance-annual-leave-deferral.dto.js';
import { CreateAttendanceLeaveCaseDto } from './dto/create-attendance-leave-case.dto.js';
import { SaveAttendanceLeaveBalanceDto } from './dto/save-attendance-leave-balance.dto.js';
import type {
  SaveAttendanceLeaveTypeDto,
  UpdateAttendanceLeaveTypeDto,
} from './dto/save-attendance-leave-type.dto.js';
import {
  loadEmployeeHours,
  loadOneEmployeeHours,
  weeklyMinutesAt,
  weeklyMinutesOf,
} from './employee-hours.js';
import { findEmployeeById, requireEmployee } from './employee-lookup.js';
import { employeeStatusSql } from './employee-status.js';
import {
  holidayDatesAmong,
  loadHolidaySubstitutes,
} from './holiday-substitutes.js';
import {
  annualLeaveDeferrals,
  assertNoAnnualLeaveOnDates,
  countedLeaves,
  leaveYear,
  statutoryBalance,
} from './leave-ledger.js';
import {
  anniversary,
  annualLeaveLedger,
  calendarLeaveMinutes,
  eventLeaveEntitlement,
  fixedCalendarLeaveDays,
  isCalendarLeave,
  isChildLeave,
  isEventLeave,
  isOpenEndedCalendarLeave,
  MARRIAGE_LEAVE_EXTENDED_FROM,
  marriageLeaveDays,
  PARENTHOOD_LEAVE_EXTENDED_FROM,
  parenthoodLeaveDays,
  requiresMedicalCertificate,
  statutoryLeavePeriod,
  statutoryPaidPercent,
} from './leave-rules.js';
import { isMedicalLeave, loadMedicalLedgers } from './medical-leave.js';
import { parentalAgeLimit, parentalLeaveErrors } from './parental-leave.js';
import { loadChildLeaves, matchParentalChild } from './parental-ledger.js';
import { assertIndependentReview } from './review-separation.js';
import { parseInterval } from './shift-intervals.js';
import { shiftStartDate } from './shift-queries.js';
import { STATUTORY_LEAVE_NAMES } from './statutory-leave-types.js';

const leaveTypeWithFlags = (row: typeof attendanceLeaveType.$inferSelect) => ({
  ...row,
  eventLeave: isEventLeave(row.statutoryKind),
  calendarLeave: isCalendarLeave(row.statutoryKind),
  fixedCalendarDays: fixedCalendarLeaveDays(row.statutoryKind),
  medicalCertificateRequired: requiresMedicalCertificate(row.statutoryKind),
  statutoryPaidPercent:
    row.statutoryKind === 'custom'
      ? null
      : statutoryPaidPercent(row.statutoryKind),
});

const effectivePaidPercentSql = sql`coalesce(${attendanceLeaveType.paidPercent}, case ${attendanceLeaveType.statutoryKind} ${sql.join(
  STATUTORY_LEAVE_KINDS.map(
    (kind) =>
      sql`when ${kind} then ${sql.raw(String(statutoryPaidPercent(kind)))}`,
  ),
  sql` `,
)} end)`;

const statutoryLeaveKindOrderSql = sql<number>`case ${attendanceLeaveType.statutoryKind} ${sql.join(
  STATUTORY_LEAVE_KINDS.map(
    (kind, index) =>
      sql`when ${kind} then ${sql.raw(
        String(kind === 'custom' ? STATUTORY_LEAVE_KINDS.length : index),
      )}`,
  ),
  sql` `,
)} end`;

export const ATTENDANCE_LEAVE_CASE_EXPORT_MAX_ROWS = 10_000;

export const ATTENDANCE_LEAVE_BALANCE_EXPORT_MAX_ROWS = 10_000;

export const ATTENDANCE_ANNUAL_LEAVE_NOTICE_EXPORT_MAX_ROWS = 10_000;
export const ATTENDANCE_HOLIDAY_SUBSTITUTE_EXPORT_MAX_ROWS = 10_000;

const remainingMinutesOf = ({
  grantedMinutes,
  usedMinutes,
}: {
  grantedMinutes: number;
  usedMinutes: number;
}) => Math.max(0, grantedMinutes - usedMinutes);

@Injectable()
export class AttendanceLeavesService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  async leaveCases(
    actor: AttendanceActor,
    query: AttendanceLeaveCasePaginationQueryDto,
    mine: boolean,
  ) {
    const { limit = 10, offset = 0 } = query;
    const employeeId = mine
      ? (await requireEmployee(actor, this.db)).id
      : undefined;
    const { where, orderBy } = this.leaveCaseListQuery(actor, query, [
      employeeId ? eq(attendanceLeaveCase.employeeId, employeeId) : undefined,
    ]);
    const [rows, [{ total }]] = await Promise.all([
      this.selectLeaveCases(where, orderBy).limit(limit).offset(offset),
      this.db
        .select({ total: count() })
        .from(attendanceLeaveCase)
        .innerJoin(
          attendanceEmployee,
          eq(attendanceEmployee.id, attendanceLeaveCase.employeeId),
        )
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .innerJoin(
          attendanceLeaveType,
          eq(attendanceLeaveType.id, attendanceLeaveCase.leaveTypeId),
        )
        .where(where),
    ]);
    if (!rows.length) return { data: [], total };
    return { data: await this.withLeaveCaseUsage(rows), total };
  }

  async exportLeaveCases(
    actor: AttendanceActor,
    query: AttendanceLeaveCaseExportQueryDto,
  ) {
    const { where, orderBy } = this.leaveCaseListQuery(actor, query);
    const rows = await this.selectLeaveCases(where, orderBy).limit(
      ATTENDANCE_LEAVE_CASE_EXPORT_MAX_ROWS + 1,
    );
    if (rows.length > ATTENDANCE_LEAVE_CASE_EXPORT_MAX_ROWS)
      throw badRequestError('attendanceLeaveCaseExportTooLarge', {
        max: ATTENDANCE_LEAVE_CASE_EXPORT_MAX_ROWS.toLocaleString('en'),
      });

    const data = rows.length ? await this.withLeaveCaseUsage(rows) : [];

    await this.db.transaction((tx) =>
      writeAudit(
        tx,
        actor,
        'leaveCase.export',
        actor.organizationId,
        exportAuditChanges(
          query,
          ATTENDANCE_LEAVE_CASE_STRING_FILTER_FIELDS,
          rows.length,
        ),
      ),
    );

    return data;
  }

  private leaveCaseListQuery(
    actor: AttendanceActor,
    query: AttendanceLeaveCaseExportQueryDto,
    conditions: (SQL | undefined)[] = [],
  ) {
    const {
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;
    const fieldMap: Record<string, Column | SQL> = {
      employeeName: user.name,
      employeeEmail: user.email,
      leaveTypeName: attendanceLeaveType.name,
      leaveTypeStatutoryKind: attendanceLeaveType.statutoryKind,
      reference: attendanceLeaveCase.reference,
      reason: attendanceLeaveCase.reason,
      eventDate: attendanceLeaveCase.eventDate,
      startsAt: attendanceLeaveCase.startsAt,
      endsAt: attendanceLeaveCase.endsAt,
      grantedMinutes: attendanceLeaveCase.grantedMinutes,
      paidPercent: attendanceLeaveCase.paidPercent,
    };
    const where = and(
      eq(attendanceLeaveCase.organizationId, actor.organizationId),
      ...conditions,
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            ATTENDANCE_LEAVE_CASE_STRING_FILTER_FIELDS,
            ATTENDANCE_LEAVE_CASE_DATE_FILTER_FIELDS,
            ATTENDANCE_LEAVE_CASE_ENUM_FILTER_FIELDS,
            ATTENDANCE_LEAVE_CASE_NUMBER_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: ATTENDANCE_LEAVE_CASE_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(user.name, `%${escapeLike(value)}%`),
          ilike(user.email, `%${escapeLike(value)}%`),
          ilike(attendanceLeaveType.name, `%${escapeLike(value)}%`),
          ilike(attendanceLeaveCase.reference, `%${escapeLike(value)}%`),
          ilike(attendanceLeaveCase.reason, `%${escapeLike(value)}%`),
          ilike(
            localTimeText(attendanceLeaveCase.startsAt),
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(attendanceLeaveCase.endsAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );
    const orderBy = [
      orderByDirection(
        sortBy ? fieldMap[sortBy] : attendanceLeaveCase.createdAt,
        sortDirection,
        sortBy === 'reference' ? 'last' : undefined,
      ),
      asc(attendanceLeaveCase.id),
    ];
    return { where, orderBy };
  }

  private selectLeaveCases(where: SQL | undefined, orderBy: SQL[]) {
    return this.db
      .select({
        id: attendanceLeaveCase.id,
        employeeId: attendanceLeaveCase.employeeId,
        employeeName: user.name,
        employeeEmail: user.email,
        leaveTypeId: attendanceLeaveCase.leaveTypeId,
        leaveTypeName: attendanceLeaveType.name,
        leaveTypeStatutoryKind: attendanceLeaveType.statutoryKind,
        reference: attendanceLeaveCase.reference,
        childId: attendanceLeaveCase.childId,
        eventDate: attendanceLeaveCase.eventDate,
        startsAt: attendanceLeaveCase.startsAt,
        endsAt: attendanceLeaveCase.endsAt,
        grantedMinutes: attendanceLeaveCase.grantedMinutes,
        paidPercent: attendanceLeaveCase.paidPercent,
        reason: attendanceLeaveCase.reason,
      })
      .from(attendanceLeaveCase)
      .innerJoin(
        attendanceEmployee,
        eq(attendanceEmployee.id, attendanceLeaveCase.employeeId),
      )
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .innerJoin(
        attendanceLeaveType,
        eq(attendanceLeaveType.id, attendanceLeaveCase.leaveTypeId),
      )
      .where(where)
      .orderBy(...orderBy);
  }

  private async withLeaveCaseUsage<
    T extends { id: string; leaveTypeStatutoryKind: StatutoryLeaveKind },
  >(rows: T[]) {
    const usage = await this.db
      .select({
        leaveCaseId: attendanceRequest.leaveCaseId,
        minutes: sql<number>`coalesce(sum(${attendanceRequest.leaveMinutes}), 0)::integer`,
      })
      .from(attendanceRequest)
      .where(
        and(
          inArray(
            attendanceRequest.leaveCaseId,
            rows.map((row) => row.id),
          ),
          inArray(attendanceRequest.status, countedRequestStatuses),
        ),
      )
      .groupBy(attendanceRequest.leaveCaseId);
    const usedMinutes = new Map(
      usage.map((item) => [item.leaveCaseId, item.minutes]),
    );
    return rows.map((row) => ({
      ...row,
      calendarLeave: isCalendarLeave(row.leaveTypeStatutoryKind),
      usedMinutes: usedMinutes.get(row.id) ?? 0,
    }));
  }

  private async resolveLeaveCase(
    tx: Transaction,
    actor: AttendanceActor,
    dto: CreateAttendanceLeaveCaseDto,
    currentId?: string,
  ) {
    const employee = await findEmployeeById(actor, tx, dto.employeeId);
    const [policy] = await tx
      .select()
      .from(attendanceLeaveType)
      .where(
        and(
          eq(attendanceLeaveType.id, dto.leaveTypeId),
          eq(attendanceLeaveType.organizationId, actor.organizationId),
          eq(attendanceLeaveType.enabled, true),
        ),
      );
    if (!employee || !policy || !isEventLeave(policy.statutoryKind))
      throw badRequestError('invalidLeaveCase');
    await assertIndependentReview(tx, actor, 'leaveCase', [employee.userId]);
    const child = isChildLeave(policy.statutoryKind)
      ? await matchParentalChild(
          tx,
          actor.organizationId,
          employee.id,
          dto.childId,
        )
      : null;
    if (!child && dto.childId) throw badRequestError('parentalChildMismatch');
    const eventDate = child?.birthDate ?? new Date(dto.eventDate ?? NaN);
    const eventDays =
      policy.statutoryKind === 'marriage'
        ? undefined
        : parenthoodLeaveDays(policy.statutoryKind, {
            eventDate,
            startsAt: new Date(dto.startsAt),
          });
    const fixedEndsAt =
      policy.statutoryKind === 'childcare'
        ? anniversary(eventDate, 108)
        : fixedCalendarLeaveDays(policy.statutoryKind) !== null && eventDays
          ? new Date(new Date(dto.startsAt).getTime() + eventDays * DAY_MS)
          : null;
    if (
      fixedEndsAt &&
      dto.endsAt &&
      new Date(dto.endsAt).getTime() !== fixedEndsAt.getTime()
    )
      throw badRequestError('calendarLeaveInterval');
    const requestedEndsAt = fixedEndsAt
      ? fixedEndsAt.toISOString()
      : dto.endsAt;
    if (!requestedEndsAt) throw badRequestError('invalidLeaveCase');
    const { startsAt, endsAt } = parseInterval(dto.startsAt, requestedEndsAt);
    const reference = child ? null : (dto.reference?.trim() ?? '');
    if (
      reference === '' ||
      !dto.reason.trim() ||
      startsAt < employee.hiredAt ||
      endsAt.getTime() - startsAt.getTime() > (child ? 9 : 2) * 366 * DAY_MS ||
      !Number.isFinite(eventDate.getTime())
    )
      throw badRequestError('invalidLeaveCase');
    const dailyPayCents =
      !child && isCalendarLeave(policy.statutoryKind)
        ? await statutoryDailyPayCents(tx, employee, policy.statutoryKind, {
            eventDate,
            startsAt,
          })
        : null;
    if (
      !child &&
      isCalendarLeave(policy.statutoryKind) &&
      dailyPayCents === null
    )
      throw badRequestError('payrollTermsRequired');
    if (
      child &&
      (eventDate > new Date() ||
        startsAt < eventDate ||
        endsAt > parentalAgeLimit(eventDate, endsAt) ||
        (policy.statutoryKind === 'childcare' &&
          startsAt < PARENTHOOD_LEAVE_EXTENDED_FROM) ||
        (!dto.earlyParentalAgreed &&
          startsAt < anniversary(employee.hiredAt, 6)))
    )
      throw badRequestError('invalidParentalInterval');
    const statutory = eventLeaveEntitlement(
      policy.statutoryKind,
      employee.hiredAt,
      startsAt,
      weeklyMinutesAt(await loadOneEmployeeHours(tx, employee), startsAt),
      eventDays ?? marriageLeaveDays(endsAt),
    );
    const caseMinutes = calendarLeaveMinutes(startsAt, endsAt);
    const openEnded = isOpenEndedCalendarLeave(policy.statutoryKind);
    const entitlement = {
      ...statutory,
      grantedMinutes: openEnded ? caseMinutes : statutory.grantedMinutes,
      paidPercent: Math.max(statutory.paidPercent, policy.paidPercent ?? 0),
    };
    if (
      openEnded &&
      (startsAt < eventDate ||
        !caseMinutes ||
        caseMinutes > statutory.grantedMinutes)
    )
      throw badRequestError('calendarLeaveInterval');
    if (
      !child &&
      isCalendarLeave(policy.statutoryKind) &&
      entitlement.paidPercent > 0 &&
      BigInt(dailyPayCents ?? '0') <= 0n
    )
      throw badRequestError('calendarLeavePayRequired');
    if (
      !child &&
      isCalendarLeave(policy.statutoryKind) &&
      caseMinutes !== entitlement.grantedMinutes
    )
      throw badRequestError('calendarLeaveInterval');
    if (
      policy.statutoryKind === 'marriage' &&
      (startsAt.getTime() < eventDate.getTime() - 10 * DAY_MS ||
        endsAt > anniversary(eventDate, dto.extensionAgreed ? 12 : 3))
    )
      throw badRequestError('invalidLeaveCase');
    const [existing] = reference
      ? await tx
          .select({ id: attendanceLeaveCase.id })
          .from(attendanceLeaveCase)
          .where(
            and(
              eq(attendanceLeaveCase.employeeId, employee.id),
              eq(attendanceLeaveCase.leaveTypeId, policy.id),
              eq(attendanceLeaveCase.reference, reference),
              currentId ? ne(attendanceLeaveCase.id, currentId) : undefined,
            ),
          )
      : [];
    if (existing) throw conflictError('leaveCaseExists');

    return {
      employee,
      policy,
      entitlement,
      values: {
        employeeId: employee.id,
        leaveTypeId: policy.id,
        reference,
        childId: dto.childId ?? null,
        eventDate,
        startsAt,
        endsAt,
        ...entitlement,
        dailyPayCents:
          policy.statutoryKind === 'parental' ? '0' : dailyPayCents,
        reason: dto.reason.trim(),
      },
    };
  }

  async createLeaveCase(
    actor: AttendanceActor,
    dto: CreateAttendanceLeaveCaseDto,
  ) {
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      return this.insertLeaveCase(tx, actor, dto);
    });
  }

  async restoreLeaveCase(
    actor: AttendanceActor,
    dto: CreateAttendanceLeaveCaseDto,
    restored: RestoredRecord,
  ) {
    return restored.tx.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      await assertPayrollUnlocked(
        tx,
        actor.organizationId,
        dto.employeeId,
        new Date(dto.startsAt),
        dto.endsAt ? new Date(dto.endsAt) : undefined,
      );
      return this.insertLeaveCase(tx, actor, dto, restored);
    });
  }

  async insertLeaveCase(
    tx: Transaction,
    actor: AttendanceActor,
    dto: CreateAttendanceLeaveCaseDto,
    restored?: RestoredRecord,
  ) {
    const { entitlement, values } = await this.resolveLeaveCase(tx, actor, dto);
    const [row] = await tx
      .insert(attendanceLeaveCase)
      .values({
        id: restored?.id ?? randomUUID(),
        organizationId: actor.organizationId,
        createdBy: restored?.createdBy ?? actor.userId,
        ...values,
      })
      .returning();
    await writeAudit(
      tx,
      actor,
      restored ? 'leaveCase.restore' : 'leaveCase.create',
      row.id,
      {
        ...dto,
        ...entitlement,
      },
    );
    await restored?.finalize(tx);
    return row;
  }

  async updateLeaveCase(
    actor: AttendanceActor,
    id: string,
    dto: CreateAttendanceLeaveCaseDto,
  ) {
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [current] = await tx
        .select()
        .from(attendanceLeaveCase)
        .where(
          and(
            eq(attendanceLeaveCase.id, id),
            eq(attendanceLeaveCase.organizationId, actor.organizationId),
          ),
        );
      if (!current) throw notFoundError();
      const { policy, values } = await this.resolveLeaveCase(
        tx,
        actor,
        dto,
        id,
      );
      // 換人或換假別等於另一筆案件，既有請假單會跟著錯人錯假別
      if (
        current.employeeId !== values.employeeId ||
        current.leaveTypeId !== values.leaveTypeId
      )
        throw badRequestError('invalidLeaveCase');
      // 已照原日薪發過薪的假沿用原日薪，否則重算出不同日薪時，延長的天數會存不進去
      if (
        isCalendarLeave(policy.statutoryKind) &&
        values.startsAt.getTime() === current.startsAt.getTime() &&
        (await hasPublishedPayroll(
          tx,
          actor.organizationId,
          current.employeeId,
          current.startsAt,
          current.endsAt,
        ))
      )
        values.dailyPayCents = current.dailyPayCents ?? values.dailyPayCents;
      const requests = await tx
        .select()
        .from(attendanceRequest)
        .where(
          and(
            eq(attendanceRequest.leaveCaseId, id),
            inArray(attendanceRequest.status, countedRequestStatuses),
          ),
        );
      const usedMinutes = requests.reduce(
        (total, request) => total + (request.leaveMinutes ?? 0),
        0,
      );
      const extendedFrom =
        policy.statutoryKind === 'marriage'
          ? MARRIAGE_LEAVE_EXTENDED_FROM
          : policy.statutoryKind === 'paternity'
            ? PARENTHOOD_LEAVE_EXTENDED_FROM
            : null;
      const usedBeforeExtension = requests.reduce(
        (total, request) =>
          extendedFrom && request.endsAt <= extendedFrom
            ? total + (request.leaveMinutes ?? 0)
            : total,
        0,
      );
      if (extendedFrom && usedBeforeExtension >= current.grantedMinutes)
        values.grantedMinutes = Math.min(
          values.grantedMinutes,
          current.grantedMinutes,
        );
      if (usedMinutes > values.grantedMinutes)
        throw conflictError('insufficientLeaveBalance');
      if (
        requests.some(
          ({ endsAt, startsAt }) =>
            startsAt < values.startsAt || endsAt > values.endsAt,
        )
      )
        throw conflictError('leaveCaseIntervalConflict');
      // 只有曆日假的薪資讀案件，其他事件假讀已核准的申請。全鎖的話，已發薪的月份會讓法規延長的天數存不進去
      const keepsPay =
        values.paidPercent === current.paidPercent &&
        (!isCalendarLeave(policy.statutoryKind) ||
          (values.startsAt.getTime() === current.startsAt.getTime() &&
            values.dailyPayCents === current.dailyPayCents));
      const [earlierEnd, laterEnd] = [current.endsAt, values.endsAt].sort(
        (a, b) => a.getTime() - b.getTime(),
      );
      for (const [from, to] of keepsPay
        ? isCalendarLeave(policy.statutoryKind) && earlierEnd < laterEnd
          ? [[earlierEnd, laterEnd]]
          : []
        : [
            [current.startsAt, current.endsAt],
            [values.startsAt, values.endsAt],
          ])
        await assertPayrollUnlocked(
          tx,
          actor.organizationId,
          current.employeeId,
          from,
          to,
        );
      const [row] = await tx
        .update(attendanceLeaveCase)
        .set(values)
        .where(eq(attendanceLeaveCase.id, id))
        .returning();
      if (requests.length)
        await tx
          .update(attendanceRequest)
          .set({ paidPercent: row.paidPercent })
          .where(
            inArray(
              attendanceRequest.id,
              requests.map((request) => request.id),
            ),
          );
      if (isChildLeave(policy.statutoryKind)) {
        const { cases, records } = await loadChildLeaves(
          tx,
          actor.organizationId,
          current.employeeId,
        );
        const errors = parentalLeaveErrors(records, cases);
        if (errors.length) throw conflictError(errors[0]);
      }
      await writeAudit(
        tx,
        actor,
        'leaveCase.update',
        id,
        auditChanges(current, values),
      );
      return row;
    });
  }

  async deleteLeaveCase(actor: AttendanceActor, id: string) {
    await this.deleteLeaveCases(actor, [id]);
    return { id };
  }

  async deleteLeaveCases(actor: AttendanceActor, ids: string[]) {
    await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      for (const id of ids) {
        await startDeletedRecordBatch(tx);
        const [row] = await tx
          .select({
            leaveCase: attendanceLeaveCase,
            employee: attendanceEmployee,
          })
          .from(attendanceLeaveCase)
          .innerJoin(
            attendanceEmployee,
            eq(attendanceEmployee.id, attendanceLeaveCase.employeeId),
          )
          .where(
            and(
              eq(attendanceLeaveCase.id, id),
              eq(attendanceLeaveCase.organizationId, actor.organizationId),
            ),
          );
        if (!row) throw notFoundError();
        await assertIndependentReview(tx, actor, 'leaveCase', [
          row.employee.userId,
        ]);
        // 任何狀態的請假單都以外鍵指向案件，撤回與駁回的也會讓刪除失敗
        const [referenced] = await tx
          .select({ id: attendanceRequest.id })
          .from(attendanceRequest)
          .where(eq(attendanceRequest.leaveCaseId, id))
          .limit(1);
        if (referenced) throw conflictError('leaveCaseInUse');
        await assertPayrollUnlocked(
          tx,
          actor.organizationId,
          row.leaveCase.employeeId,
          row.leaveCase.startsAt,
          row.leaveCase.endsAt,
        );
        await tx
          .delete(attendanceLeaveCase)
          .where(eq(attendanceLeaveCase.id, id));
        await writeAudit(tx, actor, 'leaveCase.delete', id, {
          reference: row.leaveCase.reference,
          startsAt: row.leaveCase.startsAt,
          endsAt: row.leaveCase.endsAt,
          grantedMinutes: row.leaveCase.grantedMinutes,
        });
      }
    });
  }

  async leaveTypes(
    actor: AttendanceActor,
    query: AttendanceLeaveTypePaginationQueryDto,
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
      sortDirection = 'desc',
    } = query;
    const fieldMap: Record<string, Column | SQL> = {
      name: attendanceLeaveType.name,
      statutoryKind: attendanceLeaveType.statutoryKind,
      paidPercent: effectivePaidPercentSql,
      requiresBalance: attendanceLeaveType.requiresBalance,
      enabled: attendanceLeaveType.enabled,
    };
    const sortFieldMap: Record<string, Column | SQL> = {
      ...fieldMap,
      statutoryKind: statutoryLeaveKindOrderSql,
    };
    const where = and(
      eq(attendanceLeaveType.organizationId, actor.organizationId),
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            ATTENDANCE_LEAVE_TYPE_STRING_FILTER_FIELDS,
            [],
            ATTENDANCE_LEAVE_TYPE_ENUM_FILTER_FIELDS,
            ATTENDANCE_LEAVE_TYPE_NUMBER_FILTER_FIELDS,
            [],
            [],
            ATTENDANCE_LEAVE_TYPE_BOOLEAN_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: ATTENDANCE_LEAVE_TYPE_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(attendanceLeaveType.name, `%${escapeLike(value)}%`),
        ],
      }),
    );
    const [data, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(attendanceLeaveType)
        .where(where)
        .orderBy(
          orderByDirection(
            sortBy ? sortFieldMap[sortBy] : statutoryLeaveKindOrderSql,
            sortDirection,
          ),
          orderByDirection(attendanceLeaveType.createdAt, sortDirection),
          asc(attendanceLeaveType.id),
        )
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(attendanceLeaveType).where(where),
    ]);
    return { data: data.map(leaveTypeWithFlags), total };
  }

  async saveLeaveType(
    actor: AttendanceActor,
    dto: SaveAttendanceLeaveTypeDto | UpdateAttendanceLeaveTypeDto,
    id?: string,
    restored?: RestoredRecord,
  ) {
    return (restored?.tx ?? this.db).transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const [current] = id
        ? await tx
            .select()
            .from(attendanceLeaveType)
            .where(
              and(
                eq(attendanceLeaveType.id, id),
                eq(attendanceLeaveType.organizationId, actor.organizationId),
              ),
            )
        : [];
      if (id && !current) throw notFoundError();
      const statutoryKind = current?.statutoryKind ?? 'custom';
      const paidPercent =
        dto.paidPercent === undefined ? current?.paidPercent : dto.paidPercent;
      if (statutoryKind === 'custom' && paidPercent == null)
        throw badRequestError('leavePolicyRulesRequired');
      const values =
        statutoryKind === 'custom'
          ? {
              name: dto.name ?? current.name,
              paidPercent: paidPercent ?? null,
              requiresBalance:
                dto.requiresBalance ?? current?.requiresBalance ?? true,
              enabled: dto.enabled ?? current.enabled,
            }
          : {
              // 法定假別的名稱來自法規，不能被表單改掉
              name: STATUTORY_LEAVE_NAMES[statutoryKind],
              // 與法定比例相同不算優於法令，存 null 才不會被標成優於法規
              paidPercent:
                paidPercent === statutoryPaidPercent(statutoryKind)
                  ? null
                  : (paidPercent ?? null),
              requiresBalance: null,
              enabled: true,
            };
      if (
        values.paidPercent !== null &&
        values.paidPercent < statutoryPaidPercent(statutoryKind)
      )
        throw badRequestError('belowStatutoryPaidPercent');
      const [row] = id
        ? await tx
            .update(attendanceLeaveType)
            .set(values)
            .where(eq(attendanceLeaveType.id, id))
            .returning()
        : await tx
            .insert(attendanceLeaveType)
            .values({
              id: restored?.id ?? randomUUID(),
              organizationId: actor.organizationId,
              ...values,
            })
            .returning();
      await restored?.finalize(tx);
      await writeAudit(
        tx,
        actor,
        id
          ? 'leaveType.update'
          : restored
            ? 'leaveType.restore'
            : 'leaveType.create',
        row.id,
        current ? auditChanges(current, values) : values,
      );
      return leaveTypeWithFlags(row);
    });
  }

  async deleteLeaveType(actor: AttendanceActor, id: string) {
    await this.deleteLeaveTypes(actor, [id]);
    return { id };
  }

  async deleteLeaveTypes(actor: AttendanceActor, ids: string[]) {
    await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      for (const id of ids) {
        await startDeletedRecordBatch(tx);
        const [row] = await tx
          .select()
          .from(attendanceLeaveType)
          .where(
            and(
              eq(attendanceLeaveType.id, id),
              eq(attendanceLeaveType.organizationId, actor.organizationId),
            ),
          );
        if (!row) throw notFoundError();
        if (row.statutoryKind !== 'custom')
          throw conflictError('statutoryLeaveTypeLocked');
        const [request] = await tx
          .select({ id: attendanceRequest.id })
          .from(attendanceRequest)
          .where(eq(attendanceRequest.leaveTypeId, id))
          .limit(1);
        const [leaveCase] = await tx
          .select({ id: attendanceLeaveCase.id })
          .from(attendanceLeaveCase)
          .where(eq(attendanceLeaveCase.leaveTypeId, id))
          .limit(1);
        const [used] = await tx
          .select({ id: attendanceLeaveBalance.id })
          .from(attendanceLeaveBalance)
          .where(
            and(
              eq(attendanceLeaveBalance.leaveTypeId, id),
              gt(attendanceLeaveBalance.usedMinutes, 0),
            ),
          )
          .limit(1);
        if (request || leaveCase || used) throw conflictError('leaveTypeInUse');
        await tx
          .delete(attendanceLeaveBalance)
          .where(eq(attendanceLeaveBalance.leaveTypeId, id));
        await tx
          .delete(attendanceLeaveType)
          .where(eq(attendanceLeaveType.id, id));
        await writeAudit(tx, actor, 'leaveType.delete', id, {
          name: row.name,
          paidPercent: row.paidPercent,
          requiresBalance: row.requiresBalance,
          enabled: row.enabled,
        });
      }
    });
  }

  async leaveBalances(
    actor: AttendanceActor,
    query: AttendanceLeaveBalancePaginationQueryDto,
    mine: boolean,
  ) {
    const employeeId = mine
      ? (await requireEmployee(actor, this.db)).id
      : undefined;
    return this.pageLeaveBalances(
      await this.loadLeaveBalances(actor, employeeId),
      query,
    );
  }

  async employeeLeaves(
    actor: AttendanceActor,
    query: AttendanceEmployeeLeavePaginationQueryDto,
  ) {
    const now = new Date();
    const [employees, balances, leaveCases] = await Promise.all([
      this.db
        .select({
          id: attendanceEmployee.id,
          employeeName: user.name,
          employeeEmail: user.email,
        })
        .from(attendanceEmployee)
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(
          and(
            eq(attendanceEmployee.organizationId, actor.organizationId),
            eq(employeeStatusSql, 'active'),
          ),
        ),
      this.loadLeaveBalances(actor),
      this.selectLeaveCases(
        and(
          eq(attendanceLeaveCase.organizationId, actor.organizationId),
          gt(attendanceLeaveCase.endsAt, now),
        ),
        [asc(attendanceLeaveCase.endsAt)],
      ),
    ]);
    const casesWithUsage = leaveCases.length
      ? await this.withLeaveCaseUsage(leaveCases)
      : [];

    return pageInMemory(
      employees.map((employee) => {
        const own = balances.filter(
          ({ employeeId }) => employeeId === employee.id,
        );
        const balanceOf = (kind: StatutoryLeaveKind) =>
          own.find(
            ({ leaveTypeStatutoryKind }) => leaveTypeStatutoryKind === kind,
          );
        const annual = balanceOf('annual');

        return {
          ...employee,
          annualRemainingMinutes: annual?.remainingMinutes ?? null,
          annualEndsAt: annual?.endsAt ?? null,
          personalRemainingMinutes:
            balanceOf('personal')?.remainingMinutes ?? null,
          sickRemainingMinutes: balanceOf('sick')?.remainingMinutes ?? null,
          customBalances: own
            .filter(
              ({ statutory, year }) => !statutory && year === leaveYear(now),
            )
            .map(
              ({
                id,
                leaveTypeName,
                leaveTypeStatutoryKind,
                remainingMinutes,
              }) => ({
                id,
                leaveTypeName,
                leaveTypeStatutoryKind,
                remainingMinutes,
              }),
            ),
          leaveCases: casesWithUsage
            .filter(({ employeeId }) => employeeId === employee.id)
            .map(
              ({
                calendarLeave,
                endsAt,
                grantedMinutes,
                id,
                leaveTypeName,
                leaveTypeStatutoryKind,
                usedMinutes,
              }) => ({
                calendarLeave,
                endsAt,
                id,
                leaveTypeName,
                leaveTypeStatutoryKind,
                remainingMinutes: remainingMinutesOf({
                  grantedMinutes,
                  usedMinutes,
                }),
              }),
            ),
        };
      }),
      query,
      {
        defaultSort: (first, second) =>
          first.employeeName.localeCompare(second.employeeName),
        stringFields: ATTENDANCE_EMPLOYEE_LEAVE_STRING_FILTER_FIELDS,
        dateFields: ATTENDANCE_EMPLOYEE_LEAVE_DATE_FILTER_FIELDS,
        enumFields: [],
        numberFields: ATTENDANCE_EMPLOYEE_LEAVE_NUMBER_FILTER_FIELDS,
        textFields: ['employeeName', 'employeeEmail'],
      },
    );
  }

  async exportLeaveBalances(
    actor: AttendanceActor,
    query: AttendanceLeaveBalanceExportQueryDto,
  ) {
    const { data, total } = this.pageLeaveBalances(
      await this.loadLeaveBalances(actor),
      Object.assign(new AttendanceLeaveBalancePaginationQueryDto(), query, {
        limit: ATTENDANCE_LEAVE_BALANCE_EXPORT_MAX_ROWS,
        offset: 0,
      }),
    );
    if (total > ATTENDANCE_LEAVE_BALANCE_EXPORT_MAX_ROWS)
      throw badRequestError('attendanceLeaveBalanceExportTooLarge', {
        max: ATTENDANCE_LEAVE_BALANCE_EXPORT_MAX_ROWS.toLocaleString('en'),
      });

    await this.db.transaction((tx) =>
      writeAudit(
        tx,
        actor,
        'leaveBalance.export',
        actor.organizationId,
        exportAuditChanges(
          query,
          ATTENDANCE_LEAVE_BALANCE_STRING_FILTER_FIELDS,
          total,
        ),
      ),
    );

    return data;
  }

  private pageLeaveBalances<
    Row extends {
      id: string;
      employeeName: string;
      leaveTypeName: string;
    },
  >(rows: Row[], query: AttendanceLeaveBalancePaginationQueryDto) {
    return pageInMemory(rows, query, {
      defaultSort: (first, second) =>
        first.employeeName.localeCompare(second.employeeName) ||
        first.leaveTypeName.localeCompare(second.leaveTypeName),
      stringFields: ATTENDANCE_LEAVE_BALANCE_STRING_FILTER_FIELDS,
      dateFields: ATTENDANCE_LEAVE_BALANCE_DATE_FILTER_FIELDS,
      enumFields: ATTENDANCE_LEAVE_BALANCE_ENUM_FILTER_FIELDS,
      numberFields: ATTENDANCE_LEAVE_BALANCE_NUMBER_FILTER_FIELDS,
      textFields: ['employeeName', 'employeeEmail', 'leaveTypeName'],
    });
  }

  private loadLeaveBalances(actor: AttendanceActor, employeeId?: string) {
    return this.db.transaction(async (tx) => {
      const balances = await tx
        .select()
        .from(attendanceLeaveBalance)
        .where(
          and(
            eq(attendanceLeaveBalance.organizationId, actor.organizationId),
            employeeId
              ? eq(attendanceLeaveBalance.employeeId, employeeId)
              : undefined,
          ),
        );
      const employees = await tx
        .select({
          ...getTableColumns(attendanceEmployee),
          email: user.email,
          name: user.name,
        })
        .from(attendanceEmployee)
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(
          and(
            eq(attendanceEmployee.organizationId, actor.organizationId),
            employeeId ? eq(attendanceEmployee.id, employeeId) : undefined,
          ),
        );
      const policies = await tx
        .select()
        .from(attendanceLeaveType)
        .where(eq(attendanceLeaveType.organizationId, actor.organizationId));
      const statutoryPolicies = policies.filter(
        (policy) => policy.statutoryKind !== 'custom',
      );
      const ledgerPolicy = (policy: (typeof statutoryPolicies)[number]) =>
        isMedicalLeave(policy.statutoryKind) &&
        policy.statutoryKind !== 'menstrual';
      const at = new Date();
      const hoursOf = await loadEmployeeHours(tx, employees);
      const periodStarts = employees.flatMap((employee) =>
        statutoryPolicies
          .filter((policy) => !ledgerPolicy(policy))
          .flatMap((policy) =>
            policy.statutoryKind === 'annual'
              ? anniversary(employee.hiredAt, 6).getTime()
              : (statutoryLeavePeriod(
                  policy.statutoryKind,
                  employee.hiredAt,
                  at,
                  weeklyMinutesOf(hoursOf.get(employee.id)!),
                )?.start.getTime() ?? []),
          ),
      );
      const leaveRecords = periodStarts.length
        ? await tx
            .select()
            .from(attendanceRequest)
            .where(
              and(
                eq(attendanceRequest.organizationId, actor.organizationId),
                inArray(
                  attendanceRequest.employeeId,
                  employees.map((employee) => employee.id),
                ),
                eq(attendanceRequest.kind, 'leave'),
                inArray(attendanceRequest.status, countedRequestStatuses),
                sql`${attendanceRequest.startsAt} >= ${new Date(Math.min(...periodStarts))}`,
              ),
            )
            .orderBy(asc(attendanceRequest.startsAt))
        : [];
      const recordsOf = new Map<string, typeof leaveRecords>();
      for (const record of leaveRecords) {
        const own = recordsOf.get(record.employeeId) ?? [];
        own.push(record);
        recordsOf.set(record.employeeId, own);
      }
      const ledgers = statutoryPolicies.some(ledgerPolicy)
        ? await loadMedicalLedgers(tx, employees)
        : undefined;
      const deferrals = employees.length
        ? await annualLeaveDeferrals(
            tx,
            employees.map((employee) => employee.id),
          )
        : [];
      const statutory = [];
      for (const employee of employees) {
        const preloaded = {
          policies,
          ledger: ledgers?.get(employee.id),
          records: recordsOf.get(employee.id) ?? [],
          hours: hoursOf.get(employee.id),
          deferrals,
        };
        const own = [];
        for (const policy of statutoryPolicies) {
          const balance = await statutoryBalance(
            tx,
            employee,
            policy,
            at,
            preloaded,
          );
          if (balance) own.push({ balance, kind: policy.statutoryKind });
        }
        const personal = own.find(({ kind }) => kind === 'personal');
        for (const { balance, kind } of own)
          statutory.push({
            ...balance,
            // 家庭照顧假併入事假計算，核准時兩者的額度都要夠
            remainingMinutes: Math.min(
              remainingMinutesOf(balance),
              kind === 'familyCare' && personal
                ? remainingMinutesOf(personal.balance)
                : Infinity,
            ),
          });
      }
      const named = (balance: { employeeId: string; leaveTypeId: string }) => ({
        employeeName:
          employees.find((employee) => employee.id === balance.employeeId)
            ?.name ?? '',
        employeeEmail:
          employees.find((employee) => employee.id === balance.employeeId)
            ?.email ?? '',
        leaveTypeName:
          policies.find((policy) => policy.id === balance.leaveTypeId)?.name ??
          '',
        leaveTypeStatutoryKind:
          policies.find((policy) => policy.id === balance.leaveTypeId)
            ?.statutoryKind ?? 'custom',
      });
      return [
        ...balances.map((balance) => ({
          ...balance,
          ...named(balance),
          remainingMinutes: remainingMinutesOf(balance),
          statutory: false,
          startsAt: null as Date | null,
          endsAt: null as Date | null,
          annualLeaveDeferralId: null as string | null,
        })),
        ...statutory.map((balance) => ({ ...balance, ...named(balance) })),
      ];
    });
  }

  async saveLeaveBalance(
    actor: AttendanceActor,
    dto: SaveAttendanceLeaveBalanceDto,
  ) {
    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const employee = await findEmployeeById(actor, tx, dto.employeeId);
      const [policy] = await tx
        .select()
        .from(attendanceLeaveType)
        .where(
          and(
            eq(attendanceLeaveType.id, dto.leaveTypeId),
            eq(attendanceLeaveType.organizationId, actor.organizationId),
          ),
        );
      if (!employee || !policy) throw notFoundError();
      if (policy.statutoryKind !== 'custom')
        throw badRequestError('statutoryBalanceAutomatic');
      const [previous] = await tx
        .select()
        .from(attendanceLeaveBalance)
        .where(
          and(
            eq(attendanceLeaveBalance.employeeId, dto.employeeId),
            eq(attendanceLeaveBalance.leaveTypeId, dto.leaveTypeId),
            eq(attendanceLeaveBalance.year, dto.year),
          ),
        );
      if (previous && dto.grantedMinutes < previous.usedMinutes)
        throw conflictError('insufficientLeaveBalance');
      const [row] = await tx
        .insert(attendanceLeaveBalance)
        .values({
          id: randomUUID(),
          organizationId: actor.organizationId,
          ...dto,
        })
        .onConflictDoUpdate({
          target: [
            attendanceLeaveBalance.employeeId,
            attendanceLeaveBalance.leaveTypeId,
            attendanceLeaveBalance.year,
          ],
          set: { grantedMinutes: dto.grantedMinutes },
        })
        .returning();
      await writeAudit(
        tx,
        actor,
        previous ? 'leaveBalance.update' : 'leaveBalance.create',
        row.id,
        previous
          ? auditChanges(previous, { grantedMinutes: dto.grantedMinutes })
          : { ...dto },
      );
      return row;
    });
  }

  async annualLeaveNotices(
    actor: AttendanceActor,
    query: AttendanceAnnualLeaveNoticePaginationQueryDto,
    mine: boolean,
  ) {
    const employeeId = mine
      ? (await requireEmployee(actor, this.db)).id
      : undefined;
    return this.pageAnnualLeaveNotices(
      await this.loadAnnualLeaveNotices(actor, employeeId),
      query,
    );
  }

  async exportAnnualLeaveNotices(
    actor: AttendanceActor,
    query: AttendanceAnnualLeaveNoticeExportQueryDto,
  ) {
    const { data, total } = this.pageAnnualLeaveNotices(
      await this.loadAnnualLeaveNotices(actor),
      Object.assign(
        new AttendanceAnnualLeaveNoticePaginationQueryDto(),
        query,
        {
          limit: ATTENDANCE_ANNUAL_LEAVE_NOTICE_EXPORT_MAX_ROWS,
          offset: 0,
        },
      ),
    );
    if (total > ATTENDANCE_ANNUAL_LEAVE_NOTICE_EXPORT_MAX_ROWS)
      throw badRequestError('attendanceAnnualLeaveNoticeExportTooLarge', {
        max: ATTENDANCE_ANNUAL_LEAVE_NOTICE_EXPORT_MAX_ROWS.toLocaleString(
          'en',
        ),
      });

    await this.db.transaction((tx) =>
      writeAudit(
        tx,
        actor,
        'annualLeaveNotice.export',
        actor.organizationId,
        exportAuditChanges(
          query,
          ATTENDANCE_ANNUAL_LEAVE_NOTICE_STRING_FILTER_FIELDS,
          total,
        ),
      ),
    );

    return data;
  }

  private pageAnnualLeaveNotices<
    Row extends {
      id: string;
      employeeName: string;
      periodStart: Date;
    },
  >(rows: Row[], query: AttendanceAnnualLeaveNoticePaginationQueryDto) {
    return pageInMemory(rows, query, {
      defaultSort: (first, second) =>
        second.periodStart.getTime() - first.periodStart.getTime() ||
        first.employeeName.localeCompare(second.employeeName),
      stringFields: ATTENDANCE_ANNUAL_LEAVE_NOTICE_STRING_FILTER_FIELDS,
      dateFields: ATTENDANCE_ANNUAL_LEAVE_NOTICE_DATE_FILTER_FIELDS,
      enumFields: ATTENDANCE_ANNUAL_LEAVE_NOTICE_ENUM_FILTER_FIELDS,
      numberFields: ATTENDANCE_ANNUAL_LEAVE_NOTICE_NUMBER_FILTER_FIELDS,
      textFields: ['employeeName', 'employeeEmail'],
    });
  }

  private async loadAnnualLeaveNotices(
    actor: AttendanceActor,
    employeeId?: string,
  ) {
    const [policy] = await this.db
      .select({ id: attendanceLeaveType.id })
      .from(attendanceLeaveType)
      .where(
        and(
          eq(attendanceLeaveType.organizationId, actor.organizationId),
          eq(attendanceLeaveType.statutoryKind, 'annual'),
        ),
      );
    if (!policy) return [];
    const employees = await this.db
      .select({
        ...getTableColumns(attendanceEmployee),
        email: user.email,
        name: user.name,
      })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(
        and(
          eq(attendanceEmployee.organizationId, actor.organizationId),
          employeeId ? eq(attendanceEmployee.id, employeeId) : undefined,
        ),
      );
    const employeeIds = employees.map((employee) => employee.id);
    if (!employees.length) return [];
    const [requests, hoursOf, deferrals, statements, notified] =
      await Promise.all([
        this.db
          .select({
            employeeId: attendanceRequest.employeeId,
            startsAt: attendanceRequest.startsAt,
            endsAt: attendanceRequest.endsAt,
            leaveMinutes: attendanceRequest.leaveMinutes,
          })
          .from(attendanceRequest)
          .where(
            and(
              inArray(attendanceRequest.employeeId, employeeIds),
              eq(attendanceRequest.leaveTypeId, policy.id),
              inArray(attendanceRequest.status, countedRequestStatuses),
            ),
          )
          .orderBy(asc(attendanceRequest.startsAt)),
        loadEmployeeHours(this.db, employees),
        annualLeaveDeferrals(this.db, employeeIds),
        this.db
          .select({
            employeeId: payrollStatement.employeeId,
            month: payrollStatement.month,
            paidOn: payrollStatement.paidOn,
            snapshot: payrollStatement.snapshot,
          })
          .from(payrollStatement)
          .where(
            and(
              inArray(payrollStatement.employeeId, employeeIds),
              eq(payrollStatement.status, 'published'),
            ),
          ),
        this.db
          .select({
            employeeId: attendanceAnnualLeaveNotice.employeeId,
            periodStart: attendanceAnnualLeaveNotice.periodStart,
            notifiedAt: attendanceAnnualLeaveNotice.notifiedAt,
          })
          .from(attendanceAnnualLeaveNotice)
          .where(inArray(attendanceAnnualLeaveNotice.employeeId, employeeIds)),
      ]);
    const now = new Date();
    return employees.flatMap((employee) => {
      const own = requests.filter(
        (request) => request.employeeId === employee.id,
      );
      const ownStatements = statements.filter(
        (statement) => statement.employeeId === employee.id,
      );
      const terminatedAt =
        employee.terminatedAt && employee.terminatedAt <= now
          ? employee.terminatedAt
          : null;
      return annualLeaveLedger(
        employee.hiredAt,
        terminatedAt ?? now,
        weeklyMinutesOf(hoursOf.get(employee.id)!),
        own,
        deferrals
          .filter((deferral) => deferral.employeeId === employee.id)
          .map((deferral) => deferral.periodStart),
      ).map((entry) => {
        const end =
          terminatedAt && entry.start < terminatedAt && entry.end > terminatedAt
            ? terminatedAt
            : entry.end;
        const settled = ownStatements.flatMap(({ month, paidOn, snapshot }) =>
          (snapshot.annualLeaveSettlements ?? [])
            .filter(
              (settlement) => settlement.startsAt === entry.start.toISOString(),
            )
            .map(({ amountCents, unusedMinutes }) => ({
              month,
              unusedMinutes,
              amountCents,
              paidOn,
            })),
        );
        const settlementMonth = platformDateString(end).slice(0, 7);
        // 結算明細存進 snapshot 之前發布的薪資單只有當月特休未休工資合計
        const legacy = settled.length
          ? []
          : ownStatements.flatMap(({ month, paidOn, snapshot }) => {
              const line = snapshot.lines.find(
                ({ code }) => code === 'annualLeavePay',
              );
              return !snapshot.annualLeaveSettlements &&
                month === settlementMonth &&
                line &&
                BigInt(line.amountCents) > 0n
                ? [
                    {
                      month,
                      unusedMinutes: null,
                      amountCents: line.amountCents,
                      paidOn,
                    },
                  ]
                : [];
            });
        const payouts = [...settled, ...legacy];
        const ongoing = end > now;
        return {
          id: `${employee.id}:${entry.start.toISOString()}`,
          employeeId: employee.id,
          employeeName: employee.name,
          employeeEmail: employee.email,
          periodStart: entry.start,
          periodEnd: end,
          ongoing,
          notifiedAt:
            notified.find(
              (notice) =>
                notice.employeeId === employee.id &&
                notice.periodStart.getTime() === entry.start.getTime(),
            )?.notifiedAt ?? null,
          grantedMinutes: entry.minutes,
          carriedInMinutes: entry.carriedInMinutes,
          usedMinutes: entry.usedMinutes,
          expiredMinutes: entry.expiredMinutes,
          unusedMinutes: entry.unusedMinutes,
          deferred: entry.deferred,
          settlement: ongoing
            ? ('ongoing' as const)
            : payouts.length
              ? ('paid' as const)
              : entry.deferred
                ? ('deferred' as const)
                : entry.unusedMinutes
                  ? ('unrecorded' as const)
                  : ('nothingUnused' as const),
          leaves: own
            .filter(
              (request) =>
                request.startsAt >= entry.start && request.startsAt < end,
            )
            .map(({ endsAt, leaveMinutes, startsAt }) => ({
              startsAt,
              endsAt,
              leaveMinutes: leaveMinutes ?? 0,
            })),
          payouts,
        };
      });
    });
  }

  async createAnnualLeaveDeferral(
    actor: AttendanceActor,
    dto: CreateAttendanceAnnualLeaveDeferralDto,
    restored?: RestoredRecord,
  ) {
    return (restored?.tx ?? this.db).transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const employee = await findEmployeeById(actor, tx, dto.employeeId);
      if (!employee) throw notFoundError();
      const periodStart = new Date(dto.periodStart);
      const period = annualLeaveLedger(
        employee.hiredAt,
        periodStart,
        weeklyMinutesOf(await loadOneEmployeeHours(tx, employee)),
      ).find((entry) => entry.start.getTime() === periodStart.getTime());
      if (
        !period ||
        (employee.terminatedAt && employee.terminatedAt <= period.end)
      )
        throw badRequestError('annualLeaveDeferralInvalid');
      await assertPayrollUnlocked(
        tx,
        actor.organizationId,
        employee.id,
        period.end,
        new Date(period.end.getTime() + 1),
      );
      const [row] = await tx
        .insert(attendanceAnnualLeaveDeferral)
        .values({
          id: restored?.id ?? randomUUID(),
          organizationId: actor.organizationId,
          employeeId: employee.id,
          periodStart,
          reason: dto.reason.trim(),
          createdBy: restored?.createdBy ?? actor.userId,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw conflictError('annualLeaveDeferralInvalid');
      await writeAudit(
        tx,
        actor,
        restored ? 'leaveBalance.redefer' : 'leaveBalance.defer',
        row.id,
        {
          employeeId: employee.id,
          periodStart: dto.periodStart,
          reason: row.reason,
        },
      );
      await restored?.finalize(tx);
      return row;
    });
  }

  async deleteAnnualLeaveDeferral(actor: AttendanceActor, id: string) {
    await this.deleteAnnualLeaveDeferrals(actor, [id]);
    return { id };
  }

  async deleteAnnualLeaveDeferrals(actor: AttendanceActor, ids: string[]) {
    await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      for (const id of ids) {
        await startDeletedRecordBatch(tx);
        const [row] = await tx
          .select({
            deferral: attendanceAnnualLeaveDeferral,
            employee: attendanceEmployee,
          })
          .from(attendanceAnnualLeaveDeferral)
          .innerJoin(
            attendanceEmployee,
            eq(attendanceEmployee.id, attendanceAnnualLeaveDeferral.employeeId),
          )
          .where(
            and(
              eq(attendanceAnnualLeaveDeferral.id, id),
              eq(
                attendanceAnnualLeaveDeferral.organizationId,
                actor.organizationId,
              ),
            ),
          );
        if (!row) throw notFoundError();
        const { deferral, employee } = row;
        const annualIds = new Set(
          (
            await tx
              .select({ id: attendanceLeaveType.id })
              .from(attendanceLeaveType)
              .where(
                and(
                  eq(attendanceLeaveType.organizationId, actor.organizationId),
                  eq(attendanceLeaveType.statutoryKind, 'annual'),
                ),
              )
          ).map(({ id }) => id),
        );
        const records = (
          await countedLeaves(
            tx,
            employee.id,
            anniversary(employee.hiredAt, 6),
            new Date('9999-12-31T00:00:00Z'),
          )
        ).filter(
          (record) => record.leaveTypeId && annualIds.has(record.leaveTypeId),
        );
        const ledger = annualLeaveLedger(
          employee.hiredAt,
          new Date(),
          weeklyMinutesOf(await loadOneEmployeeHours(tx, employee)),
          records,
          (await annualLeaveDeferrals(tx, [employee.id]))
            .filter((item) => item.id !== deferral.id)
            .map((item) => item.periodStart),
        );
        const index = ledger.findIndex(
          (entry) => entry.start.getTime() === deferral.periodStart.getTime(),
        );
        if (index >= 0)
          await assertPayrollUnlocked(
            tx,
            actor.organizationId,
            employee.id,
            ledger[index].end,
          );
        const next = index >= 0 ? ledger[index + 1] : undefined;
        if (next && next.usedMinutes > next.minutes)
          throw conflictError('annualLeaveDeferralInUse');
        await tx
          .delete(attendanceAnnualLeaveDeferral)
          .where(eq(attendanceAnnualLeaveDeferral.id, deferral.id));
        await writeAudit(tx, actor, 'leaveBalance.undefer', deferral.id, {
          employeeId: employee.id,
          periodStart: deferral.periodStart.toISOString(),
          reason: deferral.reason,
        });
      }
    });
  }

  private holidaySubstituteEmployees(actor: AttendanceActor) {
    return this.db
      .select({
        ...getTableColumns(attendanceEmployee),
        email: user.email,
        name: user.name,
      })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(eq(attendanceEmployee.organizationId, actor.organizationId));
  }

  async unresolvedHolidaySubstitutes(actor: AttendanceActor) {
    const year = toPlatformTime(new Date()).getUTCFullYear();
    const { owed, rows } = await loadHolidaySubstitutes(
      this.db,
      await this.holidaySubstituteEmployees(actor),
      `${year}-01-01`,
      `${year}-12-31`,
    );
    const designated = new Set(
      rows.map(({ employeeId, holidayDate }) => `${employeeId}:${holidayDate}`),
    );
    const undesignated = [...owed].flatMap(([employeeId, dates]) =>
      dates.filter((date) => !designated.has(`${employeeId}:${date}`)),
    );
    const unowed = rows.filter(
      ({ employeeId, holidayDate }) =>
        !owed.get(employeeId)?.includes(holidayDate),
    );
    return undesignated.length + unowed.length;
  }

  async holidaySubstitutes(
    actor: AttendanceActor,
    query: AttendanceHolidaySubstitutePaginationQueryDto,
  ) {
    return this.pageHolidaySubstitutes(
      await this.loadHolidaySubstitutes(actor, query.year),
      query,
    );
  }

  async exportHolidaySubstitutes(
    actor: AttendanceActor,
    query: AttendanceHolidaySubstituteExportQueryDto,
  ) {
    const { data, total } = this.pageHolidaySubstitutes(
      await this.loadHolidaySubstitutes(actor, query.year),
      Object.assign(
        new AttendanceHolidaySubstitutePaginationQueryDto(),
        query,
        {
          limit: ATTENDANCE_HOLIDAY_SUBSTITUTE_EXPORT_MAX_ROWS,
          offset: 0,
        },
      ),
    );
    if (total > ATTENDANCE_HOLIDAY_SUBSTITUTE_EXPORT_MAX_ROWS)
      throw badRequestError('attendanceHolidaySubstituteExportTooLarge', {
        max: ATTENDANCE_HOLIDAY_SUBSTITUTE_EXPORT_MAX_ROWS.toLocaleString('en'),
      });

    await this.db.transaction((tx) =>
      writeAudit(
        tx,
        actor,
        'holidaySubstitute.export',
        actor.organizationId,
        exportAuditChanges(
          query,
          ATTENDANCE_HOLIDAY_SUBSTITUTE_STRING_FILTER_FIELDS,
          total,
        ),
      ),
    );

    return data;
  }

  private pageHolidaySubstitutes<
    Row extends {
      id: string;
      employeeName: string;
      holidayDate: string;
    },
  >(rows: Row[], query: AttendanceHolidaySubstitutePaginationQueryDto) {
    return pageInMemory(rows, query, {
      defaultSort: (first, second) =>
        first.holidayDate.localeCompare(second.holidayDate) ||
        first.employeeName.localeCompare(second.employeeName),
      stringFields: ATTENDANCE_HOLIDAY_SUBSTITUTE_STRING_FILTER_FIELDS,
      dateFields: ATTENDANCE_HOLIDAY_SUBSTITUTE_DATE_FILTER_FIELDS,
      enumFields: [],
      numberFields: [],
      textFields: [
        'employeeName',
        'employeeEmail',
        'holidayName',
        'holidayDate',
      ],
    });
  }

  private async loadHolidaySubstitutes(actor: AttendanceActor, year: number) {
    const employees = await this.holidaySubstituteEmployees(actor);
    const { holidays, owed, rows } = await loadHolidaySubstitutes(
      this.db,
      employees,
      `${year}-01-01`,
      `${year}-12-31`,
    );
    const shifts = rows.length
      ? await this.db
          .select({
            id: attendanceShift.id,
            startsAt: attendanceShift.startsAt,
          })
          .from(attendanceShift)
          .where(
            inArray(
              attendanceShift.id,
              rows.map(({ shiftId }) => shiftId),
            ),
          )
      : [];
    const keys = new Set([
      ...[...owed].flatMap(([employeeId, dates]) =>
        dates.map((date) => `${employeeId}:${date}`),
      ),
      ...rows.map((row) => `${row.employeeId}:${row.holidayDate}`),
    ]);
    return [...keys].map((key) => {
      const [employeeId, holidayDate] = key.split(':');
      const substitute = rows.find(
        (row) =>
          row.employeeId === employeeId && row.holidayDate === holidayDate,
      );
      return {
        id: key,
        employeeId,
        employeeName:
          employees.find((employee) => employee.id === employeeId)?.name ?? '',
        employeeEmail:
          employees.find((employee) => employee.id === employeeId)?.email ?? '',
        holidayDate,
        holidayName:
          holidays
            .get(employeeId)
            ?.find((holiday) => holiday.date === holidayDate)?.name ?? '',
        owed: !!owed.get(employeeId)?.includes(holidayDate),
        substituteId: substitute?.id ?? null,
        substituteShiftId: substitute?.shiftId ?? null,
        substituteStartsAt:
          shifts.find((shift) => shift.id === substitute?.shiftId)?.startsAt ??
          null,
      };
    });
  }

  async createHolidaySubstitute(
    actor: AttendanceActor,
    dto: CreateAttendanceHolidaySubstituteDto,
    restored?: RestoredRecord,
  ) {
    return (restored?.tx ?? this.db).transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const employee = await findEmployeeById(actor, tx, dto.employeeId);
      const [shift] = await tx
        .select()
        .from(attendanceShift)
        .where(
          and(
            eq(attendanceShift.id, dto.shiftId),
            eq(attendanceShift.employeeId, dto.employeeId),
            ne(attendanceShift.status, 'cancelled'),
          ),
        );
      if (!employee || !shift) throw notFoundError();
      const { owed } = await loadHolidaySubstitutes(
        tx,
        [employee],
        dto.holidayDate,
        dto.holidayDate,
      );
      if (
        !owed.get(employee.id)?.includes(dto.holidayDate) ||
        shift.dayKind !== 'workday'
      )
        throw badRequestError('holidaySubstituteInvalid');
      await assertNoAnnualLeaveOnDates(tx, employee.id, [
        platformDateString(shift.startsAt),
      ]);
      await assertPayrollUnlocked(
        tx,
        actor.organizationId,
        employee.id,
        shift.startsAt,
      );
      await this.deleteCancelledHolidaySubstitute(
        tx,
        actor,
        employee.id,
        dto.holidayDate,
      );
      const [row] = await tx
        .insert(attendanceHolidaySubstitute)
        .values({
          id: restored?.id ?? randomUUID(),
          organizationId: actor.organizationId,
          employeeId: employee.id,
          holidayDate: dto.holidayDate,
          shiftId: shift.id,
          createdBy: restored?.createdBy ?? actor.userId,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw conflictError('holidaySubstituteInvalid');
      await tx
        .update(attendanceShift)
        .set({ dayKind: 'holiday' })
        .where(
          and(
            eq(attendanceShift.employeeId, employee.id),
            eq(attendanceShift.dayKind, 'workday'),
            eq(shiftStartDate, platformDateString(shift.startsAt)),
          ),
        );
      await writeAudit(
        tx,
        actor,
        restored ? 'holidaySubstitute.restore' : 'holidaySubstitute.create',
        row.id,
        {
          employeeId: employee.id,
          holidayDate: dto.holidayDate,
          shiftId: shift.id,
        },
      );
      await restored?.finalize(tx);
      return { id: row.id };
    });
  }

  private async deleteCancelledHolidaySubstitute(
    tx: Transaction,
    actor: AttendanceActor,
    employeeId: string,
    holidayDate: string,
  ) {
    const [substitute] = await tx
      .select({
        id: attendanceHolidaySubstitute.id,
        shiftId: attendanceHolidaySubstitute.shiftId,
      })
      .from(attendanceHolidaySubstitute)
      .innerJoin(
        attendanceShift,
        eq(attendanceShift.id, attendanceHolidaySubstitute.shiftId),
      )
      .where(
        and(
          eq(attendanceHolidaySubstitute.employeeId, employeeId),
          eq(attendanceHolidaySubstitute.holidayDate, holidayDate),
          eq(attendanceShift.status, 'cancelled'),
        ),
      );
    if (!substitute) return;
    await startDeletedRecordBatch(tx);
    await tx
      .delete(attendanceHolidaySubstitute)
      .where(eq(attendanceHolidaySubstitute.id, substitute.id));
    await writeAudit(tx, actor, 'holidaySubstitute.delete', substitute.id, {
      employeeId,
      holidayDate,
      shiftId: substitute.shiftId,
    });
  }

  async deleteHolidaySubstitute(actor: AttendanceActor, id: string) {
    await this.deleteHolidaySubstitutes(actor, [id]);
    return { id };
  }

  async deleteHolidaySubstitutes(actor: AttendanceActor, ids: string[]) {
    await this.db.transaction(async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      for (const id of ids) {
        await startDeletedRecordBatch(tx);
        const [row] = await tx
          .select({
            substitute: attendanceHolidaySubstitute,
            shiftStartsAt: attendanceShift.startsAt,
            terminatedAt: attendanceEmployee.terminatedAt,
            indigenousHolidays: attendanceEmployee.indigenousHolidays,
          })
          .from(attendanceHolidaySubstitute)
          .innerJoin(
            attendanceShift,
            eq(attendanceShift.id, attendanceHolidaySubstitute.shiftId),
          )
          .innerJoin(
            attendanceEmployee,
            eq(attendanceEmployee.id, attendanceHolidaySubstitute.employeeId),
          )
          .where(
            and(
              eq(attendanceHolidaySubstitute.id, id),
              eq(
                attendanceHolidaySubstitute.organizationId,
                actor.organizationId,
              ),
            ),
          );
        if (!row) throw notFoundError();
        const { substitute, shiftStartsAt, terminatedAt, indigenousHolidays } =
          row;
        // 離職最後一期的結算已確認補假都指定了，發布後撤銷會讓它失真
        for (const at of terminatedAt
          ? [shiftStartsAt, new Date(terminatedAt.getTime() - 1)]
          : [shiftStartsAt])
          await assertPayrollUnlocked(
            tx,
            actor.organizationId,
            substitute.employeeId,
            at,
          );
        await tx
          .delete(attendanceHolidaySubstitute)
          .where(eq(attendanceHolidaySubstitute.id, id));
        const shiftDate = platformDateString(shiftStartsAt);
        const stillHolidays = await holidayDatesAmong(
          tx,
          { id: substitute.employeeId, indigenousHolidays },
          [shiftDate],
        );
        if (!stillHolidays.has(shiftDate))
          await tx
            .update(attendanceShift)
            .set({ dayKind: 'workday' })
            .where(
              and(
                eq(attendanceShift.employeeId, substitute.employeeId),
                eq(attendanceShift.dayKind, 'holiday'),
                eq(shiftStartDate, shiftDate),
              ),
            );
        await writeAudit(tx, actor, 'holidaySubstitute.delete', id, {
          employeeId: substitute.employeeId,
          holidayDate: substitute.holidayDate,
          shiftId: substitute.shiftId,
        });
      }
    });
  }
}
