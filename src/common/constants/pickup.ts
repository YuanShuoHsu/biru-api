export const PICKUP_MIN_LEAD_MINUTES = 15;

export const PICKUP_MINUTES_STEP = 15;

export const PICKUP_ADVANCE_DAYS = 7;

export const PICKUP_CUTOFF_MINUTES = 15;

export const PICKUP_MAX_LEAD_MINUTES = 31 * 24 * 60 - 1;

export const PICKUP_RULES = {
  pickupCutoffMinutes: PICKUP_CUTOFF_MINUTES,
  pickupLeadMinutes: PICKUP_MIN_LEAD_MINUTES,
  pickupMaxAdvanceDays: PICKUP_ADVANCE_DAYS,
};
