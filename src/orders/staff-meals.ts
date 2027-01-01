import { createHash, randomUUID } from 'crypto';

import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  notInArray,
  type SQL,
  sql,
} from 'drizzle-orm';

import { staffBenefitsToday } from '../attendance/staff-benefits-today.js';
import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import { sumOrderItems } from '../common/utils/order-items.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { catalogSection } from '../db/schema/catalog.js';
import { organizationInvoiceSetting } from '../db/schema/ecpay-merchants.js';
import { type StaffBenefit, staffBenefitEnum } from '../db/schema/enums.js';
import { invoice, invoiceAllowance } from '../db/schema/invoices.js';
import { order, orderItem } from '../db/schema/orders.js';
import { refund, type RefundItemSnapshot } from '../db/schema/refunds.js';
import { staffMealSignature } from '../db/schema/staff-meals.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { isConfirmedRefund } from './counted-orders.js';
import { conflictError } from './order-errors.js';
import type { ResolvedOrderItem } from './order-pricing.service.js';

export const staffMealBlockers = [
  'mealSignatureRequired',
  'twoFactorRequired',
] as const;
export type StaffMealBlocker = (typeof staffMealBlockers)[number];

export type StaffBenefitCounts = Record<StaffBenefit, number>;

export interface StaffOrderContext {
  // 用本人的兩步驟驗證或通行金鑰登入，點餐才能當作對就食名單的電子簽章
  canSignMeals?: boolean;
  pickupTime?: Date | null;
}

export interface StaffMealClaim {
  buyerTaxId: string;
  counts: StaffBenefitCounts;
}

export interface StaffMeals {
  // 有品項可以免費，但缺這個條件所以照員工折扣算
  blockedBy: StaffMealBlocker | null;
  claim: StaffMealClaim | null;
  // 用免費額度的份數拆成另一行，unitPrice 只剩加價
  items: ResolvedOrderItem[];
}

const today = () => {
  const start = platformMidnight(Date.now());

  return { end: new Date(start + DAY_MS), start: new Date(start) };
};

export const holdsStaffMeals = (): SQL =>
  sql`EXISTS (SELECT 1 FROM ${orderItem} WHERE ${orderItem.orderId} = ${order.id} AND ${orderItem.staffBenefit} IS NOT NULL)`;

export const refundedQuantity = (): SQL => sql`COALESCE((
  SELECT SUM((item.value ->> 'quantity')::int)
  FROM ${refund}, jsonb_array_elements(COALESCE(${refund.items}, '[]'::jsonb)) AS item
  WHERE ${and(eq(refund.orderId, orderItem.orderId), isConfirmedRefund)}
    AND item.value ->> 'orderItemId' = ${orderItem.id}
), 0)`;

export const netDeemedSaleAmount = () =>
  sql<string>`(${invoice.deemedSaleAmount} - COALESCE((
    SELECT SUM(${invoiceAllowance.amount})
    FROM ${invoiceAllowance}
    WHERE ${eq(invoiceAllowance.invoiceId, invoice.id)}
  ), 0))`;

// 退款或取消後，視為銷售的發票還沒更正成剩下份數的金額
export const isDeemedSaleOutdated = (): SQL =>
  sql`${netDeemedSaleAmount()} <> CASE
    WHEN ${inArray(order.orderStatus, ['OrderCancelled', 'OrderReturned'])} THEN 0
    ELSE COALESCE((
      SELECT ROUND(SUM(
        (${orderItem.orderQuantity} - ${refundedQuantity()}) * COALESCE(${orderItem.staffBenefitUnitPrice}, 0)
        + ROUND(COALESCE(${orderItem.treatDiscount}, 0) * (${orderItem.orderQuantity} - ${refundedQuantity()}) / ${orderItem.orderQuantity}, 2)
      ))
      FROM ${orderItem}
      WHERE ${orderItem.orderId} = ${order.id}
    ), 0)
  END`;

export const staffBenefitsUsedToday = async (
  db: Pick<DrizzleDB, 'select'>,
  employeeId: string,
): Promise<StaffBenefitCounts> => {
  const { end, start } = today();
  const rows = await db
    .select({
      staffBenefit: orderItem.staffBenefit,
      quantity:
        sql<number>`SUM(${orderItem.orderQuantity} - ${refundedQuantity()})`.mapWith(
          Number,
        ),
    })
    .from(orderItem)
    .innerJoin(order, eq(order.id, orderItem.orderId))
    .where(
      and(
        eq(order.staffEmployeeId, employeeId),
        isNotNull(orderItem.staffBenefit),
        gte(order.createdAt, utcTimestampParam(start)),
        lt(order.createdAt, utcTimestampParam(end)),
        notInArray(order.orderStatus, [
          'OrderCancelled',
          'OrderProblem',
          'OrderReturned',
        ]),
      ),
    )
    .groupBy(orderItem.staffBenefit);
  const usedOf = (benefit: StaffBenefit) =>
    rows.find(({ staffBenefit }) => staffBenefit === benefit)?.quantity ?? 0;

  return { drink: usedOf('drink'), meal: usedOf('meal') };
};

const loadBenefitOf = async (
  db: Pick<DrizzleDB, 'select'>,
  items: ResolvedOrderItem[],
) => {
  const sections = await db
    .select({
      id: catalogSection.id,
      staffBenefit: catalogSection.staffBenefit,
    })
    .from(catalogSection)
    .where(
      inArray(catalogSection.id, [
        ...new Set(items.flatMap(({ menuSectionIds }) => menuSectionIds)),
      ]),
    );
  const benefits = new Map(
    sections.map(({ id, staffBenefit }) => [id, staffBenefit]),
  );

  // menuSectionIds 從品項所屬分類往上排，沒設定的分類沿用上層
  return ({ menuSectionIds }: ResolvedOrderItem) =>
    menuSectionIds.map((id) => benefits.get(id)).find(Boolean);
};

// 自備杯折抵可能讓一份的售價低於品項底價
const coveredPriceOf = ({ basePrice, unitPrice }: ResolvedOrderItem) =>
  Math.min(Number(basePrice), Number(unitPrice));

export const claimStaffBenefits = (
  items: ResolvedOrderItem[],
  benefitOf: (item: ResolvedOrderItem) => StaffBenefit | null | undefined,
  remaining: StaffBenefitCounts,
): { counts: StaffBenefitCounts; items: ResolvedOrderItem[] } => {
  const counts: StaffBenefitCounts = { drink: 0, meal: 0 };
  const claims = new Map<string, { benefit: StaffBenefit; quantity: number }>();

  for (const item of items
    .filter(
      (item) =>
        !item.prepaidUnitPrice &&
        // 套餐含加價購的品項，不能整份免費
        !item.comboMenuSectionIds &&
        coveredPriceOf(item) > 0,
    )
    .sort((a, b) => coveredPriceOf(b) - coveredPriceOf(a))) {
    const benefit = benefitOf(item);
    if (!benefit) continue;

    const quantity = Math.min(
      item.orderQuantity,
      remaining[benefit] - counts[benefit],
    );
    if (quantity <= 0) continue;

    counts[benefit] += quantity;
    claims.set(item.id, { benefit, quantity });
  }

  return {
    counts,
    items: items.flatMap((item) => {
      const claim = claims.get(item.id);
      if (!claim) return [item];

      const coveredPrice = coveredPriceOf(item);
      const paidQuantity = item.orderQuantity - claim.quantity;

      return [
        {
          ...item,
          orderQuantity: claim.quantity,
          staffBenefit: claim.benefit,
          staffBenefitUnitPrice: coveredPrice.toFixed(2),
          unitPrice: (Number(item.unitPrice) - coveredPrice).toFixed(2),
        },
        ...(paidQuantity
          ? [{ ...item, id: randomUUID(), orderQuantity: paidQuantity }]
          : []),
      ];
    }),
  };
};

export const findStoreTaxId = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
): Promise<string | null> => {
  const [setting] = await db
    .select({ taxId: organizationInvoiceSetting.taxId })
    .from(organizationInvoiceSetting)
    .where(eq(organizationInvoiceSetting.organizationId, organizationId));

  return setting?.taxId || null;
};

export const applyStaffMeals = async (
  db: DrizzleDB,
  employee: {
    id: string;
    mealSignatureAgreedAt: Date | null;
    organizationId: string;
  },
  {
    drinks,
    meals,
  }: Pick<Awaited<ReturnType<typeof staffBenefitsToday>>, 'drinks' | 'meals'>,
  items: ResolvedOrderItem[],
  { canSignMeals = false, pickupTime }: StaffOrderContext,
): Promise<StaffMeals> => {
  const none: StaffMeals = { blockedBy: null, claim: null, items };
  const { end } = today();
  if (
    (pickupTime && pickupTime >= end) ||
    (!drinks.available && !meals.available)
  )
    return none;

  // 視為銷售的發票以門市統編為買受人，沒有統編就開不出來，不能免費供餐
  const buyerTaxId = await findStoreTaxId(db, employee.organizationId);
  if (!buyerTaxId) return none;

  const used = await staffBenefitsUsedToday(db, employee.id);
  const claimed = claimStaffBenefits(items, await loadBenefitOf(db, items), {
    drink: drinks.available - used.drink,
    meal: meals.available - used.meal,
  });
  if (!claimed.counts.drink && !claimed.counts.meal) return none;
  if (!canSignMeals) return { ...none, blockedBy: 'twoFactorRequired' };
  if (!employee.mealSignatureAgreedAt)
    return { ...none, blockedBy: 'mealSignatureRequired' };

  return {
    blockedBy: null,
    claim: { buyerTaxId, counts: claimed.counts },
    items: claimed.items,
  };
};

type DeemedSaleItem = {
  id: string;
  menuItemName: string;
  orderQuantity: number;
  staffBenefitUnitPrice?: string | null;
  treatDiscount?: string | null;
};

export const deemedSaleOf = <TItem extends DeemedSaleItem>(
  items: TItem[],
  refunds: { items: RefundItemSnapshot[] | null }[] = [],
) => {
  const refundedQuantityOf = (orderItemId: string) =>
    refunds
      .flatMap((row) => row.items ?? [])
      .filter((item) => item.orderItemId === orderItemId)
      .reduce((sum, { quantity }) => sum + quantity, 0);
  const lines = items.flatMap(
    ({
      id,
      menuItemName,
      orderQuantity,
      staffBenefitUnitPrice,
      treatDiscount,
    }) => {
      const quantity = orderQuantity - refundedQuantityOf(id);
      if (quantity <= 0) return [];
      if (staffBenefitUnitPrice)
        return [
          {
            menuItemName,
            orderQuantity: quantity,
            unitPrice: staffBenefitUnitPrice,
          },
        ];

      const treatCents = Math.round(
        (Math.round(Number(treatDiscount ?? 0) * 100) * quantity) /
          orderQuantity,
      );
      if (!treatCents) return [];
      // 平均到每份除不盡時併成一列，明細加總才會等於發票金額
      const lineQuantity = treatCents % quantity ? 1 : quantity;

      return [
        {
          menuItemName,
          orderQuantity: lineQuantity,
          unitPrice: (treatCents / lineQuantity / 100).toFixed(2),
        },
      ];
    },
  );

  return { amount: Math.round(sumOrderItems(lines)), lines };
};

export const insertDeemedSaleInvoice = async (
  tx: Pick<DrizzleDB, 'insert'>,
  {
    buyerName,
    buyerTaxId,
    items,
    orderId,
  }: {
    buyerName: string;
    buyerTaxId: string;
    items: DeemedSaleItem[];
    orderId: string;
  },
): Promise<void> => {
  await tx.insert(invoice).values({
    id: randomUUID(),
    orderId,
    customerIdentifier: buyerTaxId,
    customerName: buyerName,
    deemedSaleAmount: deemedSaleOf(items).amount.toFixed(2),
    type: 'company',
  });
};

// 要在鎖住門市列的 transaction 內呼叫，兩張訂單才不會用到同一份額度
export const recordStaffMeals = async (
  tx: Pick<DrizzleDB, 'insert' | 'select'>,
  {
    available,
    buyerName,
    claim,
    employeeId,
    ipAddress,
    items,
    orderId,
  }: {
    available: StaffBenefitCounts;
    buyerName: string;
    claim: StaffMealClaim;
    employeeId: string;
    ipAddress: string | null;
    items: ResolvedOrderItem[];
    orderId: string;
  },
): Promise<void> => {
  // 這張訂單的品項已寫入，用量含這一張
  const used = await staffBenefitsUsedToday(tx, employeeId);
  if (
    staffBenefitEnum.enumValues.some(
      (benefit) => claim.counts[benefit] && used[benefit] > available[benefit],
    )
  )
    throw conflictError('staffBenefitUsed');

  const signedAt = new Date();
  await tx.insert(staffMealSignature).values({
    orderId,
    employeeId,
    ipAddress,
    signedAt,
    contentHash: createHash('sha256')
      .update(
        JSON.stringify({
          orderId,
          employeeId,
          signedAt: signedAt.toISOString(),
          items: items
            .filter(({ staffBenefit }) => staffBenefit)
            .map((item) => ({
              id: item.id,
              menuItemName: item.menuItemName,
              orderQuantity: item.orderQuantity,
              staffBenefit: item.staffBenefit,
              staffBenefitUnitPrice: item.staffBenefitUnitPrice,
            })),
        }),
      )
      .digest('hex'),
  });
  await insertDeemedSaleInvoice(tx, {
    buyerName,
    buyerTaxId: claim.buyerTaxId,
    items,
    orderId,
  });
};
