import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  countDistinct,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';

import {
  DAY_MS,
  platformDateString,
  platformDayNumber,
  PLATFORM_UTC_OFFSET_MS,
  STORE_UTC_OFFSET,
} from '../common/constants/timezone.js';
import {
  attendanceEmployee,
  attendanceRequest,
  attendanceShift,
} from '../db/schema/attendance.js';
import { team, teamMember } from '../db/schema/organizations.js';
import { order } from '../db/schema/orders.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  businessDayOf,
  loadOpeningCalendar,
} from '../inventory/offer-daily-limit.js';
import { isCountedOrder } from '../orders/counted-orders.js';
import {
  HOUR_MS,
  hourStart,
  loadHourlyOrders,
} from '../orders/hourly-orders.js';
import { observedPace } from '../orders/prep-estimate.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  countedRequestStatuses,
  type ScheduledShift,
  scheduledLeaveSeconds,
  scheduledWorkSeconds,
} from './attendance-rules.js';
import { groupBy } from './attendance-shifts.service.js';
import type { AttendanceStaffingForecastQueryDto } from './dto/attendance-staffing-forecast.dto.js';
import {
  oneDecimal,
  sameWeekdayHours,
  staffCapacity,
  staffingDemand,
} from './staffing-demand.js';

const CAPACITY_WINDOW_MS = 8 * 7 * DAY_MS;

const platformHourOf = (time: number) =>
  Math.floor((time + PLATFORM_UTC_OFFSET_MS) / HOUR_MS);

const add = <K>(totals: Map<K, number>, key: K, value: number) =>
  totals.set(key, (totals.get(key) ?? 0) + value);

interface Leave {
  startsAt: Date;
  endsAt: Date;
}

const leaveSeconds = (
  shift: ScheduledShift,
  leaves: Leave[],
  from: number,
  to: number,
) =>
  scheduledLeaveSeconds(
    shift,
    leaves.map(({ startsAt, endsAt }) => ({
      startsAt: new Date(Math.max(startsAt.getTime(), from)),
      endsAt: new Date(Math.min(endsAt.getTime(), to)),
    })),
  );

const withLeaves = <T extends { employeeId: string }>(
  shifts: T[],
  leaves: (Leave & { employeeId: string })[],
) => {
  const leavesByEmployee = groupBy(leaves, (leave) => leave.employeeId);

  return shifts.map((shift) => ({
    ...shift,
    leaves: leavesByEmployee.get(shift.employeeId) ?? [],
  }));
};

const staffHours = (
  shifts: (ScheduledShift & { teamId: string | null; leaves: Leave[] })[],
) => {
  const total = new Map<number, number>();
  const byTeam = new Map<string, number>();
  for (const shift of shifts)
    for (
      let hour = platformHourOf(shift.startsAt.getTime());
      hourStart(hour) < shift.endsAt.getTime();
      hour++
    ) {
      const [from, to] = [hourStart(hour), hourStart(hour + 1)];
      const hours =
        (scheduledWorkSeconds(shift, from, to) -
          leaveSeconds(shift, shift.leaves, from, to)) /
        3600;
      add(total, hour, hours);
      if (shift.teamId) add(byTeam, `${shift.teamId}:${hour}`, hours);
    }
  return { total, byTeam };
};

@Injectable()
export class AttendanceStaffingService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  private shifts(from: number, to: number, organizationId?: string) {
    return this.db
      .select({
        employeeId: attendanceShift.employeeId,
        organizationId: attendanceShift.organizationId,
        teamId: attendanceShift.teamId,
        startsAt: attendanceShift.startsAt,
        endsAt: attendanceShift.endsAt,
        breaks: attendanceShift.breaks,
        paidBreak: attendanceShift.paidBreak,
      })
      .from(attendanceShift)
      .where(
        and(
          ne(attendanceShift.status, 'cancelled'),
          organizationId
            ? eq(attendanceShift.organizationId, organizationId)
            : undefined,
          gt(attendanceShift.endsAt, new Date(from)),
          lt(attendanceShift.startsAt, new Date(to)),
        ),
      );
  }

  private leaves(from: number, to: number, organizationId?: string) {
    return this.db
      .select({
        employeeId: attendanceRequest.employeeId,
        startsAt: attendanceRequest.startsAt,
        endsAt: attendanceRequest.endsAt,
      })
      .from(attendanceRequest)
      .where(
        and(
          organizationId
            ? eq(attendanceRequest.organizationId, organizationId)
            : undefined,
          eq(attendanceRequest.kind, 'leave'),
          inArray(attendanceRequest.status, countedRequestStatuses),
          gt(attendanceRequest.endsAt, new Date(from)),
          lt(attendanceRequest.startsAt, new Date(to)),
        ),
      );
  }

  private teams(organizationId: string, from: number, to: number) {
    return this.db
      .select({
        teamId: team.id,
        teamName: team.name,
        available: countDistinct(attendanceEmployee.id),
      })
      .from(team)
      .leftJoin(teamMember, eq(teamMember.teamId, team.id))
      .leftJoin(
        attendanceEmployee,
        and(
          eq(attendanceEmployee.userId, teamMember.userId),
          eq(attendanceEmployee.organizationId, team.organizationId),
          lt(attendanceEmployee.hiredAt, new Date(to)),
          or(
            isNull(attendanceEmployee.terminatedAt),
            gt(attendanceEmployee.terminatedAt, new Date(from)),
          ),
        ),
      )
      .where(eq(team.organizationId, organizationId))
      .groupBy(team.id)
      .orderBy(asc(team.name), asc(team.id));
  }

  private readyOrders(organizationIds: string[], from: number, to: number) {
    return this.db
      .select({
        sellerId: order.sellerId,
        readyAt: order.readyAt,
        startedAt:
          sql`COALESCE(${order.paymentDate}, ${order.orderDate})`.mapWith(
            order.orderDate,
          ),
      })
      .from(order)
      .where(
        and(
          isCountedOrder,
          inArray(order.sellerId, organizationIds),
          gte(order.readyAt, new Date(from)),
          lt(order.readyAt, new Date(to)),
        ),
      );
  }

  async forecast(
    { organizationId }: AttendanceActor,
    { week }: AttendanceStaffingForecastQueryDto,
  ) {
    const firstDay = platformDayNumber(
      new Date(`${week}T00:00:00${STORE_UTC_OFFSET}`).getTime(),
    );
    const dates = Array.from({ length: 7 }, (_, index) =>
      platformDateString(new Date((firstDay + index) * DAY_MS)),
    );
    const now = Date.now();
    const nowHour = platformHourOf(now);
    const capacityFrom = now - CAPACITY_WINDOW_MS;
    const candidates = Array.from(
      { length: 9 * 24 },
      (_, index) => (firstDay - 1) * 24 + index,
    );
    const sampleHours = candidates.flatMap((hour) =>
      sameWeekdayHours(hour, nowHour),
    );
    const fromHour = Math.min(...sampleHours);
    const toHour = Math.max(...sampleHours) + 1;
    const [fromDay, toDay] = [
      Math.floor(fromHour / 24),
      Math.ceil(toHour / 24),
    ];
    const weekTo = hourStart((firstDay + 7) * 24);

    const calendar = await loadOpeningCalendar(
      this.db,
      organizationId,
      hourStart(fromHour),
      weekTo,
    );
    const businessDay = businessDayOf(calendar);
    const middleOf = (hour: number) => hourStart(hour) + HOUR_MS / 2;
    const isOpen = (hour: number) =>
      calendar.isOpenAt(new Date(middleOf(hour)));

    const [historyFrom, historyTo] = [
      Math.min(hourStart(fromHour), capacityFrom),
      Math.max(hourStart(toHour), now),
    ];
    const [storeRows, shifts, leaves, weekShifts, weekLeaves, teams] =
      await Promise.all([
        loadHourlyOrders(this.db, organizationId, fromDay, toDay, {
          at: order.readyAt,
          where: isCountedOrder,
        }),
        this.shifts(historyFrom, historyTo),
        this.leaves(historyFrom, historyTo),
        this.shifts(hourStart(candidates[0]), weekTo + DAY_MS, organizationId),
        this.leaves(hourStart(candidates[0]), weekTo + DAY_MS, organizationId),
        this.teams(organizationId, hourStart(firstDay * 24), weekTo),
      ]);
    const staffedShifts = withLeaves(shifts, leaves);
    const shiftsByStore = new Map<string, typeof staffedShifts>();
    for (const shift of staffedShifts) {
      const storeShifts = shiftsByStore.get(shift.organizationId);
      if (storeShifts) storeShifts.push(shift);
      else shiftsByStore.set(shift.organizationId, [shift]);
    }
    const staffedStores = [...shiftsByStore.keys()];
    const brandRows = staffedStores.length
      ? await loadHourlyOrders(this.db, null, fromDay, toDay, {
          at: order.readyAt,
          where: and(isCountedOrder, inArray(order.sellerId, staffedStores)),
          countStores: true,
        })
      : [];
    const storeOrders = new Map(storeRows.map((row) => [row.hour, row]));
    const brandOrders = new Map(brandRows.map((row) => [row.hour, row]));
    const storeStaff = staffHours(shiftsByStore.get(organizationId) ?? []);
    const scheduled = staffHours(withLeaves(weekShifts, weekLeaves));

    const pacesOf = async (stores: string[]) => {
      if (!stores.length) return [];
      const readyByStore = new Map<
        string,
        { readyAt: Date; startedAt: Date }[]
      >();
      for (const { sellerId, readyAt, startedAt } of await this.readyOrders(
        stores,
        capacityFrom,
        now,
      ))
        if (readyAt) {
          const storeReady = readyByStore.get(sellerId);
          if (storeReady) storeReady.push({ readyAt, startedAt });
          else readyByStore.set(sellerId, [{ readyAt, startedAt }]);
        }
      return stores.flatMap((store) => {
        const onShift =
          store === organizationId
            ? storeStaff.total
            : staffHours(shiftsByStore.get(store) ?? []).total;
        const pace = observedPace(
          readyByStore.get(store) ?? [],
          (readyAt) => onShift.get(platformHourOf(readyAt.getTime())) ?? 0,
        );
        return pace ? [pace] : [];
      });
    };
    const [storePace = null] = shiftsByStore.has(organizationId)
      ? await pacesOf([organizationId])
      : [];
    const capacity = staffCapacity(
      storePace,
      storePace
        ? []
        : await pacesOf(
            staffedStores.filter((store) => store !== organizationId),
          ),
    );
    const firstOrderDay = Math.min(
      ...storeRows.map(({ hour }) => Math.floor(hour / 24)),
    );

    const forecastAt = (hour: number) => {
      const samples = sameWeekdayHours(hour, nowHour);
      const demand = staffingDemand(
        {
          storeOrders: samples
            .filter(
              (sample) =>
                Math.floor(sample / 24) >= firstOrderDay && isOpen(sample),
            )
            .map((sample) => storeOrders.get(sample)?.orders ?? 0),
          brandOrdersPerStore: samples.flatMap((sample) => {
            const row = brandOrders.get(sample);
            return row ? [row.orders / row.stores!] : [];
          }),
        },
        capacity,
        teams.map((supply) => ({
          ...supply,
          scheduledHours: samples.reduce(
            (total, sample) =>
              total +
              (storeStaff.byTeam.get(`${supply.teamId}:${sample}`) ?? 0),
            0,
          ),
        })),
      );
      return {
        startsAt: new Date(hourStart(hour)),
        ...demand,
        scheduledStaff: oneDecimal(scheduled.total.get(hour) ?? 0),
        teams: demand.teams.map((demandedTeam) => ({
          ...demandedTeam,
          scheduledStaff: oneDecimal(
            scheduled.byTeam.get(`${demandedTeam.teamId}:${hour}`) ?? 0,
          ),
        })),
      };
    };

    return {
      days: dates.map((date) => ({
        date,
        hours: candidates
          .filter(
            (hour) => isOpen(hour) && businessDay.of(middleOf(hour)) === date,
          )
          .map(forecastAt),
      })),
    };
  }
}
