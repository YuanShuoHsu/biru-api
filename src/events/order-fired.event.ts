export const ORDER_FIRED_EVENT = 'order.fired';

export interface OrderFiredEvent {
  orderId: string;
  organizationId: string;
}
