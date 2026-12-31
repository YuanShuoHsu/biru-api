import { OWN_CUP_DISCOUNT } from '../common/constants/own-cup.js';
import {
  allocateDiscount,
  sumOrderItems,
} from '../common/utils/order-items.js';

import type {
  AssignedPrepaidTicket,
  ReservedPrepaidTicket,
} from '../prepaid-plans/prepaid-redemptions.js';

interface OrderTotals {
  // 含 ownCupDiscount
  discount: number;
  itemDiscounts: number[];
  ownCupCouponQuantity: number;
  ownCupDiscount: number;
  prepaidValue: number;
  subtotal: number;
  tickets: ReservedPrepaidTicket[];
  total: number;
}

// 用預購券時自備杯的 5 元先折這張單其他要付的錢，整杯折不掉的改發優惠券
export const orderTotalsOf = (
  items: { orderQuantity: number; unitPrice: string }[],
  assigned: AssignedPrepaidTicket[] = [],
  applied: { discount: number; itemDiscounts: number[] } | null = null,
): OrderTotals => {
  const subtotal = Math.round(sumOrderItems(items));
  const couponDiscount = applied?.discount ?? 0;

  let affordable = Math.floor((subtotal - couponDiscount) / OWN_CUP_DISCOUNT);
  let ownCupDiscount = 0;
  let ownCupCouponQuantity = 0;
  const tickets = assigned.map(({ id, orderItemId, ownCupCount }) => {
    const deducted = Math.min(ownCupCount, affordable);
    affordable -= deducted;
    ownCupDiscount += deducted * OWN_CUP_DISCOUNT;
    ownCupCouponQuantity += ownCupCount - deducted;

    return {
      id,
      orderItemId,
      ownCupCouponQuantity: ownCupCount - deducted,
    };
  });

  const couponDiscounts = applied?.itemDiscounts ?? items.map((): number => 0);
  const ownCupDiscounts = allocateDiscount(
    ownCupDiscount,
    items.map((item, index) =>
      Math.max(0, sumOrderItems([item]) - couponDiscounts[index]),
    ),
  );
  const discount = couponDiscount + ownCupDiscount;

  return {
    discount,
    itemDiscounts: couponDiscounts.map(
      (amount, index) => amount + ownCupDiscounts[index],
    ),
    ownCupCouponQuantity,
    ownCupDiscount,
    prepaidValue: assigned.reduce((sum, { value }) => sum + value, 0),
    subtotal,
    tickets,
    total: subtotal - discount,
  };
};
