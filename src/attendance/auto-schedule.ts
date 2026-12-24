import { HOUR_MS, hourStart } from '../orders/hourly-orders.js';

import { scheduledWorkSeconds } from './attendance-rules.js';
import { scheduledBreaks } from './shift-intervals.js';

// 正常工時每日 8 小時、每週 40 小時：https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=30
export const NORMAL_DAILY_WORK_SECONDS = 8 * 3600;

export const NORMAL_WEEKLY_WORK_SECONDS = 40 * 3600;

const MIN_SHIFT_HOURS = 4;

const IDLE_HOUR_COST = 0.5;

const EPSILON = 1e-6;

export interface StaffShortfall {
  teamId: string | null;
  hour: number;
  missing: number;
}

export interface HourRange {
  teamId: string | null;
  fromHour: number;
  toHour: number;
}

export interface ScheduleCandidate {
  id: string;
  teamIds: Set<string>;
  availableHours: Set<number>;
  weeklySeconds: (hour: number) => number;
  canWork: (range: HourRange) => boolean;
  assign: (range: HourRange) => void;
}

export interface PlannedRange extends HourRange {
  employeeId: string;
}

export const shiftOfHours = ({
  fromHour,
  toHour,
}: Pick<HourRange, 'fromHour' | 'toHour'>) => {
  const interval = {
    startsAt: new Date(hourStart(fromHour)),
    endsAt: new Date(hourStart(toHour)),
  };
  return { ...interval, breaks: scheduledBreaks(interval), paidBreak: false };
};

const staffPerHour = (length: number) => {
  const shift = shiftOfHours({ fromHour: 0, toHour: length });
  return Array.from(
    { length },
    (_, index) =>
      scheduledWorkSeconds(
        shift,
        hourStart(index),
        hourStart(index) + HOUR_MS,
      ) / 3600,
  );
};

const sum = (values: number[]) =>
  values.reduce((total, value) => total + value, 0);

const SHIFT_PATTERNS = Array.from({ length: 24 }, (_, index) =>
  staffPerHour(index + 1),
).filter((pattern) => sum(pattern) * 3600 <= NORMAL_DAILY_WORK_SECONDS);

const MAX_SHIFT_HOURS = SHIFT_PATTERNS.length;

const contiguousRange = (hour: number, includes: (hour: number) => boolean) => {
  let fromHour = hour;
  let toHour = hour + 1;
  while (includes(fromHour - 1)) fromHour--;
  while (includes(toHour)) toHour++;
  return { fromHour, toHour };
};

const splitEvenly = ({ fromHour, toHour, teamId }: HourRange): HourRange[] => {
  const length = toHour - fromHour;
  const parts = Math.ceil(length / MAX_SHIFT_HOURS);
  return Array.from({ length: parts }, (_, index) => ({
    teamId,
    fromHour: fromHour + Math.round((length * index) / parts),
    toHour: fromHour + Math.round((length * (index + 1)) / parts),
  }));
};

const unfilledRanges = (
  teamId: string | null,
  missingByHour: Map<number, number>,
) => {
  const layers = Math.floor(Math.max(0, ...missingByHour.values()) + EPSILON);
  return Array.from({ length: layers }, (_, index) => {
    const isMissing = (hour: number) =>
      (missingByHour.get(hour) ?? 0) >= index + 1 - EPSILON;
    return [...missingByHour.keys()]
      .filter((hour) => isMissing(hour) && !isMissing(hour - 1))
      .flatMap((hour) =>
        splitEvenly({ teamId, ...contiguousRange(hour, isMissing) }),
      );
  }).flat();
};

export const autoSchedule = (
  shortfalls: StaffShortfall[],
  candidates: ScheduleCandidate[],
) => {
  const teams = new Map<string | null, Map<number, number>>();
  for (const { teamId, hour, missing } of shortfalls) {
    const hours = teams.get(teamId) ?? new Map<number, number>();
    hours.set(hour, missing);
    teams.set(teamId, hours);
  }
  const canJoin = ({ teamIds }: ScheduleCandidate, teamId: string | null) =>
    teamId === null || teamIds.has(teamId);
  const slots = shortfalls
    .map(({ teamId, hour }) => ({
      teamId,
      hour,
      supply: candidates.filter(
        (candidate) =>
          canJoin(candidate, teamId) && candidate.availableHours.has(hour),
      ).length,
    }))
    .sort((a, b) => a.supply - b.supply || a.hour - b.hour);
  const unfillable = new Set<(typeof slots)[number]>();
  const planned: PlannedRange[] = [];

  const hardestSlot = () => {
    let hardest: (typeof slots)[number] | undefined;
    let most = 1 - EPSILON;
    for (const slot of slots) {
      const missing = teams.get(slot.teamId)!.get(slot.hour)!;
      if (missing >= most && !unfillable.has(slot)) {
        hardest = slot;
        most = missing + EPSILON;
      }
    }
    return hardest;
  };

  const optionsFor = (teamId: string | null, hour: number) => {
    const missingByHour = teams.get(teamId)!;
    return candidates
      .filter(
        (candidate) =>
          canJoin(candidate, teamId) && candidate.availableHours.has(hour),
      )
      .flatMap((candidate) => {
        const free = contiguousRange(
          hour,
          (value) =>
            candidate.availableHours.has(value) && missingByHour.has(value),
        );
        const weeklySeconds = candidate.weeklySeconds(hour);
        const shortest = Math.min(MIN_SHIFT_HOURS, free.toHour - free.fromHour);
        return SHIFT_PATTERNS.slice(shortest - 1).flatMap((pattern) => {
          const first = Math.max(free.fromHour, hour - pattern.length + 1);
          const last = Math.min(hour, free.toHour - pattern.length);
          return Array.from(
            { length: Math.max(0, last - first + 1) },
            (_, index) => {
              const fromHour = first + index;
              const needed = sum(
                pattern.map((staff, offset) =>
                  Math.min(
                    staff,
                    Math.max(0, missingByHour.get(fromHour + offset)!),
                  ),
                ),
              );
              const worked = sum(pattern);
              return {
                candidate,
                range: {
                  teamId,
                  fromHour,
                  toHour: fromHour + pattern.length,
                },
                pattern,
                worked,
                score: Math.round(
                  (needed - (worked - needed) * IDLE_HOUR_COST) / EPSILON,
                ),
                weeklySeconds,
              };
            },
          );
        });
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.worked - b.worked ||
          a.weeklySeconds - b.weeklySeconds ||
          a.range.fromHour - b.range.fromHour ||
          a.candidate.id.localeCompare(b.candidate.id),
      );
  };

  for (let slot = hardestSlot(); slot; slot = hardestSlot()) {
    const best = optionsFor(slot.teamId, slot.hour).find(
      ({ candidate, range }) => candidate.canWork(range),
    );
    if (!best) {
      unfillable.add(slot);
      continue;
    }
    const { candidate, range, pattern } = best;
    candidate.assign(range);
    planned.push({ employeeId: candidate.id, ...range });
    const missingByHour = teams.get(range.teamId)!;
    pattern.forEach((staff, offset) => {
      const hour = range.fromHour + offset;
      missingByHour.set(hour, missingByHour.get(hour)! - staff);
    });
  }

  const byStart = (a: HourRange, b: HourRange) =>
    a.fromHour - b.fromHour || a.toHour - b.toHour;
  return {
    planned: planned.sort(byStart),
    unfilled: [...teams]
      .flatMap(([teamId, hours]) => unfilledRanges(teamId, hours))
      .sort(byStart),
  };
};
