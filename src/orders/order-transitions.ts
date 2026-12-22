import { type SQL, and, isNotNull, isNull } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { OrderStatus, PaymentMethod } from '../db/schema/orders.js';
import { ORDER_FLOW_STATUSES, order } from '../db/schema/orders.js';
import type { RefundChannel } from '../db/schema/refunds.js';

import type { AdminOrderResponseDto } from './dto/admin-order-response.dto.js';
import type { OrderResponseDto } from './dto/order-response.dto.js';
import type { OrderTicketJobDto } from './dto/order-ticket.dto.js';

import { COUNTED_ORDER_STATUSES } from './counted-orders.js';
import { POINTS_SNAPSHOT_SET } from './points-snapshot.js';

export const ORDER_TRANSITION_DIRECTIONS = [
  'advance',
  'cancel',
  'revert',
] as const;
export type OrderTransitionDirection =
  (typeof ORDER_TRANSITION_DIRECTIONS)[number];

export type OrderTransitionTrigger = 'admin' | 'expiry' | 'payment';

export interface OrderTransitionRule {
  cashOnly?: boolean;
  consumesInventory?: boolean;
  direction: OrderTransitionDirection;
  enforcesStock?: boolean;
  extraSet?: () => PgUpdateSetSource<typeof order>;
  firesOrder?: boolean;
  fromStatus: OrderStatus;
  recordsPayment?: boolean;
  restoresCoupon?: boolean;
  restoresInventory?: boolean;
  revokesPoints?: boolean;
  toStatus: OrderStatus;
  triggers: readonly OrderTransitionTrigger[];
  where?: () => SQL;
  withdrawsPoints?: boolean;
}

// 製作中與可取餐的訂單吧台還在處理，工作單才有意義
const ORDER_TICKET_STATUSES: OrderStatus[] = [
  'OrderProcessing',
  'OrderPickupAvailable',
];

export const isOrderDetailPrintable = (orderStatus: OrderStatus) =>
  COUNTED_ORDER_STATUSES.some((status) => status === orderStatus);

export const isOrderTicketPrintable = (orderStatus: OrderStatus) =>
  ORDER_TICKET_STATUSES.includes(orderStatus);

export const CANCEL_UNPAID_ORDER: OrderTransitionRule = {
  direction: 'cancel',
  fromStatus: 'OrderPaymentDue',
  restoresCoupon: true,
  restoresInventory: true,
  revokesPoints: true,
  toStatus: 'OrderCancelled',
  triggers: ['admin', 'expiry'],
};

export const ORDER_TRANSITIONS: OrderTransitionRule[] = [
  {
    cashOnly: true,
    direction: 'advance',
    extraSet: () => ({ ...POINTS_SNAPSHOT_SET, paymentDate: new Date() }),
    fromStatus: 'OrderPaymentDue',
    recordsPayment: true,
    toStatus: 'OrderProcessing',
    triggers: ['admin'],
  },
  {
    direction: 'advance',
    extraSet: () => ({ readyAt: new Date() }),
    firesOrder: true,
    fromStatus: 'OrderProcessing',
    toStatus: 'OrderPickupAvailable',
    triggers: ['admin'],
  },
  {
    direction: 'advance',
    fromStatus: 'OrderPickupAvailable',
    toStatus: 'OrderDelivered',
    triggers: ['admin'],
  },
  {
    cashOnly: true,
    direction: 'revert',
    extraSet: () => ({
      amountPerPoint: null,
      fireAt: null,
      firedAt: null,
      paymentDate: null,
    }),
    fromStatus: 'OrderProcessing',
    toStatus: 'OrderPaymentDue',
    triggers: ['admin'],
    withdrawsPoints: true,
  },
  {
    direction: 'revert',
    extraSet: () => ({ readyAt: null }),
    fromStatus: 'OrderPickupAvailable',
    toStatus: 'OrderProcessing',
    triggers: ['admin'],
  },
  {
    direction: 'revert',
    fromStatus: 'OrderDelivered',
    toStatus: 'OrderPickupAvailable',
    triggers: ['admin'],
  },
  CANCEL_UNPAID_ORDER,
  {
    direction: 'advance',
    extraSet: () => POINTS_SNAPSHOT_SET,
    fromStatus: 'OrderPaymentDue',
    recordsPayment: true,
    toStatus: 'OrderProcessing',
    triggers: ['payment'],
  },
  {
    direction: 'cancel',
    fromStatus: 'OrderPaymentDue',
    restoresCoupon: true,
    restoresInventory: true,
    revokesPoints: true,
    toStatus: 'OrderProblem',
    triggers: ['payment'],
  },
  {
    consumesInventory: true,
    direction: 'advance',
    extraSet: () => POINTS_SNAPSHOT_SET,
    fromStatus: 'OrderProblem',
    recordsPayment: true,
    toStatus: 'OrderProcessing',
    triggers: ['payment'],
    // 轉異常時已還券，券可能已被別人用完，帶券的訂單不能自動補回
    where: () => isNull(order.discountCode),
  },
  {
    consumesInventory: true,
    direction: 'advance',
    enforcesStock: true,
    extraSet: () => POINTS_SNAPSHOT_SET,
    fromStatus: 'OrderCancelled',
    recordsPayment: true,
    toStatus: 'OrderProcessing',
    triggers: ['payment'],
    // 只補回逾時自動取消的；店員取消的不是顧客要的，取消時已還券的也不補回
    where: () =>
      and(isNotNull(order.paymentExpiredAt), isNull(order.discountCode))!,
  },
];

export const findTransition = (
  trigger: OrderTransitionTrigger,
  fromStatus: OrderStatus,
  toStatus: OrderStatus,
): OrderTransitionRule | undefined =>
  ORDER_TRANSITIONS.find(
    (rule) =>
      rule.triggers.includes(trigger) &&
      rule.fromStatus === fromStatus &&
      rule.toStatus === toStatus,
  );

export const isRefundable = (found: {
  orderStatus: OrderStatus;
  paymentDate?: Date | null;
}): boolean =>
  !!found.paymentDate &&
  (ORDER_FLOW_STATUSES as readonly string[]).includes(found.orderStatus) &&
  found.orderStatus !== 'OrderPaymentDue';

const ECPAY_REFUNDABLE_METHODS: PaymentMethod[] = ['ApplePay', 'Credit'];

export const getRefundChannel = (
  paymentMethod: PaymentMethod,
): RefundChannel =>
  ECPAY_REFUNDABLE_METHODS.includes(paymentMethod) ? 'ecpay' : 'manual';

export const getAvailableTransitions = (found: {
  orderStatus: OrderStatus;
  paymentMethod: PaymentMethod;
}): OrderTransitionRule[] =>
  ORDER_TRANSITIONS.filter(
    (rule) =>
      rule.triggers.includes('admin') &&
      rule.fromStatus === found.orderStatus &&
      (!rule.cashOnly || found.paymentMethod === 'Cash'),
  );

export const toAdminOrder = (
  found: OrderResponseDto & {
    orderTicketJobs?: OrderTicketJobDto[];
    orderTicketPrinterIds?: string[];
  },
): AdminOrderResponseDto => ({
  ...found,
  detailPrintable: isOrderDetailPrintable(found.orderStatus),
  orderTicketJobs: found.orderTicketJobs ?? [],
  orderTicketPrinterIds: found.orderTicketPrinterIds ?? [],
  orderTicketReprintable: isOrderTicketPrintable(found.orderStatus),
  refundable: isRefundable(found),
  refundChannel: getRefundChannel(found.paymentMethod),
  availableTransitions: getAvailableTransitions(found).map(
    ({ cashOnly, direction, toStatus }) => ({
      ...(cashOnly && { cashOnly }),
      direction,
      toStatus,
    }),
  ),
});
