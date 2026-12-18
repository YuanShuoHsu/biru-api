import {
  PLATFORM_UTC_OFFSET_MS,
  toPlatformTime,
} from '../common/constants/timezone.js';

export const NO_SHOW_POINTS = 1;
export const LATE_CANCEL_POINTS = 0.5;
export const LATE_CANCEL_MINUTES = 60;
export const NO_SHOW_WINDOW_MONTHS = 12;
export const NO_SHOW_REMINDER_SCORE = 1;
export const FIRST_SUSPENSION_SCORE = 2;
export const FIRST_SUSPENSION_MONTHS = 1;
export const REPEAT_SUSPENSION_SCORE = 3;
export const REPEAT_SUSPENSION_MONTHS = 3;
export const NO_SHOW_HISTORY_MONTHS =
  NO_SHOW_WINDOW_MONTHS +
  Math.max(FIRST_SUSPENSION_MONTHS, REPEAT_SUSPENSION_MONTHS);

export type ReservationStatus = 'booked' | 'seated' | 'noShow' | 'cancelled';
export type ReservationCancelReason = 'customer' | 'staff' | 'storeClosed';

export interface NoShowIncident {
  recordedAt: Date;
  points: number;
}

export interface NoShowPenalty {
  score: number;
  reminder: boolean;
  suspensionMonths: number;
}

export const noShowPoints = ({
  cancelReason,
  cancelledAt,
  startAt,
  status,
}: {
  cancelReason: ReservationCancelReason | null;
  cancelledAt: Date | null;
  startAt: Date;
  status: ReservationStatus;
}): number => {
  if (status === 'noShow') return NO_SHOW_POINTS;

  return status === 'cancelled' &&
    cancelReason === 'customer' &&
    cancelledAt !== null &&
    cancelledAt.getTime() >= startAt.getTime() - LATE_CANCEL_MINUTES * 60_000
    ? LATE_CANCEL_POINTS
    : 0;
};

const platformMonthsAfter = (at: Date, months: number): Date => {
  const local = toPlatformTime(at);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const shifted = Date.UTC(
    year,
    month,
    Math.min(local.getUTCDate(), lastDay),
    local.getUTCHours(),
    local.getUTCMinutes(),
    local.getUTCSeconds(),
    local.getUTCMilliseconds(),
  );

  return new Date(shifted - PLATFORM_UTC_OFFSET_MS);
};

export const noShowScore = (incidents: NoShowIncident[], at: Date): number => {
  const windowStart = platformMonthsAfter(at, -NO_SHOW_WINDOW_MONTHS);

  return incidents
    .filter(
      (incident) =>
        windowStart < incident.recordedAt && incident.recordedAt <= at,
    )
    .reduce((sum, { points }) => sum + points, 0);
};

export const noShowPenalty = (
  history: NoShowIncident[],
  incident: NoShowIncident,
): NoShowPenalty => {
  const before = noShowScore(history, incident.recordedAt);
  const score = before + incident.points;
  const reached = Math.floor(score);
  const crossed = reached > before ? reached : 0;

  return {
    reminder:
      crossed >= NO_SHOW_REMINDER_SCORE && crossed < FIRST_SUSPENSION_SCORE,
    score,
    suspensionMonths:
      crossed >= REPEAT_SUSPENSION_SCORE
        ? REPEAT_SUSPENSION_MONTHS
        : crossed >= FIRST_SUSPENSION_SCORE
          ? FIRST_SUSPENSION_MONTHS
          : 0,
  };
};

export const noShowSuspendedUntil = (
  incidents: NoShowIncident[],
  now: Date,
): Date | null => {
  const sorted = [...incidents].sort(
    (a, b) => a.recordedAt.getTime() - b.recordedAt.getTime(),
  );
  let until: Date | null = null;

  for (const [index, incident] of sorted.entries()) {
    const { suspensionMonths } = noShowPenalty(
      sorted.slice(0, index),
      incident,
    );
    if (!suspensionMonths) continue;

    const end = platformMonthsAfter(incident.recordedAt, suspensionMonths);
    if (!until || end > until) until = end;
  }

  return until && until > now ? until : null;
};
