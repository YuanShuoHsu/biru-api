import { DAY_MS, platformDayNumber } from '../common/constants/timezone.js';

export const SLOT_INTERVAL_MINUTES = 30;
export const BOOKING_LEAD_MINUTES = 120;
export const REMINDER_LEAD_MINUTES = 120;
export const LATE_HOLD_MINUTES = 10;
export const BOOKING_HORIZON_DAYS = 30;
export const CHECK_IN_OPENS_MINUTES = 15;
export const GROUP_PARTY_SIZE = 2;
export const GROUP_DINING_MINUTES = 120;
export const ONLINE_RESERVABLE_SEAT_PERCENT = 50;
export const MAX_FUTURE_RESERVATIONS = 2;
export const MAX_RESERVATIONS_PER_STORE_DAY = 1;

const MINUTE_MS = 60_000;

export interface OpeningInterval {
  opensAt: Date;
  closesAt: Date;
}

export interface ReservationSlot {
  startAt: Date;
  endAt: Date;
}

export const isBookableDate = (serviceDate: string, now: Date): boolean => {
  const daysAhead =
    Date.parse(serviceDate) / DAY_MS - platformDayNumber(now.getTime());

  return daysAhead >= 0 && daysAhead <= BOOKING_HORIZON_DAYS;
};

export const occupancyEnd = (
  startAt: Date,
  partySize: number,
  closesAt: Date,
): Date =>
  partySize >= GROUP_PARTY_SIZE
    ? new Date(startAt.getTime() + GROUP_DINING_MINUTES * MINUTE_MS)
    : closesAt;

const mergeOpenings = (openings: OpeningInterval[]): OpeningInterval[] =>
  [...openings]
    .sort((a, b) => a.opensAt.getTime() - b.opensAt.getTime())
    .reduce<OpeningInterval[]>((merged, opening) => {
      const last = merged.at(-1);

      if (last && opening.opensAt <= last.closesAt) {
        if (opening.closesAt > last.closesAt) last.closesAt = opening.closesAt;
      } else merged.push({ ...opening });

      return merged;
    }, []);

export const reservationSlots = ({
  now,
  openings,
  partySize,
  serviceDate,
}: {
  now: Date;
  openings: OpeningInterval[];
  partySize: number;
  serviceDate: string;
}): ReservationSlot[] => {
  if (!isBookableDate(serviceDate, now)) return [];

  const intervalMs = SLOT_INTERVAL_MINUTES * MINUTE_MS;
  const earliest = now.getTime() + BOOKING_LEAD_MINUTES * MINUTE_MS;
  const slots: ReservationSlot[] = [];

  for (const { closesAt, opensAt } of mergeOpenings(openings))
    for (
      let start = Math.ceil(opensAt.getTime() / intervalMs) * intervalMs;
      start < closesAt.getTime();
      start += intervalMs
    ) {
      const startAt = new Date(start);
      const endAt = occupancyEnd(startAt, partySize, closesAt);

      if (start >= earliest && endAt <= closesAt)
        slots.push({ endAt, startAt });
    }

  return slots;
};

export interface HeldReservation {
  organizationId: string;
  serviceDate: string;
}

export type HoldingLimit = 'sameStoreDay' | 'brandWide';

export const exceededHoldingLimit = (
  futureBooked: HeldReservation[],
  requested: HeldReservation,
): HoldingLimit | null => {
  const sameStoreDay = futureBooked.filter(
    ({ organizationId, serviceDate }) =>
      organizationId === requested.organizationId &&
      serviceDate === requested.serviceDate,
  );

  if (sameStoreDay.length >= MAX_RESERVATIONS_PER_STORE_DAY)
    return 'sameStoreDay';
  if (futureBooked.length >= MAX_FUTURE_RESERVATIONS) return 'brandWide';

  return null;
};
