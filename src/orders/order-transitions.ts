import { type SQL, and, eq, isNotNull, isNull, not, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { OrderStatus, PaymentMethod } from '../db/schema/orders.js';
import { ORDER_FLOW_STATUSES, order } from '../db/schema/orders.js';
import { refund, type RefundChannel } from '../db/schema/refunds.js';
import { holdsPrepaidItems } from '../prepaid-plans/prepaid-redemptions.js';

import { holdsStaffMeals } from './staff-meals.js';

import type { AdminOrderResponseDto } from './dto/admin-order-response.dto.js';
import type { OrderResponseDto } from './dto/order-response.dto.js';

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
  changesCustomerSerial?: boolean;
  consumesInventory?: boolean;
  direction: OrderTransitionDirection;
  enforcesStock?: boolean;
  extraSet?: () => PgUpdateSetSource<typeof order>;
  firesOrder?: boolean;
  fromStatus: OrderStatus;
  recordsPayment?: boolean;
  releasesPrepaidTickets?: boolean;
  restoresCoupon?: boolean;
  restoresInventory?: boolean;
  revokesPoints?: boolean;
  revokesSpendCoupons?: boolean;
  toStatus: OrderStatus;
  triggers: readonly OrderTransitionTrigger[];
  where?: () => SQL;
  withdrawsPoints?: boolean;
}

export const isOrderDetailPrintable = (orderStatus: OrderStatus) =>
  COUNTED_ORDER_STATUSES.some((status) => status === orderStatus);

export const CANCEL_UNPAID_ORDER: OrderTransitionRule = {
  direction: 'cancel',
  fromStatus: 'OrderPaymentDue',
  releasesPrepaidTickets: true,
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
    changesCustomerSerial: true,
    direction: 'advance',
    fromStatus: 'OrderPickupAvailable',
    toStatus: 'OrderDelivered',
    triggers: ['admin'],
  },
  {
    cashOnly: true,
    changesCustomerSerial: true,
    direction: 'revert',
    extraSet: () => ({
      amountPerPoint: null,
      fireAt: null,
      firedAt: null,
      paymentDate: null,
      preparedItems: null,
    }),
    fromStatus: 'OrderProcessing',
    toStatus: 'OrderPaymentDue',
    triggers: ['admin'],
    revokesSpendCoupons: true,
    // 取消後訂單不計入營收，但已退的金額仍會從營收扣除
    where: () =>
      sql`NOT EXISTS (SELECT 1 FROM ${refund} WHERE ${eq(refund.orderId, order.id)})`,
    withdrawsPoints: true,
  },
  {
    direction: 'revert',
    extraSet: () => ({ preparedItems: null, readyAt: null }),
    fromStatus: 'OrderPickupAvailable',
    toStatus: 'OrderProcessing',
    triggers: ['admin'],
  },
  {
    changesCustomerSerial: true,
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
    releasesPrepaidTickets: true,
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
    // 轉異常時已還優惠券、預購券與員工免費額度，可能已被用掉，用了這些的訂單不能自動補回
    where: () =>
      and(
        isNull(order.discountCode),
        not(holdsPrepaidItems()),
        not(holdsStaffMeals()),
      )!,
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
    // 只補回逾時自動取消的；店員取消的不是顧客要的，取消時已還券或免費額度的也不補回
    where: () =>
      and(
        isNotNull(order.paymentExpiredAt),
        isNull(order.discountCode),
        not(holdsPrepaidItems()),
        not(holdsStaffMeals()),
      )!,
  },
  // 預購券訂單沒有餐點要做：付款後直接完成，不排製作、不動庫存
  {
    direction: 'advance',
    extraSet: () => POINTS_SNAPSHOT_SET,
    fromStatus: 'OrderPaymentDue',
    recordsPayment: true,
    toStatus: 'OrderDelivered',
    triggers: ['payment'],
    where: () => isNotNull(order.prepaidPlanId),
  },
  {
    direction: 'advance',
    extraSet: () => POINTS_SNAPSHOT_SET,
    fromStatus: 'OrderProblem',
    recordsPayment: true,
    toStatus: 'OrderDelivered',
    triggers: ['payment'],
    where: () => isNotNull(order.prepaidPlanId),
  },
  {
    direction: 'advance',
    enforcesStock: true,
    extraSet: () => POINTS_SNAPSHOT_SET,
    fromStatus: 'OrderCancelled',
    recordsPayment: true,
    toStatus: 'OrderDelivered',
    triggers: ['payment'],
    where: () =>
      and(isNotNull(order.paymentExpiredAt), isNotNull(order.prepaidPlanId))!,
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
  prepaidPlanId?: string | null;
}): boolean =>
  !!found.paymentDate &&
  // 款項由銀行保管，只能逐張退券
  !found.prepaidPlanId &&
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
  prepaidPlanId?: string | null;
}): OrderTransitionRule[] =>
  ORDER_TRANSITIONS.filter(
    (rule) =>
      rule.triggers.includes('admin') &&
      rule.fromStatus === found.orderStatus &&
      (!rule.cashOnly || found.paymentMethod === 'Cash') &&
      (!found.prepaidPlanId || rule.direction === 'cancel'),
  );

export const toAdminOrder = (
  found: OrderResponseDto,
): AdminOrderResponseDto => ({
  ...found,
  detailPrintable: isOrderDetailPrintable(found.orderStatus),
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
