import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';

import type {
  PurchaseOrderStatus,
  purchaseOrder,
} from '../db/schema/inventory.js';

export type PurchaseOrderAction = 'submit' | 'cancel' | 'close';

interface PurchaseOrderTransition {
  checksSuppliedItems?: boolean;
  emailsSupplier?: boolean;
  extraSet?: () => PgUpdateSetSource<typeof purchaseOrder>;
  fromStatuses: readonly PurchaseOrderStatus[];
  toStatus: PurchaseOrderStatus;
}

export const PURCHASE_ORDER_TRANSITIONS: Record<
  PurchaseOrderAction,
  PurchaseOrderTransition
> = {
  submit: {
    checksSuppliedItems: true,
    emailsSupplier: true,
    extraSet: () => ({ submittedAt: new Date() }),
    fromStatuses: ['draft'],
    toStatus: 'submitted',
  },
  cancel: {
    fromStatuses: ['draft', 'submitted'],
    toStatus: 'cancelled',
  },
  close: {
    fromStatuses: ['partiallyReceived'],
    toStatus: 'received',
  },
};
