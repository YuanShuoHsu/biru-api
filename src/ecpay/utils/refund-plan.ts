import type { RefundItemSnapshot } from '../../db/schema/refunds.js';

import { STORE_UTC_OFFSET } from '../../common/constants/timezone.js';

import { badRequestError } from '../refund-errors.js';

const round = (value: number): number => Math.round(value);

export const lineAmountCents = (unitPrice: string, quantity: number): number =>
  Math.round(Number(unitPrice) * 100) * quantity;

const lineAmount = (unitPrice: string, quantity: number): number =>
  round(lineAmountCents(unitPrice, quantity) / 100);

export interface RefundPlan {
  allocatedDiscount: number;
  amount: number;
  isFull: boolean;
  items: RefundItemSnapshot[];
}

export interface RefundableOrder {
  items: {
    discount: string | null;
    id: string;
    menuItemName: string;
    orderQuantity: number;
    unitPrice: string;
  }[];
  total: string;
}

const sumRefundItems = (items: RefundItemSnapshot[]): number =>
  items.reduce((sum, item) => sum + Number(item.amount), 0);

const allocate = (discount: number, part: number, total: number): number =>
  total ? round((discount * part) / total) : 0;

/**
 * 折讓明細的金額必須精準等於折讓總額，且原發票把優惠券折扣開成一筆負數品項，
 * 所以部分退款要把折扣分攤回去，否則多次折讓的總和會超出發票金額。
 */
export const buildRefundPlan = (
  found: RefundableOrder,
  previous: { amount: string; items: RefundItemSnapshot[] | null }[],
  requestedItems: { orderItemId: string; quantity: number }[] | undefined,
): RefundPlan => {
  const refundedQuantities = new Map<string, number>();
  for (const row of previous)
    for (const item of row.items ?? [])
      refundedQuantities.set(
        item.orderItemId,
        (refundedQuantities.get(item.orderItemId) ?? 0) + item.quantity,
      );

  const merged = new Map<string, number>();
  for (const item of requestedItems ?? [])
    merged.set(
      item.orderItemId,
      (merged.get(item.orderItemId) ?? 0) + item.quantity,
    );

  const requested = requestedItems
    ? [...merged].map(([orderItemId, quantity]) => ({ orderItemId, quantity }))
    : found.items
        .map((item) => ({
          orderItemId: item.id,
          quantity: item.orderQuantity - (refundedQuantities.get(item.id) ?? 0),
        }))
        .filter((item) => item.quantity > 0);

  const items: RefundItemSnapshot[] = requested.map((input) => {
    const source = found.items.find((item) => item.id === input.orderItemId);
    if (!source)
      throw badRequestError('itemNotInOrder', {
        orderItemId: input.orderItemId,
      });

    const refunded = refundedQuantities.get(source.id) ?? 0;
    const remaining = source.orderQuantity - refunded;
    if (input.quantity > remaining)
      throw badRequestError('quantityExceeded', {
        name: source.menuItemName,
        remaining,
      });

    return {
      amount: String(
        lineAmount(source.unitPrice, refunded + input.quantity) -
          lineAmount(source.unitPrice, refunded),
      ),
      menuItemName: source.menuItemName,
      orderItemId: source.id,
      quantity: input.quantity,
      unitPrice: source.unitPrice,
    };
  });

  if (!items.length) throw badRequestError('nothingToRefund');

  const itemTotal = found.items.reduce(
    (sum, item) => sum + lineAmount(item.unitPrice, item.orderQuantity),
    0,
  );
  const salesAmount = round(Number(found.total));
  const discount = itemTotal - salesAmount;

  const isFull = found.items.every(
    (item) =>
      (refundedQuantities.get(item.id) ?? 0) +
        (items.find((i) => i.orderItemId === item.id)?.quantity ?? 0) >=
      item.orderQuantity,
  );

  // 退到最後一筆時把折扣的取整餘數一次補齊，總和才會剛好等於實收金額
  const previouslyAllocated = previous.reduce(
    (sum, row) => sum + sumRefundItems(row.items ?? []) - Number(row.amount),
    0,
  );
  const allocatedDiscount = isFull
    ? discount - previouslyAllocated
    : found.items.every((item) => item.discount !== null)
      ? round(
          found.items.reduce((sum, item) => {
            const quantity =
              (refundedQuantities.get(item.id) ?? 0) +
              (items.find((i) => i.orderItemId === item.id)?.quantity ?? 0);
            const cents = round(
              (Math.round(Number(item.discount) * 100) * quantity) /
                item.orderQuantity,
            );

            return (
              sum + Math.min(cents, lineAmount(item.unitPrice, quantity) * 100)
            );
          }, 0) / 100,
        ) - previouslyAllocated
      : allocate(discount, sumRefundItems(items), itemTotal);

  const amount = sumRefundItems(items) - allocatedDiscount;
  if (!Number.isFinite(amount) || amount < 0)
    throw badRequestError('invalidAmount');

  return {
    allocatedDiscount,
    amount,
    isFull,
    items,
  };
};

export const earliestVoidableInvoiceDate = (now: Date): Date => {
  const taipei = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const month = taipei.getUTCMonth() + 1;

  let lockedMonth =
    month % 2 === 1
      ? taipei.getUTCDate() > 13
        ? month
        : month - 2
      : month - 1;
  let lockedYear = taipei.getUTCFullYear();

  if (lockedMonth <= 0) {
    lockedMonth += 12;
    lockedYear -= 1;
  }

  return new Date(
    `${lockedYear}-${String(lockedMonth).padStart(2, '0')}-01T00:00:00${STORE_UTC_OFFSET}`,
  );
};

export const voidBlockers = ['allowanceIssued', 'pastVoidablePeriod'] as const;

export type VoidBlocker = (typeof voidBlockers)[number];

// https://developers.ecpay.com.tw/7906/
export const voidBlockerOf = ({
  allowances,
  invoiceDate,
}: {
  allowances: object[];
  invoiceDate: Date | null;
}): VoidBlocker | null => {
  if (allowances.length) return 'allowanceIssued';
  if (invoiceDate && invoiceDate < earliestVoidableInvoiceDate(new Date()))
    return 'pastVoidablePeriod';

  return null;
};
