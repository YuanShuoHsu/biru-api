import { and, asc, eq, gte, inArray, lt, ne } from 'drizzle-orm';

import { platformDateString } from '../common/constants/timezone.js';
import {
  type AttendanceDayKind,
  attendanceEvent,
  attendanceRequest,
  attendanceShift,
} from '../db/schema/attendance.js';
import type { PayrollBlocker } from '../db/schema/payroll.js';

import type { Transaction } from '../attendance/attendance-audit.js';
import {
  blockingRequestStatuses,
  type ScheduledShift,
  scheduledWorkSeconds,
  type TimeInterval,
  totalMs,
} from '../attendance/attendance-rules.js';
import {
  loadCountedLeaves,
  plannedShiftSeconds,
  plannedWorkDays,
  withPunchedIntervals,
} from '../attendance/overtime-limit.js';
import {
  loadSiblingEmployees,
  loadStoreTravelMinutes,
  storeTravels,
} from '../attendance/sibling-stores.js';

const shiftColumns = {
  id: attendanceShift.id,
  organizationId: attendanceShift.organizationId,
  employeeId: attendanceShift.employeeId,
  startsAt: attendanceShift.startsAt,
  endsAt: attendanceShift.endsAt,
  breaks: attendanceShift.breaks,
  paidBreak: attendanceShift.paidBreak,
  dayKind: attendanceShift.dayKind,
};

// 例假、休息日與假日排了班卻沒來上班不是缺勤，沒有打卡就是沒有工時
const withoutUnworkedDayOffs = async <
  T extends {
    id: string;
    dayKind: AttendanceDayKind;
    endsAt: Date;
    punched?: TimeInterval[];
  },
>(
  tx: Transaction,
  shifts: T[],
): Promise<T[]> => {
  const unpunched = shifts
    .filter(
      ({ dayKind, endsAt, punched }) =>
        dayKind !== 'workday' && !punched && endsAt <= new Date(),
    )
    .map(({ id }) => id);
  if (!unpunched.length) return shifts;
  const recorded = [
    ...(await tx
      .select({ shiftId: attendanceEvent.shiftId })
      .from(attendanceEvent)
      .where(inArray(attendanceEvent.shiftId, unpunched))),
    ...(await tx
      .select({ shiftId: attendanceRequest.shiftId })
      .from(attendanceRequest)
      .where(
        and(
          inArray(attendanceRequest.shiftId, unpunched),
          eq(attendanceRequest.kind, 'correction'),
          inArray(attendanceRequest.status, blockingRequestStatuses),
        ),
      )),
  ];
  return shifts.map((shift) =>
    unpunched.includes(shift.id) &&
    !recorded.some(({ shiftId }) => shiftId === shift.id)
      ? { ...shift, punched: [] }
      : shift,
  );
};

export async function loadOtherStoreWork(
  tx: Transaction,
  employee: { id: string; organizationId: string },
  from: Date,
  to: Date,
) {
  const siblings = await loadSiblingEmployees(tx, [employee.id]);
  if (!siblings.length) return null;
  const rows = await tx
    .select(shiftColumns)
    .from(attendanceShift)
    .where(
      and(
        inArray(
          attendanceShift.employeeId,
          siblings.map(({ employeeId }) => employeeId),
        ),
        ne(attendanceShift.status, 'cancelled'),
        gte(attendanceShift.startsAt, from),
        lt(attendanceShift.startsAt, to),
      ),
    )
    .orderBy(asc(attendanceShift.startsAt), asc(attendanceShift.id));
  const sameEmployerIds = siblings
    .filter(({ sameEmployer }) => sameEmployer)
    .map(({ employeeId }) => employeeId);
  const isSameEmployer = ({ employeeId }: { employeeId: string }) =>
    sameEmployerIds.includes(employeeId);
  const shifts = await withoutUnworkedDayOffs(
    tx,
    await withPunchedIntervals(tx, rows.filter(isSameEmployer)),
  );
  const overtime = shifts.length
    ? await tx
        .select({
          shiftId: attendanceRequest.shiftId,
          startsAt: attendanceRequest.startsAt,
          endsAt: attendanceRequest.endsAt,
          status: attendanceRequest.status,
        })
        .from(attendanceRequest)
        .where(
          and(
            inArray(
              attendanceRequest.shiftId,
              shifts.map(({ id }) => id),
            ),
            eq(attendanceRequest.kind, 'overtime'),
            inArray(attendanceRequest.status, blockingRequestStatuses),
          ),
        )
    : [];
  return {
    shifts,
    overtime,
    leaves: shifts.length
      ? await loadCountedLeaves(tx, sameEmployerIds, from, to)
      : [],
    otherEmployerShifts: rows.filter((shift) => !isSameEmployer(shift)),
    travelMinutes: await loadStoreTravelMinutes(tx, [
      employee.organizationId,
      ...siblings
        .filter(({ sameEmployer }) => sameEmployer)
        .map(({ organizationId }) => organizationId),
    ]),
  };
}

export type OtherStoreWork = NonNullable<
  Awaited<ReturnType<typeof loadOtherStoreWork>>
>;

interface OwnShift extends ScheduledShift {
  id: string;
  organizationId: string;
  punched: TimeInterval[];
}

export interface SharedDay {
  // 當天先上班的門市先計，後面的門市接著算加班級距
  earlierSeconds: number;
  earlierScheduledSeconds: number;
  otherSeconds: number;
  travels: TimeInterval[];
  blockers: PayrollBlocker[];
}

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=19
export function sharedDayWork(
  own: OwnShift[],
  { shifts, overtime, leaves, travelMinutes }: OtherStoreWork,
): SharedDay | null {
  const date = platformDateString(own[0].startsAt);
  const others = shifts.filter(
    ({ startsAt }) => platformDateString(startsAt) === date,
  );
  if (!others.length) return null;
  const seconds = new Map(
    others.map((shift) => [
      shift.id,
      plannedShiftSeconds(shift, overtime, leaves),
    ]),
  );
  const travels = storeTravels(
    [...own, ...others.filter(({ id }) => seconds.get(id)! > 0)],
    travelMinutes,
  );
  const travelOf = (shiftId: string) =>
    travels
      .filter((travel) => travel.shiftId === shiftId)
      .map(({ interval }) => interval);
  const ownStart = Math.min(...own.map(({ startsAt }) => startsAt.getTime()));
  const storeStart = (organizationId: string) =>
    Math.min(
      ...others
        .filter((shift) => shift.organizationId === organizationId)
        .map(({ startsAt }) => startsAt.getTime()),
    );
  const workedSeconds = (rows: typeof others) =>
    rows.reduce(
      (sum, { id }) =>
        sum + seconds.get(id)! + Math.floor(totalMs(travelOf(id)) / 1000),
      0,
    );
  const earlier = others.filter(
    ({ organizationId }) => storeStart(organizationId) < ownStart,
  );
  const blockers: PayrollBlocker[] = [];
  if (
    others.some(({ id, punched }) => !punched && seconds.get(id)! > 0) ||
    overtime.some(
      ({ shiftId, status }) =>
        status !== 'approved' && others.some(({ id }) => id === shiftId),
    )
  )
    blockers.push('otherStoreAttendancePending');
  if (travels.some(({ minutes }) => minutes === null))
    blockers.push('storeTravelTimeRequired');
  return {
    earlierSeconds: workedSeconds(earlier),
    earlierScheduledSeconds: earlier.reduce(
      (sum, shift) => sum + scheduledWorkSeconds(shift),
      0,
    ),
    otherSeconds: workedSeconds(others),
    travels: own.flatMap(({ id }) => travelOf(id)),
    blockers,
  };
}

export const otherStoreOnlyDays = (
  { shifts, overtime, leaves, travelMinutes }: OtherStoreWork,
  ownDates: ReadonlySet<string>,
) =>
  plannedWorkDays(shifts, overtime, leaves, travelMinutes).filter(
    ({ date }) => !ownDates.has(date),
  );
