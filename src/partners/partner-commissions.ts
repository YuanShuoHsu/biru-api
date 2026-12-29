import { and, eq, sql } from 'drizzle-orm';

import { order } from '../db/schema/orders.js';
import type { TaiwanRuleSet } from '../db/schema/payroll.js';
import {
  type PartnerPayeeType,
  partnerOrder,
  partnerSettlementItem,
} from '../db/schema/partners.js';
import { refund } from '../db/schema/refunds.js';
import {
  isConfirmedRefund,
  isNotFullyRefunded,
} from '../orders/counted-orders.js';

const refunded = sql`COALESCE((
  SELECT SUM(${refund.amount}) FROM ${refund}
  WHERE ${and(eq(refund.orderId, order.id), isConfirmedRefund)}
), 0)`;

export const NET_REVENUE = sql`(${order.total} - ${refunded})`;

export const isCommissionable = and(
  eq(order.orderStatus, 'OrderDelivered'),
  isNotFullyRefunded,
);

export const COMMISSION = sql<number>`(CASE WHEN ${isCommissionable} THEN ROUND(CASE
  WHEN ${partnerOrder.commissionType} = 'percentage' THEN ${NET_REVENUE} * ${partnerOrder.commissionValue} / 100
  WHEN ${order.total} > 0 THEN ${partnerOrder.commissionValue} * ${NET_REVENUE} / ${order.total}
  ELSE ${partnerOrder.commissionValue}
END) ELSE 0 END)::int`;

export const SETTLED_COMMISSION = sql<number>`COALESCE((
  SELECT SUM(${partnerSettlementItem.amount}) FROM ${partnerSettlementItem}
  WHERE ${eq(partnerSettlementItem.orderId, order.id)}
), 0)::int`;

const BP = 10_000;
// https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=G0340028
const RESIDENT_RATE_BP = 1_000;
const NON_RESIDENT_RATE_BP = 2_000;
// https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=L0060027
const HEALTH_SUPPLEMENT_THRESHOLD = 20_000;
const HEALTH_SUPPLEMENT_CAP = 10_000_000;

export const deductionsOf = (
  payable: number,
  {
    isHealthSupplementExempt,
    payeeType,
  }: { isHealthSupplementExempt: boolean; payeeType: PartnerPayeeType },
  rules: Pick<
    TaiwanRuleSet,
    'healthSupplementRateBp' | 'withholdingExemptTaxCents'
  >,
): { healthSupplement: number; withholdingTax: number } => {
  if (payeeType === 'company')
    return { healthSupplement: 0, withholdingTax: 0 };

  const residentTaxBp = payable * RESIDENT_RATE_BP;
  const isTaxExempt =
    residentTaxBp <= (Number(rules.withholdingExemptTaxCents) / 100) * BP;

  return {
    healthSupplement:
      isHealthSupplementExempt || payable < HEALTH_SUPPLEMENT_THRESHOLD
        ? 0
        : Math.round(
            (Math.min(payable, HEALTH_SUPPLEMENT_CAP) *
              rules.healthSupplementRateBp) /
              BP,
          ),
    withholdingTax:
      payeeType === 'nonResidentIndividual'
        ? Math.round((payable * NON_RESIDENT_RATE_BP) / BP)
        : isTaxExempt
          ? 0
          : Math.round(residentTaxBp / BP),
  };
};
