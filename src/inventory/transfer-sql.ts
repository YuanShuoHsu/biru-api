import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import {
  inventoryLotAllocation,
  inventoryTransaction,
  inventoryTransfer,
  inventoryTransferItem,
} from '../db/schema/inventory.js';
import { organization } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

const transferOfTransaction = sql`${inventoryTransferItem}
  join ${inventoryTransfer} on ${eq(inventoryTransfer.id, inventoryTransferItem.transferId)}
  where ${eq(inventoryTransferItem.id, inventoryTransaction.transferItemId)}
    and ${eq(inventoryTransfer.toOrganizationId, inventoryTransaction.organizationId)}`;

export const isTransferIn = sql<boolean>`exists (select 1 from ${transferOfTransaction})`;

export const transferredFrom = sql<string | null>`(
  select (select ${organization.name} from ${organization}
    where ${eq(organization.id, inventoryTransfer.fromOrganizationId)})
  from ${transferOfTransaction})`;

/** 這些批次調出到哪些門市；已退回調出門市的量不算 */
export const loadLotTransfers = (
  db: Pick<DrizzleDB, 'select'>,
  lotIds: string[],
) =>
  db
    .select({
      ingredientName: inventoryTransferItem.ingredientName,
      itemId: inventoryTransferItem.id,
      organizationId: organization.id,
      organizationName: organization.name,
      quantity: sql<string>`sum(${inventoryLotAllocation.quantity})`,
      sentAt: inventoryTransfer.sentAt,
      status: inventoryTransfer.status,
      transferId: inventoryTransfer.id,
      unitCode: inventoryTransferItem.unitCode,
    })
    .from(inventoryLotAllocation)
    .innerJoin(
      inventoryTransaction,
      eq(inventoryTransaction.id, inventoryLotAllocation.transactionId),
    )
    .innerJoin(
      inventoryTransferItem,
      eq(inventoryTransferItem.id, inventoryTransaction.transferItemId),
    )
    .innerJoin(
      inventoryTransfer,
      eq(inventoryTransfer.id, inventoryTransferItem.transferId),
    )
    .innerJoin(
      organization,
      eq(organization.id, inventoryTransfer.toOrganizationId),
    )
    .where(
      and(
        inArray(inventoryLotAllocation.lotId, lotIds),
        isNull(inventoryTransaction.wasteReason),
        eq(
          inventoryTransaction.organizationId,
          inventoryTransfer.fromOrganizationId,
        ),
      ),
    )
    .groupBy(inventoryTransferItem.id, inventoryTransfer.id, organization.id)
    .having(sql`sum(${inventoryLotAllocation.quantity}) > 0`)
    .orderBy(inventoryTransfer.sentAt, inventoryTransferItem.id);
