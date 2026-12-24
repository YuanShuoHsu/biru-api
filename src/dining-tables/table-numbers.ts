import { asc, eq } from 'drizzle-orm';

import { diningTable } from '../db/schema/dining-tables.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

/** 門市現有的桌號，由小到大，不一定連續 */
export const findTableNumbers = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
): Promise<number[]> => {
  const tables = await db
    .select({ tableNumber: diningTable.tableNumber })
    .from(diningTable)
    .where(eq(diningTable.organizationId, organizationId))
    .orderBy(asc(diningTable.tableNumber));

  return tables.map(({ tableNumber }) => tableNumber);
};
