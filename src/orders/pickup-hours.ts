import { PICKUP_CUTOFF_MINUTES } from '../common/constants/pickup.js';
import type { OpeningCalendar } from '../common/utils/opening-hours.js';

export const pickupHoursError = (
  calendar: OpeningCalendar,
  at: Date,
): 'pickupOutsideOpeningHours' | 'pickupTooCloseToClosing' | null => {
  if (!calendar.isOpenAt(at)) return 'pickupOutsideOpeningHours';

  if (
    calendar.minutesUntilClose(at, PICKUP_CUTOFF_MINUTES) <
    PICKUP_CUTOFF_MINUTES
  )
    return 'pickupTooCloseToClosing';

  return null;
};
