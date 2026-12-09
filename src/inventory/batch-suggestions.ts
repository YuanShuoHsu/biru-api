import type { OpeningCalendar } from '../common/utils/opening-hours.js';

import { QUANTITY_TOLERANCE } from './menu-stock.service.js';

export const BATCH_SUGGESTION_REASONS = [
  'closed',
  'insufficientData',
  'yieldMissing',
] as const;

export type BatchSuggestionReason = (typeof BATCH_SUGGESTION_REASONS)[number];

export const SAMPLE_WEEKS = 8;

const MIN_SAMPLE_DAYS = 4;

interface UsageWindow {
  start: number;
  end: number;
}

export const sameWeekdayWindows = (
  calendar: Pick<OpeningCalendar, 'businessDayStart' | 'isOpenOn'>,
  todayNumber: number,
): UsageWindow[] =>
  Array.from(
    { length: SAMPLE_WEEKS },
    (_, index) => todayNumber - 7 * (index + 1),
  )
    .filter((dayNumber) => calendar.isOpenOn(dayNumber))
    .map((dayNumber) => ({
      start: calendar.businessDayStart(dayNumber),
      end: calendar.businessDayStart(dayNumber + 1),
    }));

export const median = (values: number[]): number | null => {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

export interface DemandSource {
  ingredientId: string;
  perServing: number;
  remainingServings: number | null;
}

export const dailyLimitCaps = (
  sources: DemandSource[],
): Map<string, number | null> => {
  const caps = new Map<string, number | null>();
  for (const { ingredientId, perServing, remainingServings } of sources) {
    const cap = caps.get(ingredientId);
    caps.set(
      ingredientId,
      cap === null || remainingServings === null
        ? null
        : (cap ?? 0) + Math.max(0, remainingServings) * perServing,
    );
  }

  return caps;
};

interface BatchSuggestion {
  typicalUsage: number | null;
  sampleDays: number;
  suggestedBatches: number | null;
  reason: BatchSuggestionReason | null;
}

export const suggestBatches = ({
  openToday,
  samples,
  createdAt,
  usedToday,
  inventoryLevel,
  expiredQuantity,
  yieldQuantity,
  dailyLimitCap,
}: {
  openToday: boolean;
  samples: { start: number; usage: number }[];
  createdAt: number;
  usedToday: number;
  inventoryLevel: number;
  expiredQuantity: number;
  yieldQuantity: number | null;
  dailyLimitCap: number | null;
}): BatchSuggestion => {
  const sampleUsages = samples
    .filter(({ start }) => start >= createdAt)
    .map(({ usage }) => usage);
  const sampleDays = sampleUsages.length;
  const typicalUsage =
    sampleDays < MIN_SAMPLE_DAYS ? null : median(sampleUsages);
  const result = { typicalUsage, sampleDays };

  if (!openToday) return { ...result, suggestedBatches: 0, reason: 'closed' };
  if (typicalUsage === null)
    return { ...result, suggestedBatches: null, reason: 'insufficientData' };
  if (!yieldQuantity)
    return { ...result, suggestedBatches: null, reason: 'yieldMissing' };

  const expectedDemand = typicalUsage - usedToday;
  const remaining =
    (dailyLimitCap === null
      ? expectedDemand
      : Math.min(expectedDemand, dailyLimitCap)) -
    (inventoryLevel - expiredQuantity);

  return {
    ...result,
    suggestedBatches: Math.max(
      0,
      Math.ceil((remaining - QUANTITY_TOLERANCE) / yieldQuantity),
    ),
    reason: null,
  };
};
