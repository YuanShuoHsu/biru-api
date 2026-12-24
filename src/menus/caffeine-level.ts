import type { DrinkFacts } from '../db/schema/catalog.js';

export const CAFFEINE_LEVELS = ['Green', 'Yellow', 'Red'] as const;
export type CaffeineLevel = (typeof CAFFEINE_LEVELS)[number];

// https://www.mohw.gov.tw/dl-77733-4fa783c8-9a5a-4c54-a991-d10339576237.html
export const caffeineLevelOf = (
  caffeineMg: number | null,
): CaffeineLevel | null => {
  if (!caffeineMg) return null;
  if (caffeineMg <= 100) return 'Green';
  return caffeineMg <= 200 ? 'Yellow' : 'Red';
};

export const highestCaffeineLevel = (drinkFacts: DrinkFacts[]) =>
  caffeineLevelOf(
    Math.max(0, ...drinkFacts.map(({ caffeineMaxMg }) => caffeineMaxMg ?? 0)),
  );
