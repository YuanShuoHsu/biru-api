import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { order } from '../db/schema/orders.js';
import { AMOUNT_PER_POINT } from '../points/point-rate.js';

export const POINTS_SNAPSHOT_SET = {
  amountPerPoint: AMOUNT_PER_POINT.toFixed(2),
} satisfies PgUpdateSetSource<typeof order>;
