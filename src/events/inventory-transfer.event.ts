import type { LocalizedText } from '../db/schema/enums.js';

export const INVENTORY_TRANSFER_EVENT = 'inventory.transfer';

export interface InventoryTransferEvent {
  /** 要通知的門市 */
  organizationId: string;
  transferId: string;
  kind: 'cancelled' | 'held' | 'sent' | 'short';
  ingredientName?: LocalizedText;
}
