import { and, eq, inArray, isNull, lte, type SQL } from 'drizzle-orm';

import { ingredient } from '../db/schema/inventory.js';
import { organization } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export const lowStockSql = and(
  eq(ingredient.unlimitedStock, false),
  lte(ingredient.inventoryLevel, ingredient.lowStockThreshold),
) as SQL;

export const inOpenStore = (db: DrizzleDB): SQL =>
  inArray(
    ingredient.organizationId,
    db
      .select({ id: organization.id })
      .from(organization)
      .where(isNull(organization.closedAt)),
  );
