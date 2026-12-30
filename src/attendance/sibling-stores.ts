import { and, eq, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';

import {
  DAY_MS,
  PLATFORM_TIMEZONE,
  platformDateString,
  platformMidnight,
} from '../common/constants/timezone.js';
import {
  attendanceEmployee,
  attendanceShift,
  attendanceStoreTravel,
} from '../db/schema/attendance.js';
import {
  organization,
  organizationOperatingType,
} from '../db/schema/organizations.js';
import {
  payrollStatement,
  payrollWithholdingUnit,
} from '../db/schema/payroll.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { lockUsers, type Transaction } from './attendance-audit.js';
import { conflictError } from './attendance-errors.js';
import type { TimeInterval } from './attendance-rules.js';

type Reader = Pick<DrizzleDB, 'select'>;

const ownEmployee = alias(attendanceEmployee, 'own_employee');

const isDirect = (organizationId: AnyPgColumn) =>
  sql`EXISTS (SELECT 1 FROM ${organizationOperatingType} kind
    WHERE kind.organization_id = ${organizationId}
      AND kind.operating_type = 'direct')`;

// 直營門市都是品牌公司僱用；加盟門市以扣繳單位統編判斷是不是同一個加盟主
const sameEmployer = sql<boolean>`(
  (${isDirect(ownEmployee.organizationId)} AND ${isDirect(attendanceEmployee.organizationId)})
  OR EXISTS (SELECT 1 FROM ${payrollWithholdingUnit} own_unit
    JOIN ${payrollWithholdingUnit} other_unit
      ON other_unit.business_number = own_unit.business_number
    WHERE own_unit.organization_id = ${ownEmployee.organizationId}
      AND other_unit.organization_id = ${attendanceEmployee.organizationId}))`;

export const loadSiblingEmployees = (db: Reader, employeeIds: string[]) =>
  db
    .select({
      ownId: ownEmployee.id,
      userId: ownEmployee.userId,
      employeeId: attendanceEmployee.id,
      organizationId: attendanceEmployee.organizationId,
      organizationName: organization.name,
      sameEmployer,
    })
    .from(ownEmployee)
    .innerJoin(
      attendanceEmployee,
      and(
        eq(attendanceEmployee.userId, ownEmployee.userId),
        ne(attendanceEmployee.organizationId, ownEmployee.organizationId),
      ),
    )
    .innerJoin(
      organization,
      eq(organization.id, attendanceEmployee.organizationId),
    )
    .where(inArray(ownEmployee.id, employeeIds));

export type SiblingEmployee = Awaited<
  ReturnType<typeof loadSiblingEmployees>
>[number];

export const loadSameEmployerSiblings = async (
  db: Reader,
  employeeIds: string[],
) =>
  (await loadSiblingEmployees(db, employeeIds)).filter(
    (sibling) => sibling.sameEmployer,
  );

// 各店只鎖自己的門市，兩間店同時替同一位員工排班時要再鎖這個人
export const lockSharedEmployees = async (
  tx: Transaction,
  employeeIds: string[],
) => {
  const siblings = await loadSiblingEmployees(tx, employeeIds);
  await lockUsers(
    tx,
    siblings.map(({ userId }) => userId),
  );
  return siblings;
};

const travelKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

export type StoreTravelMinutes = ReadonlyMap<string, number>;

export const loadStoreTravelMinutes = async (
  db: Reader,
  organizationIds: string[],
): Promise<StoreTravelMinutes> => {
  const ids = [...new Set(organizationIds)];
  if (ids.length < 2) return new Map();
  const rows = await db
    .select()
    .from(attendanceStoreTravel)
    .where(
      and(
        inArray(attendanceStoreTravel.organizationId, ids),
        inArray(attendanceStoreTravel.otherOrganizationId, ids),
      ),
    );
  return new Map(
    rows.map(({ organizationId, otherOrganizationId, minutes }) => [
      travelKey(organizationId, otherOrganizationId),
      minutes,
    ]),
  );
};

export const storeTravelMinutes = (
  travelMinutes: StoreTravelMinutes,
  organizationId: string,
  otherOrganizationId: string,
) => travelMinutes.get(travelKey(organizationId, otherOrganizationId)) ?? null;

export interface StoreShift {
  id: string;
  organizationId?: string;
  startsAt: Date;
  endsAt: Date;
  punched?: TimeInterval[];
}

export interface StoreTravel {
  shiftId: string;
  fromShiftId: string;
  minutes: number | null;
  gapMs: number;
  interval: TimeInterval;
}

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=19
export const storeTravels = (
  shifts: StoreShift[],
  travelMinutes: StoreTravelMinutes,
): StoreTravel[] => {
  const worked = shifts
    .map((shift) => ({
      shift,
      start: shift.punched
        ? Math.min(...shift.punched.map(({ start }) => start))
        : shift.startsAt.getTime(),
      end: shift.punched
        ? Math.max(...shift.punched.map(({ end }) => end))
        : shift.endsAt.getTime(),
    }))
    .filter(({ start, end }) => start < end)
    .sort((a, b) => a.start - b.start);
  return worked.flatMap(({ shift, start }, index) => {
    const previous = worked[index - 1];
    if (
      !previous?.shift.organizationId ||
      !shift.organizationId ||
      previous.shift.organizationId === shift.organizationId ||
      platformDateString(previous.shift.startsAt) !==
        platformDateString(shift.startsAt)
    )
      return [];
    const minutes = storeTravelMinutes(
      travelMinutes,
      previous.shift.organizationId,
      shift.organizationId,
    );
    const gapMs = Math.max(0, start - previous.end);
    return [
      {
        shiftId: shift.id,
        fromShiftId: previous.shift.id,
        minutes,
        gapMs,
        interval: {
          start: start - Math.min(gapMs, (minutes ?? 0) * 60_000),
          end: start,
        },
      },
    ];
  });
};

// 他店已發布的薪資單用到這天的工時計算加班費，發布後就不能再改
export const assertOtherStorePayrollUnlocked = async (
  tx: Transaction,
  employeeId: string,
  { startsAt, endsAt }: { startsAt: Date; endsAt: Date },
) => {
  const siblings = (await lockSharedEmployees(tx, [employeeId])).filter(
    (sibling) => sibling.sameEmployer,
  );
  if (!siblings.length) return;
  const [published] = await tx
    .select({ id: payrollStatement.id })
    .from(payrollStatement)
    .innerJoin(
      attendanceShift,
      eq(attendanceShift.employeeId, payrollStatement.employeeId),
    )
    .where(
      and(
        inArray(
          payrollStatement.employeeId,
          siblings.map((sibling) => sibling.employeeId),
        ),
        eq(payrollStatement.status, 'published'),
        ne(attendanceShift.status, 'cancelled'),
        gte(
          attendanceShift.startsAt,
          new Date(platformMidnight(startsAt.getTime())),
        ),
        lt(
          attendanceShift.startsAt,
          new Date(platformMidnight(endsAt.getTime() - 1) + DAY_MS),
        ),
        or(
          eq(
            payrollStatement.month,
            sql`to_char(${attendanceShift.startsAt} AT TIME ZONE ${PLATFORM_TIMEZONE}, 'YYYY-MM')`,
          ),
          eq(
            payrollStatement.month,
            sql`to_char(${attendanceShift.endsAt} AT TIME ZONE ${PLATFORM_TIMEZONE}, 'YYYY-MM')`,
          ),
        ),
      ),
    )
    .limit(1);
  if (published) throw conflictError('otherStorePayrollLocked');
};
