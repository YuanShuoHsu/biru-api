import {
  DAY_MS,
  platformDateString,
  platformDayNumber,
} from '../common/constants/timezone.js';
import {
  openingCalendar,
  specialHoursOn,
  type OpeningCalendar,
  type SpecialOpeningHours,
} from '../common/utils/opening-hours.js';
import type {
  WaitlistTicket,
  WaitlistTicketStatus,
} from '../db/schema/waitlist.js';

export interface WaitlistGroup {
  maxPartySize: number;
  minPartySize: number;
  prefix: string;
}

export const WAITLIST_CUTOFF_MINUTES = 60;
export const CALLED_HOLD_MINUTES = 10;
export const NEAR_TURN_AHEAD_COUNT = 2;
export const NEAR_TURN_ASK_TTL_MINUTES = 30;
export const REJOIN_AHEAD_COUNT = 2;
const ESTIMATE_WINDOW_MS = 2 * 60 * 60 * 1000;
const ESTIMATE_MIN_CALLS = 3;
const ESTIMATE_STEP_MINUTES = 5;
const NO_SHOW_RETURN_MINUTES = 30;
const CONFIRMED_HOLD_MINUTES = 20;
const STALE_TICKET_MIN_AGE_MS = 3 * 60 * 60 * 1000;
const STALE_TICKET_MAX_AGE_MS = DAY_MS;

export const WAITLIST_GROUPS: WaitlistGroup[] = [
  { maxPartySize: 2, minPartySize: 1, prefix: 'A' },
  { maxPartySize: 4, minPartySize: 3, prefix: 'B' },
  { maxPartySize: 10, minPartySize: 5, prefix: 'C' },
];

export const STAFF_TRANSITION_STATUSES = [
  'waiting',
  'called',
  'seated',
  'noShow',
  'cancelled',
] as const satisfies readonly WaitlistTicketStatus[];

export type StaffTransitionStatus = (typeof STAFF_TRANSITION_STATUSES)[number];

const TRANSITIONS: Record<WaitlistTicketStatus, WaitlistTicketStatus[]> = {
  waiting: ['called', 'seated', 'cancelled'],
  called: ['waiting', 'called', 'seated', 'noShow', 'cancelled'],
  noShow: ['called', 'seated'],
  seated: ['called'],
  cancelled: ['waiting'],
  expired: [],
};

export const isRevert = (
  from: WaitlistTicketStatus,
  to: WaitlistTicketStatus,
): boolean =>
  (from === 'called' && to === 'waiting') ||
  (from === 'cancelled' && to === 'waiting') ||
  (from === 'noShow' && to === 'called') ||
  (from === 'seated' && to === 'called');

export const canTransition = (
  from: WaitlistTicketStatus,
  to: WaitlistTicketStatus,
): boolean => TRANSITIONS[from].includes(to);

export const getAvailableTransitions = (
  from: WaitlistTicketStatus,
): StaffTransitionStatus[] =>
  STAFF_TRANSITION_STATUSES.filter((to) => canTransition(from, to));

export const estimateWaitMinutes = (
  calledAts: Date[],
  aheadCount: number,
  now: Date,
): number | null => {
  const recent = calledAts
    .map((calledAt) => now.getTime() - calledAt.getTime())
    .filter((elapsed) => elapsed <= ESTIMATE_WINDOW_MS);
  if (recent.length < ESTIMATE_MIN_CALLS) return null;

  const interval = Math.max(...recent) / recent.length / 60_000;

  return (
    Math.max(
      1,
      Math.ceil(((aheadCount + 1) * interval) / ESTIMATE_STEP_MINUTES),
    ) * ESTIMATE_STEP_MINUTES
  );
};

export const findGroup = (
  groups: WaitlistGroup[],
  partySize: number,
): WaitlistGroup | undefined =>
  groups.find(
    ({ maxPartySize, minPartySize }) =>
      minPartySize <= partySize && partySize <= maxPartySize,
  );

export const formatTicketNumber = (prefix: string, number: number): string =>
  `${prefix}${String(number).padStart(3, '0')}`;

export const getAvailability = (
  calendar: OpeningCalendar,
  cutoffMinutes: number,
  at: Date,
): { cutoff: boolean; open: boolean } => {
  const open = calendar.isOpenAt(at);

  return {
    cutoff:
      open && calendar.minutesUntilClose(at, cutoffMinutes) < cutoffMinutes,
    open,
  };
};

export const isClosedTodayBySpecialHours = (
  openingHours: string | null,
  specialHours: SpecialOpeningHours[],
  now: Date,
): boolean =>
  specialHoursOn(specialHours, platformDateString(now)).length > 0 &&
  openingCalendar(openingHours, specialHours).isClosedForRestOfDay(now);

export const staleTicketCutoff = (
  openingHours: string | null,
  specialHours: SpecialOpeningHours[],
  now: Date,
): Date => {
  const calendar = openingCalendar(openingHours, specialHours);
  const today = platformDayNumber(now.getTime());
  const reopenedAt = [today + 1, today, today - 1]
    // 臨時公休日不算新的一天，否則會搶在店員通知客人取消之前先作廢當天的號碼牌
    .filter((day) => calendar.isOpenOn(day) && calendar.hasClosingGap(day))
    .map((day) => calendar.businessDayStart(day))
    .find((start) => start <= now.getTime());

  return new Date(
    Math.min(
      Math.max(reopenedAt ?? 0, now.getTime() - STALE_TICKET_MAX_AGE_MS),
      now.getTime() - STALE_TICKET_MIN_AGE_MS,
    ),
  );
};

export const isOverdue = (
  ticket: Pick<WaitlistTicket, 'calledAt' | 'confirmedAt' | 'status'>,
  at: Date,
): boolean => {
  const holdUntil = getHoldUntil(ticket);

  return !!holdUntil && holdUntil.getTime() <= at.getTime();
};

export const getHoldUntil = ({
  calledAt,
  confirmedAt,
  status,
}: Pick<WaitlistTicket, 'calledAt' | 'confirmedAt' | 'status'>): Date | null =>
  status === 'called' && calledAt
    ? new Date(
        calledAt.getTime() +
          (confirmedAt ? CONFIRMED_HOLD_MINUTES : CALLED_HOLD_MINUTES) *
            60 *
            1000,
      )
    : null;

export const getRejoinUntil = (
  {
    endedAt,
    rejoinedAt,
    status,
  }: Pick<WaitlistTicket, 'endedAt' | 'rejoinedAt' | 'status'>,
  at: Date,
): Date | null => {
  if (status !== 'noShow' || !endedAt || rejoinedAt) return null;

  const rejoinUntil = new Date(
    endedAt.getTime() + NO_SHOW_RETURN_MINUTES * 60 * 1000,
  );

  return rejoinUntil >= at ? rejoinUntil : null;
};
