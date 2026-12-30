import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { currencyRulesOf } from '../common/constants/currency-rules.js';
import type { order } from '../db/schema/orders.js';

export const pointsSnapshotOf = (currency: string) =>
  ({
    amountPerPoint: currencyRulesOf(currency).amountPerPoint.toFixed(2),
  }) satisfies PgUpdateSetSource<typeof order>;
