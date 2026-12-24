import { and, asc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';

import { isWithinOpeningHours } from '../common/utils/opening-hours.js';
import { promotion, type Promotion } from '../db/schema/promotions.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export type ActivePromotion = Pick<
  Promotion,
  | 'catalogItemIds'
  | 'catalogSectionIds'
  | 'discountType'
  | 'discountValue'
  | 'id'
  | 'name'
>;

export const loadActivePromotions = async (
  db: Pick<DrizzleDB, 'query'>,
  organizationId: string,
  { at, isMember }: { at: Date; isMember: boolean },
): Promise<ActivePromotion[]> => {
  const rows = await db.query.promotion.findMany({
    orderBy: [asc(promotion.createdAt), asc(promotion.id)],
    where: and(
      eq(promotion.isActive, true),
      isMember ? undefined : eq(promotion.isMemberOnly, false),
      or(
        isNull(promotion.applicableOrganizationIds),
        sql`${organizationId} = ANY(${promotion.applicableOrganizationIds})`,
      ),
      or(isNull(promotion.validFrom), lte(promotion.validFrom, at)),
      or(isNull(promotion.validThrough), gte(promotion.validThrough, at)),
    ),
  });

  return rows.filter(({ availableHours }) =>
    isWithinOpeningHours(availableHours, at),
  );
};

export const promotedPrice = (
  {
    discountType,
    discountValue,
  }: Pick<Promotion, 'discountType' | 'discountValue'>,
  listPrice: number,
): number =>
  Math.max(
    0,
    listPrice -
      (discountType === 'percentage'
        ? Math.round((listPrice * Number(discountValue)) / 100)
        : Number(discountValue)),
  );

export const bestPromotionFor = (
  promotions: ActivePromotion[],
  {
    catalogItemId,
    sectionIds,
  }: { catalogItemId: string; sectionIds: string[] },
  prices: { listPrice: number; price: number },
): { price: number; promotion: ActivePromotion } | null => {
  let best: { price: number; promotion: ActivePromotion } | null = null;

  for (const candidate of promotions) {
    if (
      !candidate.catalogItemIds.includes(catalogItemId) &&
      !candidate.catalogSectionIds.some((id) => sectionIds.includes(id))
    )
      continue;

    const price = promotedPrice(candidate, prices.listPrice);
    if (price < (best?.price ?? prices.price))
      best = { price, promotion: candidate };
  }

  return best;
};
