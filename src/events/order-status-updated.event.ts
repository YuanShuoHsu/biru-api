import type { CancelReason } from '../db/schema/enums.js';
import type { OrderStatus } from '../db/schema/orders.js';
import type { OrderTransitionDirection } from '../orders/order-transitions.js';

export const ORDER_STATUS_UPDATED_EVENT = 'order.status.updated';

export type OrderCancelReason = CancelReason | 'customer';

export interface OrderStatusUpdatedEvent {
  orderId: string;
  orderStatus: OrderStatus;
  organizationId: string;
  direction?: OrderTransitionDirection;
  cancelReason?: OrderCancelReason;
}
