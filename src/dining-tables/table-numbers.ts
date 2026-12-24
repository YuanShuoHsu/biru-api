import { asc, eq } from 'drizzle-orm';

import { diningTable } from '../db/schema/dining-tables.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

/** 門市現有的桌號，由小到大，不一定連續；空陣列代表不開放內用 */
export const findTableNumbers = async (
  db: Pick<DrizzleDB, 'query'>,
  organizationId: string,
): Promise<number[]> => {
  const tables = await db.query.diningTable.findMany({
    where: eq(diningTable.organizationId, organizationId),
    columns: { tableNumber: true },
    orderBy: asc(diningTable.tableNumber),
  });

  return tables.map(({ tableNumber }) => tableNumber);
};
