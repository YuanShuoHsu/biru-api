import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  sql,
  type SQL,
} from 'drizzle-orm';

import { userCoupon } from '../db/schema/coupons.js';
import { order, orderItem } from '../db/schema/orders.js';
import { organizationOperatingType } from '../db/schema/organizations.js';
import { prepaidPlan, prepaidTicket } from '../db/schema/prepaid-plans.js';
import { refund } from '../db/schema/refunds.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { TICKETS_PER_ORDER_MAX } from '../ecpay/services/ecpay-ticket.service.js';
import { isConfirmedRefund } from '../orders/counted-orders.js';
import { badRequestError } from '../orders/order-errors.js';
import type { ResolvedOrderItem } from '../orders/order-pricing.service.js';

// 綠界電子票券的價金只能是新臺幣，其他幣別的門市不能兌換
export const TICKET_CURRENCY = 'TWD';

export const maxPrepaidSetQuantity = (paidQuantity: number): number =>
  Math.floor(TICKETS_PER_ORDER_MAX / paidQuantity);

export interface AssignedPrepaidTicket {
  id: string;
  orderItemId: string;
  // 每杯自備杯至少減 5 元是客人付了錢才有，贈送的券不算
  ownCupCount: number;
  // 付費券的售價，贈送的券是 0
  value: number;
}

export interface ReservedPrepaidTicket {
  id: string;
  orderItemId: string;
  ownCupCouponQuantity: number;
}

export const REDEEMABLE_TICKET: SQL = and(
  eq(prepaidTicket.status, 'unused'),
  isNull(prepaidTicket.redemptionItemId),
  isNull(prepaidTicket.refundId),
)!;

const GIFT_LAST = sql`(${prepaidTicket.type} = 'gift')`;

export const holdsPrepaidItems = (): SQL =>
  sql`EXISTS (SELECT 1 FROM ${orderItem} WHERE ${orderItem.orderId} = ${order.id} AND ${orderItem.prepaidUnitPrice} IS NOT NULL)`;

export const assignPrepaidTickets = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  userId: string | null,
  items: ResolvedOrderItem[],
): Promise<AssignedPrepaidTicket[]> => {
  const servings = items
    .filter(({ prepaidUnitPrice }) => prepaidUnitPrice)
    .sort((a, b) => b.prepaidOwnCupCount - a.prepaidOwnCupCount)
    .flatMap((item) => Array.from({ length: item.orderQuantity }, () => item));
  if (!servings.length) return [];
  if (!userId) throw badRequestError('prepaidTicketMembersOnly');

  const [store] = await db
    .select({ operatingType: organizationOperatingType.operatingType })
    .from(organizationOperatingType)
    .where(eq(organizationOperatingType.organizationId, organizationId));
  // 發行人不是實際提供者時，實收資本額要達三千萬元或取得主管機關許可
  // https://www.cdc.gov.tw/Uploads/files/37b8ac7b-b94c-487d-ba82-bbe97b6dbcc1.pdf
  if (store?.operatingType === 'franchise')
    throw badRequestError('prepaidTicketStoreUnavailable');

  const available = await db
    .select({
      id: prepaidTicket.id,
      catalogItemId: prepaidPlan.catalogItemId,
      type: prepaidTicket.type,
      unitPrice: orderItem.unitPrice,
    })
    .from(prepaidTicket)
    .innerJoin(order, eq(order.id, prepaidTicket.orderId))
    .innerJoin(orderItem, eq(orderItem.orderId, order.id))
    .innerJoin(prepaidPlan, eq(prepaidPlan.id, order.prepaidPlanId))
    .where(
      and(
        eq(order.userId, userId),
        inArray(prepaidPlan.catalogItemId, [
          ...new Set(servings.map(({ catalogItemId }) => catalogItemId)),
        ]),
        REDEEMABLE_TICKET,
      ),
    )
    .orderBy(
      asc(GIFT_LAST),
      asc(order.paymentDate),
      asc(order.id),
      asc(prepaidTicket.setNumber),
      asc(prepaidTicket.id),
    );

  return servings.map((item) => {
    const index = available.findIndex(
      ({ catalogItemId }) => catalogItemId === item.catalogItemId,
    );
    if (index < 0)
      throw badRequestError('prepaidTicketsInsufficient', {
        name: item.menuItemName,
      });

    const [{ id, type, unitPrice }] = available.splice(index, 1);

    return {
      id,
      orderItemId: item.id,
      ownCupCount: type === 'gift' ? 0 : item.prepaidOwnCupCount,
      value: type === 'gift' ? 0 : Number(unitPrice),
    };
  });
};

export const reservePrepaidTickets = async (
  tx: Pick<DrizzleDB, 'update'>,
  tickets: ReservedPrepaidTicket[],
  items: ResolvedOrderItem[],
): Promise<void> => {
  // 依 id 順序鎖，兩張訂單搶同一批券時才不會死結
  for (const { id, orderItemId, ownCupCouponQuantity } of [...tickets].sort(
    (a, b) => (a.id < b.id ? -1 : 1),
  )) {
    const [reserved] = await tx
      .update(prepaidTicket)
      .set({
        ownCupCouponQuantity,
        redemptionItemId: orderItemId,
        settleError: null,
      })
      .where(and(eq(prepaidTicket.id, id), REDEEMABLE_TICKET))
      .returning({ id: prepaidTicket.id });
    if (!reserved)
      throw badRequestError('prepaidTicketsInsufficient', {
        name: items.find((item) => item.id === orderItemId)?.menuItemName ?? '',
      });
  }
};

export const RELEASED_TICKET = {
  ownCupCouponQuantity: 0,
  redeemRequestedAt: null,
  redeemedAt: null,
  redemptionItemId: null,
  reversalRequestedAt: null,
  settleCheckedAt: null,
  settleError: null,
};

// refundedQuantities 為 null 時整張訂單的券都歸還
export const releasePrepaidTickets = async (
  tx: Pick<DrizzleDB, 'delete' | 'select' | 'update'>,
  orderId: string,
  refundedQuantities: Map<string, number> | null = null,
): Promise<void> => {
  const held = await tx
    .select({
      id: prepaidTicket.id,
      orderItemId: orderItem.id,
      redeemRequestedAt: prepaidTicket.redeemRequestedAt,
      type: prepaidTicket.type,
    })
    .from(prepaidTicket)
    .innerJoin(orderItem, eq(orderItem.id, prepaidTicket.redemptionItemId))
    .where(
      and(
        eq(orderItem.orderId, orderId),
        isNull(prepaidTicket.reversalRequestedAt),
      ),
    )
    // 只退部分份數時先還贈送的券，否則贈券用掉後付費的券還能全額退款
    .orderBy(desc(GIFT_LAST), asc(prepaidTicket.id))
    .for('update', { of: prepaidTicket });

  const remaining = new Map(refundedQuantities);
  const released = held.filter(({ orderItemId }) => {
    if (!refundedQuantities) return true;

    const quantity = remaining.get(orderItemId) ?? 0;
    remaining.set(orderItemId, quantity - 1);

    return quantity > 0;
  });
  if (!released.length) return;

  // 送出過核銷的要向綠界取消，由 PrepaidTicketRedemptionService 接手
  const needsReversal = ({
    redeemRequestedAt,
    type,
  }: (typeof released)[number]) => type === 'paid' && !!redeemRequestedAt;
  const idsOf = (tickets: typeof released) => tickets.map(({ id }) => id);

  const reversed = idsOf(released.filter(needsReversal));
  if (reversed.length)
    await tx
      .update(prepaidTicket)
      .set({ reversalRequestedAt: new Date() })
      .where(inArray(prepaidTicket.id, reversed));

  const freed = idsOf(released.filter((ticket) => !needsReversal(ticket)));
  if (freed.length) {
    await tx
      .update(prepaidTicket)
      .set(RELEASED_TICKET)
      .where(inArray(prepaidTicket.id, freed));
    await tx
      .update(prepaidTicket)
      .set({
        // 已經退券的那一組，贈送的券跟著失效
        status: sql`CASE WHEN ${prepaidTicket.type} = 'gift' AND EXISTS (SELECT 1 FROM ${prepaidTicket} AS sibling INNER JOIN ${refund} ON ${refund.id} = sibling.refund_id WHERE sibling.order_id = ${prepaidTicket.orderId} AND sibling.set_number = ${prepaidTicket.setNumber} AND sibling.type <> 'gift' AND sibling.status = 'refunded' AND ${isConfirmedRefund}) THEN 'invalid' ELSE 'unused' END::prepaid_ticket_status`,
      })
      .where(
        and(inArray(prepaidTicket.id, freed), ne(prepaidTicket.type, 'paid')),
      );
  }

  await tx
    .delete(userCoupon)
    .where(
      and(
        inArray(userCoupon.sourcePrepaidTicketId, idsOf(released)),
        isNull(userCoupon.usedAt),
      ),
    );
};
