import { and, eq, lte, type SQL } from 'drizzle-orm';

import { ingredient } from '../db/schema/inventory.js';

export const lowStockSql = and(
  eq(ingredient.unlimitedStock, false),
  lte(ingredient.inventoryLevel, ingredient.lowStockThreshold),
) as SQL;
